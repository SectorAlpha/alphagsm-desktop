use tauri::Manager;
use crate::alphagsm::discovery::{report_local_environment, LocalEnvironmentDiscovery};
use crate::alphagsm::install::{install_local_alphagsm, InstallLocalAlphaGsmResult};
use crate::alphagsm::setup_checks::LocalSetupReport;

#[tauri::command]
pub async fn discover_local_environment(refresh: Option<bool>) -> Result<LocalEnvironmentDiscovery, String> {
    // The health checks start programs and can take seconds.
    super::blocking(move || {
        report_local_environment(refresh.unwrap_or(false)).map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn inspect_local_setup(module_id: Option<String>) -> Result<LocalSetupReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let context = crate::alphagsm::discovery::DiscoveryContext::from_system()
            .map_err(|error| error.to_string())?;
        crate::alphagsm::setup_checks::inspect_local_setup_with_context(&context, module_id.as_deref())
    })
    .await
    .map_err(|_| "Computer inspection stopped unexpectedly. Please check again.".to_string())?
}

#[tauri::command]
pub async fn install_local_alphagsm_command(app: tauri::AppHandle) -> Result<InstallLocalAlphaGsmResult, String> {
    let resources = app.path().resource_dir().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = super::setup::SETUP_LOCK.try_lock()
            .map_err(|_| "Computer setup is already running.".to_string())?;
        install_local_alphagsm(&resources)
    })
    .await
    .map_err(|_| "Computer setup stopped unexpectedly. Please try again.".to_string())?
}
