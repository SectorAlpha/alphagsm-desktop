#[tauri::command]
pub async fn inspect_local_server_installation(
    server_id: String,
    job_id: String,
    operation_started_at: Option<u64>,
) -> Result<crate::alphagsm::server_installation::ServerInstallationReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::alphagsm::server_installation::inspect_local_server_installation(
            &server_id,
            &job_id,
            operation_started_at,
        )
    })
    .await
    .map_err(|_| "The installation check stopped unexpectedly. Try checking again.".to_string())?
}
