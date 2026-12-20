use super::discovery::{resolve_config_paths, DiscoveryContext};
use super::runtime_paths::{configure_managed_command, resolve_support_script, resolve_venv_python};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerModuleCommandArgument {
    pub name: String,
    pub description: String,
    pub required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerModuleCommand {
    pub name: String,
    pub description: String,
    pub required_arguments: Vec<LocalServerModuleCommandArgument>,
    pub optional_arguments: Vec<LocalServerModuleCommandArgument>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerModuleCommandsPayload {
    pub server_id: String,
    pub module_id: String,
    pub commands: Vec<LocalServerModuleCommand>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerModuleCommandResult {
    pub server_id: String,
    pub command: String,
    pub args: Vec<String>,
    pub success: bool,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub fn read_local_server_module_commands(
    server_id: &str,
) -> Result<LocalServerModuleCommandsPayload, String> {
    let stdout = run_helper_command(&["read", server_id])?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}

pub fn run_local_server_module_command(
    server_id: &str,
    command_name: &str,
    args: &[String],
) -> Result<LocalServerModuleCommandResult, String> {
    let _activity = crate::commands::update_activity::begin_job()?;
    let args_json = serde_json::to_string(args).map_err(|error| error.to_string())?;
    let stdout = run_helper_command(&["run", server_id, command_name, &args_json])?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}

fn run_helper_command(args: &[&str]) -> Result<String, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let alphagsm_root = resolve_config_paths(&context)
        .alphagsm_root
        .ok_or_else(|| {
            "AlphaGSM root could not be resolved for module commands access.".to_string()
        })?;
    let python = resolve_python_executable(&context, &alphagsm_root).ok_or_else(|| {
        "Python executable could not be resolved for module commands access.".to_string()
    })?;
    let helper = resolve_helper_path(&context)
        .ok_or_else(|| "Module commands helper script could not be resolved.".to_string())?;

    let mut command = Command::new(&python);
    configure_managed_command(&mut command, &context, &alphagsm_root);
    let output = command
        .env("ALPHAGSM_ROOT", &alphagsm_root)
        .arg(&helper)
        .args(args)
        .output()
        .map_err(|error| error.to_string())?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.is_empty() {
            return Err(format!(
                "Module commands helper failed with exit code {}.",
                output.status.code().unwrap_or(-1)
            ));
        }
        return Err(stderr);
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn resolve_python_executable(context: &DiscoveryContext, alphagsm_root: &Path) -> Option<PathBuf> {
    resolve_venv_python(context, alphagsm_root)
}

fn resolve_helper_path(context: &DiscoveryContext) -> Option<PathBuf> {
    resolve_support_script(context, "server_module_commands_helper.py")
}
