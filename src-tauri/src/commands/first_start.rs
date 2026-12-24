use crate::alphagsm::{
    discovery::{resolve_config_paths, DiscoveryContext},
    first_start::{inspect_with_context, FirstStartReport, WorldSetupOptions},
};

#[tauri::command]
pub async fn inspect_local_first_start(server_id: String) -> Result<FirstStartReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let context =
            DiscoveryContext::from_system().map_err(|_| "The computer could not be inspected.")?;
        inspect_with_context(&context, &server_id)
    })
    .await
    .map_err(|_| "The world check stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn start_local_world_streaming(
    job_id: String,
    server_id: String,
    options: WorldSetupOptions,
    app: tauri::AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        options.validate()?;
        let context = DiscoveryContext::from_system().map_err(|_| "The computer could not be inspected.")?;
        let lock = crate::alphagsm::operation_lock::lock_server_operation(&context, &server_id)?;
        let report = inspect_with_context(&context, &server_id)?;
        crate::alphagsm::windows_terraria::assert_server_ready(&context, &server_id)?;
        if report.legacy_world_detected { return Err(report.message); }
        if !report.can_create_world {
            return Err("This server does not need guided world creation. Use Start to open an existing world.".into());
        }
        let command = world_command(&context, &server_id, &options)?;
        // World setup ends by starting the server, so it is not cancellable.
        super::jobs::spawn_streaming_process_for_target(app, job_id.clone(), command, Some(lock), &server_id, false)?;
        Ok(job_id)
    }).await.map_err(|_| "The first-world operation stopped unexpectedly.".to_string())?
}

fn world_command(
    context: &DiscoveryContext,
    server_id: &str,
    options: &WorldSetupOptions,
) -> Result<std::process::Command, String> {
    let paths = resolve_config_paths(context);
    let root = paths
        .alphagsm_root
        .ok_or("The game server runtime is unavailable.")?;
    let system_config = paths
        .system_config_path
        .ok_or("The game server configuration is unavailable.")?;
    let mut command = crate::alphagsm::desktop_cli::command(context, &root, "first-start")?;
    // Only nonsecret, fixed world choices are arguments. The helper emits
    // fixed progress messages and uses AlphaGSM's main/secrets transaction.
    let values =
        serde_json::to_string(options).map_err(|_| "The world choices could not be read.")?;
    // The frozen CLI handles a missing implicit config itself. An explicitly
    // selected config (including an unreadable/missing one) stays authoritative.
    let implicit = context.env_system_config.is_none()
        && crate::alphagsm::desktop_cli::uses_binary_api(&root)
        && !root.join(".desktop-runtime.json").is_file();
    let system_argument = if implicit {
        std::ffi::OsStr::new("")
    } else {
        system_config.as_os_str()
    };
    command
        .arg("run")
        .arg(&root)
        .arg(system_argument)
        .arg(paths.user_config_path)
        .arg(server_id)
        .arg(values);
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        ffi::OsStr,
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn standalone_defaults_preserve_explicit_system_and_user_configuration() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("first-world-cfg-{}-{stamp}", std::process::id()));
        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join(crate::alphagsm::console::cli_name()), "fixture").unwrap();
        fs::write(root.join("release.json"), "{}").unwrap();
        let user = root.join("selected-user.conf");
        let mut context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: root.join("home"),
            local_app_data: None,
            env_system_config: None,
            env_user_config: Some(user.display().to_string()),
            path_env: None,
        };
        let args = |context: &DiscoveryContext| {
            let values = WorldSetupOptions {
                world_name: "Test".into(),
                world_size: 1,
            };
            world_command(context, "test", &values)
                .unwrap()
                .get_args()
                .map(OsStr::to_owned)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            resolve_config_paths(&context).system_config_path.as_deref(),
            Some(bin.join("alphagsm.conf").as_path())
        );
        let implicit = args(&context);
        assert_eq!(implicit[4], OsStr::new(""));
        assert_eq!(implicit[5], user.as_os_str());
        let selected = root.join("explicit-missing.conf");
        context.env_system_config = Some(selected.display().to_string());
        let explicit = args(&context);
        assert_eq!(explicit[4], selected.as_os_str());
        assert_eq!(explicit[5], user.as_os_str());
        fs::remove_dir_all(root).unwrap();
    }
}
