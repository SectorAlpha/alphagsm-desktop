use crate::alphagsm::{discovery::{resolve_config_paths, DiscoveryContext}, first_start::{inspect_with_context, FirstStartReport, WorldSetupOptions}, runtime_paths::{resolve_support_script, resolve_venv_python}};

#[tauri::command]
pub async fn inspect_local_first_start(server_id: String) -> Result<FirstStartReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let context = DiscoveryContext::from_system().map_err(|_| "The computer could not be inspected.")?;
        inspect_with_context(&context, &server_id)
    }).await.map_err(|_| "The world check stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn start_local_world_streaming(job_id: String, server_id: String, options: WorldSetupOptions, app: tauri::AppHandle) -> Result<String, String> {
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
        let paths = resolve_config_paths(&context);
        let root = paths.alphagsm_root.ok_or("The game server runtime is unavailable.")?;
        let system_config = paths.system_config_path.ok_or("The game server configuration is unavailable.")?;
        let python = resolve_venv_python(&context, &root).ok_or("The game server runtime is unavailable.")?;
        let helper = resolve_support_script(&context, "first_start_helper.py").ok_or("The first-world helper is unavailable.")?;
        // Only nonsecret, fixed world choices are arguments. The helper emits
        // fixed progress messages and uses AlphaGSM's main/secrets transaction.
        let values = serde_json::to_string(&options).map_err(|_| "The world choices could not be read.")?;
        super::jobs::spawn_streaming_process_for_target(app, job_id.clone(), python,
            vec!["-I".into(), "-B".into(), helper.to_string_lossy().into_owned(), "run".into(), root.to_string_lossy().into_owned(), system_config.to_string_lossy().into_owned(), paths.user_config_path.to_string_lossy().into_owned(), server_id.clone(), values], Some(lock), &server_id)?;
        Ok(job_id)
    }).await.map_err(|_| "The first-world operation stopped unexpectedly.".to_string())?
}
