use super::discovery::{resolve_config_paths, DiscoveryContext};
use super::runtime_paths::{configure_managed_command, resolve_support_script, resolve_venv_python};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;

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
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let alphagsm_root = resolve_config_paths(&context)
        .alphagsm_root
        .ok_or_else(|| "AlphaGSM root could not be resolved for mod state access.".to_string())?;
    let python = resolve_python_executable(&context, &alphagsm_root).ok_or_else(|| {
        "Python executable could not be resolved for mod state access.".to_string()
    })?;
    let helper = resolve_helper_path(&context)
        .ok_or_else(|| "Mod state helper script could not be resolved.".to_string())?;

    let mut command = Command::new(&python);
    configure_managed_command(&mut command, &context, &alphagsm_root);
    let output = command
        .env("ALPHAGSM_ROOT", &alphagsm_root)
        .arg(&helper)
        .arg(server_id)
        .args(helper_args)
        .output()
        .map_err(|error| error.to_string())?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.is_empty() {
            return Err(format!(
                "Mod state helper failed with exit code {}.",
                output.status.code().unwrap_or(-1)
            ));
        }
        return Err(stderr);
    }

    serde_json::from_str(&String::from_utf8_lossy(&output.stdout))
        .map_err(|error| error.to_string())
}

fn resolve_python_executable(context: &DiscoveryContext, alphagsm_root: &Path) -> Option<PathBuf> {
    resolve_venv_python(context, alphagsm_root)
}

fn resolve_helper_path(context: &DiscoveryContext) -> Option<PathBuf> {
    resolve_support_script(context, "server_mod_state_helper.py")
}
