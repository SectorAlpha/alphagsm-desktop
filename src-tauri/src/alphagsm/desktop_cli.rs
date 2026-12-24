//! Bridge to the released executable, with compatibility for existing source installations.
use super::console::resolve_alphagsm_executable;
use super::discovery::{resolve_config_paths, DiscoveryContext};
use super::runtime_paths::{
    configure_managed_command, resolve_support_script, resolve_venv_python,
};
use serde::Deserialize;
use std::path::Path;
use std::process::Command;

pub(crate) const OPERATIONS: &[&str] = &[
    "catalog",
    "mod-state",
    "module-commands",
    "settings",
    "connection",
    "game-requirements",
    "first-start",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Capabilities {
    pub alpha_gsm_version: Option<String>,
    protocol_version: u32,
    operations: Vec<String>,
}

impl Capabilities {
    pub(crate) fn supports(&self, operation: &str) -> bool {
        self.operations.iter().any(|value| value == operation)
    }
}

pub(crate) fn capabilities(output: &[u8]) -> Option<Capabilities> {
    serde_json::from_slice::<Capabilities>(output)
        .ok()
        .filter(|result| {
            result.protocol_version == 1
                && OPERATIONS
                    .iter()
                    .all(|op| result.operations.iter().any(|value| value == op))
        })
}

/// Older managed and user installations have a source tree and use the packaged
/// compatibility scripts. A released runtime carries its own desktop commands.
pub(crate) fn uses_binary_api(root: &Path) -> bool {
    (root.join("release.json").is_file() || !root.join("src").is_dir())
        && (root.join("bin").join(super::console::cli_name()).is_file()
            || root.join(super::console::cli_name()).is_file())
}

/// A frozen one-file executable unpacks its native libraries before it can
/// answer, so its first launch needs this long.
pub(crate) const COLD_START_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

pub(crate) fn probe_timeout(root: &Path) -> std::time::Duration {
    // Source installations retain their existing short probe.
    if uses_binary_api(root) { COLD_START_TIMEOUT } else { std::time::Duration::from_secs(3) }
}

pub(crate) fn command(
    context: &DiscoveryContext,
    root: &Path,
    operation: &str,
) -> Result<Command, String> {
    let mut command = if uses_binary_api(root) {
        let cli = resolve_alphagsm_executable(context)
            .ok_or("The AlphaGSM executable is unavailable.")?;
        let mut cmd = Command::new(cli);
        cmd.args(["desktop", operation]);
        cmd
    } else {
        let script_name = match operation {
            "settings" => "server_settings_helper.py",
            "mod-state" => "server_mod_state_helper.py",
            "module-commands" => "server_module_commands_helper.py",
            "game-requirements" => "game_requirements_helper.py",
            "connection" => "server_connection_helper.py",
            "first-start" => "first_start_helper.py",
            _ => return Err("Unsupported desktop operation for a source installation.".into()),
        };
        let python =
            resolve_venv_python(context, root).ok_or("The game server runtime is unavailable.")?;
        let script = resolve_support_script(context, script_name)
            .ok_or("The desktop support script is unavailable.")?;
        let mut cmd = Command::new(python);
        if operation == "first-start" {
            cmd.args(["-I", "-B", "-u"]);
        }
        cmd.env("ALPHAGSM_ROOT", root).arg(script);
        cmd
    };
    configure_managed_command(&mut command, context, root);
    Ok(command)
}

pub(crate) fn run(operation: &str, args: &[&str]) -> Result<String, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let root = resolve_config_paths(&context)
        .alphagsm_root
        .ok_or("The AlphaGSM installation is unavailable.")?;
    let output = command(&context, &root, operation)?
        .args(args)
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let diagnostic = String::from_utf8_lossy(&output.stderr);
        if diagnostic.trim().is_empty() {
            Err(format!(
                "AlphaGSM {operation} exited with {}.",
                output.status
            ))
        } else {
            Err(diagnostic.trim().to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        ffi::OsStr,
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn external_source_installations_keep_their_interpreter_and_packaged_helper_arguments() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!(
            "alphagsm-source-api-{}-{stamp}",
            std::process::id()
        ));
        let root = temp.join("external");
        let python = root.join(if cfg!(windows) {
            ".venv/Scripts/python.exe"
        } else {
            ".venv/bin/python"
        });
        let scripts = temp.join("src-tauri/scripts");
        fs::create_dir_all(python.parent().unwrap()).unwrap();
        fs::write(&python, "").unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(&scripts).unwrap();
        let context = DiscoveryContext {
            current_dir: temp.clone(),
            executable_dir: temp.clone(),
            home_dir: temp.join("home"),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: None,
        };
        for (op, name) in [
            ("settings", "server_settings_helper.py"),
            ("mod-state", "server_mod_state_helper.py"),
            ("module-commands", "server_module_commands_helper.py"),
            ("connection", "server_connection_helper.py"),
            ("game-requirements", "game_requirements_helper.py"),
            ("first-start", "first_start_helper.py"),
        ] {
            let script = scripts.join(name);
            fs::write(&script, "").unwrap();
            let cmd = command(&context, &root, op).unwrap();
            assert_eq!(cmd.get_program(), python.as_os_str());
            let mut expected = Vec::new();
            if op == "first-start" {
                expected.extend([OsStr::new("-I"), OsStr::new("-B"), OsStr::new("-u")]);
            }
            expected.push(script.as_os_str());
            assert_eq!(cmd.get_args().collect::<Vec<_>>(), expected);
            assert!(cmd
                .get_envs()
                .any(|(k, v)| k == "ALPHAGSM_ROOT" && v == Some(root.as_os_str())));
        }
        fs::remove_dir_all(temp).unwrap();
    }
}
