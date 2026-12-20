use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri::Manager;

static WRITER: Mutex<()> = Mutex::new(());
const KEYS: &[&str] = &["alphagsm.guidedSetupDrafts", "alphagsm.serverDisplayNames", "alphagsm.pendingJobs.v1", "alphagsm.jobHistory", "alphagsm.desktopPreferences", "alphagsm.theme"];

#[tauri::command]
pub fn load_guided_state(app: tauri::AppHandle) -> Result<BTreeMap<String, String>, String> {
    let file = app.path().app_data_dir().map_err(|e| e.to_string())?.join("guided-setup.json");
    let bytes = match std::fs::read(file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(error) => return Err(error.to_string()),
    };
    let mut values: BTreeMap<String, String> = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    values.retain(|key, _| KEYS.contains(&key.as_str()));
    Ok(values)
}

#[tauri::command]
pub fn save_guided_state(app: tauri::AppHandle, values: BTreeMap<String, String>) -> Result<(), String> {
    let _activity = super::update_activity::begin_job()?;
    use std::io::Write;
    validate_values(&values)?;
    let _guard = WRITER.lock().map_err(|_| "Setup storage is unavailable.")?;
    let directory = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let temporary = directory.join(format!("guided-setup-{}.json.tmp", std::process::id()));
    let destination = directory.join("guided-setup.json");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
    file.write_all(&serde_json::to_vec(&values).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" { fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32; }
        let from: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = destination.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 1 | 8) } == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
    }
    #[cfg(not(target_os = "windows"))]
    std::fs::rename(temporary, destination).map_err(|e| e.to_string())?;
    Ok(())
}

fn validate_values(values: &BTreeMap<String, String>) -> Result<(), String> {
    if values.keys().any(|key| !KEYS.contains(&key.as_str())) {
        return Err("Only setup checkpoints can be saved here.".into());
    }
    if values.values().map(String::len).sum::<usize>() > 4 * 1024 * 1024 {
        return Err("Setup history is too large to save.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guided_state_excludes_authentication_and_arbitrary_storage_keys() {
        assert!(validate_values(&BTreeMap::from([("auth-token".into(), "example".into())])).is_err());
        assert!(validate_values(&BTreeMap::from([("alphagsm.guidedSetupDrafts".into(), "{}".into())])).is_ok());
        assert!(validate_values(&BTreeMap::from([
            ("alphagsm.desktopPreferences".into(), r#"{"automaticUpdates":false}"#.into()),
            ("alphagsm.theme".into(), "light".into()),
        ])).is_ok());
    }
}
