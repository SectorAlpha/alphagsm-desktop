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
    install_directory: &str,
) -> Result<CreateLocalServerResult, String> {
    let _activity = crate::commands::update_activity::begin_job()?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let operation_lock = super::operation_lock::lock_server_operation(&context, server_id)?;
    super::setup_checks::validate_local_create_target(&context, server_id, module_id, run_setup)?;
    let alphagsm_executable = resolve_alphagsm_executable(&context).ok_or_else(|| {
        "AlphaGSM executable could not be resolved for server creation.".to_string()
    })?;

    super::installation_folders::validate_folder(install_directory, false)?;
    let mut process = installation_folder_command(
        &context,
        &alphagsm_executable,
        "create",
        server_id,
        module_id,
        install_directory,
        run_setup.then(|| vec!["--noask".into()]),
    )?;
    let output = process
        .stdin(Stdio::from(operation_lock))
        .output()
        .map_err(|error| error.to_string())?;
    let command_preview = format!(
        "{} {} create {} (installation folder: {})",
        alphagsm_executable.display(),
        server_id,
        module_id,
        install_directory
    );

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

pub(crate) fn installation_folder_command(
    context: &DiscoveryContext,
    binary: &std::path::Path,
    mode: &str,
    server_id: &str,
    module_id: &str,
    directory: &str,
    setup_args: Option<Vec<String>>,
) -> Result<Command, String> {
    use crate::alphagsm::runtime_paths::{
        configure_managed_command, resolve_support_script, resolve_venv_python,
    };
    let root = crate::alphagsm::discovery::resolve_config_paths(context)
        .alphagsm_root
        .ok_or(
            "A source-backed AlphaGSM installation is required to honor the installation folder.",
        )?;
    let python =
        resolve_venv_python(context, &root).ok_or("The AlphaGSM Python runtime is unavailable.")?;
    let helper = resolve_support_script(context, "installation_folder_helper.py")
        .ok_or("The installation folder helper is unavailable. Update the desktop runtime.")?;
    let mut command = Command::new(python);
    configure_managed_command(&mut command, context, &root);
    command
        .args(["-I", "-B"])
        .arg(helper)
        .arg(mode)
        .arg(binary)
        .arg(root)
        .args([server_id, module_id, directory])
        .arg(
            serde_json::to_string(&setup_args)
                .map_err(|_| "The setup request could not be prepared.")?,
        );
    Ok(command)
}
