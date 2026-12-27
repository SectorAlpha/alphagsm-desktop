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
        .ok_or("An AlphaGSM installation is required to honor the installation folder.")?;
    if super::desktop_cli::uses_binary_api(&root) {
        let upgrade = "Update AlphaGSM to a release that supports guarded installation folders, then retry this operation.";
        let mut probe = super::desktop_cli::command(context, &root, "capabilities")?;
        let supported = super::windows_docker::bounded_output(
            &mut probe,
            super::desktop_cli::probe_timeout(&root),
        )
        .and_then(|bytes| super::desktop_cli::capabilities(&bytes))
        .is_some_and(|capabilities| capabilities.supports("installation-folder"));
        if !supported {
            return Err(upgrade.into());
        }
        let mut command = super::desktop_cli::command(context, &root, "installation-folder")?;
        command.args([mode, server_id, module_id, directory]).arg(
            serde_json::to_string(&setup_args)
                .map_err(|_| "The setup request could not be prepared.")?,
        );
        return Ok(command);
    }
    let python =
        resolve_venv_python(context, &root).ok_or("The AlphaGSM Python runtime is unavailable.")?;
    let helper = resolve_support_script(context, "installation_folder_helper.py")
        .ok_or("The installation folder helper is unavailable. Update the desktop runtime.")?;
    let mut command = Command::new(python);
    configure_managed_command(&mut command, context, &root);
    command
        .args(["-I", "-B", "-u"])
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::PermissionsExt,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    fn binary_fixture(optional: bool) -> (PathBuf, DiscoveryContext, PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "folder-api-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let cli = root.join("bin/alphagsm");
        fs::create_dir_all(cli.parent().unwrap()).unwrap();
        fs::write(root.join("release.json"), "{}").unwrap();
        fs::write(root.join(".desktop-runtime.json"), "{}").unwrap();
        let config = root.join("alphagsm.conf");
        fs::write(&config, "[runtime]\nbackend=process\n").unwrap();
        let mut operations = super::super::desktop_cli::OPERATIONS.to_vec();
        if optional {
            operations.push("installation-folder");
        }
        let payload = serde_json::json!({"protocolVersion":1,"operations":operations});
        fs::write(&cli, format!("#!/bin/sh\n[ \"$ALPHAGSM_CONFIG_LOCATION\" = '{}' ] || exit 8\nif [ \"$1 $2\" = 'desktop capabilities' ]; then\nprintf '%s\\n' '{}'\nelse\nprintf '%s\\n' \"$@\"\nfi\n", config.display(), payload)).unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: root.join("home"),
            local_app_data: None,
            env_system_config: Some(config.display().to_string()),
            env_user_config: None,
            path_env: Some(String::new()),
        };
        (root, context, cli)
    }

    #[test]
    fn native_folder_command_uses_optional_core_operation_and_stable_config_without_python() {
        let (root, context, cli) = binary_fixture(true);
        let folder = root.join("Games with spaces");
        let mut command = installation_folder_command(
            &context,
            &cli,
            "create",
            "Friday",
            "terraria.vanilla",
            folder.to_str().unwrap(),
            Some(vec!["--noask".into(), "--version".into(), "1.2".into()]),
        )
        .unwrap();
        assert_eq!(command.get_program(), cli.as_os_str());
        let output = command.output().unwrap();
        assert!(output.status.success(), "{:?}", output);
        let lines = String::from_utf8(output.stdout).unwrap();
        assert_eq!(
            lines.lines().collect::<Vec<_>>(),
            [
                "desktop",
                "installation-folder",
                "create",
                "Friday",
                "terraria.vanilla",
                folder.to_str().unwrap(),
                "[\"--noask\",\"--version\",\"1.2\"]"
            ]
        );
        assert!(!folder.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn older_binary_returns_upgrade_guidance_before_using_a_source_helper() {
        let (root, context, cli) = binary_fixture(false);
        let error = installation_folder_command(
            &context,
            &cli,
            "create",
            "Friday",
            "terraria.vanilla",
            root.join("Games").to_str().unwrap(),
            None,
        )
        .unwrap_err();
        assert!(error.contains("Update AlphaGSM"), "{error}");
        fs::remove_dir_all(root).unwrap();
    }
}
