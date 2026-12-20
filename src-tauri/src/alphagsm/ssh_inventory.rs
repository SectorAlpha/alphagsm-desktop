use super::ssh_target::{ssh_bounded_exec_args, SshTarget};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

const SCRIPT: &str = include_str!("ssh_inventory_helper.py");
const OUTPUT_LIMIT: usize = 131_072;

pub fn list_remote_server_modules(
    program: &Path,
    target: &SshTarget,
    known_hosts: &Path,
) -> Result<BTreeMap<String, String>, String> {
    let remote = vec![
        "timeout".into(),
        "--kill-after=0.5s".into(),
        "4s".into(),
        "python3".into(),
        "-I".into(),
        "-B".into(),
        "-c".into(),
        SCRIPT.into(),
        target.remote_data_path.clone(),
    ];
    let args = ssh_bounded_exec_args(target, known_hosts, &remote)?;
    let output = capture(Command::new(program).args(args), Duration::from_secs(5))?;
    if !output.status.success() {
        return Err("Remote game metadata is unavailable.".into());
    }
    let value: Value = serde_json::from_slice(&output.stdout)
        .map_err(|_| "Remote game metadata is unavailable.")?;
    let rows = value
        .as_array()
        .ok_or("Remote game metadata is unavailable.")?;
    let mut modules = BTreeMap::new();
    for row in rows.iter().take(512) {
        let Some(server_id) = row.get("serverId").and_then(Value::as_str) else {
            continue;
        };
        let Some(module_id) = row.get("moduleId").and_then(Value::as_str) else {
            continue;
        };
        if portable_id(server_id, 64)
            && !server_id.ends_with(".secrets")
            && portable_id(module_id, 128)
        {
            modules.insert(server_id.into(), module_id.into());
        }
    }
    Ok(modules)
}

fn portable_id(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
}

pub fn capture(command: &mut Command, limit: Duration) -> Result<Output, String> {
    super::runtime_paths::configure_background_command(command);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "SSH server discovery could not start.".to_string())?;
    let (sender, receiver) = std::sync::mpsc::channel();
    let pipes: Vec<Box<dyn Read + Send>> = vec![
        Box::new(child.stdout.take().expect("piped discovery stdout")),
        Box::new(child.stderr.take().expect("piped discovery stderr")),
    ];
    for (index, pipe) in pipes.into_iter().enumerate() {
        let sender = sender.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let result = pipe
                .take(OUTPUT_LIMIT as u64 + 1)
                .read_to_end(&mut bytes)
                .map(|_| bytes);
            let _ = sender.send((index, result));
        });
    }
    drop(sender);
    let mut streams: [Option<Vec<u8>>; 2] = [None, None];
    let mut status = None;
    let deadline = Instant::now() + limit;
    loop {
        match receiver.try_recv() {
            Ok((index, Ok(bytes))) if bytes.len() <= OUTPUT_LIMIT => streams[index] = Some(bytes),
            Ok(_) => break,
            Err(
                std::sync::mpsc::TryRecvError::Empty | std::sync::mpsc::TryRecvError::Disconnected,
            ) => {}
        }
        if status.is_none() {
            match child.try_wait() {
                Ok(result) => status = result,
                Err(_) => break,
            }
        }
        if let Some(status) = status {
            if streams.iter().all(Option::is_some) {
                return Ok(Output {
                    status,
                    stdout: streams[0].take().unwrap(),
                    stderr: streams[1].take().unwrap(),
                });
            }
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    terminate(&mut child);
    Err("SSH server discovery timed out or returned too much output.".into())
}

fn terminate(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        let mut cleanup = Command::new("taskkill");
        super::runtime_paths::configure_background_command(&mut cleanup);
        if let Ok(mut process) = cleanup
            .args(["/F", "/T", "/PID", &child.id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            let deadline = Instant::now() + Duration::from_millis(250);
            while matches!(process.try_wait(), Ok(None)) && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            let _ = process.kill();
            let _ = process.wait();
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(unix)]
    fn metadata_is_normalized_and_private_fields_never_leave_the_probe() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("ssh-modules-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let program = root.join("ssh");
        std::fs::write(&program, "#!/bin/sh\nprintf '%s' '[{\"serverId\":\"l4d2\",\"moduleId\":\"l4d2server\",\"password\":\"private\"},{\"serverId\":\"mc\",\"moduleId\":\"minecraft.paper\"},{\"serverId\":\"bad\",\"moduleId\":\"../../private\"}]'\n").unwrap();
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
        let modules =
            list_remote_server_modules(&program, &target, &root.join("known_hosts")).unwrap();
        assert_eq!(modules.get("l4d2").map(String::as_str), Some("l4d2server"));
        assert_eq!(
            modules.get("mc").map(String::as_str),
            Some("minecraft.paper")
        );
        assert!(!format!("{modules:?}").contains("private"));
        let _ = std::fs::remove_dir_all(root);
    }
    #[test]
    #[cfg(unix)]
    fn discovery_deadline_includes_pipe_holding_descendants() {
        let mut command = Command::new("sh");
        command.args(["-c", "sleep 60 & exit 0"]);
        let start = Instant::now();
        assert!(capture(&mut command, Duration::from_millis(100)).is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
    }
    #[test]
    #[cfg(unix)]
    fn capture_preserves_exit_status_and_both_streams_for_existing_listing_errors() {
        let mut command = Command::new("sh");
        command.args(["-c", "printf ready; printf untrusted >&2; exit 255"]);
        let output = capture(&mut command, Duration::from_secs(1)).unwrap();
        assert_eq!(output.status.code(), Some(255));
        assert_eq!(output.stdout, b"ready");
        assert_eq!(output.stderr, b"untrusted");
    }
}
