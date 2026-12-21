use serde::{Deserialize, Serialize};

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
    let stdout = super::desktop_cli::run("module-commands", &["read", server_id])?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}

pub fn run_local_server_module_command(
    server_id: &str,
    command_name: &str,
    args: &[String],
) -> Result<LocalServerModuleCommandResult, String> {
    let _activity = crate::commands::update_activity::begin_job()?;
    let args_json = serde_json::to_string(args).map_err(|error| error.to_string())?;
    let stdout = super::desktop_cli::run("module-commands", &["run", server_id, command_name, &args_json])?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}
