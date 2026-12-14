use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerModState {
    pub server_id: String,
    pub module_id: String,
    pub supports_mod: bool,
    pub enabled: bool,
    pub autoapply: bool,
    pub desired: Value,
    pub installed: Value,
    pub last_apply: Option<String>,
    pub errors: Vec<String>,
}

pub fn read_local_server_mod_state(server_id: &str) -> Result<LocalServerModState, String> {
    run_mod_state_helper(server_id, &[])
}

pub fn remove_local_server_desired_mod(
    server_id: &str,
    source: &str,
    index: usize,
) -> Result<LocalServerModState, String> {
    let index_arg = index.to_string();
    run_mod_state_helper(server_id, &["remove", source, &index_arg])
}

fn run_mod_state_helper(
    server_id: &str,
    helper_args: &[&str],
) -> Result<LocalServerModState, String> {
    let mut args = vec![server_id];
    args.extend_from_slice(helper_args);
    let stdout = super::desktop_cli::run("mod-state", &args)?;
    serde_json::from_str(&stdout).map_err(|error| error.to_string())
}
