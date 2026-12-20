use super::catalog::LocalGameModule;
use super::ssh_session::spawn_streaming_ssh;
use super::ssh_target::{ssh_bounded_exec_args, SshTarget};
use serde_json::{json, Value};
use std::io::ErrorKind;
use std::path::Path;
use std::process::{Command, Stdio};
use tauri::Emitter;

const HELPER: &str = include_str!("ssh_provision_helper.py");

#[derive(Clone, Copy)]
pub enum ProvisionAction<'a> {
    Create {
        server_id: &'a str,
        module_id: &'a str,
        run_setup: bool,
    },
    Setup {
        server_id: &'a str,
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

fn helper_argv(
    target: &SshTarget,
    mode: &str,
    server_id: &str,
    module_id: &str,
    run_setup: bool,
) -> Vec<String> {
    vec![
        "python3".into(),
        "-u".into(),
        "-c".into(),
        HELPER.into(),
        mode.into(),
        target.remote_bin.clone(),
        target.remote_data_path.clone(),
        server_id.into(),
        module_id.into(),
        run_setup.to_string(),
    ]
}

pub fn list_remote_game_modules(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
) -> Result<Vec<LocalGameModule>, String> {
    let args = ssh_bounded_exec_args(
        target,
        known_hosts,
        &helper_argv(target, "catalog", "", "", false),
    )?;
    let output = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| {
            if error.kind() == ErrorKind::NotFound {
                "OpenSSH client was not found. Install the ssh client and try the node again."
                    .to_string()
            } else {
                format!("Could not run SSH catalog discovery: {error}")
            }
        })?;
    if !output.status.success() {
        let diagnostic = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if diagnostic.is_empty() {
            "Remote AlphaGSM module catalog discovery failed.".into()
        } else {
            diagnostic
        });
    }
    let entries: Vec<LocalGameModule> = serde_json::from_slice(&output.stdout)
        .map_err(|_| "Remote AlphaGSM module catalog returned an invalid response.".to_string())?;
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
    let (mode, server_id, module_id, run_setup) = match action {
        ProvisionAction::Create {
            server_id,
            module_id,
            run_setup,
        } => {
            validate_provisioning_ids(server_id, Some(module_id))?;
            ("create", server_id, module_id, run_setup)
        }
        ProvisionAction::Setup { server_id } => {
            validate_provisioning_ids(server_id, None)?;
            ("setup", server_id, "", false)
        }
    };
    let args = ssh_bounded_exec_args(
        target,
        known_hosts,
        &helper_argv(target, mode, server_id, module_id, run_setup),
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
    emit(
        "job:line",
        json!({"jobId": job_id, "line": format!("SSH {}@{}:{}: {}", target.user, target.host, target.port, preview.join(" ")), "stream": "stdout"}),
    );
    // Keep legacy streaming semantics untouched; a signal/wait failure cannot
    // mean success for these new provisioning jobs.
    let emit_stream = emit.clone();
    let result = spawn_streaming_ssh(
        move |event, mut payload| {
            if event == "job:finish" && payload["exitCode"].is_null() {
                payload["exitCode"] = json!(1);
            }
            emit_stream(event, payload);
        },
        job_id.clone(),
        program.to_path_buf(),
        args,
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
    use crate::alphagsm::ssh_target::{parse_ssh_target, SshTargetInput};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;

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
                },
                ProvisionAction::Setup { server_id },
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
        let (root, program, target) = fixture("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/args\"\nprintf '%s\\n' '[{\"id\":\"tf2\",\"displayName\":\"Tf2\",\"namespace\":null,\"aliases\":[\"teamfortress2\"],\"supported\":true,\"disabledReason\":null}]'\n");
        let modules =
            list_remote_game_modules(&program, &target, &root.join("known_hosts")).unwrap();
        assert_eq!(modules[0].id, "tf2");
        assert_eq!(modules[0].aliases, vec!["teamfortress2"]);
        let args = fs::read_to_string(root.join("args")).unwrap();
        assert!(args.contains("StrictHostKeyChecking=yes"));
        assert!(args.contains("BatchMode=yes"));
        assert!(args.contains("ubuntu@games.example\n--\n'python3' '-u' '-c' "));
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
        assert!(error.contains("Host key"), "{error}");
        fs::remove_dir_all(root).unwrap();
    }

    fn stream_events(script: &str, setup: bool) -> (Vec<(String, Value)>, String) {
        let (root, program, target) = fixture(script);
        let (sender, receiver) = mpsc::channel();
        let action = if setup {
            ProvisionAction::Setup {
                server_id: "new-01",
            }
        } else {
            ProvisionAction::Create {
                server_id: "new-01",
                module_id: "tf2",
                run_setup: true,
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
