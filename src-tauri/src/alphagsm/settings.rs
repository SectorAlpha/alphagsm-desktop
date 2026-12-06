use super::discovery::{resolve_config_paths, DiscoveryContext};
use super::runtime_paths::{configure_managed_command, resolve_support_script, resolve_venv_python};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerSetting {
    pub canonical_key: String,
    pub storage_key: String,
    pub description: String,
    pub value_type: String,
    pub apply_to: Vec<String>,
    pub aliases: Vec<String>,
    pub secret: bool,
    pub examples: Vec<String>,
    pub has_value: bool,
    pub current_value: Value,
    pub display_value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerSettingsPayload {
    pub server_id: String,
    pub module_id: String,
    pub settings: Vec<LocalServerSetting>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerSettingUpdateResult {
    pub server_id: String,
    pub canonical_key: String,
    pub storage_key: String,
    pub success: bool,
    pub current_value: Value,
    pub display_value: String,
}

pub fn read_local_server_settings(server_id: &str) -> Result<LocalServerSettingsPayload, String> {
    let stdout = run_helper_command(["read", server_id])?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}

pub fn write_local_server_setting(
    server_id: &str,
    key: &str,
    value: &str,
) -> Result<LocalServerSettingUpdateResult, String> {
    let stdout = run_helper_command(["write", server_id, key, value])?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}

fn run_helper_command<const N: usize>(args: [&str; N]) -> Result<String, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let alphagsm_root = resolve_config_paths(&context)
        .alphagsm_root
        .ok_or_else(|| "AlphaGSM root could not be resolved for settings access.".to_string())?;
    let python = resolve_python_executable(&context, &alphagsm_root).ok_or_else(|| {
        "Python executable could not be resolved for settings access.".to_string()
    })?;
    let helper = resolve_helper_path(&context)
        .ok_or_else(|| "Settings helper script could not be resolved.".to_string())?;

    let mut command = Command::new(&python);
    configure_managed_command(&mut command, &context, &alphagsm_root);
    let output = command
        .env("ALPHAGSM_ROOT", &alphagsm_root)
        .arg(&helper)
        .args(args)
        .output()
        .map_err(|error| error.to_string())?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.is_empty() {
            return Err(format!(
                "Settings helper failed with exit code {}.",
                output.status.code().unwrap_or(-1)
            ));
        }
        return Err(stderr);
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn resolve_python_executable(context: &DiscoveryContext, alphagsm_root: &Path) -> Option<PathBuf> {
    resolve_venv_python(context, alphagsm_root)
}

fn resolve_helper_path(context: &DiscoveryContext) -> Option<PathBuf> {
    resolve_support_script(context, "server_settings_helper.py")
}
