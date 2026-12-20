use crate::alphagsm::console::find_command_in_path;
use crate::alphagsm::discovery::DiscoveryContext;
use crate::alphagsm::server_telemetry::{inspect_local_with_context, inspect_ssh, ServerTelemetry};
use crate::alphagsm::ssh_nodes::load_nodes;
use tauri::Manager;

/// Read runtime state and optional game metadata without controller/auth state.
/// All subprocess work happens outside the UI thread and existing console locks.
#[tauri::command]
pub async fn inspect_server_telemetry(
    app: tauri::AppHandle,
    server_id: String,
    node_id: Option<String>,
) -> ServerTelemetry {
    let Ok(context) = DiscoveryContext::from_system() else {
        return ServerTelemetry::unavailable("The server environment could not be inspected.");
    };
    let config_dir = if node_id.is_some() {
        match app.path().app_config_dir() {
            Ok(dir) => Some(dir),
            Err(_) => {
                return ServerTelemetry::unavailable("Saved SSH nodes could not be inspected.")
            }
        }
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        if let (Some(node_id), Some(dir)) = (node_id, config_dir) {
            let Ok(nodes) = load_nodes(&dir) else {
                return ServerTelemetry::unavailable("Saved SSH nodes could not be inspected.");
            };
            let Some(node) = nodes.iter().find(|node| node.id == node_id) else {
                return ServerTelemetry::unavailable("This SSH node is no longer registered.");
            };
            let Some(program) = find_command_in_path("ssh", &context) else {
                return ServerTelemetry::unavailable("The OpenSSH client is unavailable.");
            };
            inspect_ssh(&program, node, &dir.join("ssh-known-hosts"), &server_id)
        } else {
            inspect_local_with_context(&context, &server_id)
        }
    })
    .await
    .unwrap_or_else(|_| ServerTelemetry::unavailable("The telemetry check could not finish."))
}
