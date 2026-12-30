use super::ssh_failure::{classify_ssh_failure, SshFailure};
use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const PROBE_LIMIT: Duration = Duration::from_secs(6);
/// Longer than ssh's ConnectTimeout.
const SSH_PROBE_LIMIT: Duration = Duration::from_secs(15);
const MAX_OUTPUT: u64 = 65_536;
const MAX_DIAGNOSTICS: u64 = 8_192;
const PROBE_TIMED_OUT: &str = "The telemetry check timed out.";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerTelemetry {
    pub state: String,
    pub runtime_running: bool,
    pub player_count: Option<u32>,
    pub max_players: Option<u32>,
    pub map: Option<String>,
    pub checked_at: u64,
    pub error: Option<String>,
}

struct ProbeOutput {
    success: bool,
    exit_code: Option<i32>,
    stdout: Vec<u8>,
    /// Kept only for ssh probes, to classify a failure. Never shown as is.
    stderr: String,
}

pub fn inspect_local_with_context(
    context: &super::discovery::DiscoveryContext,
    server_id: &str,
) -> ServerTelemetry {
    if validate_server_id(server_id).is_err() {
        return ServerTelemetry::unavailable("Choose a registered game server.");
    }
    let Some(program) = super::console::resolve_alphagsm_executable(context) else {
        return ServerTelemetry::unavailable("The local game server runtime is unavailable.");
    };
    collect_telemetry(|operation| {
        let mut command = if operation == "docker-health" {
            Command::new(
                super::windows_docker::resolve_docker_cli(context)
                    .ok_or_else(|| "The Docker client is unavailable.".to_string())?,
            )
        } else {
            Command::new(&program)
        };
        if operation == "docker-health" {
            super::windows_docker::configure_docker_path(&mut command, context);
        } else {
            super::runtime_paths::configure_local_cli_command(&mut command, context);
        }
        match operation {
            "status" => {
                command.args([server_id, "status"]);
            }
            "info" => {
                command.args([server_id, "info", "-j"]);
            }
            "docker-health" => {
                command.args(["info", "--format", "{{.ServerVersion}}"]);
            }
            _ => return Err("Unsupported telemetry probe.".into()),
        }
        command.stderr(Stdio::null());
        bounded_output(&mut command, PROBE_LIMIT)
    })
}

pub fn inspect_ssh(
    program: &Path,
    target: &super::ssh_target::SshTarget,
    known_hosts: &Path,
    server_id: &str,
) -> ServerTelemetry {
    if validate_server_id(server_id).is_err() {
        return ServerTelemetry::unavailable("Choose a registered game server.");
    }
    let mut failure = None;
    let mut report = collect_telemetry(|operation| {
        let args = remote_probe_args(target, known_hosts, server_id, operation)?;
        let mut command = Command::new(program);
        command.args(args).stderr(Stdio::piped());
        let output = bounded_output(&mut command, SSH_PROBE_LIMIT);
        // Only the status probe decides whether the machine can be used.
        if operation == "status" {
            failure = match &output {
                // Only ssh's own failures: other statuses come from the node.
                Ok(output) if matches!(output.exit_code, Some(255) | None) => {
                    classify_ssh_failure(output.exit_code, &output.stderr, target, false).map(
                        |failure| {
                            failure
                                .knowing_trusted_keys(known_hosts, target)
                                .user_message()
                        },
                    )
                }
                Ok(output) if output.exit_code == Some(127) => {
                    remote_timeout_failure(&output.stderr, &target.host)
                }
                Ok(_) => None,
                Err(error) if error == PROBE_TIMED_OUT => {
                    classify_ssh_failure(None, "", target, true)
                        .map(|failure| failure.user_message())
                }
                Err(_) => None,
            };
        }
        output
    });
    if let Some(message) = failure {
        report.error = Some(message);
    }
    report
}

/// The probe runs under GNU `timeout`, so exit 127 means either `timeout` could
/// not start the AlphaGSM binary, or the node has no `timeout` at all.
fn remote_timeout_failure(stderr: &str, host: &str) -> Option<String> {
    stderr.lines().find_map(|line| {
        if let Some(rest) = line.strip_prefix("timeout: failed to run command ") {
            let (what, _) = rest.rsplit_once(": ")?;
            let what = what.trim_matches(|c| matches!(c, '\'' | '"' | '‘' | '’'));
            return Some(
                SshFailure::RemoteCommandMissing {
                    what: what.to_string(),
                    host: host.to_string(),
                }
                .user_message(),
            );
        }
        // bash, dash and zsh wording.
        [
            ": timeout: command not found",
            ": timeout: not found",
            ": command not found: timeout",
        ]
        .iter()
        .any(|suffix| line.ends_with(suffix))
        .then(|| super::ssh_preflight::missing_timeout_message(host))
    })
}

fn validate_server_id(server_id: &str) -> Result<(), String> {
    // A CLI root command in the server slot can change how AlphaGSM dispatches
    // the invocation. Apply the same reserved-name boundary as provisioning.
    super::ssh_provision::validate_provisioning_ids(server_id, None)?;
    if server_id.len() > 64 {
        return Err("Choose a registered game server.".into());
    }
    Ok(())
}

fn remote_probe_args(
    target: &super::ssh_target::SshTarget,
    known_hosts: &Path,
    server_id: &str,
    operation: &str,
) -> Result<Vec<String>, String> {
    validate_server_id(server_id)?;
    // Saved SSH nodes run the Linux AlphaGSM CLI. GNU timeout bounds the command
    // on the node too: killing/disconnecting the local ssh client alone does not
    // guarantee the remote CLI releases its server-state lock. A missing timeout
    // utility fails closed and returns unavailable rather than running unbounded.
    let mut remote_argv = vec![
        "timeout".into(),
        "--signal=TERM".into(),
        "--kill-after=0.5s".into(),
        "5s".into(),
    ];
    match operation {
        "status" | "info" => {
            remote_argv.extend([
                target.remote_bin.clone(),
                server_id.into(),
                operation.into(),
            ]);
            if operation == "info" {
                remote_argv.push("-j".into());
            }
        }
        "docker-health" => remote_argv
            .extend(["docker", "info", "--format", "{{.ServerVersion}}"].map(str::to_string)),
        _ => return Err("Unsupported telemetry probe.".into()),
    }
    let args = super::ssh_target::ssh_exec_args(target, known_hosts, &remote_argv)?;
    Ok(args)
}

impl ServerTelemetry {
    pub fn unavailable(message: &str) -> Self {
        Self {
            state: "unavailable".into(),
            runtime_running: false,
            player_count: None,
            max_players: None,
            map: None,
            checked_at: now_millis(),
            error: Some(message.into()),
        }
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}

fn collect_telemetry(mut run: impl FnMut(&str) -> Result<ProbeOutput, String>) -> ServerTelemetry {
    let mut report =
        ServerTelemetry::unavailable("Runtime status is unavailable. Try refreshing shortly.");
    let status = run("status");
    report.checked_at = now_millis();
    let Ok(status) = status else {
        return report;
    };
    // Connection/timeout failures must never be mistaken for an offline runtime.
    if matches!(status.exit_code, Some(124 | 137 | 255)) || status.exit_code.is_none() {
        return report;
    }
    let text = String::from_utf8_lossy(&status.stdout);
    if let Some(offline_line) = text.lines().find(|line| {
        let line = line.trim();
        line.starts_with("Server isn't running as ")
            || line.starts_with("Server is not running as ")
    }) {
        if offline_line.contains("no docker container") {
            // AlphaGSM currently prints the same missing-container message when
            // Docker inspection fails. Only call it offline after verifying that
            // the daemon can answer this static, read-only health request.
            let health = run("docker-health");
            report.checked_at = now_millis();
            if !matches!(health, Ok(ref health) if health.success && !health.stdout.iter().all(u8::is_ascii_whitespace))
            {
                return report;
            }
        }
        report.state = "offline".into();
        report.error = None;
        return report;
    }
    if !status.success
        || !text
            .lines()
            .any(|line| line.trim().starts_with("Server is running as "))
    {
        return report;
    }
    report.runtime_running = true;
    report.error =
        Some("The server runtime is running; game availability could not be confirmed.".into());
    let Ok(info) = run("info") else {
        report.checked_at = now_millis();
        return report;
    };
    report.checked_at = now_millis();
    if !info.success {
        return report;
    }
    let Ok(value) = serde_json::from_slice::<Value>(&info.stdout) else {
        return report;
    };
    if !value.is_object() || value.get("error").is_some_and(|error| !error.is_null()) {
        return report;
    }
    report.player_count = [
        "players",
        "players_online",
        "player_count",
        "clients_online",
    ]
    .into_iter()
    .find_map(|key| count_field(&value, key));
    report.max_players = ["max_players", "players_max", "max_clients"]
        .into_iter()
        .find_map(|key| count_field(&value, key));
    report.map = value
        .get("map")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|map| {
            !map.is_empty() && map.chars().count() <= 160 && !map.chars().any(char::is_control)
        })
        .map(str::to_string);
    report.state = "online".into();
    report.error = None;
    report
}

fn count_field(value: &Value, key: &str) -> Option<u32> {
    value.get(key)?.as_u64()?.try_into().ok()
}

fn bounded_output(command: &mut Command, limit: Duration) -> Result<ProbeOutput, String> {
    super::runtime_paths::configure_background_command(command);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "The telemetry check could not start.".to_string())?;
    supervise_probe(child, limit)
}

fn supervise_probe(mut child: Child, limit: Duration) -> Result<ProbeOutput, String> {
    let stdout = child.stdout.take().expect("piped telemetry stdout");
    let (sender, receiver) = mpsc::channel();
    // Cap the bytes before parsing. A reader drains concurrently so a full pipe cannot
    // block the child while the supervisor enforces the wall-clock deadline.
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout
            .take(MAX_OUTPUT + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
            .map_err(|_| ());
        let _ = sender.send(result);
    });
    let (diagnostics_sender, diagnostics) = mpsc::channel();
    if let Some(mut stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = (&mut stderr).take(MAX_DIAGNOSTICS).read_to_end(&mut bytes);
            // Keep draining so a chatty stderr cannot block the child.
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
            let _ = diagnostics_sender.send(bytes);
        });
    } else {
        drop(diagnostics_sender);
    }
    let deadline = Instant::now() + limit;
    let mut bytes = None;
    let mut status = None;
    loop {
        if bytes.is_none() {
            match receiver.try_recv() {
                Ok(Ok(output)) if output.len() <= MAX_OUTPUT as usize => bytes = Some(output),
                Ok(_) | Err(mpsc::TryRecvError::Disconnected) => {
                    kill_and_reap(&mut child);
                    return Err("The telemetry response could not be read.".into());
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }
        if status.is_none() {
            match child.try_wait() {
                Ok(result) => status = result,
                Err(_) => {
                    kill_and_reap(&mut child);
                    return Err("The telemetry check could not finish.".into());
                }
            }
        }
        if let (Some(status), Some(stdout)) = (status, bytes.as_mut()) {
            let stderr = diagnostics
                .recv_timeout(Duration::from_millis(200))
                .unwrap_or_default();
            return Ok(ProbeOutput {
                stderr: String::from_utf8_lossy(&stderr).into_owned(),
                success: status.success(),
                exit_code: status.code(),
                stdout: std::mem::take(stdout),
            });
        }
        if Instant::now() >= deadline {
            kill_and_reap(&mut child);
            return Err(PROBE_TIMED_OUT.into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn kill_and_reap(child: &mut Child) {
    #[cfg(unix)]
    {
        // This child created its own process group. Include helper processes and
        // pipe-holding grandchildren, even if the original child already exited.
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
    }
    #[cfg(windows)]
    {
        // taskkill /T also terminates CLI helper processes on Windows. Bound that
        // cleanup subprocess too; the direct child is always killed and reaped below.
        let mut cleanup = Command::new("taskkill");
        super::runtime_paths::configure_background_command(&mut cleanup);
        if let Ok(mut taskkill) = cleanup
            .args(["/F", "/T", "/PID", &child.id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            let deadline = Instant::now() + Duration::from_millis(250);
            while matches!(taskkill.try_wait(), Ok(None)) && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            let _ = taskkill.kill();
            let _ = taskkill.wait();
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    #[test]
    fn remote_probe_is_host_key_checked_connection_bounded_and_remote_process_bounded() {
        let target =
            super::super::ssh_target::parse_ssh_target(super::super::ssh_target::SshTargetInput {
                id: "games".into(),
                name: "Games".into(),
                user: "operator".into(),
                host: "games.example".into(),
                port: Some(2222),
                identity_file: None,
                jump: None,
                remote_bin: Some("/opt/AlphaGSM/bin/alphagsm".into()),
                remote_data_path: None,
                remote_api_port: None,
            })
            .unwrap();
        let args = remote_probe_args(
            &target,
            std::path::Path::new("/tmp/known hosts"),
            "l4d2",
            "info",
        )
        .unwrap();
        assert!(args.contains(&"StrictHostKeyChecking=yes".into()));
        assert!(args.contains(&"ConnectTimeout=10".into()));
        assert!(!args.contains(&"ConnectTimeout=3".into()));
        assert!(args.contains(&"ServerAliveInterval=15".into()));
        assert!(args.contains(&"ConnectionAttempts=1".into()));
        assert!(SSH_PROBE_LIMIT > Duration::from_secs(10));
        assert!(args.contains(&"UserKnownHostsFile=\"/tmp/known hosts\"".into()));
        assert!(args
            .last()
            .unwrap()
            .starts_with("'timeout' '--signal=TERM' '--kill-after=0.5s' '5s' "));
        assert!(args
            .last()
            .unwrap()
            .ends_with("'/opt/AlphaGSM/bin/alphagsm' 'l4d2' 'info' '-j'"));
        for id in ["..", "-R", "all", "up", "bad;shutdown", "id.secrets"] {
            assert!(
                remote_probe_args(&target, std::path::Path::new("known_hosts"), id, "status")
                    .is_err()
            );
        }
    }

    #[test]
    #[cfg(unix)]
    fn ssh_probe_uses_bounded_subprocesses_for_runtime_and_game_queries() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("telemetry-ssh-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let program = root.join("ssh");
        std::fs::write(&program, "#!/bin/sh\ncase \"$*\" in\n*\"'status'\"*) printf '%s\\n' 'Server is running as docker container is running';;\n*\"'info' '-j'\"*) printf '%s\\n' '{\"players\":0,\"max_players\":8,\"map\":\"c1m1_hotel\",\"password\":\"secret\"}';;\n*) exit 2;;\nesac\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let target =
            super::super::ssh_target::parse_ssh_target(super::super::ssh_target::SshTargetInput {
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
            .unwrap();
        let report = inspect_ssh(&program, &target, &root.join("known_hosts"), "l4d2");
        assert_eq!(report.state, "online");
        assert_eq!(report.player_count, Some(0));
        assert_eq!(report.max_players, Some(8));
        assert_eq!(report.map.as_deref(), Some("c1m1_hotel"));
        assert!(!serde_json::to_string(&report).unwrap().contains("secret"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    #[cfg(unix)]
    fn local_probe_resolves_cli_and_requests_json_only_after_online_runtime() {
        use super::super::discovery::DiscoveryContext;
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("telemetry-local-{}", std::process::id()));
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let program = bin.join("alphagsm");
        std::fs::write(&program, "#!/bin/sh\n[ \"$1\" = 'l4d2' ] || exit 2\nif [ \"$2\" = 'status' ]; then printf '%s\\n' 'Server is running as screen session is running';\nelif [ \"$2\" = 'info' ] && [ \"$3\" = '-j' ]; then printf '%s\\n' '{\"players\":2,\"max_players\":8,\"map\":\"c1m1_hotel\"}'; else exit 2; fi\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: root.clone(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: Some(bin.display().to_string()),
        };
        let report = inspect_local_with_context(&context, "l4d2");
        assert_eq!(report.state, "online");
        assert_eq!(report.player_count, Some(2));
        assert_eq!(report.map.as_deref(), Some("c1m1_hotel"));
        // A managed native runtime reads the stable configuration, even when
        // the CLI lives in an immutable version directory.
        std::fs::write(root.join("release.json"), "{}").unwrap();
        std::fs::write(root.join(".desktop-runtime.json"), "{}").unwrap();
        let config = root.join("alphagsm.conf");
        std::fs::write(&config, "[runtime]\nbackend=process\n").unwrap();
        let original = std::fs::read_to_string(&program).unwrap();
        std::fs::write(&program, original.replacen("#!/bin/sh\n", &format!("#!/bin/sh\n[ \"$ALPHAGSM_CONFIG_LOCATION\" = '{}' ] || exit 8\n", config.display()), 1)).unwrap();
        let mut managed = context;
        managed.env_system_config = Some(config.display().to_string());
        let report = inspect_local_with_context(&managed, "l4d2");
        assert_eq!(report.state, "online");
        assert_eq!(report.player_count, Some(2));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    #[cfg(unix)]
    fn bounded_probe_captures_large_output_without_pipe_deadlock() {
        let mut command = Command::new("sh");
        command.args(["-c", "head -c 32768 /dev/zero"]);
        let output = bounded_output(&mut command, Duration::from_secs(2)).unwrap();
        assert!(output.success);
        assert_eq!(output.stdout.len(), 32768);
    }

    #[test]
    #[cfg(unix)]
    fn bounded_probe_rejects_oversized_output() {
        let mut command = Command::new("sh");
        command.args(["-c", "head -c 1000000 /dev/zero"]);
        assert!(bounded_output(&mut command, Duration::from_secs(2)).is_err());
    }

    #[test]
    #[cfg(unix)]
    fn deadline_covers_pipe_holding_descendants_after_parent_exit() {
        let mut command = Command::new("sh");
        command.args(["-c", "sleep 60 & exit 0"]);
        let start = Instant::now();
        assert!(bounded_output(&mut command, Duration::from_millis(150)).is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    fn output(success: bool, code: i32, stdout: &str) -> Result<ProbeOutput, String> {
        Ok(ProbeOutput {
            success,
            exit_code: Some(code),
            stdout: stdout.as_bytes().to_vec(),
            stderr: String::new(),
        })
    }

    fn collect(outputs: Vec<Result<ProbeOutput, String>>) -> (ServerTelemetry, Vec<String>) {
        let mut outputs = VecDeque::from(outputs);
        let mut calls = Vec::new();
        let report = collect_telemetry(|operation| {
            calls.push(operation.to_string());
            outputs.pop_front().expect("unexpected game query")
        });
        (report, calls)
    }

    #[test]
    fn online_runtime_reads_only_allowlisted_game_fields_and_keeps_zero_players() {
        let (report, calls) = collect(vec![
            output(
                true,
                0,
                "Server is running as docker container is running\n",
            ),
            output(
                true,
                0,
                r#"{"players":0,"max_players":8,"map":"c1m1_hotel","password":"secret","rcon_password":"private"}"#,
            ),
        ]);
        assert_eq!(report.state, "online");
        assert_eq!(report.player_count, Some(0));
        assert_eq!(report.max_players, Some(8));
        assert_eq!(report.map.as_deref(), Some("c1m1_hotel"));
        assert!(report.checked_at > 0);
        assert_eq!(calls, ["status", "info"]);
        let serialized = serde_json::to_string(&report).unwrap();
        assert!(serialized.contains("\"playerCount\":0"));
        assert!(serialized.contains("\"checkedAt\":"));
        assert_eq!(
            serde_json::to_value(&report).unwrap()["runtimeRunning"],
            true
        );
        assert!(!serialized.contains("secret"));
        assert!(!serialized.contains("password"));
    }

    #[test]
    fn process_offline_output_does_not_query_docker_or_the_game() {
        for success in [false, true] {
            let (report, calls) = collect(vec![output(
                success,
                if success { 0 } else { 1 },
                "Server isn't running as no screen session\n",
            )]);
            assert_eq!(report.state, "offline");
            assert_eq!(report.player_count, None);
            assert_eq!(report.error, None);
            assert_eq!(
                serde_json::to_value(&report).unwrap()["runtimeRunning"],
                false
            );
            assert_eq!(calls, ["status"]);
        }
    }

    #[test]
    fn docker_offline_requires_a_successful_daemon_health_probe() {
        let (report, calls) = collect(vec![
            output(true, 0, "Server isn't running as no docker container\n"),
            output(true, 0, "26.1.0\n"),
        ]);
        assert_eq!(report.state, "offline");
        assert_eq!(report.error, None);
        assert_eq!(calls, ["status", "docker-health"]);
    }

    #[test]
    fn docker_offline_is_unavailable_when_daemon_health_fails_or_times_out() {
        for health in [
            output(false, 1, "password=private daemon inaccessible"),
            Err("private socket path".into()),
            output(false, 124, ""),
            output(true, 0, ""),
        ] {
            let (report, calls) = collect(vec![
                output(true, 0, "Server isn't running as no docker container\n"),
                health,
            ]);
            assert_eq!(report.state, "unavailable");
            assert_eq!(report.player_count, None);
            assert_eq!(report.map, None);
            assert!(report.error.is_some());
            assert_eq!(
                serde_json::to_value(&report).unwrap()["runtimeRunning"],
                false
            );
            assert!(!serde_json::to_string(&report).unwrap().contains("private"));
            assert_eq!(calls, ["status", "docker-health"]);
        }
    }

    #[test]
    fn remote_daemon_health_uses_only_static_docker_info_args_with_the_same_deadline() {
        let target =
            super::super::ssh_target::parse_ssh_target(super::super::ssh_target::SshTargetInput {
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
            .unwrap();
        let args =
            remote_probe_args(&target, Path::new("known_hosts"), "l4d2", "docker-health").unwrap();
        assert!(args.contains(&"StrictHostKeyChecking=yes".into()));
        assert!(args.contains(&"ConnectTimeout=10".into()));
        assert_eq!(args.last().unwrap(), "'timeout' '--signal=TERM' '--kill-after=0.5s' '5s' 'docker' 'info' '--format' '{{.ServerVersion}}'");
        assert!(remote_probe_args(&target, Path::new("known_hosts"), "l4d2", "shell").is_err());
    }

    #[test]
    fn unreachable_and_generic_command_errors_are_unavailable_and_private() {
        for response in [
            output(false, 255, "password=secret"),
            output(false, 1, "configuration failed secret"),
            output(true, 0, ""),
            Err("private stderr password=secret".into()),
        ] {
            let (report, calls) = collect(vec![response]);
            assert_eq!(report.state, "unavailable");
            assert!(report.error.is_some());
            assert!(!serde_json::to_string(&report).unwrap().contains("secret"));
            assert_eq!(calls, ["status"]);
        }
    }

    #[test]
    fn failed_or_timed_out_game_query_keeps_runtime_running_with_availability_unconfirmed() {
        for response in [
            output(false, 1, "private"),
            output(true, 0, "invalid JSON password=private"),
            output(
                true,
                0,
                r#"{"error":"private query failure","players":2,"map":"private"}"#,
            ),
            output(true, 0, "null"),
            output(true, 0, "[]"),
            Err("private query error".into()),
        ] {
            let (report, _) = collect(vec![
                output(true, 0, "Server is running as screen session is running\n"),
                response,
            ]);
            assert_eq!(report.state, "unavailable");
            assert_eq!(
                serde_json::to_value(&report).unwrap()["runtimeRunning"],
                true
            );
            assert_eq!(report.player_count, None);
            assert_eq!(report.map, None);
            assert!(report.error.is_some());
            assert!(!serde_json::to_string(&report).unwrap().contains("private"));
        }
    }

    #[test]
    fn successful_game_query_without_optional_counts_confirms_online() {
        let (report, calls) = collect(vec![
            output(
                true,
                0,
                "Server is running as docker container is running\n",
            ),
            output(true, 0, r#"{"protocol":"tcp","latency_ms":0.7}"#),
        ]);
        assert_eq!(report.state, "online");
        assert_eq!(
            serde_json::to_value(&report).unwrap()["runtimeRunning"],
            true
        );
        assert_eq!(report.player_count, None);
        assert_eq!(report.max_players, None);
        assert_eq!(report.map, None);
        assert_eq!(report.error, None);
        assert_eq!(calls, ["status", "info"]);
    }

    #[test]
    fn minecraft_query_field_names_are_normalized() {
        let (report, _) = collect(vec![
            output(true, 0, "Server is running as subprocess is running\n"),
            output(
                true,
                0,
                r#"{"players_online":3,"players_max":20,"map":" world "}"#,
            ),
        ]);
        assert_eq!(report.player_count, Some(3));
        assert_eq!(report.max_players, Some(20));
        assert_eq!(report.map.as_deref(), Some("world"));
    }

    #[test]
    fn http_and_voice_query_player_fields_are_normalized() {
        for json in [
            r#"{"protocol":"http_status","player_count":0}"#,
            r#"{"protocol":"ts3","clients_online":0,"max_clients":32}"#,
        ] {
            let (report, _) = collect(vec![
                output(
                    true,
                    0,
                    "Server is running as docker container is running\n",
                ),
                output(true, 0, json),
            ]);
            assert_eq!(report.player_count, Some(0));
            if json.contains("max_clients") {
                assert_eq!(report.max_players, Some(32));
            }
        }
    }

    #[test]
    fn check_timestamp_records_status_completion() {
        let mut completed_at = 0;
        let report = collect_telemetry(|_| {
            std::thread::sleep(Duration::from_millis(20));
            completed_at = now_millis();
            output(
                true,
                0,
                "Server isn't running as docker container is not running\n",
            )
        });
        assert!(report.checked_at >= completed_at);
    }

    #[test]
    #[cfg(unix)]
    fn actual_info_process_timeout_keeps_running_runtime_and_unconfirmed_availability() {
        let report = collect_telemetry(|operation| {
            if operation == "status" {
                return output(
                    true,
                    0,
                    "Server is running as docker container is running\n",
                );
            }
            let mut command = Command::new("sh");
            command.args(["-c", "sleep 60"]);
            bounded_output(&mut command, Duration::from_millis(100))
        });
        assert_eq!(report.state, "unavailable");
        assert_eq!(
            serde_json::to_value(&report).unwrap()["runtimeRunning"],
            true
        );
        assert_eq!(report.player_count, None);
        assert_eq!(report.max_players, None);
        assert_eq!(report.map, None);
        assert_eq!(
            report.error.as_deref(),
            Some("The server runtime is running; game availability could not be confirmed.")
        );
    }

    #[test]
    fn invalid_metadata_is_absent_rather_than_invented_zero_or_raw_data() {
        let (report, _) = collect(vec![
            output(
                true,
                0,
                "Server is running as docker container is running\n",
            ),
            output(
                true,
                0,
                r#"{"players":-1,"max_players":4294967296,"map":"unsafe\nvalue"}"#,
            ),
        ]);
        assert_eq!(report.player_count, None);
        assert_eq!(report.max_players, None);
        assert_eq!(report.map, None);
    }

    #[test]
    #[cfg(unix)]
    fn timeout_kills_and_reaps_a_child_and_its_process_group() {
        let path = std::env::temp_dir().join(format!("telemetry-timeout-{}", std::process::id()));
        let descendant_path = path.with_extension("child");
        let mut command = Command::new("sh");
        command
            .args([
                "-c",
                "printf '%s' \"$$\" > \"$1\"; sleep 60 & printf '%s' \"$!\" > \"$2\"; wait",
                "sh",
            ])
            .arg(&path)
            .arg(&descendant_path);
        use std::os::unix::process::CommandExt;
        command.process_group(0);
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id() as i32;
        let ready_deadline = Instant::now() + Duration::from_secs(3);
        let descendant: i32 = loop {
            if let Ok(Some(pid)) =
                std::fs::read_to_string(&descendant_path).map(|text| text.parse().ok())
            {
                break pid;
            }
            if Instant::now() >= ready_deadline {
                kill_and_reap(&mut child);
                panic!("probe fixture did not become ready");
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        let start = std::time::Instant::now();
        let result = supervise_probe(child, Duration::from_millis(150));
        assert!(result.is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
        assert_eq!(
            unsafe { libc::kill(pid, 0) },
            -1,
            "probe must have been reaped"
        );
        #[cfg(target_os = "linux")]
        {
            // Group SIGKILL delivery and descendant scheduling are asynchronous.
            // Wait for death, including a zombie awaiting init's reaper, while
            // still failing within a fixed deadline if the descendant survives.
            let deadline = Instant::now() + Duration::from_secs(1);
            loop {
                let Ok(stat) = std::fs::read_to_string(format!("/proc/{descendant}/stat")) else {
                    break;
                };
                let state = stat.rsplit_once(") ").unwrap().1.chars().next().unwrap();
                if matches!(state, 'Z' | 'X') {
                    break;
                }
                assert!(Instant::now() < deadline, "probe descendant is still executing: {state}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let deadline = Instant::now() + Duration::from_secs(1);
            while unsafe { libc::kill(descendant, 0) } == 0 && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(
                unsafe { libc::kill(descendant, 0) },
                -1,
                "probe descendant must not remain"
            );
        }
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(descendant_path);
    }

    #[test]
    #[cfg(unix)]
    fn a_classified_ssh_failure_is_the_telemetry_error() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("telemetry-fail-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let program = root.join("ssh");
        std::fs::write(
            &program,
            "#!/bin/sh\necho 'ssh: connect to host games.example port 22: Connection refused' >&2\nexit 255\n",
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let target =
            super::super::ssh_target::parse_ssh_target(super::super::ssh_target::SshTargetInput {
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
            .unwrap();

        let report = inspect_ssh(&program, &target, &root.join("known_hosts"), "l4d2");
        std::fs::remove_dir_all(&root).unwrap();

        assert_eq!(report.state, "unavailable");
        assert_eq!(
            report.error.as_deref(),
            Some("games.example refused the connection on port 22. Is SSH running there?")
        );
    }

    #[cfg(unix)]
    fn telemetry_error_for_exit_127(name: &str, stderr: &str) -> Option<String> {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("telemetry-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let diagnostics = root.join("stderr");
        std::fs::write(&diagnostics, stderr).unwrap();
        let program = root.join("ssh");
        std::fs::write(
            &program,
            format!("#!/bin/sh\ncat '{}' >&2\nexit 127\n", diagnostics.display()),
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let target =
            super::super::ssh_target::parse_ssh_target(super::super::ssh_target::SshTargetInput {
                id: "games".into(),
                name: "Games".into(),
                user: "operator".into(),
                host: "server.example.com".into(),
                port: None,
                identity_file: None,
                jump: None,
                remote_bin: None,
                remote_data_path: None,
                remote_api_port: None,
            })
            .unwrap();

        let report = inspect_ssh(&program, &target, &root.join("known_hosts"), "l4d2");
        std::fs::remove_dir_all(&root).unwrap();

        assert_eq!(report.state, "unavailable");
        report.error
    }

    #[test]
    #[cfg(unix)]
    fn a_missing_remote_binary_is_named_through_gnu_timeout() {
        let error = telemetry_error_for_exit_127(
            "no-bin",
            include_str!("../../tests/fixtures/ssh/timeout-missing-bin.err"),
        );
        assert_eq!(
            error.as_deref(),
            Some("/opt/alphagsm/alphagsm wasn't found on server.example.com. Set the full path in this machine's connection settings.")
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_node_without_gnu_timeout_is_told_so() {
        for stderr in [
            include_str!("../../tests/fixtures/ssh/no-timeout.err"),
            "sh: 1: timeout: not found\n",
            "zsh:1: command not found: timeout\n",
        ] {
            assert_eq!(
                telemetry_error_for_exit_127("no-timeout", stderr).as_deref(),
                Some("GNU timeout isn't available on server.example.com; status checks won't work until it's installed")
            );
        }
    }

    #[test]
    #[cfg(unix)]
    fn another_exit_127_keeps_the_generic_telemetry_error() {
        assert_eq!(
            telemetry_error_for_exit_127(
                "other-127",
                "env: 'python3': No such file or directory\n"
            )
            .as_deref(),
            Some("Runtime status is unavailable. Try refreshing shortly.")
        );
    }
}
