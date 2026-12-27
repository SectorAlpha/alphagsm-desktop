use crate::alphagsm::config::{
    read_config_file, validate_config_contents, write_config_file, ConfigScope, LocalConfigFile,
    WriteConfigResult,
};
use crate::alphagsm::discovery::{resolve_config_paths, DiscoveryContext};

#[tauri::command]
pub async fn read_local_config(scope: String) -> Result<LocalConfigFile, String> {
    super::blocking(move || {
        let scope = ConfigScope::parse(&scope)?;
        let path = resolve_scope_path(scope)?;
        read_config_file(&path, scope).map_err(|error| error.to_string())
    })
    .await
}

/// Saves a config file. `expected_modified_ms` is the modified time from the last read; the save
/// is refused if the file changed since. Problems in the contents come back as warnings and do
/// not stop the save.
#[tauri::command]
pub async fn write_local_config(
    scope: String,
    contents: String,
    expected_modified_ms: Option<u64>,
) -> Result<WriteConfigResult, String> {
    super::blocking(move || {
        let _activity = super::update_activity::begin_job()?;
        let scope = ConfigScope::parse(&scope)?;
        let path = resolve_scope_path(scope)?;
        let warnings = validate_config_contents(&contents);
        let file = write_config_file(&path, scope, &contents, expected_modified_ms)
            .map_err(|error| error.to_string())?;
        crate::alphagsm::health::PROBES.invalidate();
        Ok(WriteConfigResult { file, warnings })
    })
    .await
}

fn resolve_scope_path(scope: ConfigScope) -> Result<std::path::PathBuf, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let paths = resolve_config_paths(&context);

    match scope {
        ConfigScope::System => paths.system_config_path.ok_or_else(|| {
            "System AlphaGSM config location could not be resolved automatically.".to_string()
        }),
        ConfigScope::User => Ok(paths.user_config_path),
    }
}
