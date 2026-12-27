pub mod auth;
pub mod config;
pub mod control_access;
pub mod jobs;
pub mod installation_folders;
pub mod local_env;
pub mod remote_http;
pub mod server;
pub mod server_telemetry;
pub mod ssh_nodes;

pub mod job_state;
pub mod setup;

pub mod setup_actions;

pub mod guided_state;
pub mod server_installation;
pub mod first_start;

pub mod folder_picker;

pub mod desktop_updates;
pub(crate) mod desktop_update_policy;
pub(crate) mod update_activity;

pub mod docker_status;

/// Runs a command's blocking work (disk, AlphaGSM) on a worker thread, so a slow call
/// never freezes the window. Argument names stay on the command, so the frontend's
/// camelCase invoke arguments are unchanged.
pub(crate) async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}
