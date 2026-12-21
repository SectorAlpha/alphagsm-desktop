/// Pick a folder on this computer. SSH paths are entered on the remote form.
#[tauri::command]
pub async fn choose_installation_folder(initial: Option<String>) -> Result<Option<String>, String> {
    if let Some(path) = initial.as_deref().filter(|path| !path.is_empty()) {
        if path.len() > 4096
            || path.chars().any(char::is_control)
            || !std::path::Path::new(path).is_absolute()
        {
            return Err("Enter an absolute folder path on this computer.".into());
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title("Choose game installation folder");
        if let Some(initial) = initial.filter(|path| !path.is_empty()) {
            dialog = dialog.set_directory(initial);
        }
        dialog
            .pick_folder()
            .map(|path| {
                path.into_os_string()
                    .into_string()
                    .map_err(|_| "Choose a folder whose name can be displayed as text.".to_string())
            })
            .transpose()
    })
    .await
    .map_err(|_| {
        "The folder picker could not be opened. You can enter the folder path instead.".to_string()
    })?
}
