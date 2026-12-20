use super::console::resolve_alphagsm_executable;
use super::discovery::DiscoveryContext;
use serde::Serialize;
use std::process::Command;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerCommandResult {
    pub command: String,
    pub command_preview: String,
    pub success: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MirroredServerCommand {
    Start,
    Stop,
    Restart,
    Status,
    Info,
    Logs,
    Doctor,
    Send,
    Backup,
    Restore,
}

impl MirroredServerCommand {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "start" => Ok(Self::Start),
            "stop" => Ok(Self::Stop),
            "restart" => Ok(Self::Restart),
            "status" => Ok(Self::Status),
            "info" => Ok(Self::Info),
            "logs" => Ok(Self::Logs),
            "doctor" => Ok(Self::Doctor),
            "send" => Ok(Self::Send),
            "backup" => Ok(Self::Backup),
            "restore" => Ok(Self::Restore),
            _ => Err(format!("Unsupported mirrored AlphaGSM command: {value}")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
            Self::Restart => "restart",
            Self::Status => "status",
            Self::Info => "info",
            Self::Logs => "logs",
            Self::Doctor => "doctor",
            Self::Send => "send",
            Self::Backup => "backup",
            Self::Restore => "restore",
        }
    }
}

pub fn run_server_command(
    server_id: &str,
    command_name: &str,
    input: Option<&str>,
    lines: Option<u32>,
) -> Result<LocalServerCommandResult, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    run_server_command_with_context(server_id, command_name, input, lines, &context)
}

fn run_server_command_with_context(
    server_id: &str,
    command_name: &str,
    input: Option<&str>,
    lines: Option<u32>,
    context: &DiscoveryContext,
) -> Result<LocalServerCommandResult, String> {
    let _activity = crate::commands::update_activity::begin_job()?;
    let command = MirroredServerCommand::parse(command_name)?;
    if matches!(command, MirroredServerCommand::Start | MirroredServerCommand::Restart) {
        super::windows_terraria::assert_server_ready(context, server_id)?;
    }
    let alphagsm_executable = resolve_alphagsm_executable(&context).ok_or_else(|| {
        "AlphaGSM executable could not be resolved for server actions.".to_string()
    })?;

    let mut args = vec![server_id.to_string(), command.as_str().to_string()];

    match command {
        MirroredServerCommand::Logs => {
            args.push("-n".to_string());
            args.push(lines.unwrap_or(50).to_string());
        }
        MirroredServerCommand::Send => {
            let input = input
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| "Console input is required for the send command.".to_string())?;
            args.push(input.to_string());
        }
        _ => {}
    }

    let mut process = Command::new(&alphagsm_executable);
    super::runtime_paths::configure_background_command(&mut process);
    super::windows_docker::configure_docker_path(&mut process, context);
    let output = process.args(&args)
        .output()
        .map_err(|error| error.to_string())?;
    let command_preview = format!("{} {}", alphagsm_executable.display(), args.join(" "));

    Ok(LocalServerCommandResult {
        command: command.as_str().to_string(),
        command_preview,
        success: output.status.success(),
        exit_code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::{run_server_command_with_context, MirroredServerCommand};
    use crate::alphagsm::discovery::DiscoveryContext;
    use std::fs;
    use std::path::PathBuf;

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    fn make_test_context(bin_dir: &PathBuf, root: &PathBuf) -> DiscoveryContext {
        DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: root.clone(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: Some(bin_dir.display().to_string()),
        }
    }

    #[cfg(unix)]
    fn write_fake_alphagsm(root: &PathBuf, script: &str) -> PathBuf {
        let bin_dir = root.join("bin");
        fs::create_dir_all(&bin_dir).expect("failed to create fake AlphaGSM bin directory");
        let command_path = bin_dir.join("alphagsm");
        fs::write(&command_path, script).expect("failed to write fake alphagsm command");
        let mut permissions = fs::metadata(&command_path)
            .expect("failed to stat fake alphagsm command")
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&command_path, permissions)
            .expect("failed to mark fake alphagsm command executable");
        command_path
    }

    #[test]
    fn parses_allowed_mirrored_commands() {
        assert_eq!(
            MirroredServerCommand::parse("status"),
            Ok(MirroredServerCommand::Status)
        );
        assert_eq!(
            MirroredServerCommand::parse("logs"),
            Ok(MirroredServerCommand::Logs)
        );
        assert!(MirroredServerCommand::parse("dump").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn runs_status_command_through_resolved_alphagsm_executable() {
        let root =
            std::env::temp_dir().join(format!("alphagsm-actions-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("failed to create temp test root");
        let bin_dir = root.join("bin");
        let _command_path = write_fake_alphagsm(
            &root,
            "#!/usr/bin/env bash\nprintf 'status:%s:%s\\n' \"$1\" \"$2\"\n",
        );
        let context = make_test_context(&bin_dir, &root);

        let result = run_server_command_with_context("mc-local", "status", None, None, &context)
            .expect("expected fake AlphaGSM status command to run");

        assert!(result.success);
        assert_eq!(result.command, "status");
        assert!(result.command_preview.contains("mc-local status"));
        assert!(result.stdout.contains("status:mc-local:status"));

        let _ = fs::remove_dir_all(root);
    }
}
