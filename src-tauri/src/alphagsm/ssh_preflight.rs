//! The "Test connection" check for a saved SSH machine.

use super::ssh_failure::{classify_ssh_failure, SshError, SshFailure};
use super::ssh_session::capture_ssh_with_input;
use super::ssh_target::{ssh_exec_args, SshTarget};
use serde::{Deserialize, Serialize, Serializer};
use std::path::Path;
use std::time::Duration;

const HELPER: &str = include_str!("ssh_preflight_helper.py");
const FRAME: &str = "ALPHAGSM-PREFLIGHT:";
/// ssh's ConnectTimeout plus the helper's own limits (8 s and 3 s), with room to spare.
const PREFLIGHT_DEADLINE: Duration = Duration::from_secs(25);
const OUTPUT_LIMIT: usize = 131_072;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshNodeHealth {
    /// Serialized as `{ ok, failure }`.
    #[serde(serialize_with = "serialize_reachable")]
    pub reachable: Result<(), SshFailure>,
    pub alphagsm: Check<AlphaGsmInstall>,
    pub python: Check<PythonInstall>,
    pub timeout_cmd: Check<()>,
    pub data_path: Check<DataFolder>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Check<T> {
    pub ok: bool,
    pub detail: String,
    pub value: Option<T>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AlphaGsmInstall {
    pub path: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PythonInstall {
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DataFolder {
    pub path: String,
    pub writable: bool,
}

fn serialize_reachable<S: Serializer>(
    reachable: &Result<(), SshFailure>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    struct Wire<'a> {
        ok: bool,
        failure: Option<&'a SshFailure>,
    }
    Wire {
        ok: reachable.is_ok(),
        failure: reachable.as_ref().err(),
    }
    .serialize(serializer)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Facts {
    python: String,
    alphagsm: AlphaGsmFacts,
    timeout: bool,
    data_path: DataPathFacts,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AlphaGsmFacts {
    path: Option<String>,
    version: Option<String>,
    too_old: bool,
}

#[derive(Deserialize)]
struct DataPathFacts {
    path: String,
    exists: bool,
    directory: bool,
    writable: bool,
}

/// `Err` only when the check could not run and no classified reason explains it.
pub fn test_ssh_target(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
) -> Result<SshNodeHealth, SshError> {
    test_ssh_target_within(program, target, known_hosts, PREFLIGHT_DEADLINE)
}

fn test_ssh_target_within(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
    deadline: Duration,
) -> Result<SshNodeHealth, SshError> {
    let remote: Vec<String> = [
        "python3",
        "-I",
        "-B",
        "-",
        &target.remote_bin,
        &target.remote_data_path,
    ]
    .map(str::to_string)
    .to_vec();
    let args = ssh_exec_args(target, known_hosts, &remote)?;
    let output = match capture_ssh_with_input(
        program,
        &args,
        Some(HELPER.as_bytes()),
        target,
        deadline,
        OUTPUT_LIMIT,
    ) {
        Ok(output) => output,
        // ssh gives up on connecting well before this deadline, so it had connected.
        Err(SshError::Failure(SshFailure::TimedOut { host })) => {
            return Ok(not_reached(SshFailure::StillRunning {
                host,
                command: "The connection check".to_string(),
                seconds: deadline.as_secs(),
            }))
        }
        Err(SshError::Failure(failure)) => return Ok(not_reached(failure)),
        Err(other) => return Err(other),
    };
    if let Some(facts) = parse_facts(&String::from_utf8_lossy(&output.stdout)) {
        return Ok(health(facts, target));
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    match classify_ssh_failure(output.status.code(), &stderr, target, false) {
        Some(SshFailure::RemoteCommandMissing { what, .. }) if what == "python3" => {
            Ok(without_python(target))
        }
        Some(failure) => Ok(not_reached(
            failure.knowing_trusted_keys(known_hosts, target),
        )),
        None => {
            let reason: String = stderr
                .lines()
                .rev()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .map(|line| format!(" ({})", line.chars().take(200).collect::<String>()))
                .unwrap_or_default();
            Err(SshError::Other(format!(
                "The connection check on {} didn't return a result{reason}.",
                target.host
            )))
        }
    }
}

/// The last framed line, so banners and MOTD text around it are ignored.
fn parse_facts(stdout: &str) -> Option<Facts> {
    let line = stdout
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix(FRAME))?;
    serde_json::from_str(line).ok()
}

fn failed<T>(detail: impl Into<String>) -> Check<T> {
    Check {
        ok: false,
        detail: detail.into(),
        value: None,
    }
}

fn not_checked(reachable: Result<(), SshFailure>, why: &str) -> SshNodeHealth {
    SshNodeHealth {
        reachable,
        alphagsm: failed(why),
        python: failed(why),
        timeout_cmd: failed(why),
        data_path: failed(why),
    }
}

fn not_reached(failure: SshFailure) -> SshNodeHealth {
    not_checked(
        Err(failure),
        "Not checked: the machine couldn't be checked over SSH.",
    )
}

fn python_required(target: &SshTarget, found: &str) -> String {
    format!(
        "python3 3.9+ is required on {} (found {found})",
        target.host
    )
}

/// Every other check runs in Python.
fn without_python(target: &SshTarget) -> SshNodeHealth {
    let mut health = not_checked(Ok(()), "Not checked: python3 is needed first.");
    health.python = failed(python_required(target, "none"));
    health
}

fn health(facts: Facts, target: &SshTarget) -> SshNodeHealth {
    SshNodeHealth {
        reachable: Ok(()),
        alphagsm: alphagsm_check(facts.alphagsm, target),
        python: python_check(facts.python, target),
        timeout_cmd: timeout_check(facts.timeout, target),
        data_path: data_path_check(facts.data_path, target),
    }
}

fn alphagsm_check(facts: AlphaGsmFacts, target: &SshTarget) -> Check<AlphaGsmInstall> {
    let host = &target.host;
    let Some(path) = facts.path else {
        return failed(
            SshFailure::RemoteCommandMissing {
                what: target.remote_bin.clone(),
                host: host.clone(),
            }
            .user_message(),
        );
    };
    match facts.version {
        Some(version) => Check {
            ok: true,
            detail: format!("AlphaGSM {version} found at {path}"),
            value: Some(AlphaGsmInstall { path, version }),
        },
        None if facts.too_old => failed(format!(
            "AlphaGSM at {path} is too old to check. Update AlphaGSM on {host}."
        )),
        None => failed(format!("AlphaGSM at {path} didn't report a version.")),
    }
}

fn python_check(version: String, target: &SshTarget) -> Check<PythonInstall> {
    let mut parts = version
        .split('.')
        .map(|part| part.parse::<u32>().unwrap_or(0));
    let found = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    let ok = found >= (3, 9);
    Check {
        ok,
        detail: if ok {
            format!("python3 {version} found")
        } else {
            python_required(target, &version)
        },
        value: Some(PythonInstall { version }),
    }
}

fn timeout_check(available: bool, target: &SshTarget) -> Check<()> {
    if available {
        Check {
            ok: true,
            detail: "GNU timeout is available".to_string(),
            value: Some(()),
        }
    } else {
        failed(format!(
            "GNU timeout isn't available on {}; status checks won't work until it's installed",
            target.host
        ))
    }
}

fn data_path_check(facts: DataPathFacts, target: &SshTarget) -> Check<DataFolder> {
    if !facts.exists {
        return failed(SshFailure::RemotePathMissing { path: facts.path }.user_message());
    }
    let detail = if !facts.directory {
        format!("{} on {} isn't a folder.", facts.path, target.host)
    } else if !facts.writable {
        format!(
            "{} can't write to the AlphaGSM data folder {}.",
            target.user, facts.path
        )
    } else {
        format!("Data folder {} is writable", facts.path)
    };
    Check {
        ok: facts.directory && facts.writable,
        detail,
        value: Some(DataFolder {
            path: facts.path,
            writable: facts.writable,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::alphagsm::ssh_target::{parse_ssh_target, SshTargetInput};
    use std::path::PathBuf;

    fn target() -> SshTarget {
        parse_ssh_target(SshTargetInput {
            id: "games".into(),
            name: "Games".into(),
            user: "operator".into(),
            host: "games.example".into(),
            port: None,
            identity_file: None,
            jump: None,
            remote_bin: None,
            remote_data_path: None,
            remote_api_port: None,
        })
        .unwrap()
    }

    fn frame(python: &str, path: &str, version: &str, timeout: bool, data: &str) -> String {
        format!(
            "{FRAME}{{\"python\":\"{python}\",\"alphagsm\":{{\"path\":{path},\"version\":{version},\"tooOld\":false}},\"timeout\":{timeout},\"dataPath\":{data}}}"
        )
    }

    const GOOD_DATA: &str =
        r#"{"path":"/srv/conf","exists":true,"directory":true,"writable":true}"#;

    fn checked(line: &str) -> SshNodeHealth {
        health(parse_facts(line).expect("framed facts"), &target())
    }

    #[test]
    fn the_last_framed_line_is_read_through_banner_noise() {
        let good = frame(
            "3.12.3",
            "\"/usr/bin/alphagsm\"",
            "\"1.4.0\"",
            true,
            GOOD_DATA,
        );
        let stdout = format!(
            "Welcome to games!\r\n{FRAME}not json\nmotd without newline\n{good}\r\nlogout\n"
        );
        let health = checked(&stdout.replace("\r\n", "\n"));
        assert_eq!(health.reachable, Ok(()));
        assert_eq!(
            health.alphagsm.detail,
            "AlphaGSM 1.4.0 found at /usr/bin/alphagsm"
        );
        assert!(health.python.ok && health.timeout_cmd.ok && health.data_path.ok);
        assert!(parse_facts("Welcome to games!\n").is_none());
    }

    #[test]
    fn each_failed_check_says_what_is_wrong() {
        let health = checked(&frame(
            "3.8.10",
            "null",
            "null",
            false,
            r#"{"path":"/home/operator/.alphagsm/conf","exists":false,"directory":false,"writable":false}"#,
        ));
        assert_eq!(
            health.python.detail,
            "python3 3.9+ is required on games.example (found 3.8.10)"
        );
        assert_eq!(
            health.timeout_cmd.detail,
            "GNU timeout isn't available on games.example; status checks won't work until it's installed"
        );
        assert_eq!(
            health.alphagsm.detail,
            "alphagsm wasn't found on games.example. Set the full path in this machine's connection settings."
        );
        assert_eq!(
            health.data_path.detail,
            "The AlphaGSM data folder /home/operator/.alphagsm/conf doesn't exist on the remote machine."
        );
        assert!(!health.alphagsm.ok && !health.python.ok && !health.data_path.ok);

        let read_only = checked(&frame(
            "3.9.0",
            "\"/opt/alphagsm\"",
            "null",
            true,
            r#"{"path":"/srv/conf","exists":true,"directory":true,"writable":false}"#,
        ));
        assert!(read_only.python.ok);
        assert_eq!(
            read_only.alphagsm.detail,
            "AlphaGSM at /opt/alphagsm didn't report a version."
        );
        assert_eq!(
            read_only.data_path.detail,
            "operator can't write to the AlphaGSM data folder /srv/conf."
        );
        assert_eq!(
            read_only.data_path.value.map(|value| value.writable),
            Some(false)
        );
    }

    #[test]
    fn health_serializes_the_failure_for_the_frontend() {
        let value = serde_json::to_value(not_reached(SshFailure::DnsFailed {
            host: "games.example".into(),
        }))
        .unwrap();
        assert_eq!(value["reachable"]["ok"], false);
        assert_eq!(value["reachable"]["failure"]["kind"], "dns-failed");
        assert_eq!(value["timeoutCmd"]["ok"], false);
        assert_eq!(value["dataPath"]["value"], serde_json::Value::Null);
    }

    /// The writing descriptor lives only in a child process, so a test forking in
    /// parallel cannot inherit it and make the script "Text file busy".
    #[cfg(unix)]
    fn fake_ssh(label: &str, script: &str) -> (PathBuf, PathBuf) {
        use std::io::Write;
        let root =
            std::env::temp_dir().join(format!("ssh-preflight-{label}-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let program = root.join("ssh");
        let mut writer = std::process::Command::new("sh")
            .args(["-c", "cat > \"$1\" && chmod 700 \"$1\"", "sh"])
            .arg(&program)
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        writer
            .stdin
            .take()
            .unwrap()
            .write_all(script.as_bytes())
            .unwrap();
        assert!(writer.wait().unwrap().success());
        (root, program)
    }

    #[cfg(unix)]
    fn test_with(label: &str, script: &str) -> Result<SshNodeHealth, SshError> {
        let (root, program) = fake_ssh(label, script);
        let result = test_ssh_target(&program, &target(), &root.join("known_hosts"));
        let _ = std::fs::remove_dir_all(root);
        result
    }

    #[cfg(unix)]
    #[test]
    fn an_unreachable_machine_is_reported_with_its_reason() {
        let health = test_with(
            "refused",
            "#!/bin/sh\necho 'ssh: connect to host games.example port 22: Connection refused' >&2\nexit 255\n",
        )
        .unwrap();
        assert!(matches!(health.reachable, Err(SshFailure::Refused { .. })));
        assert!(!health.python.ok);
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_python_still_counts_as_reachable() {
        let health = test_with(
            "no-python",
            "#!/bin/sh\necho 'bash: line 1: python3: command not found' >&2\nexit 127\n",
        )
        .unwrap();
        assert_eq!(health.reachable, Ok(()));
        assert_eq!(
            health.python.detail,
            "python3 3.9+ is required on games.example (found none)"
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_unexplained_exit_is_an_error_not_a_result() {
        let error = test_with(
            "silent",
            "#!/bin/sh\necho 'forced command only' >&2\nexit 1\n",
        )
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "The connection check on games.example didn't return a result (forced command only)."
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_check_that_outlasts_its_deadline_is_not_called_unreachable() {
        let (root, program) = fake_ssh("slow", "#!/bin/sh\nsleep 30\n");
        let health = test_ssh_target_within(
            &program,
            &target(),
            &root.join("known_hosts"),
            Duration::from_millis(200),
        )
        .unwrap();
        assert!(matches!(
            health.reachable,
            Err(SshFailure::StillRunning { .. })
        ));
        let _ = std::fs::remove_dir_all(root);
    }

    /// Runs the real helper, delivered on stdin as ssh would deliver it.
    #[cfg(unix)]
    #[test]
    fn the_helper_reports_on_the_configured_binary_and_folder() {
        let (root, fake_alphagsm) = fake_ssh("helper-bin", "#!/bin/sh\necho 'AlphaGSM 9.8.7'\n");
        let data = root.join("conf");
        std::fs::create_dir_all(&data).unwrap();
        let mut target = target();
        target.remote_bin = fake_alphagsm.display().to_string();
        target.remote_data_path = data.display().to_string();
        let (ssh_root, ssh) = fake_ssh(
            "helper-ssh",
            &format!(
                "#!/bin/sh\necho banner\nexec python3 -I -B - '{}' '{}'\n",
                target.remote_bin, target.remote_data_path
            ),
        );
        let health = test_ssh_target(&ssh, &target, &ssh_root.join("known_hosts")).unwrap();
        assert_eq!(
            health.alphagsm.value.map(|value| value.version),
            Some("9.8.7".to_string())
        );
        assert!(health.data_path.ok, "{}", health.data_path.detail);
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(ssh_root);
    }
}
