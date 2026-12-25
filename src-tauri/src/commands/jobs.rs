use crate::alphagsm::actions::{
    run_server_command, LocalServerCommandResult, MirroredServerCommand,
};
use crate::alphagsm::console::resolve_alphagsm_executable;
use crate::alphagsm::discovery::DiscoveryContext;
use crate::alphagsm::runner::{read_output_lines, RunnerFinishEvent, RunnerLineEvent};
use serde::Serialize;
use serde_json::Value;
use std::io::{BufReader, Read};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::Emitter;

pub const JOB_LINE_EVENT: &str = "job:line";
pub const JOB_FINISH_EVENT: &str = "job:finish";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobCommandResult {
    pub job_id: String,
    pub server_id: String,
    pub command: String,
    pub result: LocalServerCommandResult,
}

/// Run a server command and return the result tagged with a job ID.
/// This is the primary entry point for tracked job execution.
#[tauri::command]
pub async fn run_local_server_job(
    job_id: String,
    server_id: String,
    command: String,
) -> Result<JobCommandResult, String> {
    super::blocking(move || {
        let result = run_server_command(&server_id, &command, None, None)?;
        Ok(JobCommandResult {
            job_id,
            server_id,
            command,
            result,
        })
    })
    .await
}

/// Stop a running local job. Unix sends SIGTERM to the AlphaGSM CLI's process group, then
/// SIGKILL after 5 s; Windows ends the CLI's process tree. Start and restart are refused.
/// The job's `job:finish` event then carries `cancelled: true`.
#[tauri::command]
pub async fn cancel_local_job(job_id: String) -> Result<(), String> {
    super::blocking(move || super::job_state::cancel(&job_id)).await
}

/// Shared helper: spawn an alphagsm process and stream its output as Tauri events.
/// Emits `job:line` for each stdout/stderr line and `job:finish` when the process exits.
/// Returns immediately; the process runs on background threads.
pub(crate) fn spawn_streaming_process(
    app: tauri::AppHandle,
    job_id: String,
    executable: PathBuf,
    args: Vec<String>,
    held_lock: Option<std::fs::File>,
    cancellable: bool,
) -> Result<(), String> {
    let server_id = args.first().cloned().unwrap_or_default();
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let mut command = Command::new(executable);
    crate::alphagsm::runtime_paths::configure_local_cli_command(&mut command, &context);
    command.args(args);
    spawn_streaming_process_for_target(app, job_id, command, held_lock, &server_id, cancellable)
}

pub(crate) fn spawn_streaming_process_for_target(
    app: tauri::AppHandle,
    job_id: String,
    command: Command,
    held_lock: Option<std::fs::File>,
    server_id: &str,
    cancellable: bool,
) -> Result<(), String> {
    spawn_streaming_prepared_command(app, job_id, command, held_lock, server_id, cancellable)
}

fn spawn_streaming_prepared_command(
    app: tauri::AppHandle,
    job_id: String,
    command: Command,
    held_lock: Option<std::fs::File>,
    server_id: &str,
    cancellable: bool,
) -> Result<(), String> {
    let emit = move |event: &str, payload: Value| {
        let _ = app.emit(event, payload);
    };
    run_streaming_job(emit, job_id, command, held_lock, server_id, cancellable)
}

/// Puts the AlphaGSM CLI in a new process group so cancel can reach the helpers it starts
/// (Python, SteamCMD wrappers) without touching the desktop app. Game servers are not in it:
/// AlphaGSM starts them in their own session (screen, tmux, its supervisor) or in Docker.
fn isolate_process_group(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(not(unix))]
    let _ = command;
}

fn run_streaming_job<F>(
    emit: F,
    job_id: String,
    mut command: Command,
    held_lock: Option<std::fs::File>,
    server_id: &str,
    cancellable: bool,
) -> Result<(), String>
where
    F: Fn(&str, Value) + Clone + Send + 'static,
{
    let operation_lock = match held_lock {
        Some(lock) => lock,
        None => {
            let context = DiscoveryContext::from_system().map_err(|e| e.to_string())?;
            crate::alphagsm::operation_lock::lock_server_operation(&context, server_id)?
        }
    };
    super::job_state::start(&job_id, Some(format!("server:{server_id}")))?;
    isolate_process_group(&mut command);
    let child_result = command
        .stdin(Stdio::from(operation_lock))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match child_result {
        Ok(child) => child,
        Err(error) => {
            super::job_state::finish(&job_id, Some(1));
            return Err(format!("Failed to start the server operation: {error}"));
        }
    };

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let process = super::job_state::JobProcess::new(child, cancellable);
    super::job_state::attach(&job_id, std::sync::Arc::clone(&process));
    let jid = job_id;

    std::thread::spawn(move || {
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let mut readers = 0;
        let pipes: [(Option<Box<dyn Read + Send>>, &'static str); 2] = [
            (stdout_pipe.map(|pipe| Box::new(pipe) as Box<dyn Read + Send>), "stdout"),
            (stderr_pipe.map(|pipe| Box::new(pipe) as Box<dyn Read + Send>), "stderr"),
        ];
        for (pipe, stream) in pipes {
            let Some(pipe) = pipe else { continue };
            readers += 1;
            let emit = emit.clone();
            let job_id = jid.clone();
            let done = done_tx.clone();
            std::thread::spawn(move || {
                let _ = read_output_lines(BufReader::new(pipe), |line, replace| {
                    super::job_state::update(&job_id, line.clone(), stream, replace);
                    emit(
                        JOB_LINE_EVENT,
                        serde_json::to_value(RunnerLineEvent {
                            job_id: job_id.clone(),
                            line,
                            stream: stream.to_string(),
                            replace,
                        })
                        .unwrap_or(Value::Null),
                    );
                });
                let _ = done.send(());
            });
        }
        drop(done_tx);

        // Poll rather than block in wait(), so cancel can signal the child while it is unreaped.
        let exit_code = loop {
            match process.try_wait() {
                Ok(Some(status)) => break status.code(),
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => break None,
            }
        };
        // Read after exit: a job that exits on its own during the grace period is still
        // cancelled, and one that finished before cancel was asked is not.
        let cancelled = process.cancel_requested();
        for _ in 0..readers {
            if cancelled {
                // A cancelled job's leftover helpers may hold the pipes open; do not wait on them.
                if done_rx.recv_timeout(Duration::from_secs(1)).is_err() {
                    break;
                }
            } else if done_rx.recv().is_err() {
                break;
            }
        }

        super::job_state::finish_job(&jid, exit_code, cancelled);
        emit(
            JOB_FINISH_EVENT,
            serde_json::to_value(RunnerFinishEvent {
                job_id: jid,
                exit_code,
                cancelled,
            })
            .unwrap_or(Value::Null),
        );
    });

    Ok(())
}

/// Stream a mirrored server command (start, stop, restart, backup, restore, etc.) as live job events.
/// The frontend must listen for `job:line` and `job:finish` events filtered by `jobId`.
#[tauri::command]
pub async fn run_local_server_job_streaming(
    job_id: String,
    server_id: String,
    command: String,
    archive: Option<String>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cmd_variant = MirroredServerCommand::parse(&command)?;
        let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
        if matches!(
            cmd_variant,
            MirroredServerCommand::Start | MirroredServerCommand::Restart
        ) {
            crate::alphagsm::windows_terraria::assert_server_ready(&context, &server_id)?;
        }
        let executable = resolve_alphagsm_executable(&context).ok_or_else(|| {
            "AlphaGSM executable could not be resolved for streaming job.".to_string()
        })?;
        let held_lock =
            crate::alphagsm::operation_lock::lock_server_operation(&context, &server_id)?;
        let args = if cmd_variant == MirroredServerCommand::Restore {
            let available = crate::alphagsm::backup_archives::list_archives(&context, &server_id)?;
            crate::alphagsm::backup_archives::restore_args(
                &server_id,
                archive.as_deref(),
                &available,
            )?
        } else {
            if archive.is_some() {
                return Err("An archive may only be supplied for restore.".into());
            }
            vec![server_id, cmd_variant.as_str().to_string()]
        };
        spawn_streaming_process(
            app,
            job_id.clone(),
            executable,
            args,
            Some(held_lock),
            cmd_variant.cancellable(),
        )?;
        Ok(job_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Stream a server create (+optional setup) command as live job events.
#[tauri::command]
pub async fn create_local_server_streaming(
    job_id: String,
    server_id: String,
    module_id: String,
    run_setup: bool,
    eula_accepted: Option<bool>,
    setup_values: Option<crate::alphagsm::game_requirements::GameSetupValues>,
    install_directory: Option<String>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
        let held_lock =
            crate::alphagsm::operation_lock::lock_server_operation(&context, &server_id)?;
        crate::alphagsm::setup_checks::validate_local_create_target(
            &context, &server_id, &module_id, run_setup,
        )?;
        let executable = resolve_alphagsm_executable(&context).ok_or_else(|| {
            "AlphaGSM executable could not be resolved for streaming create.".to_string()
        })?;
        let accepted = minecraft_eula_args(&module_id, run_setup, eula_accepted.unwrap_or(false))?;
        let mut setup_values = setup_values;
        let explicit_directory = setup_values
            .as_mut()
            .and_then(|values| values.directory.take())
            .or(install_directory);
        let root = if explicit_directory.is_none() {
            super::installation_folders::folder_for_target(&app, None)?
        } else {
            String::new()
        };
        let directory = crate::alphagsm::installation_folders::installation_directory(
            &root,
            &server_id,
            explicit_directory.as_deref(),
            false,
        )?;
        let setup_args = if run_setup {
            crate::alphagsm::game_requirements::local_game_setup_args(
                &context,
                &module_id,
                setup_values,
            )?
        } else {
            vec![]
        };
        let setup = run_setup.then(|| {
            let mut args = vec!["--noask".to_string()];
            args.extend(accepted);
            args.extend(setup_args);
            args
        });
        let command = crate::alphagsm::create::installation_folder_command(
            &context,
            &executable,
            "create",
            &server_id,
            &module_id,
            &directory,
            setup,
        )?;
        spawn_streaming_prepared_command(
            app,
            job_id.clone(),
            command,
            Some(held_lock),
            &server_id,
            true,
        )?;
        Ok(job_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Retry only setup on a registered local instance.
#[tauri::command]
pub async fn setup_local_server_streaming(
    job_id: String,
    server_id: String,
    eula_accepted: Option<bool>,
    setup_values: Option<crate::alphagsm::game_requirements::GameSetupValues>,
    download_only: Option<bool>,
    install_directory: Option<String>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
        let held_lock =
            crate::alphagsm::operation_lock::lock_server_operation(&context, &server_id)?;
        if download_only.unwrap_or(false) {
            crate::alphagsm::server_installation::assert_missing_payload(&context, &server_id)?;
        }
        let environment =
            crate::alphagsm::discovery::discover_local_environment_with_context(&context)
                .map_err(|error| error.to_string())?;
        let server = environment
            .servers
            .iter()
            .find(|entry| entry.id == server_id)
            .ok_or("This server is no longer registered. Refresh your library.")?;
        let details = crate::alphagsm::server_details::read_server_details(std::path::Path::new(
            &server.path,
        ))
        .map_err(|error| error.to_string())?;
        let module = details
            .module
            .as_deref()
            .ok_or("The server's game could not be identified.")?;
        crate::alphagsm::setup_checks::assert_local_setup_ready(&context, module, true)?;
        let executable =
            resolve_alphagsm_executable(&context).ok_or("Server software is unavailable.")?;
        let mut setup_values = setup_values;
        let explicit_directory = setup_values
            .as_mut()
            .and_then(|values| values.directory.take())
            .or(install_directory);
        let mut setup_args = vec!["--noask".into()];
        setup_args.extend(minecraft_eula_args(
            module,
            true,
            eula_accepted.unwrap_or(false),
        )?);
        setup_args.extend(crate::alphagsm::game_requirements::local_game_setup_args(
            &context,
            module,
            setup_values,
        )?);
        if let Some(directory) = explicit_directory {
            crate::alphagsm::installation_folders::validate_folder(&directory, false)?;
            let command = crate::alphagsm::create::installation_folder_command(
                &context,
                &executable,
                "setup",
                &server_id,
                module,
                &directory,
                Some(setup_args),
            )?;
            spawn_streaming_prepared_command(
                app,
                job_id.clone(),
                command,
                Some(held_lock),
                &server_id,
                true,
            )?;
        } else {
            let mut args = vec![server_id, "setup".into()];
            args.extend(setup_args);
            spawn_streaming_process(app, job_id.clone(), executable, args, Some(held_lock), true)?;
        }
        Ok(job_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn minecraft_eula_args(module: &str, setup: bool, accepted: bool) -> Result<Vec<String>, String> {
    let needs_acceptance = matches!(
        module,
        "minecraft.vanilla" | "minecraft.paper" | "minecraft.custom"
    );
    if setup && needs_acceptance && !accepted {
        return Err(
            "Review the Minecraft EULA and confirm acceptance before downloading this server."
                .into(),
        );
    }
    Ok(if setup && needs_acceptance && accepted {
        vec!["--eula".into()]
    } else {
        vec![]
    })
}

#[cfg(test)]
mod guided_job_tests {
    use super::minecraft_eula_args;
    #[test]
    fn agreements_require_explicit_acceptance_and_stay_scoped_to_the_game() {
        for module in ["minecraft.vanilla", "minecraft.paper", "minecraft.custom"] {
            assert!(minecraft_eula_args(module, true, false).is_err());
            assert_eq!(
                minecraft_eula_args(module, true, true).unwrap(),
                vec!["--eula"]
            );
            assert!(minecraft_eula_args(module, false, false)
                .unwrap()
                .is_empty());
        }
        assert!(minecraft_eula_args("teamfortress2", true, true)
            .unwrap()
            .is_empty());
        assert!(minecraft_eula_args("minecraft.vanilla", false, false)
            .unwrap()
            .is_empty());
    }
}

#[tauri::command]
pub async fn list_local_server_backup_archives(server_id: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
        let _lock = crate::alphagsm::operation_lock::lock_server_operation(&context, &server_id)?;
        crate::alphagsm::backup_archives::list_archives(&context, &server_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(all(test, target_os = "linux"))]
mod cancel_tests {
    use super::run_streaming_job;
    use serde_json::Value;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::mpsc::{channel, Receiver};
    use std::time::{Duration, Instant};

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "alphagsm-cancel-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn script(root: &Path, body: &str) -> Command {
        let path = root.join("alphagsm");
        std::fs::write(&path, format!("#!/bin/sh\n{body}")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut command = Command::new(path);
        command.arg(root);
        command
    }

    fn start(name: &str, command: Command, root: &Path, cancellable: bool) -> Receiver<(String, Value)> {
        let (sender, events) = channel();
        let emit = move |event: &str, payload: Value| {
            let _ = sender.send((event.to_string(), payload));
        };
        let lock = std::fs::File::create(root.join("lock")).unwrap();
        run_streaming_job(emit, name.into(), command, Some(lock), name, cancellable).unwrap();
        events
    }

    fn wait_for(events: &Receiver<(String, Value)>, event: &str, line: Option<&str>) -> Value {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let (name, payload) = events.recv_timeout(left).expect("job event did not arrive");
            if name == event && line.map_or(true, |text| payload["line"] == text) {
                return payload;
            }
        }
    }

    fn pid(root: &Path, file: &str) -> libc::pid_t {
        std::fs::read_to_string(root.join(file)).unwrap().trim().parse().unwrap()
    }

    /// Running and not a zombie.
    fn alive(pid: libc::pid_t) -> bool {
        stat_fields(pid).first().is_some_and(|state| state != "Z")
    }

    /// Fields after the command name in /proc/<pid>/stat: state, ppid, pgrp, session, ...
    fn stat_fields(pid: libc::pid_t) -> Vec<String> {
        std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .map(|stat| stat.rsplit(')').next().unwrap_or("").split_whitespace().map(String::from).collect())
            .unwrap_or_default()
    }

    /// Waits until `pid` leads its own session, as a detached game server does.
    fn wait_for_own_session(pid: libc::pid_t) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while stat_fields(pid).get(3).map(String::as_str) != Some(pid.to_string().as_str()) {
            assert!(Instant::now() < deadline, "the stand-in server never left the CLI's session");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn eventually_dead(pid: libc::pid_t) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if !alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[test]
    fn cancel_kills_process_group_and_emits_cancelled_finish() {
        let root = scratch("group");
        // A helper in the CLI's group, and a stand-in game server in its own session the way
        // screen, tmux and AlphaGSM's supervisor start one. Cancel must stop only the first.
        let command = script(
            &root,
            "sleep 60 &\necho $! > \"$1/helper.pid\"\n\
             setsid sleep 60 </dev/null >/dev/null 2>&1 &\necho $! > \"$1/server.pid\"\n\
             echo ready\nwait\n",
        );
        let events = start("cancel-group-job", command, &root, true);
        wait_for(&events, super::JOB_LINE_EVENT, Some("ready"));
        let (helper, server) = (pid(&root, "helper.pid"), pid(&root, "server.pid"));
        wait_for_own_session(server);

        super::super::job_state::cancel("cancel-group-job").unwrap();
        let finish = wait_for(&events, super::JOB_FINISH_EVENT, None);

        assert_eq!(finish["cancelled"], true);
        assert_eq!(finish["exitCode"], Value::Null);
        assert_eq!(super::super::job_state::get_local_job_state("cancel-group-job".into()).unwrap().status, "cancelled");
        assert!(eventually_dead(helper), "the CLI's own helper must stop");
        assert!(alive(server), "a game server outside the CLI's process group must keep running");
        // SAFETY: plain kill(2) of the stand-in server this test started.
        unsafe { libc::kill(server, libc::SIGKILL) };
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cancel_releases_the_operation_lock_held_by_a_helper_that_ignores_sigterm() {
        let root = scratch("stubborn");
        // The CLI exits on SIGTERM, but a helper in its group ignores it and keeps the
        // operation lock open as its inherited stdin.
        let command = script(
            &root,
            "trap 'exit 0' TERM\nexec 3<&0\n\
             sh -c 'trap \"\" TERM; touch \"$0/armed\"; while :; do sleep 0.1; done' \"$1\" <&3 >/dev/null 2>&1 &\n\
             echo $! > \"$1/helper.pid\"\n\
             while [ ! -f \"$1/armed\" ]; do sleep 0.05; done\n\
             echo ready\nwhile :; do sleep 0.1; done\n",
        );
        let (sender, events) = channel();
        let emit = move |event: &str, payload: Value| {
            let _ = sender.send((event.to_string(), payload));
        };
        let lock = std::fs::File::create(root.join("lock")).unwrap();
        lock.try_lock().unwrap();
        run_streaming_job(emit, "cancel-stubborn-job".into(), command, Some(lock), "cancel-stubborn-job", true).unwrap();
        wait_for(&events, super::JOB_LINE_EVENT, Some("ready"));
        let helper = pid(&root, "helper.pid");

        super::super::job_state::cancel("cancel-stubborn-job").unwrap();
        let finish = wait_for(&events, super::JOB_FINISH_EVENT, None);
        assert_eq!(finish["cancelled"], true);

        let retry = std::fs::File::open(root.join("lock")).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while retry.try_lock().is_err() {
            assert!(Instant::now() < deadline, "the operation lock must be free after the cancel grace period");
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(eventually_dead(helper), "a helper that ignored SIGTERM must be killed");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_job_that_exits_cleanly_after_cancel_is_still_cancelled() {
        let root = scratch("clean");
        let command = script(&root, "trap 'exit 0' TERM\necho ready\nwhile :; do sleep 0.1; done\n");
        let events = start("cancel-clean-job", command, &root, true);
        wait_for(&events, super::JOB_LINE_EVENT, Some("ready"));
        super::super::job_state::cancel("cancel-clean-job").unwrap();
        let finish = wait_for(&events, super::JOB_FINISH_EVENT, None);
        assert_eq!(finish["cancelled"], true);
        assert_eq!(finish["exitCode"], 0);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn jobs_that_may_start_a_game_server_refuse_cancel() {
        let root = scratch("start");
        let command = script(&root, "echo $$ > \"$1/cli.pid\"\necho ready\nexec sleep 60\n");
        let events = start("cancel-start-job", command, &root, false);
        wait_for(&events, super::JOB_LINE_EVENT, Some("ready"));
        assert_eq!(
            super::super::job_state::cancel("cancel-start-job").unwrap_err(),
            super::super::job_state::NOT_CANCELLABLE
        );
        let cli = pid(&root, "cli.pid");
        assert!(alive(cli), "a refused cancel must leave the job running");
        // SAFETY: plain kill(2) of the process this test started.
        unsafe { libc::kill(cli, libc::SIGKILL) };
        let finish = wait_for(&events, super::JOB_FINISH_EVENT, None);
        assert!(finish.get("cancelled").is_none());
        let _ = std::fs::remove_dir_all(root);
    }
}
