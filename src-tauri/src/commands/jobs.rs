use crate::alphagsm::actions::{
    run_server_command, LocalServerCommandResult, MirroredServerCommand,
};
use crate::alphagsm::console::resolve_alphagsm_executable;
use crate::alphagsm::discovery::DiscoveryContext;
use crate::alphagsm::runner::{read_output_lines, RunnerFinishEvent, RunnerLineEvent};
use serde::Serialize;
use std::io::BufReader;
use std::path::PathBuf;
use std::process::{Command, Stdio};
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
pub fn run_local_server_job(
    job_id: String,
    server_id: String,
    command: String,
) -> Result<JobCommandResult, String> {
    let result = run_server_command(&server_id, &command, None, None)?;
    Ok(JobCommandResult {
        job_id,
        server_id,
        command,
        result,
    })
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
) -> Result<(), String> {
    let server_id = args.first().cloned().unwrap_or_default();
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let mut command = Command::new(executable);
    crate::alphagsm::runtime_paths::configure_local_cli_command(&mut command, &context);
    command.args(args);
    spawn_streaming_process_for_target(app, job_id, command, held_lock, &server_id)
}

pub(crate) fn spawn_streaming_process_for_target(
    app: tauri::AppHandle,
    job_id: String,
    command: Command,
    held_lock: Option<std::fs::File>,
    server_id: &str,
) -> Result<(), String> {
    spawn_streaming_prepared_command(app, job_id, command, held_lock, server_id)
}

fn spawn_streaming_prepared_command(
    app: tauri::AppHandle,
    job_id: String,
    mut command: Command,
    held_lock: Option<std::fs::File>,
    server_id: &str,
) -> Result<(), String> {
    let operation_lock = match held_lock {
        Some(lock) => lock,
        None => {
            let context = DiscoveryContext::from_system().map_err(|e| e.to_string())?;
            crate::alphagsm::operation_lock::lock_server_operation(&context, server_id)?
        }
    };
    super::job_state::start(&job_id, Some(format!("server:{server_id}")))?;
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
    let jid = job_id.clone();

    std::thread::spawn(move || {
        let app_stdout = app.clone();
        let jid_stdout = jid.clone();
        let stdout_thread = stdout_pipe.map(|pipe| {
            let reader = BufReader::new(pipe);
            std::thread::spawn(move || {
                let _ = read_output_lines(reader, |line, replace| {
                    super::job_state::update(&jid_stdout, line.clone(), "stdout", replace);
                    let _ = app_stdout.emit(
                        JOB_LINE_EVENT,
                        RunnerLineEvent {
                            job_id: jid_stdout.clone(),
                            line,
                            stream: "stdout".to_string(),
                            replace,
                        },
                    );
                });
            })
        });

        let app_stderr = app.clone();
        let jid_stderr = jid.clone();
        let stderr_thread = stderr_pipe.map(|pipe| {
            let reader = BufReader::new(pipe);
            std::thread::spawn(move || {
                let _ = read_output_lines(reader, |line, replace| {
                    super::job_state::update(&jid_stderr, line.clone(), "stderr", replace);
                    let _ = app_stderr.emit(
                        JOB_LINE_EVENT,
                        RunnerLineEvent {
                            job_id: jid_stderr.clone(),
                            line,
                            stream: "stderr".to_string(),
                            replace,
                        },
                    );
                });
            })
        });

        if let Some(t) = stdout_thread {
            let _ = t.join();
        }
        if let Some(t) = stderr_thread {
            let _ = t.join();
        }

        let exit_code = child.wait().ok().and_then(|status| status.code());
        super::job_state::finish(&jid, exit_code);
        let _ = app.emit(
            JOB_FINISH_EVENT,
            RunnerFinishEvent {
                job_id: jid,
                exit_code,
            },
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
        spawn_streaming_process(app, job_id.clone(), executable, args, Some(held_lock))?;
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
            )?;
        } else {
            let mut args = vec![server_id, "setup".into()];
            args.extend(setup_args);
            spawn_streaming_process(app, job_id.clone(), executable, args, Some(held_lock))?;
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
