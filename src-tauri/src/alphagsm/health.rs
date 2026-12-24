//! Bounded checks that what discovery found can actually run. They start programs,
//! so they belong to the environment report the user sees, not to inventory lookups.
use super::discovery::DiscoveryContext;
use std::collections::HashMap;
use std::io::{self, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

pub(crate) const DOCKER_TIMEOUT: Duration = Duration::from_secs(5);
const OUTPUT_TAIL: usize = 16 * 1024;
const REASON_LIMIT: usize = 300;
/// Pages discover the environment on every visit, so probe results are reused.
const PROBE_TTL: Duration = Duration::from_secs(5 * 60);

pub(crate) static PROBES: LazyLock<ProbeCache> = LazyLock::new(ProbeCache::default);

/// The resolved command and the configured backend.
type ProbeKey = (Option<PathBuf>, String);

struct Probe {
    generation: u64,
    started: Instant,
    finished: Instant,
    issues: Vec<String>,
}

#[derive(Default)]
pub(crate) struct ProbeCache {
    probes: Mutex<HashMap<ProbeKey, Probe>>,
    /// Separate from the lock so invalidating never waits for a running probe.
    generation: AtomicU64,
}

impl ProbeCache {
    /// Forget earlier results, including that of a probe still running.
    pub(crate) fn invalidate(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
    }

    /// Why the command line or the configured runtime can't be used. Callers that
    /// arrive while a probe runs wait for it and share its result. `refresh` only
    /// accepts a probe that started after this call. Blocks; keep off the UI thread.
    pub(crate) fn issues(
        &self,
        context: &DiscoveryContext,
        backend: &str,
        refresh: bool,
    ) -> Vec<String> {
        let requested = Instant::now();
        let key = (
            super::console::resolve_alphagsm_executable(context),
            backend.to_string(),
        );
        let mut probes = self.probes.lock().unwrap_or_else(PoisonError::into_inner);
        let generation = self.generation.load(Ordering::SeqCst);
        if let Some(probe) = probes.get(&key) {
            let recent = if refresh {
                probe.started >= requested
            } else {
                probe.finished.elapsed() < PROBE_TTL
            };
            if recent && probe.generation == generation {
                return probe.issues.clone();
            }
        }
        let started = Instant::now();
        let mut issues: Vec<String> = cli_issue(context, super::desktop_cli::COLD_START_TIMEOUT)
            .into_iter()
            .collect();
        if backend == "docker" {
            issues.extend(docker_issue(context, DOCKER_TIMEOUT));
        }
        let probe = Probe {
            generation,
            started,
            finished: Instant::now(),
            issues: issues.clone(),
        };
        probes.insert(key, probe);
        issues
    }
}

enum ProbeError {
    Start(io::Error),
    TimedOut,
    /// The process was started but its state could not be read.
    Unchecked(io::Error),
    Failed {
        code: Option<i32>,
        stdout: String,
        stderr: String,
    },
}

/// Why the discovered AlphaGSM command line can't run, or `None` if it can (or there is none).
pub(crate) fn cli_issue(context: &DiscoveryContext, timeout: Duration) -> Option<String> {
    let executable = super::console::resolve_alphagsm_executable(context)?;
    let mut command = Command::new(executable);
    super::runtime_paths::configure_local_cli_command(&mut command, context);
    command.arg("--version");
    let reason = match run(&mut command, timeout) {
        Ok(_) => return None,
        // Slow is not proven broken, so this one does not ask for a repair.
        Err(ProbeError::TimedOut) => {
            return Some(format!(
                "AlphaGSM was found but can't run: it didn't respond within {} seconds. Refresh discovery to try again.",
                timeout.as_secs()
            ))
        }
        Err(ProbeError::Unchecked(error)) => {
            return Some(format!(
                "AlphaGSM was found but can't run: it could not be checked: {error}. Refresh discovery to try again."
            ))
        }
        Err(ProbeError::Start(error)) => format!("it could not be started ({error})"),
        Err(ProbeError::Failed {
            code,
            stdout,
            stderr,
        }) => return Some(failed_cli_issue(&stdout, &stderr, code)),
    };
    Some(repair_issue(&reason))
}

fn repair_issue(reason: &str) -> String {
    format!(
        "AlphaGSM was found but can't run: {}. Repair or reinstall AlphaGSM, then refresh discovery.",
        reason.trim_end_matches('.')
    )
}

/// The issue for an AlphaGSM whose `--version` exited with an error. AlphaGSM before 1.0
/// has no `--version`: it reads the flag as a server name, asks for a command and prints
/// its help, which is no reason to repair it.
fn failed_cli_issue(stdout: &str, stderr: &str, code: Option<i32>) -> String {
    let too_old = stderr
        .lines()
        .chain(stdout.lines())
        .any(|line| line.trim() == "You must specify at least a command to run");
    if too_old {
        return "AlphaGSM was found but can't run: this version is too old to check. Update AlphaGSM.".into();
    }
    repair_issue(&failure_reason(stdout, stderr, code))
}

/// Why the Docker runtime can't be used. Only meaningful when it is the configured backend.
pub(crate) fn docker_issue(context: &DiscoveryContext, timeout: Duration) -> Option<String> {
    let reason = match super::windows_docker::resolve_docker_cli(context) {
        None => "Docker was not found. Install Docker, then refresh discovery.".to_string(),
        Some(executable) => {
            let mut command = Command::new(executable);
            super::runtime_paths::configure_background_command(&mut command);
            super::windows_docker::configure_docker_path(&mut command, context);
            command.args(["info", "--format", "{{.OSType}}"]);
            let detail = match run(&mut command, timeout) {
                Ok((stdout, _)) if stdout.trim() == "linux" => return None,
                Ok((stdout, _)) if stdout.trim() == "windows" => {
                    return Some("Docker runtime is configured but Docker isn't available: Docker is using Windows containers. Switch to Linux containers, then refresh discovery.".into())
                }
                Ok((_, stderr)) => first_line(&stderr),
                Err(ProbeError::Failed { stderr, .. }) => first_line(&stderr),
                Err(ProbeError::Start(error)) => Some(error.to_string()),
                Err(ProbeError::Unchecked(error)) => Some(format!("could not be checked: {error}")),
                Err(ProbeError::TimedOut) => Some(format!("no answer within {} seconds", timeout.as_secs())),
            };
            let detail = detail
                .map(|line| format!(" ({})", line.trim_end_matches('.')))
                .unwrap_or_default();
            format!("the Docker engine is not responding{detail}. Start Docker or check your access to it, then refresh discovery.")
        }
    };
    Some(format!(
        "Docker runtime is configured but Docker isn't available: {reason}"
    ))
}

fn first_line(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(shorten)
}

fn shorten(line: &str) -> String {
    if line.chars().count() <= REASON_LIMIT {
        line.to_string()
    } else {
        line.chars().take(REASON_LIMIT - 1).chain(['…']).collect()
    }
}

/// Prefers `Error: <what>: <why>`, then the line after AlphaGSM's older
/// `Error running command` banner, then the last line (where Python names the exception).
fn failure_reason(stdout: &str, stderr: &str, code: Option<i32>) -> String {
    let (out, err) = (meaningful_lines(stdout), meaningful_lines(stderr));
    let named = err.iter().chain(&out).find_map(|line| {
        line.strip_prefix("Error:")
            .map(str::trim)
            .filter(|rest| !rest.is_empty())
    });
    let after_banner = [&err, &out].into_iter().find_map(|block| {
        let banner = block
            .iter()
            .position(|line| line == "Error running command")?;
        block.get(banner + 1).map(String::as_str)
    });
    named
        .or(after_banner)
        .or_else(|| err.last().or_else(|| out.last()).map(String::as_str))
        .map(shorten)
        .unwrap_or_else(|| match code {
            Some(code) => format!("it stopped without saying why (exit code {code})"),
            None => "it stopped without saying why".to_string(),
        })
}

/// Copyright footer lines that may appear without the rest of the help dump.
const FOOTER: [&str; 6] = [
    "Licensed under ",
    "Developed by ",
    "full list of contributors",
    "Source and issues:",
    "Docs:",
    "Contact:",
];

/// Non-empty lines up to AlphaGSM's help dump, without its copyright footer.
fn meaningful_lines(text: &str) -> Vec<String> {
    let mut kept = Vec::new();
    for line in text.lines().map(str::trim) {
        if is_help_start(line) {
            break;
        }
        if line.is_empty() || FOOTER.iter().any(|footer| line.starts_with(footer)) {
            continue;
        }
        kept.push(line.to_string());
    }
    kept
}

/// True for the lines that open AlphaGSM's help dump (matches `isHelpStart` in jobFailure.ts).
fn is_help_start(line: &str) -> bool {
    let banner = line
        .strip_prefix("AlphaGSM")
        .is_some_and(|rest| rest.starts_with(char::is_whitespace) && rest.trim_start().starts_with('—'));
    if banner || line.starts_with("Top-level commands:") || line.starts_with("Everyday flow:") {
        return true;
    }
    let mut words = line.split_whitespace();
    matches!(
        (words.next(), words.next()),
        (Some(program), Some(next)) if program.contains("alphagsm")
            && (next.starts_with("SERVER") || next.starts_with("COUNT") || next.starts_with("--"))
    )
}

/// Runs a noninteractive command to completion, or kills it and its children at the deadline.
fn run(command: &mut Command, timeout: Duration) -> Result<(String, String), ProbeError> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = spawn(command).map_err(ProbeError::Start)?;
    let stdout = child.stdout.take().map(read_tail);
    let stderr = child.stderr.take().map(read_tail);
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                terminate(&mut child);
                return Err(ProbeError::TimedOut);
            }
            Err(error) => {
                terminate(&mut child);
                return Err(ProbeError::Unchecked(error));
            }
        }
    };
    // A leftover helper may hold a pipe open; never wait on it for long.
    let collect = |output: Option<Receiver<String>>| {
        output
            .and_then(|receiver| receiver.recv_timeout(Duration::from_millis(500)).ok())
            .unwrap_or_default()
    };
    let (stdout, stderr) = (collect(stdout), collect(stderr));
    if status.success() {
        Ok((stdout, stderr))
    } else {
        Err(ProbeError::Failed {
            code: status.code(),
            stdout,
            stderr,
        })
    }
}

/// Retries while the executable is briefly open for writing (ETXTBSY), as
/// happens when it has just been replaced.
fn spawn(command: &mut Command) -> io::Result<Child> {
    for _ in 0..20 {
        match command.spawn() {
            Err(error) if error.kind() == io::ErrorKind::ExecutableFileBusy => {
                std::thread::sleep(Duration::from_millis(25));
            }
            result => return result,
        }
    }
    command.spawn()
}

fn read_tail(mut pipe: impl Read + Send + 'static) -> Receiver<String> {
    let (send, receive) = channel();
    std::thread::spawn(move || {
        let mut tail = Vec::new();
        let mut buffer = [0; 4096];
        while let Ok(read @ 1..) = pipe.read(&mut buffer) {
            tail.extend_from_slice(&buffer[..read]);
            let excess = tail.len().saturating_sub(OUTPUT_TAIL);
            tail.drain(..excess);
        }
        let _ = send.send(String::from_utf8_lossy(&tail).into_owned());
    });
    receive
}

fn terminate(child: &mut Child) {
    #[cfg(unix)]
    {
        if let Ok(pid) = libc::pid_t::try_from(child.id()) {
            // SAFETY: plain kill(2). The child is unreaped, so `pid` still names its group.
            unsafe { libc::kill(-pid, libc::SIGKILL) };
        }
    }
    #[cfg(windows)]
    {
        if let Some(taskkill) = super::windows_docker::windows_system_tool("taskkill.exe") {
            // A one-file executable runs its real work in a child process.
            let _ = super::windows_docker::bounded_output(
                Command::new(taskkill).args(["/T", "/F", "/PID", &child.id().to_string()]),
                Duration::from_secs(3),
            );
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::{failed_cli_issue, failure_reason};

    const HELP_AND_FOOTER: &str = "\n/home/user/alphagsm/alphagsm SERVER COMMAND [ARGS...]\n\
        /home/user/alphagsm/alphagsm COUNT SERVER... COMMAND [ARGS...]\nTop-level commands:\n\
        help [COMMAND] : Print a help message.\nLicensed under GPL-3.0-or-later\n\
        Developed by the AlphaGSM contributors\nContact: https://example.invalid/contact\n";

    #[test]
    fn an_alphagsm_too_old_to_answer_version_says_to_update_it() {
        let stderr = format!("You must specify at least a command to run{HELP_AND_FOOTER}");
        assert_eq!(
            failed_cli_issue("", &stderr, Some(1)),
            "AlphaGSM was found but can't run: this version is too old to check. Update AlphaGSM."
        );
    }

    #[test]
    fn the_reason_skips_help_and_footer_lines() {
        let stderr = format!("Config file is unreadable{HELP_AND_FOOTER}");
        assert_eq!(failure_reason("", &stderr, Some(1)), "Config file is unreadable");
        assert_eq!(
            failure_reason("", "Permission denied\nLicensed under GPL-3.0-or-later\nDocs: https://example.invalid\n", Some(1)),
            "Permission denied"
        );
        assert_eq!(
            failed_cli_issue("", &stderr, Some(1)),
            "AlphaGSM was found but can't run: Config file is unreadable. Repair or reinstall AlphaGSM, then refresh discovery."
        );
        // Game or tool output that merely starts with "AlphaGSM" is not the help dump.
        assert_eq!(failure_reason("", "AlphaGSM Server crashed\n", Some(1)), "AlphaGSM Server crashed");
    }

    #[test]
    fn names_the_failure_from_current_and_improved_output() {
        assert_eq!(
            failure_reason("", "Error: start: no module\nHint: run setup\n", Some(1)),
            "start: no module"
        );
        assert_eq!(
            failure_reason("Error running command\nPort is not set\n", "", Some(1)),
            "Port is not set"
        );
        assert_eq!(
            failure_reason("", "Traceback (most recent call last):\n  File \"x\"\nModuleNotFoundError: No module named 'core'\n", Some(1)),
            "ModuleNotFoundError: No module named 'core'"
        );
        assert_eq!(
            failure_reason("", "", Some(3)),
            "it stopped without saying why (exit code 3)"
        );
    }
}
