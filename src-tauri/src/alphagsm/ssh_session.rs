use super::actions::{LocalServerCommandResult, MirroredServerCommand};
use super::console_session::{
    ConsoleExitEvent, ConsoleLaunchResult, ConsoleOutputEvent, CONSOLE_EXIT_EVENT,
    CONSOLE_OUTPUT_EVENT,
};
use super::runner::{read_output_lines, RunnerFinishEvent, RunnerLineEvent};
use super::ssh_failure::{classify_ssh_failure, SshError, SshFailure};
use super::ssh_inventory::{capture_with_input, CaptureError, DISCOVERY_DEADLINE};
use super::ssh_target::{
    ssh_console_args, ssh_exec_args, ssh_forward_args, SshTarget, CONNECT_TIMEOUT_SECS,
};
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::io::{BufReader, ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, Once, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

pub struct SshExecRequest<'a> {
    pub program: &'a Path,
    pub target: &'a SshTarget,
    pub known_hosts: &'a Path,
    pub server_id: &'a str,
    pub command: &'a str,
    pub input: Option<&'a str>,
    pub lines: Option<u32>,
}

/// Room for `logs -n` with long lines.
const COMMAND_OUTPUT_LIMIT: usize = 8 * 1_048_576;
const LIST_OUTPUT_LIMIT: usize = 131_072;

/// ssh reports a connection it cannot make, or a dead one, within this time.
/// A longer deadline that passes means the remote command was still running.
const CONNECT_WINDOW: Duration = Duration::from_secs(CONNECT_TIMEOUT_SECS as u64 + 5);

fn command_deadline(command: MirroredServerCommand) -> Duration {
    use MirroredServerCommand::{
        Backup, Doctor, Info, Logs, Restart, Restore, Send, Start, Status, Stop,
    };
    Duration::from_secs(match command {
        Logs | Status | Info => 30,
        // These can pull images or copy a whole server.
        Start | Stop | Restart | Backup | Restore | Doctor => 15 * 60,
        Send => 120,
    })
}

/// The JSON of the last line starting with `frame`, so banners and MOTD text
/// around it are ignored. `None` when there is no such line or it isn't valid.
pub(super) fn parse_framed<T: serde::de::DeserializeOwned>(stdout: &str, frame: &str) -> Option<T> {
    let line = stdout
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix(frame))?;
    serde_json::from_str(line).ok()
}

/// Runs one non-interactive ssh call to completion or until `deadline`, which
/// kills the local ssh and reports the machine as not responding.
pub(super) fn capture_ssh(
    program: &Path,
    args: &[String],
    target: &SshTarget,
    deadline: Duration,
    output_limit: usize,
) -> Result<Output, SshError> {
    capture_ssh_with_input(program, args, None, target, deadline, output_limit)
}

pub(super) fn capture_ssh_with_input(
    program: &Path,
    args: &[String],
    input: Option<&[u8]>,
    target: &SshTarget,
    deadline: Duration,
    output_limit: usize,
) -> Result<Output, SshError> {
    if program.is_absolute() && !program.is_file() {
        return Err(SshFailure::ClientMissing.into());
    }
    capture_with_input(
        Command::new(program).args(args),
        input,
        deadline,
        output_limit,
    )
    .map_err(|error| {
        match error {
            CaptureError::TimedOut => classify_ssh_failure(None, "", target, true)
                .map(SshError::from)
                .unwrap_or_else(|| SshError::Other("SSH timed out.".to_string())),
            CaptureError::TooMuchOutput => SshError::Other(format!(
                "{} sent more output than AlphaGSM Desktop can read.",
                target.host
            )),
            CaptureError::Spawn(error) => SshError::Other(error),
        }
    })
}

pub fn run_remote_command(
    request: SshExecRequest<'_>,
) -> Result<LocalServerCommandResult, SshError> {
    run_remote_command_within(request, None, CONNECT_WINDOW)
}

/// `deadline` replaces the per-command default and `connect_window` the usual
/// one, for tests.
fn run_remote_command_within(
    request: SshExecRequest<'_>,
    deadline: Option<Duration>,
    connect_window: Duration,
) -> Result<LocalServerCommandResult, SshError> {
    let _activity = crate::commands::update_activity::begin_job()?;
    let command = MirroredServerCommand::parse(request.command)?;
    validate_server_id(request.server_id)?;
    let remote_argv = remote_argv(
        request.target,
        request.server_id,
        command,
        request.input,
        request.lines,
    )?;
    // ssh_exec_args can reject a mutated target. Do that before the process exists.
    let args = ssh_exec_args(request.target, request.known_hosts, &remote_argv)?;
    let deadline = deadline.unwrap_or_else(|| command_deadline(command));
    let output = capture_ssh(
        request.program,
        &args,
        request.target,
        deadline,
        COMMAND_OUTPUT_LIMIT,
    )
    .map_err(|error| match error {
        // Only the local deadline yields TimedOut here. Past the connect window
        // ssh had connected, so do not call the machine unreachable.
        SshError::Failure(SshFailure::TimedOut { host }) if deadline > connect_window => {
            SshFailure::StillRunning {
                host,
                command: command.as_str().to_string(),
                seconds: deadline.as_secs(),
            }
            .into()
        }
        other => other,
    })?;
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    if let Some(failure) = ssh_failure(output.status, &stderr, request.target, request.known_hosts)
    {
        return Err(failure.into());
    }

    Ok(LocalServerCommandResult {
        command: command.as_str().to_string(),
        command_preview: command_preview(request.program, &args),
        success: output.status.success(),
        exit_code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr,
    })
}

fn remote_argv(
    target: &SshTarget,
    server_id: &str,
    command: MirroredServerCommand,
    input: Option<&str>,
    lines: Option<u32>,
) -> Result<Vec<String>, String> {
    let mut args = vec![
        target.remote_bin.clone(),
        server_id.to_string(),
        command.as_str().to_string(),
    ];
    match command {
        MirroredServerCommand::Logs => {
            args.push("-n".to_string());
            args.push(lines.unwrap_or(50).to_string());
        }
        MirroredServerCommand::Send => args.push(send_argument(input)?),
        _ => {}
    }
    Ok(args)
}

fn validate_server_id(server_id: &str) -> Result<(), String> {
    // "." and ".." match the character class. Do not pass them to ssh.
    if server_id == "." || server_id == ".." || !server_id_pattern().is_match(server_id) {
        Err("Server id may only contain letters, digits, dots, underscores, and hyphens, and must not be '.' or '..'.".to_string())
    } else {
        Ok(())
    }
}

fn send_argument(input: Option<&str>) -> Result<String, String> {
    let raw = input.ok_or_else(|| "Console input is required for the send command.".to_string())?;
    // Require the raw text to match before trim, so a leading newline cannot be stripped into a command.
    if !send_input_pattern().is_match(raw) {
        if raw.trim().is_empty() {
            return Err("Console input is required for the send command.".to_string());
        }
        return Err(
            "Send input must be 1 to 200 printable ASCII characters without a newline.".to_string(),
        );
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Console input is required for the send command.".to_string());
    }
    Ok(trimmed.to_string())
}

fn command_preview(program: &Path, args: &[String]) -> String {
    let mut parts = Vec::with_capacity(args.len() + 1);
    parts.push(quote_arg(&program.display().to_string()));
    parts.extend(args.iter().map(|arg| quote_arg(arg)));
    parts.join(" ")
}

fn quote_arg(arg: &str) -> String {
    let mut quoted = String::with_capacity(arg.len() + 2);
    quoted.push('\'');
    for ch in arg.chars() {
        if ch == '\'' {
            quoted.push_str("'\\''");
        } else {
            quoted.push(ch);
        }
    }
    quoted.push('\'');
    quoted
}

fn map_spawn_error(error: std::io::Error) -> SshError {
    if error.kind() == ErrorKind::NotFound {
        SshFailure::ClientMissing.into()
    } else {
        error.to_string().into()
    }
}

const JOB_LINE_EVENT: &str = "job:line";
const JOB_FINISH_EVENT: &str = "job:finish";

pub fn parse_server_list(output: &str) -> Vec<String> {
    let mut ids = Vec::new();
    for line in output.lines() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let Some(stem) = line.strip_suffix(".json") else {
            continue;
        };
        if stem.ends_with(".secrets") {
            continue;
        }
        // "." and ".." match the id pattern. A directory listing can print both.
        if stem == "." || stem == ".." || !server_id_pattern().is_match(stem) {
            continue;
        }
        ids.push(stem.to_string());
    }
    ids
}

pub fn list_remote_server_ids(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
) -> Result<Vec<String>, SshError> {
    list_remote_server_ids_within(program, target, known_hosts, DISCOVERY_DEADLINE)
}

fn list_remote_server_ids_within(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
    deadline: Duration,
) -> Result<Vec<String>, SshError> {
    let remote_argv = vec![
        "ls".to_string(),
        "-1".to_string(),
        "--".to_string(),
        target.remote_data_path.clone(),
    ];
    // ssh_exec_args can reject the target. Do that before the process exists.
    let args = ssh_exec_args(target, known_hosts, &remote_argv)?;
    let output = capture_ssh(program, &args, target, deadline, LIST_OUTPUT_LIMIT)?;
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    // A failed ls can print names on stdout. Do not treat those as server ids.
    if !output.status.success() {
        return Err(remote_list_failure(
            output.status,
            &stderr,
            target,
            known_hosts,
        ));
    }
    Ok(parse_server_list(&String::from_utf8_lossy(&output.stdout)))
}

pub fn stream_remote_command(
    app: tauri::AppHandle,
    job_id: String,
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
    server_id: &str,
    command: &str,
) -> Result<(), String> {
    stream_remote_command_emitting(
        move |event, payload| {
            let _ = app.emit(event, payload);
        },
        job_id,
        program,
        target,
        known_hosts,
        server_id,
        command,
    )
}

fn stream_remote_command_emitting<F>(
    emit: F,
    job_id: String,
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
    server_id: &str,
    command: &str,
) -> Result<(), String>
where
    F: Fn(&str, Value) + Clone + Send + 'static,
{
    let command = MirroredServerCommand::parse(command)?;
    validate_server_id(server_id)?;
    let remote_argv = remote_argv(target, server_id, command, None, None)?;
    // Same guard as run_remote_command: a bad destination never starts ssh.
    let args = ssh_exec_args(target, known_hosts, &remote_argv)?;
    let options = StreamOptions {
        target: target.clone(),
        cancellable: command.cancellable(),
        classify_remote_status: true,
        known_hosts: known_hosts.to_path_buf(),
        input: None,
    };
    spawn_streaming_ssh(emit, job_id, program.to_path_buf(), args, options)
}

/// ssh's last stderr lines, enough to hold its longest warning.
const DIAGNOSTIC_LINES: usize = 100;

pub(super) struct StreamOptions {
    pub target: SshTarget,
    pub cancellable: bool,
    /// Whether 127 and 2 mean a missing remote command or data folder. When
    /// false only ssh's own failures are classified.
    pub classify_remote_status: bool,
    /// Tells a changed host key from an unknown one.
    pub known_hosts: PathBuf,
    /// Written to ssh's stdin, which is then closed.
    pub input: Option<Vec<u8>>,
}

#[derive(serde::Serialize)]
struct SshFinishEvent {
    #[serde(flatten)]
    finish: RunnerFinishEvent,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<SshFailure>,
}

/// The local ssh of a running job. It leads its own process group, so a jump
/// ssh it starts is killed with it.
struct SshJob {
    child: Mutex<Child>,
    reaped: Arc<AtomicBool>,
    cancellable: bool,
    cancel_requested: AtomicBool,
}

fn ssh_jobs() -> &'static Mutex<HashMap<String, Arc<SshJob>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Arc<SshJob>>>> = OnceLock::new();
    JOBS.get_or_init(Default::default)
}

/// Kills a running job's ssh. The job's finish event then has `cancelled: true`.
/// The command may keep running on the remote machine.
pub fn cancel_ssh_job(job_id: &str) -> Result<(), String> {
    const NOT_RUNNING: &str = "This job isn't connected yet or has already finished.";
    const UNAVAILABLE: &str = "Operation state is unavailable.";
    let job = ssh_jobs()
        .lock()
        .map_err(|_| UNAVAILABLE)?
        .get(job_id)
        .cloned()
        .ok_or(NOT_RUNNING)?;
    if !job.cancellable {
        return Err(crate::commands::job_state::NOT_CANCELLABLE.into());
    }
    let mut child = job.child.lock().map_err(|_| UNAVAILABLE)?;
    // The waiter reaps through this lock, so the pid cannot be reused here.
    if !matches!(child.try_wait(), Ok(None)) {
        return Err(NOT_RUNNING.into());
    }
    job.cancel_requested.store(true, Ordering::SeqCst);
    kill_process_group(child.id());
    let _ = child.kill();
    Ok(())
}

pub(super) fn spawn_streaming_ssh<F>(
    emit: F,
    job_id: String,
    executable: PathBuf,
    args: Vec<String>,
    options: StreamOptions,
) -> Result<(), String>
where
    F: Fn(&str, Value) + Clone + Send + 'static,
{
    let activity = crate::commands::update_activity::begin_job()?;
    let mut command = Command::new(&executable);
    command
        .args(&args)
        .stdin(if options.input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().map_err(map_spawn_error)?;
    // Written from a thread so a slow connection does not hold up the caller.
    if let (Some(input), Some(mut stdin)) = (options.input, child.stdin.take()) {
        std::thread::spawn(move || {
            // A process that exits early closes the pipe; its status says why.
            let _ = stdin.write_all(&input);
        });
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let pid = child.id();
    let job = Arc::new(SshJob {
        child: Mutex::new(child),
        reaped: Arc::new(AtomicBool::new(false)),
        cancellable: options.cancellable,
        cancel_requested: AtomicBool::new(false),
    });
    // Closing the app kills tracked children.
    track_ssh_process(pid, Arc::clone(&job.reaped));
    if let Ok(mut jobs) = ssh_jobs().lock() {
        jobs.insert(job_id.clone(), Arc::clone(&job));
    }

    std::thread::spawn(move || {
        let _activity = activity;
        let diagnostics = Arc::new(Mutex::new(VecDeque::<String>::new()));
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let mut readers = 0;
        let pipes: [(Option<Box<dyn Read + Send>>, &'static str); 2] = [
            (
                stdout_pipe.map(|pipe| Box::new(pipe) as Box<dyn Read + Send>),
                "stdout",
            ),
            (
                stderr_pipe.map(|pipe| Box::new(pipe) as Box<dyn Read + Send>),
                "stderr",
            ),
        ];
        for (pipe, stream) in pipes {
            let Some(pipe) = pipe else { continue };
            readers += 1;
            let emit = emit.clone();
            let job_id = job_id.clone();
            let diagnostics = Arc::clone(&diagnostics);
            let done = done_tx.clone();
            std::thread::spawn(move || {
                // Lossy decoding: a bad byte must not stop the stream.
                let _ = read_output_lines(BufReader::new(pipe), |line, replace| {
                    if stream == "stderr" {
                        if let Ok(mut tail) = diagnostics.lock() {
                            tail.push_back(line.clone());
                            if tail.len() > DIAGNOSTIC_LINES {
                                tail.pop_front();
                            }
                        }
                    }
                    emit_line(&emit, &job_id, line, stream, replace);
                });
                let _ = done.send(());
            });
        }
        drop(done_tx);

        // Poll rather than block in wait(), so cancel can take the lock.
        let status = loop {
            let waited = match job.child.lock() {
                Ok(mut child) => child.try_wait(),
                Err(poisoned) => poisoned.into_inner().try_wait(),
            };
            match waited {
                Ok(Some(status)) => break Some(status),
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => break None,
            }
        };
        job.reaped.store(true, Ordering::Release);
        untrack_ssh_process(pid);
        let cancelled = job.cancel_requested.load(Ordering::SeqCst);
        for _ in 0..readers {
            if cancelled {
                if done_rx.recv_timeout(Duration::from_secs(1)).is_err() {
                    break;
                }
            } else if done_rx.recv().is_err() {
                break;
            }
        }
        if let Ok(mut jobs) = ssh_jobs().lock() {
            if jobs
                .get(&job_id)
                .is_some_and(|current| Arc::ptr_eq(current, &job))
            {
                jobs.remove(&job_id);
            }
        }

        let code = status.and_then(|status| status.code());
        let failure = if cancelled || status.is_some_and(|status| status.success()) {
            None
        } else {
            let stderr = diagnostics
                .lock()
                .map(|tail| tail.iter().cloned().collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            classify_ssh_failure(code, &stderr, &options.target, false)
                .map(|failure| failure.knowing_trusted_keys(&options.known_hosts, &options.target))
                .filter(|_| options.classify_remote_status || matches!(code, Some(255) | None))
        };
        let payload = serde_json::to_value(SshFinishEvent {
            finish: RunnerFinishEvent {
                job_id,
                // A signalled ssh has no status. It never means success.
                exit_code: if cancelled { code } else { code.or(Some(1)) },
                cancelled,
            },
            failure,
        })
        .unwrap_or(Value::Null);
        emit(JOB_FINISH_EVENT, payload);
    });

    Ok(())
}

fn emit_line<F>(emit: &F, job_id: &str, line: String, stream: &str, replace: bool)
where
    F: Fn(&str, Value),
{
    let payload = serde_json::to_value(RunnerLineEvent {
        job_id: job_id.to_string(),
        line,
        stream: stream.to_string(),
        replace,
    })
    .unwrap_or(Value::Null);
    emit(JOB_LINE_EVENT, payload);
}

fn ssh_failure(
    status: std::process::ExitStatus,
    stderr: &str,
    target: &SshTarget,
    known_hosts: &Path,
) -> Option<SshFailure> {
    classify_ssh_failure(status.code(), stderr, target, false)
        .map(|failure| failure.knowing_trusted_keys(known_hosts, target))
}

fn remote_list_failure(
    status: std::process::ExitStatus,
    stderr: &str,
    target: &SshTarget,
    known_hosts: &Path,
) -> SshError {
    if let Some(failure) = ssh_failure(status, stderr, target, known_hosts) {
        return failure.into();
    }
    SshError::Other(match status.code() {
        Some(code) => format!("Remote server list failed with status {code}."),
        None => "Remote server list failed.".to_string(),
    })
}

fn server_id_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"^[A-Za-z0-9._-]+$").expect("server id pattern"))
}

fn send_input_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"^[\x20-\x7E]{1,200}$").expect("send input pattern"))
}

const CONSOLE_DIAGNOSTIC_BYTES: usize = 8_192;

#[derive(Clone)]
pub struct SshConsoleSession {
    inner: Arc<SshConsoleStore>,
}

struct SshConsoleStore {
    next_id: AtomicU64,
    sessions: Mutex<HashMap<String, SshConsoleHandle>>,
    forwards: Mutex<HashMap<String, ForwardHandle>>,
    forward_gate: Mutex<()>,
}

struct SshConsoleHandle {
    _activity: crate::commands::update_activity::ActivityGuard,
    input: std::sync::mpsc::Sender<ConsoleInput>,
    pid: u32,
    reaped: Arc<AtomicBool>,
    finished: Arc<(Mutex<bool>, Condvar)>,
}

const CONSOLE_INPUT_TIMEOUT: Duration = Duration::from_secs(3);

struct ConsoleInput {
    payload: Vec<u8>,
    completion: std::sync::mpsc::Sender<Result<(), String>>,
    cancelled: Arc<AtomicBool>,
}

impl Default for SshConsoleSession {
    fn default() -> Self {
        Self {
            inner: Arc::new(SshConsoleStore {
                next_id: AtomicU64::new(1),
                sessions: Mutex::new(HashMap::new()),
                forwards: Mutex::new(HashMap::new()),
                forward_gate: Mutex::new(()),
            }),
        }
    }
}

impl SshConsoleSession {
    pub fn start<F>(
        &self,
        emit: F,
        program: &Path,
        target: &SshTarget,
        known_hosts: &Path,
        server_id: &str,
    ) -> Result<ConsoleLaunchResult, String>
    where
        F: Fn(&str, Value) + Clone + Send + 'static,
    {
        // "." and ".." are valid-looking ids and must not reach ssh.
        validate_server_id(server_id)?;
        // A leading-hyphen user or jump is an ssh option. Reject it before the process exists.
        let args = ssh_console_args(target, known_hosts, server_id)?;
        let activity = crate::commands::update_activity::begin_console()?;
        let mut child = spawn_ssh_console(program, &args)?;
        let stdin = match child.stdin.take() {
            Some(stdin) => stdin,
            None => {
                kill_child_group(&mut child);
                return Err("SSH console stdin was not piped.".to_string());
            }
        };
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let pid = child.id();
        let session_id = self.allocate_session_id();
        let command_preview = command_preview(program, &args);
        let (input_tx, input_rx) = std::sync::mpsc::channel();
        let reaped = Arc::new(AtomicBool::new(false));
        let finished = Arc::new((Mutex::new(false), Condvar::new()));
        spawn_console_writer(stdin, input_rx);
        if let Err(error) = self.insert(
            session_id.clone(),
            SshConsoleHandle {
                _activity: activity,
                input: input_tx,
                pid,
                reaped: Arc::clone(&reaped),
                finished: Arc::clone(&finished),
            },
        ) {
            kill_process_group(pid);
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        self.spawn_supervisor(
            emit,
            target.clone(),
            known_hosts.to_path_buf(),
            session_id.clone(),
            child,
            stdout,
            stderr,
            reaped,
            finished,
        );
        Ok(ConsoleLaunchResult {
            launched: true,
            terminal: "desktop-client-console".to_string(),
            command_preview,
            session_id,
        })
    }

    pub fn send_input(&self, session_id: &str, input: &str) -> Result<(), String> {
        let line = send_argument(Some(input))?;
        let mut payload = line.into_bytes();
        payload.push(b'\n');
        // Drop the session lock before the writer thread reaches write_all.
        let (input, pid, reaped) = {
            let sessions = self
                .inner
                .sessions
                .lock()
                .map_err(|_| "Console session store is poisoned.".to_string())?;
            let handle = sessions
                .get(session_id)
                .ok_or_else(|| format!("Console session not found: {session_id}"))?;
            (handle.input.clone(), handle.pid, Arc::clone(&handle.reaped))
        };
        let (completion, delivered) = std::sync::mpsc::channel();
        let cancelled = Arc::new(AtomicBool::new(false));
        input
            .send(ConsoleInput { payload, completion, cancelled: Arc::clone(&cancelled) })
            .map_err(|_| format!("Console session not found: {session_id}"))?;
        // Queue acceptance does not prove the pipe write succeeded. This runs on
        // a blocking task at the command boundary; close can still acquire the store.
        match delivered.recv_timeout(CONSOLE_INPUT_TIMEOUT) {
            Ok(result) => result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                cancelled.store(true, Ordering::Release);
                // Closing the local SSH group also releases a writer blocked in
                // write_all. A timed-out write may already have delivered bytes.
                if should_signal_process(pid, reaped.load(Ordering::Acquire)) {
                    kill_process_group(pid);
                }
                Err("SSH console input delivery timed out; the console was disconnected and delivery is not confirmed.".to_string())
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                Err("SSH console input writer disconnected before delivery was confirmed.".to_string())
            }
        }
    }

    pub fn close<F>(&self, emit: F, session_id: &str) -> Result<(), String>
    where
        F: Fn(&str, Value),
    {
        let handle = self
            .take_session(session_id)?
            .ok_or_else(|| format!("Console session not found: {session_id}"))?;
        if should_signal_process(handle.pid, handle.reaped.load(Ordering::Acquire)) {
            kill_process_group(handle.pid);
        }
        drop(handle.input);
        let (lock, cvar) = &*handle.finished;
        let mut done = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        while !*done {
            done = cvar.wait(done).unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        // The supervisor emits the one exit after both readers join.
        let _ = emit;
        Ok(())
    }

    pub fn open_node_forward(
        &self,
        node_id: &str,
        program: &Path,
        target: &SshTarget,
        known_hosts: &Path,
    ) -> Result<u16, SshError> {
        let _gate = self.lock_forward_gate()?;
        let handle = start_forward(program, target, known_hosts)?;
        let local_port = handle.local_port;
        self.insert_forward(node_id, handle)?;
        Ok(local_port)
    }

    pub fn stop_node_forward(&self, node_id: &str) -> Result<(), String> {
        let _gate = self.lock_forward_gate()?;
        let mut handle = self
            .take_forward(node_id)?
            .ok_or_else(|| missing_forward(node_id))?;
        kill_child_group(&mut handle.child);
        Ok(())
    }

    fn lock_forward_gate(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.inner
            .forward_gate
            .lock()
            .map_err(|_| "SSH forward store is poisoned.".to_string())
    }

    fn insert_forward(&self, node_id: &str, mut handle: ForwardHandle) -> Result<(), String> {
        let mut forwards = match self.inner.forwards.lock() {
            Ok(forwards) => forwards,
            Err(_) => {
                kill_child_group(&mut handle.child);
                return Err("SSH forward store is poisoned.".to_string());
            }
        };
        let pid = handle.child.id();
        let replaced = forwards.insert(node_id.to_string(), handle);
        drop(forwards);
        track_ssh_process(pid, Arc::new(AtomicBool::new(false)));
        if let Some(mut replaced) = replaced {
            untrack_ssh_process(replaced.child.id());
            kill_child_group(&mut replaced.child);
        }
        Ok(())
    }

    fn take_forward(&self, node_id: &str) -> Result<Option<ForwardHandle>, String> {
        let handle = self
            .inner
            .forwards
            .lock()
            .map_err(|_| "SSH forward store is poisoned.".to_string())?
            .remove(node_id);
        if let Some(handle) = handle.as_ref() {
            untrack_ssh_process(handle.child.id());
        }
        Ok(handle)
    }

    fn allocate_session_id(&self) -> String {
        let next = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        format!("ssh-console-session-{next}")
    }

    fn insert(&self, session_id: String, handle: SshConsoleHandle) -> Result<(), String> {
        let pid = handle.pid;
        let reaped = Arc::clone(&handle.reaped);
        self.inner
            .sessions
            .lock()
            .map_err(|_| "Console session store is poisoned.".to_string())?
            .insert(session_id, handle);
        track_ssh_process(pid, reaped);
        Ok(())
    }

    fn take_session(&self, session_id: &str) -> Result<Option<SshConsoleHandle>, String> {
        let handle = self
            .inner
            .sessions
            .lock()
            .map_err(|_| "Console session store is poisoned.".to_string())?
            .remove(session_id);
        if let Some(handle) = handle.as_ref() {
            untrack_ssh_process(handle.pid);
        }
        Ok(handle)
    }

    fn spawn_supervisor<F>(
        &self,
        emit: F,
        target: SshTarget,
        known_hosts: PathBuf,
        session_id: String,
        mut child: Child,
        stdout: Option<std::process::ChildStdout>,
        stderr: Option<std::process::ChildStderr>,
        reaped: Arc<AtomicBool>,
        finished: Arc<(Mutex<bool>, Condvar)>,
    ) where
        F: Fn(&str, Value) + Clone + Send + 'static,
    {
        let sessions = self.clone();
        std::thread::spawn(move || {
            let stdout_emit = emit.clone();
            let stdout_session = session_id.clone();
            let stdout_thread = stdout.map(|pipe| {
                std::thread::spawn(move || read_console_pipe(stdout_emit, stdout_session, pipe))
            });
            let stderr_emit = emit.clone();
            let stderr_session = session_id.clone();
            // With -tt the remote's stderr arrives on stdout, so this is ssh's own.
            let diagnostics = Arc::new(Mutex::new(Vec::new()));
            let tail = Arc::clone(&diagnostics);
            let stderr_thread = stderr.map(|pipe| {
                let pipe = TailReader { pipe, tail };
                std::thread::spawn(move || read_console_pipe(stderr_emit, stderr_session, pipe))
            });

            let exit_code = child.wait().ok().and_then(|status| status.code());
            reaped.store(true, Ordering::Release);
            if let Some(thread) = stdout_thread {
                let _ = thread.join();
            }
            if let Some(thread) = stderr_thread {
                let _ = thread.join();
            }
            // Output callbacks run in the readers joined above. One exit follows them.
            let emitted = AtomicBool::new(false);
            if emitted
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                // Only ssh's own failures: any other status belongs to the console.
                let failure = matches!(exit_code, Some(255) | None)
                    .then(|| {
                        let tail = diagnostics
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        let stderr = String::from_utf8_lossy(&tail);
                        classify_ssh_failure(exit_code, &stderr, &target, false)
                            .map(|failure| failure.knowing_trusted_keys(&known_hosts, &target))
                    })
                    .flatten();
                emit_console_exit(&emit, &session_id, exit_code, failure);
            }
            {
                let (lock, cvar) = &*finished;
                let mut done = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                *done = true;
                cvar.notify_all();
            }
            let _ = sessions.take_session(&session_id);
        });
    }
}

fn spawn_console_writer(mut stdin: ChildStdin, input: std::sync::mpsc::Receiver<ConsoleInput>) {
    std::thread::spawn(move || {
        while let Ok(request) = input.recv() {
            if request.cancelled.load(Ordering::Acquire) {
                continue;
            }
            let result = stdin.write_all(&request.payload)
                .and_then(|_| stdin.flush())
                .map_err(|error| format!("SSH console stdin write failed: {error}"));
            let failed = result.is_err();
            let _ = request.completion.send(result);
            if failed {
                break;
            }
        }
    });
}

fn spawn_ssh_console(program: &Path, args: &[String]) -> Result<Child, String> {
    // stdin, stdout, and stderr stay pipes. ssh -tt allocates the remote PTY.
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // The child leads a new group so close can signal ssh and anything it spawned locally.
        command.process_group(0);
    }
    Ok(command.spawn().map_err(map_spawn_error)?)
}

fn kill_child_group(child: &mut Child) {
    kill_process_group(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

fn should_signal_process(pid: u32, reaped: bool) -> bool {
    pid > 1 && !reaped
}

fn kill_process_group(pid: u32) {
    if !should_signal_process(pid, false) {
        return;
    }
    let Some(pid) = i32::try_from(pid).ok().filter(|pid| *pid > 0) else {
        return;
    };
    #[cfg(unix)]
    {
        extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        const SIGKILL: i32 = 9;
        // SAFETY: pid is the spawned ssh child and is greater than zero. Negating it
        // signals that process group, which the child leads, not the desktop process.
        unsafe {
            let _ = kill(-pid, SIGKILL);
        }
    }
    #[cfg(not(unix))]
    {
        let mut taskkill = Command::new("taskkill");
        super::runtime_paths::configure_background_command(&mut taskkill);
        let _ = taskkill
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn read_console_pipe<F, R>(emit: F, session_id: String, mut pipe: R)
where
    F: Fn(&str, Value),
    R: Read,
{
    let mut buffer = [0_u8; 4096];
    loop {
        match pipe.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                let chunk = String::from_utf8_lossy(&buffer[..read]).into_owned();
                emit_console_output(&emit, &session_id, chunk);
            }
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => {
                emit_console_output(
                    &emit,
                    &session_id,
                    format!("\n[alphagsm-desktop] console stream error: {error}\n"),
                );
                break;
            }
        }
    }
}

fn emit_console_output<F>(emit: &F, session_id: &str, chunk: String)
where
    F: Fn(&str, Value),
{
    let payload = serde_json::to_value(ConsoleOutputEvent {
        session_id: session_id.to_string(),
        chunk,
    })
    .unwrap_or(Value::Null);
    emit(CONSOLE_OUTPUT_EVENT, payload);
}

/// Remembers the end of what passes through it.
struct TailReader<R> {
    pipe: R,
    tail: Arc<Mutex<Vec<u8>>>,
}

impl<R: Read> Read for TailReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let read = self.pipe.read(buffer)?;
        let mut tail = self
            .tail
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        tail.extend_from_slice(&buffer[..read]);
        let excess = tail.len().saturating_sub(CONSOLE_DIAGNOSTIC_BYTES);
        tail.drain(..excess);
        Ok(read)
    }
}

#[derive(serde::Serialize)]
struct SshConsoleExitEvent {
    #[serde(flatten)]
    exit: ConsoleExitEvent,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<SshFailure>,
}

fn emit_console_exit<F>(
    emit: &F,
    session_id: &str,
    exit_code: Option<i32>,
    failure: Option<SshFailure>,
) where
    F: Fn(&str, Value),
{
    let payload = serde_json::to_value(SshConsoleExitEvent {
        exit: ConsoleExitEvent {
            session_id: session_id.to_string(),
            exit_code,
        },
        failure,
    })
    .unwrap_or(Value::Null);
    emit(CONSOLE_EXIT_EVENT, payload);
}

pub struct ForwardHandle {
    pub local_port: u16,
    pub child: Child,
}

impl std::fmt::Debug for ForwardHandle {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Pid only. Do not debug-print argv or the identity file.
        formatter
            .debug_struct("ForwardHandle")
            .field("local_port", &self.local_port)
            .field("pid", &self.child.id())
            .finish()
    }
}

pub fn start_forward(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
) -> Result<ForwardHandle, SshError> {
    start_forward_with_elapsed(program, target, known_hosts, |started| started.elapsed())
}

fn start_forward_with_elapsed(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
    mut elapsed_since: impl FnMut(Instant) -> Duration,
) -> Result<ForwardHandle, SshError> {
    // ssh_forward_args rejects a missing port and an option-like jump or destination.
    // Do that before binding a port and before the process exists.
    ssh_forward_args(target, known_hosts, 1)?;

    let mut failure = "SSH forward exited immediately.".to_string();
    for _attempt in 0..3 {
        let local_port = reserve_loopback_port()?;
        let args = ssh_forward_args(target, known_hosts, local_port)?;
        let attempt_started = Instant::now();
        let mut child = spawn_ssh_forward(program, &args)?;
        match wait_for_forward(&mut child, local_port) {
            Ok(ForwardWait::Accepted) => {
                log_info_forward_port(local_port);
                return Ok(ForwardHandle { local_port, child });
            }
            Ok(ForwardWait::Exited { signal_group }) => {
                let immediate = elapsed_since(attempt_started) <= Duration::from_millis(200);
                // Signal before reading stderr. A grandchild can still hold the pipe.
                if signal_group {
                    kill_child_group(&mut child);
                }
                let status = match child.try_wait() {
                    Ok(status) => status,
                    Err(error) => {
                        if !signal_group {
                            kill_child_group(&mut child);
                        }
                        return Err(error.to_string().into());
                    }
                };
                let stderr = read_exited_forward_stderr(&mut child);
                if let Some(status) = status {
                    if let Some(failure) = ssh_failure(status, &stderr, target, known_hosts) {
                        return Err(failure.into());
                    }
                }
                if immediate {
                    failure = format!("SSH forward on 127.0.0.1:{local_port} exited immediately.");
                    continue;
                }
                return Err(SshError::Other(format!(
                    "SSH forward on 127.0.0.1:{local_port} exited before it accepted a connection."
                )));
            }
            Err(error) => {
                kill_child_group(&mut child);
                return Err(error.into());
            }
        }
    }
    Err(failure.into())
}

fn reserve_loopback_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("Could not reserve a loopback port: {error}"))?;
    let address = listener
        .local_addr()
        .map_err(|error| format!("Could not read the reserved loopback port: {error}"))?;
    if address.ip() != IpAddr::V4(Ipv4Addr::LOCALHOST) {
        return Err("Reserved forward port was not bound to 127.0.0.1.".to_string());
    }
    drop(listener);
    Ok(address.port())
}

enum ForwardExit {
    Running,
    // signal_group is false only when the direct child was already reaped.
    // kill(-pid) after that can hit a recycled process group.
    Exited { signal_group: bool },
}

enum ForwardWait {
    Accepted,
    Exited { signal_group: bool },
}

fn wait_for_forward(child: &mut Child, local_port: u16) -> Result<ForwardWait, String> {
    // The listener exists only after the handshake. Do not read stderr while the
    // child is still running, and do not treat a still-running child as success.
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        match direct_child_exit(child)? {
            ForwardExit::Exited { signal_group } => {
                return Ok(ForwardWait::Exited { signal_group });
            }
            ForwardExit::Running if forward_accepted(local_port) => {
                return Ok(ForwardWait::Accepted);
            }
            ForwardExit::Running if Instant::now() >= deadline => {
                kill_child_group(child);
                return Err(format!(
                    "SSH forward on 127.0.0.1:{local_port} was not accepted."
                ));
            }
            ForwardExit::Running => std::thread::sleep(Duration::from_millis(15)),
        }
    }
}

fn forward_accepted(local_port: u16) -> bool {
    let address = std::net::SocketAddr::from((Ipv4Addr::LOCALHOST, local_port));
    TcpStream::connect_timeout(&address, Duration::from_millis(20)).is_ok()
}

#[cfg(unix)]
fn direct_child_exit(child: &mut Child) -> Result<ForwardExit, String> {
    // waitid with WNOWAIT reports the exit and leaves the pid allocated.
    const P_PID: i32 = 1;
    const WNOHANG: i32 = 1;
    const WEXITED: i32 = 4;
    #[cfg(target_os = "macos")]
    const WNOWAIT: i32 = 0x20;
    #[cfg(not(target_os = "macos"))]
    const WNOWAIT: i32 = 0x0100_0000;
    #[cfg(target_os = "macos")]
    const SI_PID_OFFSET: usize = 12;
    #[cfg(not(target_os = "macos"))]
    const SI_PID_OFFSET: usize = 16;
    const ECHILD: i32 = 10;

    extern "C" {
        fn waitid(idtype: i32, id: u32, infop: *mut u8, options: i32) -> i32;
    }

    #[repr(C, align(8))]
    struct SigInfo {
        bytes: [u8; 128],
    }

    let mut info = SigInfo { bytes: [0; 128] };
    let rc = unsafe {
        waitid(
            P_PID,
            child.id(),
            info.bytes.as_mut_ptr(),
            WEXITED | WNOHANG | WNOWAIT,
        )
    };
    if rc == 0 {
        let bytes: [u8; 4] = info.bytes[SI_PID_OFFSET..SI_PID_OFFSET + 4]
            .try_into()
            .unwrap_or([0; 4]);
        let si_pid = i32::from_ne_bytes(bytes);
        if si_pid == 0 {
            Ok(ForwardExit::Running)
        } else {
            Ok(ForwardExit::Exited { signal_group: true })
        }
    } else {
        let error = std::io::Error::last_os_error();
        if error.kind() == ErrorKind::Interrupted {
            Ok(ForwardExit::Running)
        } else if error.raw_os_error() == Some(ECHILD) {
            Ok(ForwardExit::Exited {
                signal_group: false,
            })
        } else {
            Err(error.to_string())
        }
    }
}

#[cfg(not(unix))]
fn direct_child_exit(child: &mut Child) -> Result<ForwardExit, String> {
    // The process handle still owns the pid after try_wait, so taskkill is safe.
    match child.try_wait() {
        Ok(Some(_)) => Ok(ForwardExit::Exited { signal_group: true }),
        Ok(None) => Ok(ForwardExit::Running),
        Err(error) if error.kind() == ErrorKind::Interrupted => Ok(ForwardExit::Running),
        Err(error) => Err(error.to_string()),
    }
}

fn read_exited_forward_stderr(child: &mut Child) -> String {
    // The group was already signaled. Read only queued bytes so a leftover
    // writer cannot block forward_gate until the pipe reaches EOF.
    let Some(stderr) = child.stderr.take() else {
        return String::new();
    };
    read_queued_stderr(stderr)
}

#[cfg(unix)]
fn read_queued_stderr(mut stderr: std::process::ChildStderr) -> String {
    use std::os::unix::io::AsRawFd;

    const CAP: usize = 64 * 1024;
    const POLLIN: i16 = 1;

    #[repr(C)]
    struct PollFd {
        fd: i32,
        events: i16,
        revents: i16,
    }

    extern "C" {
        fn poll(fds: *mut PollFd, nfds: usize, timeout: i32) -> i32;
    }

    let fd = stderr.as_raw_fd();
    let mut output = Vec::new();
    let mut waited_for_first_byte = false;
    loop {
        if output.len() >= CAP {
            break;
        }
        let timeout = if output.is_empty() && !waited_for_first_byte {
            50
        } else {
            0
        };
        waited_for_first_byte = true;
        let mut poll_fd = PollFd {
            fd,
            events: POLLIN,
            revents: 0,
        };
        let rc = unsafe { poll(&mut poll_fd, 1, timeout) };
        if rc == 0 {
            break;
        }
        if rc < 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == ErrorKind::Interrupted {
                if output.is_empty() {
                    waited_for_first_byte = false;
                }
                continue;
            }
            break;
        }
        let mut buf = [0u8; 1024];
        let room = (CAP - output.len()).min(buf.len());
        match stderr.read(&mut buf[..room]) {
            Ok(0) => break,
            Ok(read) => output.extend_from_slice(&buf[..read]),
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&output).into_owned()
}

#[cfg(not(unix))]
fn read_queued_stderr(stderr: std::process::ChildStderr) -> String {
    use std::os::windows::io::AsRawHandle;

    extern "system" {
        fn PeekNamedPipe(
            handle: *mut std::ffi::c_void,
            buffer: *mut u8,
            buffer_size: u32,
            bytes_read: *mut u32,
            total_bytes_avail: *mut u32,
            bytes_left: *mut u32,
        ) -> i32;
        fn ReadFile(
            handle: *mut std::ffi::c_void,
            buffer: *mut u8,
            bytes_to_read: u32,
            bytes_read: *mut u32,
            overlapped: *mut std::ffi::c_void,
        ) -> i32;
    }

    const CAP: usize = 64 * 1024;
    let handle = stderr.as_raw_handle() as *mut std::ffi::c_void;
    let mut output = Vec::new();
    let mut buf = [0u8; 1024];
    loop {
        if output.len() >= CAP {
            break;
        }
        let mut available = 0u32;
        let peek = unsafe {
            PeekNamedPipe(
                handle,
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut available,
                std::ptr::null_mut(),
            )
        };
        if peek == 0 || available == 0 {
            break;
        }
        let want = (available as usize)
            .min(buf.len())
            .min(CAP - output.len()) as u32;
        let mut got = 0u32;
        let read =
            unsafe { ReadFile(handle, buf.as_mut_ptr(), want, &mut got, std::ptr::null_mut()) };
        if read == 0 || got == 0 {
            break;
        }
        output.extend_from_slice(&buf[..got as usize]);
    }
    String::from_utf8_lossy(&output).into_owned()
}

fn spawn_ssh_forward(program: &Path, args: &[String]) -> Result<Child, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // The child leads a new group so stop can signal ssh and a local jump process.
        command.process_group(0);
    }
    Ok(command.spawn().map_err(map_spawn_error)?)
}

fn log_info_forward_port(local_port: u16) {
    // The log crate is not a direct dependency. stderr carries the info line.
    // The line is the loopback port only, never the identity file or its contents.
    eprintln!("{}", forward_info_message(local_port));
}

fn forward_info_message(local_port: u16) -> String {
    format!("INFO ssh forward listening on 127.0.0.1:{local_port}")
}

fn missing_forward(node_id: &str) -> String {
    if node_id
        .chars()
        .any(|character| character == '\n' || character == '\r')
    {
        "SSH forward was not found.".to_string()
    } else {
        format!("SSH forward for {node_id} was not found.")
    }
}

impl Drop for SshConsoleStore {
    fn drop(&mut self) {
        let consoles = self.sessions.lock().ok().map(|mut sessions| {
            sessions
                .drain()
                .map(|(_, handle)| handle)
                .collect::<Vec<_>>()
        });
        let forwards = self.forwards.lock().ok().map(|mut forwards| {
            forwards
                .drain()
                .map(|(_, handle)| handle)
                .collect::<Vec<_>>()
        });
        if let Some(consoles) = consoles {
            for handle in consoles {
                untrack_ssh_process(handle.pid);
                if should_signal_process(handle.pid, handle.reaped.load(Ordering::Acquire)) {
                    kill_process_group(handle.pid);
                }
            }
        }
        if let Some(forwards) = forwards {
            for mut handle in forwards {
                untrack_ssh_process(handle.child.id());
                kill_child_group(&mut handle.child);
            }
        }
    }
}

struct TrackedSshProcess {
    pid: u32,
    reaped: Arc<AtomicBool>,
    owner: std::thread::ThreadId,
}

fn ssh_process_registry() -> &'static Mutex<Vec<TrackedSshProcess>> {
    static REGISTRY: OnceLock<Mutex<Vec<TrackedSshProcess>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(Vec::new()))
}

fn ensure_ssh_exit_hook() {
    static HOOK: Once = Once::new();
    HOOK.call_once(|| {
        extern "C" fn shutdown_ssh_children_at_exit() {
            shutdown_ssh_children();
        }
        unsafe {
            // process::exit skips Rust destructors. This still runs.
            let _ = atexit(shutdown_ssh_children_at_exit);
        }
    });
}

extern "C" {
    fn atexit(callback: extern "C" fn()) -> i32;
}

fn track_ssh_process(pid: u32, reaped: Arc<AtomicBool>) {
    ensure_ssh_exit_hook();
    let mut registry = match ssh_process_registry().lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    registry.push(TrackedSshProcess {
        pid,
        reaped,
        owner: std::thread::current().id(),
    });
}

fn untrack_ssh_process(pid: u32) {
    let mut registry = match ssh_process_registry().lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    registry.retain(|entry| entry.pid != pid);
}

fn shutdown_ssh_children() {
    // Unit tests share one process. Only the caller’s children are signaled there.
    // The desktop binary signals every tracked child at process exit.
    let owner = std::thread::current().id();
    let entries = {
        let mut registry = match ssh_process_registry().lock() {
            Ok(registry) => registry,
            Err(poisoned) => poisoned.into_inner(),
        };
        let mut signal = Vec::new();
        let mut keep = Vec::new();
        for entry in registry.drain(..) {
            if cfg!(test) && entry.owner != owner {
                keep.push(entry);
            } else {
                signal.push(entry);
            }
        }
        registry.extend(keep);
        signal
    };
    for entry in entries {
        if should_signal_process(entry.pid, entry.reaped.load(Ordering::Acquire)) {
            kill_process_group(entry.pid);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::ssh_target::{parse_ssh_target, ssh_forward_args, SshTarget, SshTargetInput};
    use super::*;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    #[cfg(unix)]
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "alphagsm-desktop-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("failed to create temp dir");
        path
    }

    fn sample_target() -> SshTarget {
        parse_ssh_target(SshTargetInput {
            id: "games-1".into(),
            name: "Games".into(),
            user: "operator".into(),
            host: "games.example".into(),
            port: Some(22),
            identity_file: None,
            jump: None,
            remote_bin: Some("alphagsm".into()),
            remote_data_path: Some(".alphagsm/conf".into()),
            remote_api_port: None,
        })
        .expect("sample target")
    }

    #[cfg(unix)]
    fn write_fake_ssh(root: &PathBuf, script: &str) -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let bin_dir = root.join("bin");
        fs::create_dir_all(&bin_dir).expect("failed to create fake ssh bin directory");
        let command_path = bin_dir.join(format!("ssh-{seq}"));
        fs::write(&command_path, script).expect("failed to write fake ssh command");
        let mut permissions = fs::metadata(&command_path)
            .expect("failed to stat fake ssh command")
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&command_path, permissions)
            .expect("failed to mark fake ssh command executable");
        command_path
    }

    #[cfg(unix)]
    #[test]
    fn each_fake_ssh_write_has_its_own_path() {
        let root = temp_dir("ssh-fake-unique");
        let first = write_fake_ssh(&root, "#!/bin/sh\nexit 0\n");
        let second = write_fake_ssh(&root, "#!/bin/sh\nexit 1\n");
        assert_ne!(first, second);
        assert!(first.exists());
        assert!(second.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    fn write_marker_ssh(root: &PathBuf) -> (PathBuf, PathBuf) {
        let marker = root.join("spawned");
        let script = "#!/bin/sh\nprintf spawned > \"$(dirname \"$0\")/../spawned\"\n";
        (write_fake_ssh(root, script), marker)
    }

    #[cfg(unix)]
    fn assert_rejected_without_spawn(
        server_id: &str,
        command: &str,
        input: Option<&str>,
    ) -> String {
        let root = temp_dir("ssh-no-spawn");
        let (program, marker) = write_marker_ssh(&root);
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let error = run_remote_command(SshExecRequest {
            program: &program,
            target: &target,
            known_hosts: &known_hosts,
            server_id,
            command,
            input,
            lines: None,
        })
        .unwrap_err().to_string();
        assert!(!error.contains('\n'), "{error}");
        assert!(
            !marker.exists(),
            "spawned for server {server_id} command {command}"
        );
        let _ = fs::remove_dir_all(&root);
        error
    }

    #[cfg(unix)]
    #[test]
    fn runs_status_through_the_injected_ssh_program() {
        let root = temp_dir("ssh-exec");
        let ssh_path = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\n' \"$@\"\nprintf 'online\n'\n",
        );
        let known_hosts = root.join("known_hosts");
        std::fs::write(
            &known_hosts,
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey\n",
        )
        .unwrap();
        let target = sample_target();
        let result = run_remote_command(SshExecRequest {
            program: &ssh_path,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "status",
            input: None,
            lines: None,
        })
        .unwrap();
        assert!(result.success);
        assert!(result.stdout.contains("alphagsm"));
        assert!(result.stdout.contains("cs2"));
        assert!(result.stdout.contains("status"));
        assert!(result.stdout.contains("BatchMode=yes"));
        assert!(!result.command_preview.contains("secret"));
        assert!(!result.command_preview.contains("FakeKey"));
        assert_eq!(result.command, "status");
        assert_eq!(result.exit_code, Some(0));
        assert!(result.stderr.is_empty());
        assert!(result
            .command_preview
            .starts_with(&format!("'{}'", ssh_path.display())));
        let remote = "'alphagsm' 'cs2' 'status'";
        assert!(result.stdout.lines().any(|line| line == remote));
        assert!(result
            .command_preview
            .contains(&format!("'--' {}", quote_arg(remote))));
        assert!(result.command_preview.contains("'-o' 'BatchMode=yes'"));
        for line in [
            "-F",
            "/dev/null",
            "-T",
            "BatchMode=yes",
            "--",
            remote,
            "online",
        ] {
            assert!(result.stdout.lines().any(|item| item == line), "{line}");
        }
        assert!(!result.stdout.lines().any(|line| {
            line == "alphagsm" || line == "cs2" || line == "status" || line == "-tt" || line == "-N"
        }));
        assert!(result
            .stdout
            .contains(&format!("UserKnownHostsFile=\"{}\"", known_hosts.display())));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_an_unlisted_remote_command_and_a_newline_in_send_input() {
        let target = sample_target();
        // A closure cannot name the single lifetime shared by the captured target and the
        // command argument. Pass the same fields the brief lists.
        for (command, input) in [("dump", None), ("send", Some("say hello\nid"))] {
            assert!(run_remote_command(SshExecRequest {
                program: Path::new("ssh"),
                target: &target,
                known_hosts: Path::new("/tmp/known_hosts"),
                server_id: "cs2",
                command,
                input,
                lines: None,
            })
            .is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_unlisted_commands_and_bad_send_input_without_spawning() {
        let dump = assert_rejected_without_spawn("cs2", "dump", None);
        assert_eq!(dump, "Unsupported mirrored AlphaGSM command: dump");
        let message = assert_rejected_without_spawn("cs2", "message", None);
        assert_eq!(message, "Unsupported mirrored AlphaGSM command: message");

        let newline = assert_rejected_without_spawn("cs2", "send", Some("say hello\nid"));
        assert_eq!(
            newline,
            "Send input must be 1 to 200 printable ASCII characters without a newline."
        );
        assert!(!newline.contains("say hello"));
        let leading_newline = assert_rejected_without_spawn("cs2", "send", Some("\nsay hello"));
        assert_eq!(leading_newline, newline);
        let carriage_return = assert_rejected_without_spawn("cs2", "send", Some("say hello\r"));
        assert_eq!(carriage_return, newline);

        assert_eq!(
            assert_rejected_without_spawn("cs2", "send", None),
            "Console input is required for the send command."
        );
        assert_eq!(
            assert_rejected_without_spawn("cs2", "send", Some("")),
            "Console input is required for the send command."
        );
        assert_eq!(
            assert_rejected_without_spawn("cs2", "send", Some("   ")),
            "Console input is required for the send command."
        );
        assert_eq!(
            assert_rejected_without_spawn("cs2", "send", Some("say\u{0009}hello")),
            newline
        );
        assert_eq!(
            assert_rejected_without_spawn("cs2", "send", Some(&"a".repeat(201))),
            newline
        );
        assert_eq!(
            assert_rejected_without_spawn("cs2", "send", Some("say café")),
            newline
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_dot_and_dotdot_server_ids_before_spawn() {
        let error = assert_rejected_without_spawn(".", "status", None);
        assert_eq!(
            error,
            "Server id may only contain letters, digits, dots, underscores, and hyphens, and must not be '.' or '..'."
        );
        assert_eq!(assert_rejected_without_spawn("..", "status", None), error);
        for server_id in ["", "cs2 id", "cs2;id", "cs2/../x", "cs2\nid", "../escape"] {
            assert_eq!(
                assert_rejected_without_spawn(server_id, "status", None),
                error,
                "{server_id}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn appends_logs_and_send_suffixes_like_the_local_command() {
        let root = temp_dir("ssh-suffix");
        let ssh_path = write_fake_ssh(&root, "#!/bin/sh\nprintf '%s\n' \"$@\"\n");
        let known_hosts = root.join("known_hosts");
        let mut target = sample_target();
        target.remote_bin = "/usr/local/bin/alphagsm".to_string();

        let logs = run_remote_command(SshExecRequest {
            program: &ssh_path,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2..live",
            command: "logs",
            input: Some("secret"),
            lines: None,
        })
        .unwrap();
        assert!(logs.success);
        assert_eq!(logs.command, "logs");
        let logs_remote = "'/usr/local/bin/alphagsm' 'cs2..live' 'logs' '-n' '50'";
        assert!(logs.stdout.lines().any(|line| line == logs_remote));
        assert!(!logs.stdout.lines().any(|line| {
            line == "/usr/local/bin/alphagsm" || line == "cs2..live" || line == "-n" || line == "50"
        }));
        assert!(!logs.stdout.contains("secret"));
        assert!(!logs.command_preview.contains("secret"));

        let limited = run_remote_command(SshExecRequest {
            program: &ssh_path,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "CS2_server-1.live",
            command: "logs",
            input: None,
            lines: Some(12),
        })
        .unwrap();
        assert!(limited.stdout.lines().any(|line| {
            line == "'/usr/local/bin/alphagsm' 'CS2_server-1.live' 'logs' '-n' '12'"
        }));

        let sent = run_remote_command(SshExecRequest {
            program: &ssh_path,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "send",
            input: Some("  say hello  "),
            lines: Some(3),
        })
        .unwrap();
        assert_eq!(sent.command, "send");
        let sent_remote = "'/usr/local/bin/alphagsm' 'cs2' 'send' 'say hello'";
        assert!(sent.stdout.lines().any(|line| line == sent_remote));
        assert!(!sent.stdout.lines().any(|line| {
            line == "say hello"
                || line == "  say hello  "
                || line == "send"
                || line == "-n"
                || line == "3"
        }));
        assert!(sent
            .command_preview
            .contains(&format!("'--' {}", quote_arg(sent_remote))));

        let wide = "a".repeat(200);
        let maxed = run_remote_command(SshExecRequest {
            program: &ssh_path,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "send",
            input: Some(&wide),
            lines: None,
        })
        .unwrap();
        assert!(maxed
            .stdout
            .lines()
            .any(|line| line == format!("'/usr/local/bin/alphagsm' 'cs2' 'send' '{wide}'")));

        let ignored = run_remote_command(SshExecRequest {
            program: &ssh_path,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "status",
            input: Some("secret"),
            lines: Some(3),
        })
        .unwrap();
        assert!(!ignored.stdout.contains("secret"));
        assert!(!ignored.command_preview.contains("secret"));
        assert!(!ignored
            .stdout
            .lines()
            .any(|line| line == "-n" || line == "3"));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn quotes_send_metacharacters_inside_one_remote_command() {
        let root = temp_dir("ssh-send-quote");
        // Records argv only. This does not contact a host or eval the remote command.
        let ssh_path = write_fake_ssh(&root, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n");
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let injected = run_remote_command(SshExecRequest {
            program: &ssh_path,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "send",
            input: Some("say hello;id"),
            lines: None,
        })
        .unwrap();
        let remote = "'alphagsm' 'cs2' 'send' 'say hello;id'";
        let recorded: Vec<_> = injected.stdout.lines().map(str::to_string).collect();
        let dash = recorded
            .iter()
            .position(|line| line == "--")
            .expect("double dash");
        assert_eq!(recorded.get(dash + 1).map(String::as_str), Some(remote));
        assert_eq!(dash + 2, recorded.len());
        assert!(remote.contains("'say hello;id'"));
        assert!(!recorded.iter().any(|line| {
            line == "id"
                || line == ";"
                || line == "say"
                || line == "hello;id"
                || line == "say hello;id"
        }));

        let quoted = run_remote_command(SshExecRequest {
            program: &ssh_path,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "send",
            input: Some("say 'hi';id"),
            lines: None,
        })
        .unwrap();
        let quoted_remote = "'alphagsm' 'cs2' 'send' 'say '\\''hi'\\'';id'";
        assert!(quoted.stdout.lines().any(|line| line == quoted_remote));
        assert!(!quoted
            .stdout
            .lines()
            .any(|line| line == "id" || line == "hi" || line == "say 'hi';id"));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn quotes_every_spawned_argument_without_using_a_shell() {
        let root = temp_dir("ssh-quote");
        let (program, marker) = write_marker_ssh(&root);
        let known_hosts = root.join("known_hosts");
        let mut target = sample_target();
        target.jump = Some("op'erator@jump.example".to_string());
        let error = run_remote_command(SshExecRequest {
            program: &program,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "doctor",
            input: None,
            lines: None,
        })
        .unwrap_err().to_string();
        assert_eq!(error, "SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'.");
        assert!(!error.contains('\n'));
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn maps_a_missing_ssh_program_and_an_untrusted_host_key() {
        let root = temp_dir("ssh-missing");
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let missing = run_remote_command(SshExecRequest {
            program: &root.join("missing-ssh"),
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "status",
            input: None,
            lines: None,
        })
        .unwrap_err().to_string();
        assert_eq!(
            missing,
            "OpenSSH client was not found. Install the ssh client and try the node again."
        );
        assert!(!missing.contains('\n'));

        let untrusted = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' 'Host key verification failed.' >&2\nexit 255\n",
        );
        let mut named = sample_target();
        named.host = "node.example".to_string();
        let host_error = run_remote_command(SshExecRequest {
            program: &untrusted,
            target: &named,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "status",
            input: None,
            lines: None,
        })
        .unwrap_err().to_string();
        assert_eq!(
            host_error,
            "node.example's host key isn't trusted yet. Review its fingerprint to trust it."
        );
        assert!(!host_error.contains("Host key verification failed"));
        assert!(!host_error.contains('\n'));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn leaves_other_stderr_on_the_result() {
        let root = temp_dir("ssh-stderr");
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let refused = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf 'partial\\n'\nprintf 'Connection refused\\n' >&2\nexit 255\n",
        );
        let result = run_remote_command(SshExecRequest {
            program: &refused,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "info",
            input: None,
            lines: None,
        })
        .unwrap();
        assert!(!result.success);
        assert_eq!(result.exit_code, Some(255));
        assert_eq!(result.command, "info");
        assert_eq!(result.stdout, "partial\n");
        assert_eq!(result.stderr, "Connection refused\n");
        assert!(!result.stderr.contains("isn't trusted yet"));

        let phrase_on_stdout = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf 'Host key verification failed.\\n'\nprintf 'still here\\n' >&2\nexit 255\n",
        );
        let stdout_phrase = run_remote_command(SshExecRequest {
            program: &phrase_on_stdout,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "backup",
            input: None,
            lines: None,
        })
        .unwrap();
        assert_eq!(stdout_phrase.stderr, "still here\n");
        assert!(stdout_phrase
            .stdout
            .contains("Host key verification failed."));

        let other_status = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf 'Host key verification failed.\\n' >&2\nexit 1\n",
        );
        let kept = run_remote_command(SshExecRequest {
            program: &other_status,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "restore",
            input: None,
            lines: None,
        })
        .unwrap();
        assert_eq!(kept.exit_code, Some(1));
        assert_eq!(kept.stderr, "Host key verification failed.\n");

        let lowercase = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf 'host key verification failed\\n' >&2\nexit 255\n",
        );
        let case_kept = run_remote_command(SshExecRequest {
            program: &lowercase,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "restart",
            input: None,
            lines: None,
        })
        .unwrap();
        assert_eq!(case_kept.stderr, "host key verification failed\n");
        assert_eq!(case_kept.exit_code, Some(255));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn returns_ssh_exec_args_errors_without_spawning() {
        let root = temp_dir("ssh-argv");
        let (program, marker) = write_marker_ssh(&root);
        let known_hosts = root.join("known_hosts");
        let mut target = sample_target();
        target.user = "-Fevil".to_string();
        let error = run_remote_command(SshExecRequest {
            program: &program,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "start",
            input: None,
            lines: None,
        })
        .unwrap_err().to_string();
        assert_eq!(error, "SSH destination must not start with a hyphen.");
        assert!(!marker.exists());

        target.user = "operator".to_string();
        target.jump = Some("-evil@example".to_string());
        let jump_error = run_remote_command(SshExecRequest {
            program: &program,
            target: &target,
            known_hosts: &known_hosts,
            server_id: "cs2",
            command: "stop",
            input: None,
            lines: None,
        })
        .unwrap_err().to_string();
        assert_eq!(jump_error, "SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'.");
        assert!(!jump_error.contains('\n'));
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    fn assert_timed_out(error: SshError) {
        let value = serde_json::to_value(&error).unwrap();
        assert_eq!(value["kind"], "timed-out", "{value}");
        assert_eq!(value["host"], "games.example");
    }

    #[cfg(unix)]
    #[test]
    fn blackholed_list_times_out_with_timed_out_kind() {
        // The one test that waits out the real deadline.
        let root = temp_dir("ssh-blackhole");
        let ssh = write_fake_ssh(&root, "#!/bin/sh\nsleep 60\n");
        let began = Instant::now();
        let error = list_remote_server_ids(&ssh, &sample_target(), &root.join("known_hosts"))
            .unwrap_err();
        assert!(began.elapsed() >= Duration::from_secs(15));
        assert!(began.elapsed() < Duration::from_secs(17));
        assert_timed_out(error);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn silent_server_times_out() {
        // Output that arrived before the server went quiet is not a result.
        let root = temp_dir("ssh-silent");
        let ssh = write_fake_ssh(&root, "#!/bin/sh\nprintf 'cs2.json\\n'\nsleep 60\n");
        let began = Instant::now();
        let error = list_remote_server_ids_within(
            &ssh,
            &sample_target(),
            &root.join("known_hosts"),
            Duration::from_millis(300),
        )
        .unwrap_err();
        assert!(began.elapsed() < Duration::from_secs(3));
        assert_timed_out(error);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn run_remote_command_has_deadline() {
        let root = temp_dir("ssh-run-deadline");
        let ssh = write_fake_ssh(&root, "#!/bin/sh\nsleep 60\n");
        let began = Instant::now();
        let error = run_remote_command_within(
            SshExecRequest {
                program: &ssh,
                target: &sample_target(),
                known_hosts: &root.join("known_hosts"),
                server_id: "cs2",
                command: "status",
                input: None,
                lines: None,
            },
            Some(Duration::from_millis(300)),
            CONNECT_WINDOW,
        )
        .unwrap_err();
        assert!(began.elapsed() < Duration::from_secs(3));
        assert_timed_out(error);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn run_remote_command_keeps_long_output() {
        let root = temp_dir("ssh-run-long");
        let ssh = write_fake_ssh(&root, "#!/bin/sh\nhead -c 1000000 /dev/zero\n");
        let result = run_remote_command(SshExecRequest {
            program: &ssh,
            target: &sample_target(),
            known_hosts: &root.join("known_hosts"),
            server_id: "cs2",
            command: "logs",
            input: None,
            lines: Some(10_000),
        })
        .unwrap();
        assert_eq!(result.stdout.len(), 1_000_000);
        let _ = fs::remove_dir_all(&root);
    }

    /// Runs `start` against an ssh that connects, says nothing and never ends.
    #[cfg(unix)]
    fn start_that_overruns(deadline: Duration, connect_window: Duration) -> SshError {
        let root = temp_dir("ssh-overrun");
        let ssh = write_fake_ssh(&root, "#!/bin/sh\nsleep 60\n");
        let began = Instant::now();
        let error = run_remote_command_within(
            SshExecRequest {
                program: &ssh,
                target: &sample_target(),
                known_hosts: &root.join("known_hosts"),
                server_id: "cs2",
                command: "start",
                input: None,
                lines: None,
            },
            Some(deadline),
            connect_window,
        )
        .unwrap_err();
        assert!(began.elapsed() < Duration::from_secs(5));
        let _ = fs::remove_dir_all(&root);
        error
    }

    #[cfg(unix)]
    #[test]
    fn a_deadline_past_the_connect_window_means_the_command_is_still_running() {
        let error = start_that_overruns(Duration::from_secs(1), Duration::from_millis(200));
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({
                "kind": "still-running",
                "message": "start on games.example didn't finish within 1 s. It may still be running there — check its status before trying again.",
                "host": "games.example",
                "command": "start",
                "seconds": 1
            })
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_deadline_within_the_connect_window_means_the_machine_did_not_respond() {
        for window in [Duration::from_millis(300), Duration::from_secs(2)] {
            assert_timed_out(start_that_overruns(Duration::from_millis(300), window));
        }
    }

    #[test]
    fn the_connect_window_covers_discovery_but_not_commands() {
        assert!(CONNECT_WINDOW > Duration::from_secs(10));
        assert!(DISCOVERY_DEADLINE <= CONNECT_WINDOW);
        let shortest = command_deadline(MirroredServerCommand::Status);
        assert!(shortest > CONNECT_WINDOW);
    }

    #[test]
    fn lifecycle_commands_get_fifteen_minutes() {
        for command in ["start", "stop", "restart", "backup", "restore", "doctor"] {
            let command = MirroredServerCommand::parse(command).unwrap();
            assert_eq!(command_deadline(command), Duration::from_secs(900));
        }
    }

    #[test]
    fn read_only_commands_have_the_shorter_deadline() {
        for command in ["logs", "status", "info"] {
            let command = MirroredServerCommand::parse(command).unwrap();
            assert_eq!(command_deadline(command), Duration::from_secs(30));
        }
        let send = command_deadline(MirroredServerCommand::Send);
        assert_eq!(send, Duration::from_secs(120));
    }

    #[test]
    fn lists_json_server_ids_from_ls_output() {
        let ids =
            parse_server_list("cs2.json\nnotes.txt\nbad id.json\n../escape.json\nvalheim.json\n");
        assert_eq!(ids, vec!["cs2".to_string(), "valheim".to_string()]);
    }

    #[test]
    fn excludes_secrets_sidecars_from_server_list() {
        assert_eq!(
            parse_server_list("l4d2.json\nl4d2.secrets.json\nfoo.bar.json\n"),
            vec!["l4d2".to_string(), "foo.bar".to_string()]
        );
    }

    #[test]
    fn skips_dot_and_dotdot_json_stems() {
        let ids = parse_server_list(
            ".json\n..json\n...json\ncs2.JSON\n./cs2.json\nfoo.bar.json\ncs2.json\r\n",
        );
        assert_eq!(ids, vec!["foo.bar".to_string(), "cs2".to_string()]);
        assert_eq!(parse_server_list("cs2.json\r"), vec!["cs2".to_string()]);
    }

    #[test]
    fn stream_events_use_the_local_job_event_names() {
        assert_eq!(JOB_LINE_EVENT, crate::commands::jobs::JOB_LINE_EVENT);
        assert_eq!(JOB_FINISH_EVENT, crate::commands::jobs::JOB_FINISH_EVENT);
    }

    #[cfg(unix)]
    fn recorded_args(root: &Path) -> Vec<String> {
        fs::read_to_string(root.join("args"))
            .expect("fake ssh did not record argv")
            .lines()
            .map(str::to_string)
            .collect()
    }

    #[cfg(unix)]
    #[test]
    fn lists_server_ids_through_the_injected_ssh_program() {
        let root = temp_dir("ssh-ls");
        let ssh_path = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/../args\"\nprintf '%s\\n' 'cs2.json' 'notes.txt' 'bad id.json' '../escape.json' 'valheim.json' '.json' '..json' '...json' 'foo.bar.json'\n",
        );
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let ids = list_remote_server_ids(&ssh_path, &target, &known_hosts).unwrap();
        assert_eq!(
            ids,
            vec![
                "cs2".to_string(),
                "valheim".to_string(),
                "foo.bar".to_string()
            ]
        );
        let expected = ssh_exec_args(
            &target,
            &known_hosts,
            &[
                "ls".into(),
                "-1".into(),
                "--".into(),
                target.remote_data_path.clone(),
            ],
        )
        .unwrap();
        let recorded = recorded_args(&root);
        assert_eq!(recorded, expected);
        let dash = recorded
            .iter()
            .position(|arg| arg == "--")
            .expect("double dash");
        assert_eq!(
            recorded.get(dash + 1).map(String::as_str),
            Some("'ls' '-1' '--' '.alphagsm/conf'")
        );
        assert_eq!(dash + 1, recorded.len() - 1);
        assert!(!recorded.iter().any(|arg| {
            arg == "ls"
                || arg == "-1"
                || arg == ".alphagsm/conf"
                || arg == "sh"
                || arg == "-c"
                || arg == "-tt"
        }));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_classified_list_failure_stays_structured() {
        let root = temp_dir("ssh-ls-structured");
        let known_hosts = root.join("known_hosts");
        let refused = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' 'ssh: connect to host games.example port 22: Connection refused' >&2\nexit 255\n",
        );
        let error = list_remote_server_ids(&refused, &sample_target(), &known_hosts).unwrap_err();
        assert_eq!(
            error,
            SshError::Failure(SshFailure::Refused {
                host: "games.example".into(),
                port: 22
            })
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_parse_server_ids_when_ls_fails() {
        let root = temp_dir("ssh-ls-fail");
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let failed = write_fake_ssh(&root, "#!/bin/sh\nprintf '%s\\n' 'secret.json'\nexit 1\n");
        let error = list_remote_server_ids(&failed, &target, &known_hosts).unwrap_err().to_string();
        assert_eq!(error, "Remote server list failed with status 1.");
        assert!(!error.contains("secret"));
        assert!(!error.contains('\n'));

        let untrusted = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' 'cs2.json'\nprintf '%s\\n' 'Host key verification failed.' >&2\nexit 255\n",
        );
        let host_error = list_remote_server_ids(&untrusted, &target, &known_hosts).unwrap_err().to_string();
        assert_eq!(
            host_error,
            "games.example's host key isn't trusted yet. Review its fingerprint to trust it."
        );
        assert!(!host_error.contains("cs2"));
        assert!(!host_error.contains('\n'));

        let other = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' 'cs2.json'\nprintf '%s\\n' 'nope\\n' >&2\nexit 255\n",
        );
        let other_error = list_remote_server_ids(&other, &target, &known_hosts).unwrap_err().to_string();
        assert_eq!(other_error, "Remote server list failed with status 255.");
        assert!(!other_error.contains("cs2"));

        let kept = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' 'cs2.json'\nprintf '%s\\n' 'Host key verification failed.\\n' >&2\nexit 0\n",
        );
        assert_eq!(
            list_remote_server_ids(&kept, &target, &known_hosts).unwrap(),
            vec!["cs2".to_string()]
        );

        let empty = write_fake_ssh(&root, "#!/bin/sh\nexit 0\n");
        assert_eq!(
            list_remote_server_ids(&empty, &target, &known_hosts).unwrap(),
            Vec::<String>::new()
        );

        let missing =
            list_remote_server_ids(&root.join("missing-ssh"), &target, &known_hosts).unwrap_err().to_string();
        assert_eq!(
            missing,
            "OpenSSH client was not found. Install the ssh client and try the node again."
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn list_returns_ssh_exec_args_errors_without_spawning() {
        let root = temp_dir("ssh-ls-argv");
        let (program, marker) = write_marker_ssh(&root);
        let known_hosts = root.join("known_hosts");
        let mut target = sample_target();
        target.user = "-Fevil".to_string();
        let error = list_remote_server_ids(&program, &target, &known_hosts).unwrap_err().to_string();
        assert_eq!(error, "SSH destination must not start with a hyphen.");
        assert!(!error.contains('\n'));
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    fn collect_stream_events(
        root: &Path,
        program: &Path,
        server_id: &str,
        command: &str,
    ) -> Result<(Vec<(String, Value)>, (String, Value)), String> {
        let (tx, rx) = std::sync::mpsc::channel();
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        stream_remote_command_emitting(
            move |event, payload| {
                tx.send((event.to_string(), payload))
                    .expect("stream event channel closed");
            },
            "job-7".to_string(),
            &program,
            &target,
            &known_hosts,
            server_id,
            command,
        )?;
        let mut lines = Vec::new();
        let finish = loop {
            let event = rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("timed out waiting for a job event");
            if event.0 == JOB_FINISH_EVENT {
                break event;
            }
            lines.push(event);
        };
        assert!(rx.try_recv().is_err());
        Ok((lines, finish))
    }

    #[cfg(unix)]
    #[test]
    fn streams_an_allowlisted_command_as_job_events() {
        let root = temp_dir("ssh-stream");
        let ssh_path = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/../args\"\nprintf 'hello-out\\n'\nprintf 'hello-err\\n' >&2\nexit 3\n",
        );
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let (lines, finish) = collect_stream_events(&root, &ssh_path, "cs2", "status").unwrap();
        assert!(lines.iter().any(|(event, payload)| {
            event == JOB_LINE_EVENT
                && payload["jobId"] == "job-7"
                && payload["line"] == "hello-out"
                && payload["stream"] == "stdout"
        }));
        assert!(lines.iter().any(|(event, payload)| {
            event == JOB_LINE_EVENT
                && payload["jobId"] == "job-7"
                && payload["line"] == "hello-err"
                && payload["stream"] == "stderr"
        }));
        assert_eq!(finish.0, JOB_FINISH_EVENT);
        assert_eq!(finish.1["jobId"], "job-7");
        assert_eq!(finish.1["exitCode"], 3);
        let expected = ssh_exec_args(
            &target,
            &known_hosts,
            &["alphagsm".into(), "cs2".into(), "status".into()],
        )
        .unwrap();
        let recorded = recorded_args(&root);
        assert_eq!(recorded, expected);
        assert!(!recorded
            .iter()
            .any(|arg| arg == "ls" || arg == "sh" || arg == "-c" || arg == "-tt"));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn stream_logs_use_the_default_line_count_and_bad_commands_do_not_spawn() {
        let root = temp_dir("ssh-stream-guard");
        let ssh_path = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/../args\"\nexit 0\n",
        );
        let (lines, finish) = collect_stream_events(&root, &ssh_path, "cs2..live", "logs").unwrap();
        assert!(lines.is_empty());
        assert_eq!(finish.1["exitCode"], 0);
        let recorded = recorded_args(&root);
        let dash = recorded
            .iter()
            .position(|arg| arg == "--")
            .expect("double dash");
        assert_eq!(
            recorded.get(dash + 1).map(String::as_str),
            Some("'alphagsm' 'cs2..live' 'logs' '-n' '50'")
        );
        assert_eq!(dash + 1, recorded.len() - 1);
        assert!(!recorded
            .iter()
            .any(|arg| arg == "alphagsm" || arg == "cs2..live" || arg == "-n" || arg == "50"));

        let (program, marker) = write_marker_ssh(&root);
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let (tx, rx) = std::sync::mpsc::channel();
        let error = stream_remote_command_emitting(
            move |event, payload| {
                let _ = tx.send((event.to_string(), payload));
            },
            "job-9".into(),
            &program,
            &target,
            &known_hosts,
            "cs2",
            "dump",
        )
        .unwrap_err();
        assert_eq!(error, "Unsupported mirrored AlphaGSM command: dump");
        assert!(!marker.exists());
        assert!(rx.try_recv().is_err());

        let (tx, rx) = std::sync::mpsc::channel();
        let send_error = stream_remote_command_emitting(
            move |event, payload| {
                let _ = tx.send((event.to_string(), payload));
            },
            "job-9".into(),
            &program,
            &target,
            &known_hosts,
            "cs2",
            "send",
        )
        .unwrap_err();
        assert_eq!(
            send_error,
            "Console input is required for the send command."
        );
        assert!(!marker.exists());
        assert!(rx.try_recv().is_err());

        let (tx, rx) = std::sync::mpsc::channel();
        let id_error = stream_remote_command_emitting(
            move |event, payload| {
                let _ = tx.send((event.to_string(), payload));
            },
            "job-9".into(),
            &program,
            &target,
            &known_hosts,
            "..",
            "status",
        )
        .unwrap_err();
        assert!(id_error.contains("must not be '.' or '..'"));
        assert!(!marker.exists());
        assert!(rx.try_recv().is_err());

        let mut bad = sample_target();
        bad.jump = Some("-evil@example".into());
        let (tx, rx) = std::sync::mpsc::channel();
        let jump_error = stream_remote_command_emitting(
            move |event, payload| {
                let _ = tx.send((event.to_string(), payload));
            },
            "job-9".into(),
            &program,
            &bad,
            &known_hosts,
            "cs2",
            "stop",
        )
        .unwrap_err();
        assert_eq!(jump_error, "SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'.");
        assert!(!marker.exists());
        assert!(rx.try_recv().is_err());

        let missing = stream_remote_command_emitting(
            |_, _| {},
            "job-9".into(),
            &root.join("missing-ssh"),
            &target,
            &known_hosts,
            "cs2",
            "restart",
        )
        .unwrap_err();
        assert_eq!(
            missing,
            "OpenSSH client was not found. Install the ssh client and try the node again."
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// Runs a stream of `script` as ssh, calls `during` once it has printed a
    /// line or finished, and returns its line events and finish payload.
    #[cfg(unix)]
    fn stream_script(
        name: &str,
        job_id: &str,
        command: &str,
        script: &str,
        during: impl FnOnce(&Path),
    ) -> (Vec<Value>, Value) {
        let root = temp_dir(name);
        let program = write_fake_ssh(&root, script);
        let (tx, rx) = std::sync::mpsc::channel();
        stream_remote_command_emitting(
            move |event, payload| {
                let _ = tx.send((event.to_string(), payload));
            },
            job_id.into(),
            &program,
            &sample_target(),
            &root.join("known_hosts"),
            "cs2",
            command,
        )
        .unwrap();
        let mut during = Some(during);
        let mut lines = Vec::new();
        let finish = loop {
            let (event, payload) = rx
                .recv_timeout(Duration::from_secs(10))
                .expect("timed out waiting for a job event");
            if let Some(during) = during.take() {
                during(&root);
            }
            if event == JOB_FINISH_EVENT {
                break payload;
            }
            lines.push(payload);
        };
        let _ = fs::remove_dir_all(&root);
        (lines, finish)
    }

    #[cfg(unix)]
    #[test]
    fn dropped_connection_reports_connection_lost() {
        let (lines, finish) = stream_script(
            "ssh-drop",
            "job-drop",
            "backup",
            "#!/bin/sh\nprintf 'Backing up\\n'\nprintf 'client_loop: send disconnect: Broken pipe\\r\\n' >&2\nexit 255\n",
            |_| {},
        );
        assert!(lines.iter().any(|line| line["line"] == "Backing up"));
        assert_eq!(finish["exitCode"], 255);
        assert_eq!(finish["failure"]["kind"], "connection-lost");
        assert_eq!(finish["failure"]["host"], sample_target().host);
        assert!(finish.get("cancelled").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_job_reports_a_dropped_key_type_as_a_changed_key() {
        let root = temp_dir("ssh-type-gone-job");
        let program = write_fake_ssh(&root, "#!/bin/sh\nprintf 'Host key verification failed.\\n' >&2\nexit 255\n");
        let known_hosts = root.join("known_hosts");
        fs::write(&known_hosts, format!("{} ssh-rsa aGVsbG8=\n", sample_target().host)).unwrap();
        assert_eq!(sample_target().port, 22);
        let (tx, rx) = std::sync::mpsc::channel();
        stream_remote_command_emitting(
            move |event, payload| {
                let _ = tx.send((event.to_string(), payload));
            },
            "job-type-gone".into(),
            &program,
            &sample_target(),
            &known_hosts,
            "cs2",
            "backup",
        )
        .unwrap();
        let finish = loop {
            let (event, payload) = rx
                .recv_timeout(Duration::from_secs(10))
                .expect("timed out waiting for a job event");
            if event == JOB_FINISH_EVENT {
                break payload;
            }
        };
        assert_eq!(finish["failure"]["kind"], "host-key-changed");
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_signalled_ssh_is_a_failed_job() {
        let (_, finish) = stream_script(
            "ssh-signal-lost",
            "job-signal-lost",
            "stop",
            "#!/bin/sh\nprintf 'Timeout, server games not responding.\\n' >&2\nkill -9 $$\n",
            |_| {},
        );
        assert_eq!(finish["exitCode"], 1);
        assert_eq!(finish["failure"]["kind"], "connection-lost");

        let (_, finish) = stream_script(
            "ssh-signal-quiet",
            "job-signal-quiet",
            "stop",
            "#!/bin/sh\nkill -9 $$\n",
            |_| {},
        );
        assert_eq!(finish["exitCode"], 1);
        assert!(finish.get("failure").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn invalid_utf8_does_not_stop_stream() {
        let (lines, finish) = stream_script(
            "ssh-utf8",
            "job-utf8",
            "status",
            "#!/bin/sh\nprintf 'bad \\377 byte\\nafter\\n'\nprintf '\\377\\nerr after\\n' >&2\nexit 0\n",
            |_| {},
        );
        let seen: Vec<&str> = lines.iter().filter_map(|line| line["line"].as_str()).collect();
        for expected in ["bad \u{fffd} byte", "after", "\u{fffd}", "err after"] {
            assert!(seen.contains(&expected), "{expected:?} missing from {seen:?}");
        }
        assert_eq!(finish["exitCode"], 0);
        assert!(finish.get("failure").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn cancel_ssh_job_kills_ssh() {
        let mut child_pid = 0;
        let began = Instant::now();
        let (_, finish) = stream_script(
            "ssh-cancel",
            "job-cancel",
            "backup",
            // The background sleep stands in for a jump ssh holding the pipes.
            "#!/bin/sh\nsleep 60 &\nprintf '%s\\n' \"$!\" > \"$(dirname \"$0\")/../pid\"\nprintf 'started\\n'\nwait\n",
            |root| {
                child_pid = fs::read_to_string(root.join("pid"))
                    .unwrap()
                    .trim()
                    .parse::<i32>()
                    .unwrap();
                cancel_ssh_job("job-cancel").unwrap();
            },
        );
        assert!(began.elapsed() < Duration::from_secs(8));
        assert_eq!(finish["cancelled"], true);
        assert!(finish.get("failure").is_none());
        let stat = format!("/proc/{child_pid}/stat");
        let gone = (0..100).any(|_| {
            let dead = fs::read_to_string(&stat).map_or(true, |text| text.contains(") Z "));
            std::thread::sleep(Duration::from_millis(20));
            dead
        });
        assert!(gone, "a process ssh started is still running");
        assert!(cancel_ssh_job("job-cancel").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_restart_over_ssh_refuses_cancel() {
        let (_, finish) = stream_script(
            "ssh-no-cancel",
            "job-no-cancel",
            "restart",
            "#!/bin/sh\nprintf 'started\\n'\nsleep 1\nexit 0\n",
            |_| {
                assert_eq!(
                    cancel_ssh_job("job-no-cancel").unwrap_err(),
                    crate::commands::job_state::NOT_CANCELLABLE
                );
            },
        );
        assert_eq!(finish["exitCode"], 0);
    }

    #[cfg(unix)]
    struct SessionCleanup<'a> {
        sessions: &'a SshConsoleSession,
        session_id: String,
    }

    #[cfg(unix)]
    impl Drop for SessionCleanup<'_> {
        fn drop(&mut self) {
            let _ = self.sessions.close(|_, _| {}, &self.session_id);
        }
    }

    #[cfg(unix)]
    #[test]
    fn console_copies_both_pipes_and_writes_input_plus_a_newline() {
        let root = temp_dir("ssh-console-io");
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/../args\"\ndd if=/dev/stdin of=\"$(dirname \"$0\")/../stdin\" bs=1024 count=1 status=none\nprintf 'stdout-ready\\n'\nprintf 'stderr-ready\\n' >&2\nexit 7\n",
        );
        let known_hosts = root.join("known_hosts");
        let target = sample_target();
        let sessions = SshConsoleSession::default();
        let (tx, rx) = std::sync::mpsc::channel();
        let launch = sessions
            .start(
                move |event, payload| {
                    tx.send((event.to_string(), payload))
                        .expect("console event channel closed");
                },
                &program,
                &target,
                &known_hosts,
                "cs2",
            )
            .unwrap();
        let _cleanup = SessionCleanup {
            sessions: &sessions,
            session_id: launch.session_id.clone(),
        };
        assert!(launch.launched);
        assert_eq!(launch.terminal, "desktop-client-console");
        assert!(launch.session_id.starts_with("ssh-console-session-"));
        assert!(launch.command_preview.contains("'-tt'"));
        assert!(launch.command_preview.contains("'connect'"));
        assert!(!launch.command_preview.contains("'-T'"));
        assert!(!launch.command_preview.contains("secret-line"));
        sessions
            .send_input(&launch.session_id, "secret-line")
            .unwrap();

        let mut output = Vec::new();
        let exit = loop {
            let event = rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("timed out waiting for console output");
            if event.0 == CONSOLE_EXIT_EVENT {
                break event;
            }
            output.push(event);
        };
        assert!(output.iter().any(|(event, payload)| {
            event == CONSOLE_OUTPUT_EVENT
                && payload["sessionId"] == launch.session_id
                && payload["chunk"]
                    .as_str()
                    .is_some_and(|chunk| chunk.contains("stdout-ready"))
        }));
        assert!(output.iter().any(|(event, payload)| {
            event == CONSOLE_OUTPUT_EVENT
                && payload["sessionId"] == launch.session_id
                && payload["chunk"]
                    .as_str()
                    .is_some_and(|chunk| chunk.contains("stderr-ready"))
        }));
        assert!(output
            .iter()
            .all(|(event, _)| event == CONSOLE_OUTPUT_EVENT));
        assert_eq!(exit.0, CONSOLE_EXIT_EVENT);
        assert_eq!(exit.1["sessionId"], launch.session_id);
        assert_eq!(exit.1["exitCode"], 7);
        assert_eq!(fs::read(root.join("stdin")).unwrap(), b"secret-line\n");
        let expected = ssh_console_args(&target, &known_hosts, "cs2").unwrap();
        assert_eq!(recorded_args(&root), expected);
        assert!(!recorded_args(&root)
            .iter()
            .any(|arg| arg == "-T" || arg == "sh" || arg == "-c"));
        let missing = sessions
            .send_input("ssh-console-session-missing", "again")
            .unwrap_err();
        assert_eq!(
            missing,
            "Console session not found: ssh-console-session-missing"
        );
        assert!(!missing.contains('\n'));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn console_refuses_bad_server_ids_and_option_like_targets_without_spawning() {
        let root = temp_dir("ssh-console-guard");
        let (program, marker) = write_marker_ssh(&root);
        let known_hosts = root.join("known_hosts");
        let sessions = SshConsoleSession::default();
        let target = sample_target();
        for server_id in [".", ".."] {
            let error = sessions
                .start(|_, _| {}, &program, &target, &known_hosts, server_id)
                .unwrap_err();
            assert_eq!(
                error,
                "Server id may only contain letters, digits, dots, underscores, and hyphens, and must not be '.' or '..'."
            );
            assert!(!error.contains('\n'));
            assert!(!marker.exists(), "{server_id}");
        }

        let mut hyphen_user = sample_target();
        hyphen_user.user = "-Fevil".into();
        let user_error = sessions
            .start(|_, _| {}, &program, &hyphen_user, &known_hosts, "cs2")
            .unwrap_err();
        assert_eq!(user_error, "SSH destination must not start with a hyphen.");
        assert!(!user_error.contains("-Fevil"));
        assert!(!marker.exists());

        let mut hyphen_jump = sample_target();
        hyphen_jump.jump = Some("-evil@example".into());
        let jump_error = sessions
            .start(|_, _| {}, &program, &hyphen_jump, &known_hosts, "cs2")
            .unwrap_err();
        assert_eq!(jump_error, "SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'.");
        assert!(!marker.exists());

        let missing = sessions
            .start(
                |_, _| {},
                &root.join("missing-ssh"),
                &target,
                &known_hosts,
                "cs2",
            )
            .unwrap_err();
        assert_eq!(
            missing,
            "OpenSSH client was not found. Install the ssh client and try the node again."
        );
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn should_signal_process_rejects_pid_one_and_a_reaped_pid() {
        assert!(!should_signal_process(0, false));
        assert!(!should_signal_process(1, false));
        assert!(!should_signal_process(2, true));
        assert!(should_signal_process(2, false));
    }

    #[cfg(unix)]
    #[test]
    fn console_input_times_out_when_ssh_stops_reading_stdin() {
        let root = temp_dir("ssh-console-blocked-input");
        let program = write_fake_ssh(&root, "#!/bin/sh\nprintf 'not reading\\n'\nsleep 30\n");
        let sessions = SshConsoleSession::default();
        let (tx, rx) = std::sync::mpsc::channel();
        let launch = sessions.start(move |event, _| {
            if event == CONSOLE_OUTPUT_EVENT { let _ = tx.send(()); }
        }, &program, &sample_target(), &root.join("known_hosts"), "cs2").unwrap();
        let _cleanup = SessionCleanup { sessions: &sessions, session_id: launch.session_id.clone() };
        rx.recv_timeout(Duration::from_secs(2)).expect("fake ssh did not start");
        let started = Instant::now();
        let mut failure = None;
        for _ in 0..16_384 {
            if let Err(error) = sessions.send_input(&launch.session_id, &"x".repeat(200)) {
                failure = Some(error);
                break;
            }
        }
        assert!(failure.is_some(), "console writes had no bounded delivery acknowledgment");
        assert!(failure.unwrap().contains("timed out"));
        assert!(started.elapsed() < Duration::from_secs(8));
        drop(_cleanup);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn console_input_reports_actual_broken_pipe_instead_of_queue_acceptance() {
        let root = temp_dir("ssh-console-broken-input");
        let program = write_fake_ssh(&root, "#!/bin/sh\nexec 0<&-\nprintf 'stdin closed\\n'\nsleep 30\n");
        let sessions = SshConsoleSession::default();
        let (tx, rx) = std::sync::mpsc::channel();
        let launch = sessions.start(move |event, _| {
            if event == CONSOLE_OUTPUT_EVENT { let _ = tx.send(()); }
        }, &program, &sample_target(), &root.join("known_hosts"), "cs2").unwrap();
        let _cleanup = SessionCleanup { sessions: &sessions, session_id: launch.session_id.clone() };
        rx.recv_timeout(Duration::from_secs(2)).expect("fake ssh did not close stdin");
        let result = sessions.send_input(&launch.session_id, "say secret");
        assert!(result.is_err(), "queue acceptance hid the failed stdin write");
        let error = result.unwrap_err();
        assert!(error.contains("write"), "{error}");
        assert!(!error.contains("say secret"));
        assert!(!error.contains('\n'));
        drop(_cleanup);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn console_input_rejects_a_newline_before_the_writer() {
        let root = temp_dir("ssh-console-input");
        let stdin_log = root.join("stdin");
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\ncat > \"$(dirname \"$0\")/../stdin\"\n",
        );
        let sessions = SshConsoleSession::default();
        let launch = sessions
            .start(|_, _| {}, &program, &sample_target(), &root.join("known_hosts"), "cs2")
            .unwrap();
        let rejected = sessions
            .send_input(&launch.session_id, "say hello\nid")
            .unwrap_err();
        assert_eq!(
            rejected,
            "Send input must be 1 to 200 printable ASCII characters without a newline."
        );
        sessions.send_input(&launch.session_id, "say hello").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        let mut body = String::new();
        while std::time::Instant::now() < deadline && !body.contains("say hello\n") {
            body = fs::read_to_string(&stdin_log).unwrap_or_default();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(body, "say hello\n");
        assert!(!body.contains("id"));
        sessions.close(|_, _| {}, &launch.session_id).unwrap();
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn close_emits_output_before_one_exit_event() {
        let root = temp_dir("ssh-console-close");
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf 'ready\\n'\nsleep 30\n",
        );
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let recorded = events.clone();
        let sessions = SshConsoleSession::default();
        let launch = sessions
            .start(
                move |event, _payload| {
                    recorded.lock().expect("events").push(event.to_string());
                },
                &program,
                &sample_target(),
                &root.join("known_hosts"),
                "cs2",
            )
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            let guard = events.lock().expect("events");
            if guard.iter().any(|event| event == CONSOLE_OUTPUT_EVENT) {
                break;
            }
            if std::time::Instant::now() >= deadline {
                panic!("console output was not emitted: {guard:?}");
            }
            drop(guard);
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        sessions.close(|_, _| {}, &launch.session_id).unwrap();
        let guard = events.lock().expect("events");
        let output_at = guard
            .iter()
            .position(|event| event == CONSOLE_OUTPUT_EVENT)
            .unwrap();
        let exit_positions: Vec<_> = guard
            .iter()
            .enumerate()
            .filter(|(_, event)| event.as_str() == CONSOLE_EXIT_EVENT)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(exit_positions.len(), 1);
        assert!(output_at < exit_positions[0]);
        let second = sessions.close(|_, _| {}, &launch.session_id).unwrap_err();
        assert_eq!(
            second,
            format!("Console session not found: {}", launch.session_id)
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "linux")]
    fn process_stat_field(pid: i32, field: usize) -> Option<String> {
        let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        let after = stat.rfind(')')?;
        stat[after + 1..]
            .split_whitespace()
            .nth(field)
            .map(str::to_string)
    }

    #[cfg(target_os = "linux")]
    fn process_group(pid: i32) -> Option<i32> {
        // After the comm field: state, ppid, pgrp.
        process_stat_field(pid, 2)?.parse().ok()
    }

    #[cfg(target_os = "linux")]
    fn process_alive(pid: i32) -> bool {
        std::path::Path::new(&format!("/proc/{pid}")).exists()
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn close_kills_the_ssh_process_group() {
        let root = temp_dir("ssh-console-kill");
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\nroot=$(dirname \"$0\")/..\nprintf '%s\\n' \"$$\" > \"$root/ssh.pid\"\nsleep 60 &\nprintf '%s\\n' \"$!\" > \"$root/child.pid\"\nprintf 'ready\\n'\nwhile true; do sleep 30; done\n",
        );
        let sessions = SshConsoleSession::default();
        let (tx, rx) = std::sync::mpsc::channel();
        let emit_tx = tx.clone();
        let target = sample_target();
        let launch = sessions
            .start(
                move |event, payload| {
                    let _ = emit_tx.send((event.to_string(), payload));
                },
                &program,
                &target,
                &root.join("known_hosts"),
                "cs2",
            )
            .unwrap();
        let _cleanup = SessionCleanup {
            sessions: &sessions,
            session_id: launch.session_id.clone(),
        };
        let ready = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("timed out waiting for the console to start");
        assert_eq!(ready.0, CONSOLE_OUTPUT_EVENT);
        assert!(ready.1["chunk"]
            .as_str()
            .is_some_and(|chunk| chunk.contains("ready")));
        let ssh_pid: i32 = fs::read_to_string(root.join("ssh.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let child_pid: i32 = fs::read_to_string(root.join("child.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert_eq!(process_group(ssh_pid), Some(ssh_pid));
        assert_eq!(process_group(child_pid), Some(ssh_pid));

        sessions
            .close(
                move |event, payload| {
                    let _ = tx.send((event.to_string(), payload));
                },
                &launch.session_id,
            )
            .unwrap();
        let exit = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("timed out waiting for console exit");
        assert_eq!(exit.0, CONSOLE_EXIT_EVENT);
        assert_eq!(exit.1["sessionId"], launch.session_id);
        assert!(exit.1["exitCode"].is_null());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while std::time::Instant::now() < deadline
            && (process_alive(child_pid) || process_alive(ssh_pid))
        {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(
            !process_alive(child_pid),
            "ssh child {child_pid} is still alive"
        );
        assert!(!process_alive(ssh_pid), "ssh {ssh_pid} is still alive");
        let second = sessions.close(|_, _| {}, &launch.session_id).unwrap_err();
        assert_eq!(
            second,
            format!("Console session not found: {}", launch.session_id)
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn forward_args_include_the_allocated_loopback_port() {
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let args = ssh_forward_args(&target, Path::new("/tmp/known_hosts"), 43111).unwrap();
        let forward = args.iter().find(|arg| arg.contains("43111")).unwrap();
        assert_eq!(forward, "127.0.0.1:43111:127.0.0.1:8787");
    }

    #[test]
    fn start_forward_errors_when_the_node_has_no_api_port() {
        let target = sample_target();
        let error =
            start_forward(Path::new("ssh"), &target, Path::new("/tmp/known_hosts")).unwrap_err().to_string();
        assert!(error.contains("remote API port"));
    }

    #[test]
    fn forward_info_line_is_only_the_loopback_port() {
        let message = forward_info_message(43111);
        assert_eq!(message, "INFO ssh forward listening on 127.0.0.1:43111");
        assert!(!message.contains("0.0.0.0"));
        assert!(!message.contains("BEGIN"));
        assert!(!message.contains("id_ed25519"));
    }

    #[cfg(unix)]
    #[test]
    fn start_forward_does_not_spawn_without_a_port_or_for_an_option_like_target() {
        let root = temp_dir("ssh-forward-nospawn");
        let (program, marker) = write_marker_ssh(&root);
        let known_hosts = root.join("known_hosts");
        let error = start_forward(&program, &sample_target(), &known_hosts).unwrap_err().to_string();
        assert!(error.contains("remote API port"), "{error}");
        assert!(!error.contains('\n'));
        assert!(!marker.exists());

        let mut jump = sample_target();
        jump.remote_api_port = Some(8787);
        jump.jump = Some("-evil@example".into());
        let jump_error = start_forward(&program, &jump, &known_hosts).unwrap_err().to_string();
        assert_eq!(jump_error, "SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'.");
        assert!(!marker.exists());

        let mut user = sample_target();
        user.remote_api_port = Some(8787);
        user.user = "-Fevil".into();
        let user_error = start_forward(&program, &user, &known_hosts).unwrap_err().to_string();
        assert_eq!(user_error, "SSH destination must not start with a hyphen.");
        assert!(!user_error.contains("-Fevil"));
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn start_forward_retries_three_immediate_exits_and_does_not_log_the_identity() {
        let root = temp_dir("ssh-forward-retry");
        let identity = root.join("id_ed25519");
        fs::write(&identity, "BEGIN OPENSSH PRIVATE KEY secret-marker\n").unwrap();
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\nroot=${0%/*}/..\ncount=0\nif [ -f \"$root/count\" ]; then IFS= read -r count < \"$root/count\"; fi\ncount=$((count + 1))\nprintf '%s\\n' \"$count\" > \"$root/count\"\nexit 1\n",
        );
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        target.identity_file = Some(identity);
        let mut elapsed_checks = 0;
        let error = start_forward_with_elapsed(&program, &target, &root.join("known_hosts"), |_| {
            elapsed_checks += 1;
            Duration::from_millis(200)
        })
        .unwrap_err().to_string();
        assert!(error.contains("exited immediately"), "{error}");
        assert!(error.contains("127.0.0.1"), "{error}");
        assert!(!error.contains("0.0.0.0"), "{error}");
        assert!(!error.contains("secret-marker"), "{error}");
        assert!(!error.contains("id_ed25519"), "{error}");
        assert!(!error.contains('\n'));
        assert_eq!(fs::read_to_string(root.join("count")).unwrap().trim(), "3");
        assert_eq!(elapsed_checks, 3);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn forward_stderr_maps_an_untrusted_host_key() {
        let root = temp_dir("ssh-forward-untrusted");
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf 'Host key verification failed\\n' >&2\nexit 255\n",
        );
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let error = start_forward(&program, &target, &root.join("known_hosts")).unwrap_err().to_string();
        assert_eq!(
            error,
            "games.example's host key isn't trusted yet. Review its fingerprint to trust it."
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn immediate_exit_signals_the_group_before_reading_stderr() {
        let root = temp_dir("ssh-forward-jump-stderr");
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\nprintf 'Host key verification failed\\n' >&2\nsleep 30 >&2 &\nprintf '%s\\n' \"$!\" > \"$(dirname \"$0\")/../jump.pid\"\nexit 255\n",
        );
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let started = std::time::Instant::now();
        let error = start_forward(&program, &target, &root.join("known_hosts")).unwrap_err().to_string();
        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "stderr read blocked the forward"
        );
        assert_eq!(
            error,
            "games.example's host key isn't trusted yet. Review its fingerprint to trust it."
        );
        let jump_pid: i32 = fs::read_to_string(root.join("jump.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while std::time::Instant::now() < deadline && process_alive(jump_pid) {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(
            !process_alive(jump_pid),
            "jump child {jump_pid} still holds stderr"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_failed_replacement_leaves_the_previous_forward_running() {
        let root = temp_dir("ssh-forward-replace");
        let program = write_fake_ssh(
            &root,
            r#"#!/bin/sh
port=
for arg in "$@"; do
  case "$arg" in
    127.0.0.1:*) port=$(printf '%s' "$arg" | cut -d: -f2) ;;
  esac
done
python3 -c 'import socket, time, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen(8)
time.sleep(120)' "$port" &
printf '%s\n' "$$" > "$(dirname "$0")/../ssh.pid"
while true; do sleep 30; done
"#,
        );
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let sessions = SshConsoleSession::default();
        let port = sessions
            .open_node_forward("games-1", &program, &target, &root.join("known_hosts"))
            .unwrap();
        assert!(port > 0);
        let first_pid: i32 = fs::read_to_string(root.join("ssh.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let error = sessions
            .open_node_forward(
                "games-1",
                Path::new("/no/such/ssh"),
                &target,
                &root.join("known_hosts"),
            )
            .unwrap_err().to_string();
        assert!(!error.is_empty());
        assert!(
            process_alive(first_pid),
            "previous ssh {first_pid} was killed"
        );
        sessions.stop_node_forward("games-1").unwrap();
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn node_forward_uses_the_allocated_loopback_port_and_stop_kills_the_child() {
        let root = temp_dir("ssh-forward-live");
        let identity = root.join("id_ed25519");
        let secret = "BEGIN OPENSSH PRIVATE KEY secret-marker";
        fs::write(&identity, secret).unwrap();
        let program = write_fake_ssh(
            &root,
            r#"#!/bin/sh
root=$(dirname "$0")/..
printf '%s\n' "$@" > "$root/args"
printf '%s\n' "$$" > "$root/ssh.pid"
sleep 60 &
printf '%s\n' "$!" > "$root/child.pid"
port=
for arg in "$@"; do
  case "$arg" in
    127.0.0.1:*) port=$(printf '%s' "$arg" | cut -d: -f2) ;;
  esac
done
python3 -c 'import socket, time, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen(8)
time.sleep(120)' "$port" &
while true; do sleep 30; done
"#,
        );
        let known_hosts = root.join("known_hosts");
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        target.identity_file = Some(identity);
        let sessions = SshConsoleSession::default();
        let port = sessions
            .open_node_forward("games-1", &program, &target, &known_hosts)
            .unwrap();
        let expected = ssh_forward_args(&target, &known_hosts, port).unwrap();
        assert_eq!(recorded_args(&root), expected);
        assert!(expected
            .iter()
            .any(|arg| arg == &format!("127.0.0.1:{port}:127.0.0.1:8787")));
        assert!(expected.iter().all(|arg| !arg.contains("0.0.0.0")));
        assert!(expected
            .iter()
            .all(|arg| !arg.contains("://") && !arg.contains(secret)));
        assert!(port > 0);
        let first_pid: i32 = fs::read_to_string(root.join("ssh.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        #[cfg(target_os = "linux")]
        {
            let child_pid: i32 = fs::read_to_string(root.join("child.pid"))
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            assert_eq!(process_group(first_pid), Some(first_pid));
            assert_eq!(process_group(child_pid), Some(first_pid));
        }

        let replacement = sessions
            .open_node_forward("games-1", &program, &target, &known_hosts)
            .unwrap();
        #[cfg(target_os = "linux")]
        {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while std::time::Instant::now() < deadline && process_alive(first_pid) {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            assert!(
                !process_alive(first_pid),
                "previous ssh {first_pid} is still alive"
            );
        }
        let second_expected = ssh_forward_args(&target, &known_hosts, replacement).unwrap();
        assert_eq!(recorded_args(&root), second_expected);
        assert!(second_expected
            .iter()
            .any(|arg| { arg == &format!("127.0.0.1:{replacement}:127.0.0.1:8787") }));
        let second_pid: i32 = fs::read_to_string(root.join("ssh.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        #[cfg(target_os = "linux")]
        {
            let child_pid: i32 = fs::read_to_string(root.join("child.pid"))
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            assert_eq!(process_group(child_pid), Some(second_pid));
        }

        sessions.stop_node_forward("games-1").unwrap();
        #[cfg(target_os = "linux")]
        {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while std::time::Instant::now() < deadline && process_alive(second_pid) {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            assert!(
                !process_alive(second_pid),
                "ssh {second_pid} is still alive"
            );
        }
        let missing = sessions.stop_node_forward("games-1").unwrap_err();
        assert_eq!(missing, "SSH forward for games-1 was not found.");
        assert!(!missing.contains('\n'));
        let hidden = sessions.stop_node_forward("bad\nnode").unwrap_err();
        assert_eq!(hidden, "SSH forward was not found.");
        assert!(!hidden.contains('\n'));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn forward_maps_a_slow_untrusted_host_key_without_a_live_port() {
        let root = temp_dir("ssh-forward-slow-host");
        let program = write_fake_ssh(
            &root,
            r#"#!/bin/sh
root=$(dirname "$0")/..
count=0
if [ -f "$root/count" ]; then count=$(cat "$root/count"); fi
count=$((count + 1))
printf '%s\n' "$count" > "$root/count"
sleep 0.5
printf 'Host key verification failed\n' >&2
exit 255
"#,
        );
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let started = std::time::Instant::now();
        let error = start_forward(&program, &target, &root.join("known_hosts")).unwrap_err().to_string();
        assert!(
            started.elapsed() >= std::time::Duration::from_millis(400),
            "host-key failure was classified before the handshake"
        );
        assert_eq!(
            error,
            "games.example's host key isn't trusted yet. Review its fingerprint to trust it."
        );
        assert!(!error.contains('\n'));
        assert_eq!(fs::read_to_string(root.join("count")).unwrap().trim(), "1");
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn forward_waits_past_the_bind_window_until_the_port_accepts() {
        let root = temp_dir("ssh-forward-slow-accept");
        let program = write_fake_ssh(
            &root,
            r#"#!/bin/sh
port=
for arg in "$@"; do
  case "$arg" in
    127.0.0.1:*) port=$(printf '%s' "$arg" | cut -d: -f2) ;;
  esac
done
sleep 0.45
python3 -c 'import socket, time, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen(8)
time.sleep(120)' "$port" &
printf '%s\n' "$$" > "$(dirname "$0")/../ssh.pid"
while true; do sleep 30; done
"#,
        );
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let started = std::time::Instant::now();
        let mut handle = start_forward(&program, &target, &root.join("known_hosts")).unwrap();
        assert!(
            started.elapsed() >= std::time::Duration::from_millis(400),
            "forward was accepted before the listener existed"
        );
        std::net::TcpStream::connect(("127.0.0.1", handle.local_port))
            .expect("loopback forward was not accepting");
        kill_child_group(&mut handle.child);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn forward_does_not_retry_a_late_exit() {
        let root = temp_dir("ssh-forward-late-exit");
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\nroot=${0%/*}/..\ncount=0\nif [ -f \"$root/count\" ]; then IFS= read -r count < \"$root/count\"; fi\ncount=$((count + 1))\nprintf '%s\\n' \"$count\" > \"$root/count\"\nexit 1\n",
        );
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let mut elapsed_checks = 0;
        let error = start_forward_with_elapsed(&program, &target, &root.join("known_hosts"), |_| {
            elapsed_checks += 1;
            Duration::from_millis(201)
        })
        .unwrap_err().to_string();
        assert!(
            error.contains("exited before it accepted a connection"),
            "{error}"
        );
        assert!(!error.contains('\n'));
        assert_eq!(fs::read_to_string(root.join("count")).unwrap().trim(), "1");
        assert_eq!(elapsed_checks, 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "linux")]
    fn process_was_signaled(pid: i32) -> bool {
        match process_stat_field(pid, 0).as_deref() {
            None | Some("Z") | Some("X") => true,
            _ => false,
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn shutdown_signals_live_console_and_forward_without_close() {
        let root = temp_dir("ssh-exit-signal");
        let console_program = write_fake_ssh(
            &root,
            r#"#!/bin/sh
root=$(dirname "$0")/..
printf '%s\n' "$$" > "$root/console.pid"
sleep 60 &
printf '%s\n' "$!" > "$root/console-child.pid"
printf 'ready\n'
while true; do sleep 30; done
"#,
        );
        let forward_program = write_fake_ssh(
            &root,
            r#"#!/bin/sh
root=$(dirname "$0")/..
printf '%s\n' "$$" > "$root/forward.pid"
sleep 60 &
printf '%s\n' "$!" > "$root/forward-child.pid"
port=
for arg in "$@"; do
  case "$arg" in
    127.0.0.1:*) port=$(printf '%s' "$arg" | cut -d: -f2) ;;
  esac
done
python3 -c 'import socket, time, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen(8)
time.sleep(120)' "$port" &
while true; do sleep 30; done
"#,
        );
        let sessions = SshConsoleSession::default();
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let launch = sessions
            .start(
                |_, _| {},
                &console_program,
                &target,
                &root.join("known_hosts"),
                "cs2",
            )
            .unwrap();
        let _port = sessions
            .open_node_forward("games-1", &forward_program, &target, &root.join("known_hosts"))
            .unwrap();
        let console_pid = wait_for_pid(&root.join("console.pid"));
        let console_child = wait_for_pid(&root.join("console-child.pid"));
        let forward_pid = wait_for_pid(&root.join("forward.pid"));
        let forward_child = wait_for_pid(&root.join("forward-child.pid"));
        assert!(process_alive(console_pid));
        assert!(process_alive(forward_pid));

        shutdown_ssh_children();

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while std::time::Instant::now() < deadline
            && (!process_was_signaled(console_pid)
                || !process_was_signaled(forward_pid)
                || process_alive(console_child)
                || process_alive(forward_child))
        {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(
            process_was_signaled(console_pid),
            "console {console_pid} was not signaled"
        );
        assert!(
            process_was_signaled(forward_pid),
            "forward {forward_pid} was not signaled"
        );
        assert!(
            !process_alive(console_child),
            "console child {console_child} is still alive"
        );
        assert!(
            !process_alive(forward_child),
            "forward child {forward_child} is still alive"
        );
        let _ = launch;
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "linux")]
    fn wait_for_pid(path: &Path) -> i32 {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            if let Ok(body) = fs::read_to_string(path) {
                if let Ok(pid) = body.trim().parse::<i32>() {
                    return pid;
                }
            }
            if std::time::Instant::now() >= deadline {
                panic!("pid file was not written: {}", path.display());
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn shutdown_skips_pid_one_and_a_reaped_process() {
        let sleeper = Command::new("sleep").arg("60").spawn().expect("sleep");
        let pid = sleeper.id();
        struct KillOnDrop(Option<Child>);
        impl Drop for KillOnDrop {
            fn drop(&mut self) {
                if let Some(child) = self.0.as_mut() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
        let mut guard = KillOnDrop(Some(sleeper));
        track_ssh_process(1, Arc::new(AtomicBool::new(false)));
        track_ssh_process(pid, Arc::new(AtomicBool::new(true)));
        shutdown_ssh_children();
        assert!(process_alive(1), "pid 1 was signaled");
        assert!(process_alive(pid as i32), "reaped sleeper was signaled");
        let state = process_stat_field(pid as i32, 0);
        assert!(
            matches!(state.as_deref(), Some("S") | Some("R") | Some("D")),
            "sleeper state changed: {state:?}"
        );
        if let Some(child) = guard.0.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        guard.0 = None;
    }

    #[cfg(unix)]
    #[test]
    fn a_console_that_loses_its_connection_reports_the_classified_failure() {
        let root = temp_dir("ssh-console-lost");
        let program = write_fake_ssh(
            &root,
            "#!/bin/sh\necho 'Connection to games.example closed by remote host.' >&2\nexit 255\n",
        );
        let sessions = SshConsoleSession::default();
        let (tx, rx) = std::sync::mpsc::channel();
        sessions
            .start(
                move |event, payload| {
                    let _ = tx.send((event.to_string(), payload));
                },
                &program,
                &sample_target(),
                &root.join("known_hosts"),
                "cs2",
            )
            .unwrap();

        let exit = loop {
            let event = rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("timed out waiting for console exit");
            if event.0 == CONSOLE_EXIT_EVENT {
                break event.1;
            }
        };

        assert_eq!(exit["exitCode"], 255);
        assert_eq!(exit["failure"]["kind"], "connection-lost");
        assert_eq!(
            exit["failure"]["message"],
            "The connection to games.example was lost."
        );
        let _ = fs::remove_dir_all(&root);
    }
}
