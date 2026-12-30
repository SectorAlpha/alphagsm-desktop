use super::catalog::LocalGameModule;
use super::ssh_failure::{classify_ssh_failure, SshError};
use super::ssh_inventory::DISCOVERY_DEADLINE;
use super::ssh_session::{
    capture_ssh_with_input, parse_framed, spawn_streaming_ssh, StreamOptions,
};
use super::ssh_target::{ssh_exec_args, SshTarget};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use tauri::Emitter;

const PRELUDE: &str = include_str!("ssh_provision_prelude.py");
const HELPER: &str = include_str!("ssh_provision_helper.py");
const FOLDER_GUARD: &str = include_str!("../../scripts/installation_folder_guard.py");
const CATALOG_OUTPUT_LIMIT: usize = 4 * 1_048_576;
const FRAME: &str = "ALPHAGSM-JSON:";

#[derive(Clone, Copy)]
pub enum ProvisionAction<'a> {
    Create {
        server_id: &'a str,
        module_id: &'a str,
        run_setup: bool,
        install_directory: Option<&'a str>,
    },
    Setup {
        server_id: &'a str,
        install_directory: Option<&'a str>,
    },
}

pub fn validate_provisioning_ids(server_id: &str, module_id: Option<&str>) -> Result<(), String> {
    validate_id(server_id, "Server id")?;
    if server_id.to_ascii_lowercase().ends_with(".secrets") {
        return Err("Server id must not end with '.secrets'; that suffix is reserved for server secret stores.".to_string());
    }
    if let Some(module_id) = module_id {
        validate_id(module_id, "Module id")?;
    }
    Ok(())
}

fn validate_id(value: &str, label: &str) -> Result<(), String> {
    let reserved = "all help create up down shell logs compose ps self-update version setup start stop restart kill activate deactivate status send message connect dump set backup restore wipe query info doctor list update";
    if !value
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        || value.bytes().all(|byte| byte.is_ascii_digit())
        || reserved
            .split_whitespace()
            .any(|word| word.eq_ignore_ascii_case(value))
    {
        return Err(format!("{label} must start with a letter or digit, contain only letters, digits, dots, underscores or hyphens, and must not be numeric or a reserved CLI word."));
    }
    Ok(())
}

pub fn validate_remote_install_directory(folder: &str) -> Result<(), String> {
    if !folder.starts_with('/') || folder.len() > 4096 || folder.chars().any(char::is_control) {
        return Err("Choose an absolute installation folder on this SSH node.".into());
    }
    Ok(())
}

/// The program sent to the node's `python3 -` on stdin. It holds its own source
/// as a literal (a JSON string is a valid Python one) because the helper may
/// restart itself under AlphaGSM's Python and stdin cannot be read twice.
fn helper_script() -> Vec<u8> {
    let source = Value::from(format!("{PRELUDE}\n{FOLDER_GUARD}\n{HELPER}"));
    format!(
        "_ALPHAGSM_SOURCE = {source}\nexec(compile(_ALPHAGSM_SOURCE, '<alphagsm-provision>', 'exec'))\n"
    )
    .into_bytes()
}

fn helper_argv(
    target: &SshTarget,
    mode: &str,
    server_id: &str,
    module_id: &str,
    run_setup: bool,
    install_directory: Option<&str>,
) -> Vec<String> {
    vec![
        "python3".into(),
        "-u".into(),
        // Not -I: that would hide packages AlphaGSM installed for this user.
        "-".into(),
        mode.into(),
        target.remote_bin.clone(),
        target.remote_data_path.clone(),
        server_id.into(),
        module_id.into(),
        run_setup.to_string(),
        install_directory.unwrap_or_default().into(),
    ]
}

pub fn default_remote_installation_folder(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
) -> Result<String, String> {
    let mut remote = vec!["timeout".into(), "--kill-after=0.5s".into(), "5s".into()];
    remote.extend(helper_argv(
        target,
        "installation-folder",
        "",
        "",
        false,
        None,
    ));
    let args = ssh_exec_args(target, known_hosts, &remote)?;
    let bytes = bounded_folder_discovery(
        Command::new(program).args(args),
        helper_script(),
        DISCOVERY_DEADLINE,
    )?;
    let value: Value = parse_framed(&String::from_utf8_lossy(&bytes), FRAME)
        .ok_or_else(|| "The SSH node returned an invalid installation folder.".to_string())?;
    let folder = value
        .get("folder")
        .and_then(Value::as_str)
        .ok_or_else(|| "The SSH node returned an invalid installation folder.".to_string())?;
    validate_remote_install_directory(folder)?;
    Ok(folder.into())
}

fn bounded_folder_discovery(
    command: &mut Command,
    input: Vec<u8>,
    limit: Duration,
) -> Result<Vec<u8>, String> {
    super::runtime_paths::configure_background_command(command);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "The SSH installation folder could not be inspected.".to_string())?;
    let mut stdin = child.stdin.take().expect("piped helper input");
    // From a thread, so a process that never reads cannot outlast the deadline.
    std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let pipe = child.stdout.take().expect("piped folder discovery");
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = pipe.take(8193).read_to_end(&mut bytes).map(|_| bytes);
        let _ = sender.send(result);
    });
    let deadline = Instant::now() + limit;
    let mut bytes = None;
    let mut status = None;
    loop {
        if bytes.is_none() {
            match receiver.try_recv() {
                Ok(Ok(output)) if output.len() <= 8192 => bytes = Some(output),
                Ok(_) | Err(std::sync::mpsc::TryRecvError::Disconnected) => break,
                Err(std::sync::mpsc::TryRecvError::Empty) => {}
            }
        }
        if status.is_none() {
            match child.try_wait() {
                Ok(result) => status = result,
                Err(_) => break,
            }
        }
        if let (Some(status), Some(bytes)) = (status, bytes.as_mut()) {
            if status.success() {
                return Ok(std::mem::take(bytes));
            }
            break;
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        super::runtime_paths::configure_background_command(&mut command);
        if let Ok(mut cleanup) = command
            .args(["/F", "/T", "/PID", &child.id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            let deadline = Instant::now() + Duration::from_millis(250);
            while matches!(cleanup.try_wait(), Ok(None)) && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            let _ = cleanup.kill();
            let _ = cleanup.wait();
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("The SSH installation folder could not be inspected. Check node connectivity and try again.".into())
}

pub fn list_remote_game_modules(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
) -> Result<Vec<LocalGameModule>, SshError> {
    let args = ssh_exec_args(
        target,
        known_hosts,
        &helper_argv(target, "catalog", "", "", false, None),
    )?;
    let output = capture_ssh_with_input(
        program,
        &args,
        Some(&helper_script()),
        target,
        DISCOVERY_DEADLINE,
        CATALOG_OUTPUT_LIMIT,
    )?;
    if !output.status.success() {
        let diagnostic = String::from_utf8_lossy(&output.stderr).trim().to_string();
        // Only ssh's own failures (255 or a signal). A 127 here means the remote
        // python3 is missing, which the connection settings cannot point elsewhere.
        if matches!(output.status.code(), Some(255) | None) {
            if let Some(failure) =
                classify_ssh_failure(output.status.code(), &diagnostic, target, false)
            {
                return Err(failure.knowing_trusted_keys(known_hosts, target).into());
            }
        }
        return Err(SshError::Other(if diagnostic.is_empty() {
            "Remote AlphaGSM module catalog discovery failed.".into()
        } else {
            diagnostic
        }));
    }
    let entries: Vec<LocalGameModule> =
        parse_framed(&String::from_utf8_lossy(&output.stdout), FRAME).ok_or_else(|| {
            "Remote AlphaGSM module catalog returned an invalid response.".to_string()
        })?;
    for entry in &entries {
        validate_id(&entry.id, "Module id")?;
    }
    Ok(entries)
}

pub fn stream_remote_provision(
    app: tauri::AppHandle,
    job_id: String,
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
    action: ProvisionAction<'_>,
) -> Result<(), String> {
    stream_remote_provision_emitting(
        move |event, payload| {
            let _ = app.emit(event, payload);
        },
        job_id,
        program,
        target,
        known_hosts,
        action,
    )
}

pub fn stream_remote_provision_emitting<F>(
    emit: F,
    job_id: String,
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
    action: ProvisionAction<'_>,
) -> Result<(), String>
where
    F: Fn(&str, Value) + Clone + Send + 'static,
{
    let (mode, server_id, module_id, run_setup, install_directory) = match action {
        ProvisionAction::Create {
            server_id,
            module_id,
            run_setup,
            install_directory,
        } => {
            validate_provisioning_ids(server_id, Some(module_id))?;
            ("create", server_id, module_id, run_setup, install_directory)
        }
        ProvisionAction::Setup {
            server_id,
            install_directory,
        } => {
            validate_provisioning_ids(server_id, None)?;
            ("setup", server_id, "", false, install_directory)
        }
    };
    if let Some(folder) = install_directory {
        validate_remote_install_directory(folder)?;
    }
    let args = ssh_exec_args(
        target,
        known_hosts,
        &helper_argv(
            target,
            mode,
            server_id,
            module_id,
            run_setup,
            install_directory,
        ),
    )?;
    let mut preview = vec![quote(&target.remote_bin), quote(server_id), quote(mode)];
    if mode == "create" {
        preview.push(quote(module_id));
    }
    if mode == "setup" || run_setup {
        if mode == "create" {
            preview.push(quote("setup"));
        }
        preview.push(quote("--noask"));
    }
    if let Some(folder) = install_directory {
        preview.push(format!("(installation folder: {})", quote(folder)));
    }
    emit(
        "job:line",
        json!({"jobId": job_id, "line": format!("SSH {}@{}:{}: {}", target.user, target.host, target.port, preview.join(" ")), "stream": "stdout"}),
    );
    let result = spawn_streaming_ssh(
        emit.clone(),
        job_id.clone(),
        program.to_path_buf(),
        args,
        // The helper needs python3, so its 127 is not a missing AlphaGSM path.
        StreamOptions {
            target: target.clone(),
            cancellable: true,
            classify_remote_status: false,
            known_hosts: known_hosts.to_path_buf(),
            input: Some(helper_script()),
        },
    );
    if let Err(error) = &result {
        // A preview has already made this a visible job. Synchronous spawn
        // errors still need one terminal event for listeners and job history.
        emit(
            "job:line",
            json!({"jobId": job_id, "line": format!("Failed to start SSH provisioning: {error}"), "stream": "stderr"}),
        );
        emit("job:finish", json!({"jobId": job_id, "exitCode": 1}));
    }
    result
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::alphagsm::ssh_failure::SshFailure;
    use crate::alphagsm::ssh_target::{parse_ssh_target, SshTargetInput};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn ssh_default_folder_is_home_based_and_uses_fixed_bounded_trusted_probe() {
        let (root, program, target) = fixture("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/args\"\nprintf '%s\\n' 'Welcome!' 'ALPHAGSM-JSON:{\"folder\":\"/home/operator/AlphaGSM/servers\"}' 'logout'\n");
        let folder =
            default_remote_installation_folder(&program, &target, &root.join("known_hosts"))
                .unwrap();
        assert_eq!(folder, "/home/operator/AlphaGSM/servers");
        let args = fs::read_to_string(root.join("args")).unwrap();
        assert!(args.contains("StrictHostKeyChecking=yes"));
        assert!(args.contains("'timeout' '--kill-after=0.5s' '5s' 'python3'"));
        assert!(args.contains("'installation-folder'"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ssh_folder_discovery_deadline_kills_and_reaps_its_child() {
        let (root, program, _) =
            fixture("#!/bin/sh\nprintf '%s' \"$$\" > \"$(dirname \"$0\")/pid\"\nsleep 60\n");
        let began = Instant::now();
        assert!(bounded_folder_discovery(
            &mut Command::new(&program),
            helper_script(),
            Duration::from_millis(100)
        )
        .is_err());
        assert!(began.elapsed() < Duration::from_secs(2));
        let pid: i32 = fs::read_to_string(root.join("pid"))
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        fs::remove_dir_all(root).unwrap();
    }

    fn fixture(script: &str) -> (PathBuf, PathBuf, SshTarget) {
        static SEQUENCE: AtomicUsize = AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "alphagsm-provision-{}-{}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).unwrap();
        let program = root.join("ssh");
        fs::write(&program, script).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        let target = parse_ssh_target(SshTargetInput {
            id: "node-1".into(),
            name: "Node 1".into(),
            user: "ubuntu".into(),
            host: "games.example".into(),
            port: Some(2222),
            identity_file: None,
            jump: None,
            remote_bin: Some("/home/ubuntu/.local/bin/alphagsm".into()),
            remote_data_path: Some(".alphagsm/conf".into()),
            remote_api_port: None,
        })
        .unwrap();
        (root, program, target)
    }

    #[test]
    fn ssh_provision_rejects_cli_selectors_and_invalid_ids_before_spawn() {
        for bad in [
            "",
            ".",
            "..",
            "../escape",
            "-help",
            "12",
            "all",
            "self-update",
            "START",
            "a\n",
            "a/b",
            "bad id",
        ] {
            assert!(
                validate_provisioning_ids(bad, Some("tf2")).is_err(),
                "server {bad:?}"
            );
            assert!(
                validate_provisioning_ids("new-01", Some(bad)).is_err(),
                "module {bad:?}"
            );
        }
        assert!(validate_provisioning_ids("game_01.one", Some("minecraft.vanilla")).is_ok());
        let (root, program, target) = fixture("#!/bin/sh\ntouch \"$(dirname \"$0\")/spawned\"\n");
        let result = stream_remote_provision_emitting(
            |_, _| {},
            "job-1".into(),
            &program,
            &target,
            &root.join("known_hosts"),
            ProvisionAction::Create {
                server_id: "--help",
                module_id: "tf2",
                run_setup: true,
                install_directory: None,
            },
        );
        assert!(result.unwrap_err().starts_with("Server id"));
        assert!(!root.join("spawned").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ssh_provision_rejects_server_secret_store_suffix_before_spawn() {
        let (root, program, target) = fixture("#!/bin/sh\ntouch \"$(dirname \"$0\")/spawned\"\n");
        for server_id in ["game.secrets", "game.SECRETS", "game.SeCrEtS"] {
            for action in [
                ProvisionAction::Create {
                    server_id,
                    module_id: "tf2",
                    run_setup: true,
                    install_directory: None,
                },
                ProvisionAction::Setup {
                    server_id,
                    install_directory: None,
                },
            ] {
                let error = stream_remote_provision_emitting(
                    |_, _| panic!("invalid server id emitted a job event"),
                    "job-secret-suffix".into(),
                    &program,
                    &target,
                    &root.join("known_hosts"),
                    action,
                )
                .unwrap_err();
                assert!(error.starts_with("Server id"), "{error}");
                assert!(!root.join("spawned").exists());
            }
        }
        assert!(validate_provisioning_ids("game.foo", Some("module.secrets")).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ssh_provision_catalog_uses_fixed_quoted_helper_and_strict_saved_destination() {
        let (root, program, target) = fixture("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/args\"\nprintf '%s\\n' 'Welcome!' 'ALPHAGSM-JSON:[{\"id\":\"tf2\",\"displayName\":\"Tf2\",\"namespace\":null,\"aliases\":[\"teamfortress2\"],\"supported\":true,\"disabledReason\":null}]' 'logout'\n");
        let modules =
            list_remote_game_modules(&program, &target, &root.join("known_hosts")).unwrap();
        assert_eq!(modules[0].id, "tf2");
        assert_eq!(modules[0].aliases, vec!["teamfortress2"]);
        let args = fs::read_to_string(root.join("args")).unwrap();
        assert!(args.contains("StrictHostKeyChecking=yes"));
        assert!(args.contains("BatchMode=yes"));
        assert!(args.contains("ubuntu@games.example\n--\n'python3' '-u' '-' 'catalog'"));
        assert!(args.contains(
            "'catalog' '/home/ubuntu/.local/bin/alphagsm' '.alphagsm/conf' '' '' 'false'"
        ));
        assert!(args.contains("2222"));
        assert!(!args.lines().any(|arg| arg == "sh" || arg == "-c"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ssh_provision_catalog_keeps_host_key_failure_diagnostic() {
        let (root, program, target) =
            fixture("#!/bin/sh\nprintf '%s\\n' 'Host key verification failed.' >&2\nexit 255\n");
        let error =
            list_remote_game_modules(&program, &target, &root.join("known_hosts")).unwrap_err();
        assert!(
            matches!(
                error,
                SshError::Failure(SshFailure::HostKeyUnknown { .. })
            ),
            "{error}"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ssh_provision_catalog_with_a_broken_frame_is_an_error_not_a_panic() {
        let (root, program, target) =
            fixture("#!/bin/sh\nprintf '%s\\n' 'ALPHAGSM-JSON:[{' 'motd'\n");
        let error =
            list_remote_game_modules(&program, &target, &root.join("known_hosts")).unwrap_err();
        assert_eq!(
            error.to_string(),
            "Remote AlphaGSM module catalog returned an invalid response."
        );
        fs::remove_dir_all(root).unwrap();
    }

    /// Runs the real helper, delivered on stdin as ssh would deliver it.
    #[test]
    fn ssh_provision_helper_runs_from_stdin() {
        let (root, program, target) = fixture(
            "#!/bin/sh\necho banner\nHOME=/srv/operator exec python3 -u - installation-folder '' '' '' '' false\n",
        );
        assert!(helper_script().is_ascii());
        assert_eq!(
            default_remote_installation_folder(&program, &target, &root.join("known_hosts"))
                .unwrap(),
            "/srv/operator/AlphaGSM/servers"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ssh_provision_streaming_sends_the_helper_on_stdin() {
        let (events, _) = stream_events(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/args\"\nhead -n 1 | cut -c 1-20\ncat > /dev/null\n",
            true,
        );
        assert!(events
            .iter()
            .any(|(_, payload)| payload["line"] == "_ALPHAGSM_SOURCE = \""));
    }

    fn stream_events(script: &str, setup: bool) -> (Vec<(String, Value)>, String) {
        let (root, program, target) = fixture(script);
        let (sender, receiver) = mpsc::channel();
        let action = if setup {
            ProvisionAction::Setup {
                server_id: "new-01",
                install_directory: None,
            }
        } else {
            ProvisionAction::Create {
                server_id: "new-01",
                module_id: "tf2",
                run_setup: true,
                install_directory: None,
            }
        };
        stream_remote_provision_emitting(
            move |event, payload| {
                sender.send((event.to_string(), payload)).unwrap();
            },
            "job-1".into(),
            &program,
            &target,
            &root.join("known_hosts"),
            action,
        )
        .unwrap();
        let mut events = Vec::new();
        while let Ok(event) = receiver.recv_timeout(Duration::from_secs(5)) {
            events.push(event);
        }
        let args = fs::read_to_string(root.join("args")).unwrap();
        fs::remove_dir_all(root).unwrap();
        (events, args)
    }

    #[test]
    fn ssh_provision_streams_output_and_one_finish_without_source_in_preview() {
        let (events, args) = stream_events("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/args\"\nprintf '%s\\n' 'registered'\nprintf '%s\\n' 'setup failed' >&2\nexit 7\n", false);
        let finish: Vec<_> = events
            .iter()
            .filter(|(event, _)| event == "job:finish")
            .collect();
        assert_eq!(finish.len(), 1);
        assert_eq!(finish[0].1["exitCode"], 7);
        assert!(events.iter().any(|(event, payload)| event == "job:line"
            && payload["line"] == "registered"
            && payload["stream"] == "stdout"));
        assert!(events.iter().any(|(event, payload)| event == "job:line"
            && payload["line"] == "setup failed"
            && payload["stream"] == "stderr"));
        let preview = events[0].1["line"].as_str().unwrap();
        assert!(preview.contains("'new-01' 'create' 'tf2' 'setup' '--noask'"));
        assert!(!preview.contains("import "));
        assert!(events
            .iter()
            .all(|(_, payload)| payload["jobId"] == "job-1"));
        assert!(args.contains(
            "'create' '/home/ubuntu/.local/bin/alphagsm' '.alphagsm/conf' 'new-01' 'tf2' 'true'"
        ));
    }

    #[test]
    fn ssh_provision_setup_is_narrow_and_signal_exit_is_failure() {
        let (events, args) = stream_events(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/args\"\nkill -TERM $$\n",
            true,
        );
        let finish: Vec<_> = events
            .iter()
            .filter(|(event, _)| event == "job:finish")
            .collect();
        assert_eq!(finish.len(), 1);
        assert_eq!(finish[0].1["exitCode"], 1);
        assert!(events[0].1["line"]
            .as_str()
            .unwrap()
            .contains("'new-01' 'setup' '--noask'"));
        assert!(args.contains(
            "'setup' '/home/ubuntu/.local/bin/alphagsm' '.alphagsm/conf' 'new-01' '' 'false'"
        ));
    }

    #[test]
    fn ssh_provision_spawn_failure_finishes_the_already_previewed_job_once() {
        let (root, program, target) = fixture("#!/bin/sh\nexit 0\n");
        fs::set_permissions(&program, fs::Permissions::from_mode(0o600)).unwrap();
        let (sender, receiver) = mpsc::channel();
        let error = stream_remote_provision_emitting(
            move |event, payload| {
                sender.send((event.to_string(), payload)).unwrap();
            },
            "job-spawn-failure".into(),
            &program,
            &target,
            &root.join("known_hosts"),
            ProvisionAction::Setup {
                server_id: "new-01",
                install_directory: None,
            },
        )
        .unwrap_err();
        assert!(
            error.to_lowercase().contains("permission denied"),
            "{error}"
        );
        let events: Vec<_> = receiver.try_iter().collect();
        assert_eq!(events.len(), 3, "{events:?}");
        assert_eq!(events[0].0, "job:line");
        assert!(events[0].1["line"]
            .as_str()
            .unwrap()
            .contains("'new-01' 'setup' '--noask'"));
        assert_eq!(events[1].0, "job:line");
        assert_eq!(events[1].1["stream"], "stderr");
        assert!(events[1].1["line"].as_str().unwrap().contains(&error));
        assert_eq!(events[2].0, "job:finish");
        assert_eq!(events[2].1["exitCode"], 1);
        assert_eq!(
            events
                .iter()
                .filter(|(event, _)| event == "job:finish")
                .count(),
            1
        );
        assert!(events
            .iter()
            .all(|(_, payload)| payload["jobId"] == "job-spawn-failure"));
        fs::remove_dir_all(root).unwrap();
    }
}
