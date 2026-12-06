use super::console::resolve_alphagsm_executable;
use super::discovery::DiscoveryContext;
use serde::Serialize;
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CreateLocalServerResult {
    pub server_id: String,
    pub module_id: String,
    pub setup_requested: bool,
    pub success: bool,
    pub exit_code: Option<i32>,
    pub command_preview: String,
    pub stdout: String,
    pub stderr: String,
}

pub fn create_local_server(
    server_id: &str,
    module_id: &str,
    run_setup: bool,
) -> Result<CreateLocalServerResult, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let operation_lock = super::operation_lock::lock_server_operation(&context, server_id)?;
    super::setup_checks::validate_local_create_target(&context, server_id, module_id, run_setup)?;
    let alphagsm_executable = resolve_alphagsm_executable(&context).ok_or_else(|| {
        "AlphaGSM executable could not be resolved for server creation.".to_string()
    })?;

    let mut args = vec![
        server_id.to_string(),
        "create".to_string(),
        module_id.to_string(),
    ];

    if run_setup {
        args.push("setup".to_string());
        args.push("--noask".to_string());
    }

    let mut process = Command::new(&alphagsm_executable);
    super::runtime_paths::configure_background_command(&mut process);
    super::windows_docker::configure_docker_path(&mut process, &context);
    let output = process.args(&args)
        .stdin(Stdio::from(operation_lock))
        .output()
        .map_err(|error| error.to_string())?;
    let command_preview = format!("{} {}", alphagsm_executable.display(), args.join(" "));

    Ok(CreateLocalServerResult {
        server_id: server_id.to_string(),
        module_id: module_id.to_string(),
        setup_requested: run_setup,
        success: output.status.success(),
        exit_code: output.status.code(),
        command_preview,
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}
