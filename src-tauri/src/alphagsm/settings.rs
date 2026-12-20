use serde::{Deserialize, Serialize};
use serde_json::Value;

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
    let stdout = super::desktop_cli::run("settings", &["read", server_id])?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}

pub fn write_local_server_setting(
    server_id: &str,
    key: &str,
    value: &str,
) -> Result<LocalServerSettingUpdateResult, String> {
    let stdout = super::desktop_cli::run("settings", &["write", server_id, key, value])?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}
