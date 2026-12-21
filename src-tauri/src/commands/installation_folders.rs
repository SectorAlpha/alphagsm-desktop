use crate::alphagsm::console::find_command_in_path;
use crate::alphagsm::discovery::DiscoveryContext;
use crate::alphagsm::installation_folders::{self, InstallationFolder};
use crate::alphagsm::ssh_nodes::load_nodes;
use tauri::Manager;

pub fn folder_for_target(app: &tauri::AppHandle, node_id: Option<&str>) -> Result<String, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|_| "Installation folder preferences are unavailable.")?;
    let context = DiscoveryContext::from_system()
        .map_err(|_| "The local environment could not be inspected.")?;
    if let Some(node_id) = node_id {
        let nodes = load_nodes(&dir).map_err(|_| "Saved SSH nodes could not be read.")?;
        let node = nodes
            .iter()
            .find(|node| node.id == node_id)
            .ok_or("This SSH node is no longer registered.")?;
        if let Some(folder) = installation_folders::saved_folder(&dir, Some(node_id))? {
            return Ok(folder);
        }
        let program =
            find_command_in_path("ssh", &context).ok_or("The OpenSSH client is unavailable.")?;
        crate::alphagsm::ssh_provision::default_remote_installation_folder(
            &program,
            node,
            &dir.join("ssh-known-hosts"),
        )
    } else {
        Ok(
            installation_folders::saved_folder(&dir, None)?.unwrap_or_else(|| {
                context
                    .home_dir
                    .join("AlphaGSM")
                    .join("servers")
                    .to_string_lossy()
                    .into_owned()
            }),
        )
    }
}

#[tauri::command]
pub async fn get_installation_folder(
    app: tauri::AppHandle,
    node_id: Option<String>,
) -> Result<InstallationFolder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        folder_for_target(&app, node_id.as_deref()).map(|folder| InstallationFolder { folder })
    })
    .await
    .map_err(|_| "The installation folder could not be inspected.".to_string())?
}

#[tauri::command]
pub async fn save_installation_folder(
    app: tauri::AppHandle,
    node_id: Option<String>,
    folder: String,
) -> Result<InstallationFolder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        let dir = app
            .path()
            .app_config_dir()
            .map_err(|_| "Installation folder preferences are unavailable.")?;
        if let Some(node_id) = node_id.as_deref() {
            if !load_nodes(&dir)
                .map_err(|_| "Saved SSH nodes could not be read.")?
                .iter()
                .any(|node| node.id == node_id)
            {
                return Err("This SSH node is no longer registered.".into());
            }
        }
        installation_folders::save_folder(&dir, node_id.as_deref(), &folder)
    })
    .await
    .map_err(|_| "The installation folder could not be saved.".to_string())?
}
