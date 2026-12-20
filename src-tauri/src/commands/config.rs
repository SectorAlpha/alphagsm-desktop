use crate::alphagsm::config::{read_config_file, write_config_file, ConfigScope, LocalConfigFile};
use crate::alphagsm::discovery::{resolve_config_paths, DiscoveryContext};

#[tauri::command]
pub fn read_local_config(scope: String) -> Result<LocalConfigFile, String> {
    let scope = ConfigScope::parse(&scope)?;
    let path = resolve_scope_path(scope)?;
    read_config_file(&path, scope).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn write_local_config(scope: String, contents: String) -> Result<LocalConfigFile, String> {
    let _activity = super::update_activity::begin_job()?;
    let scope = ConfigScope::parse(&scope)?;
    let path = resolve_scope_path(scope)?;
    write_config_file(&path, scope, &contents).map_err(|error| error.to_string())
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
