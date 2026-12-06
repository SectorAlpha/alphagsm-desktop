use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use super::discovery::{discover_local_environment_with_context, resolve_config_paths, DiscoveryContext};
use super::runtime_paths::{configure_managed_command, resolve_support_script, resolve_venv_python};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstStartReport {
    pub server_id: String,
    pub module_id: Option<String>,
    pub can_create_world: bool,
    pub world_state: String,
    pub message: String,
    pub world_name: Option<String>,
    pub world_size: Option<u8>,
    pub legacy_world_detected: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorldSetupOptions { pub world_name: String, pub world_size: u8 }
impl WorldSetupOptions {
    pub fn validate(&self) -> Result<(), String> {
        if self.world_name.trim().is_empty() || self.world_name.chars().count() > 80 || self.world_name.chars().any(char::is_control) || !(1..=3).contains(&self.world_size) {
            return Err("Choose a single-line world name up to 80 characters and a Small, Medium or Large world.".into());
        }
        Ok(())
    }
}

fn world_report(server_id: &str, data: &Value, supported: bool) -> FirstStartReport {
    let mut report = FirstStartReport { server_id: server_id.into(), module_id: data.get("module").and_then(Value::as_str).map(str::to_string), can_create_world: false, world_state: "unknown".into(), message: "Use Start to open this server. A guided first-world action is unavailable.".into(), world_name: None, world_size: None, legacy_world_detected: false };
    if !supported { return report; }
    report.world_name = data.get("worldname").and_then(Value::as_str).filter(|name| name.chars().count() <= 80 && !name.chars().any(char::is_control)).map(str::to_string);
    report.world_size = data.get("worldsize").and_then(|value| value.as_u64().or_else(|| value.as_str()?.parse().ok())).filter(|size| (1..=3).contains(size)).map(|size| size as u8);
    let Some(directory) = data.get("dir").and_then(Value::as_str).map(Path::new).filter(|path| path.is_absolute() && path.is_dir()) else { return report; };
    let Some(world) = data.get("world").and_then(Value::as_str).filter(|name| !name.is_empty() && !name.contains(['/', '\\', ':']) && name.to_ascii_lowercase().ends_with(".wld")) else { return report; };
    let worlds = directory.join("Worlds");
    match std::fs::symlink_metadata(&worlds) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => return report,
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return report,
        _ => {}
    }
    match std::fs::symlink_metadata(worlds.join(world)) {
        Ok(_) => { report.world_state = "present".into(); report.message = "This world already exists. Use Start to open it.".into(); }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if let Some(executable) = data.get("exe_name").and_then(Value::as_str) {
                let relative = Path::new(executable);
                if !relative.is_absolute() && !executable.contains(':') && relative.components().all(|part| matches!(part, std::path::Component::Normal(_) | std::path::Component::CurDir)) {
                    let legacy = directory.join(relative.parent().unwrap_or_else(|| Path::new(""))).join("Worlds").join(world);
                    if legacy != worlds.join(world) && std::fs::symlink_metadata(legacy).is_ok() {
                        report.legacy_world_detected = true;
                        report.message = "An existing world was found beside the game executable. Its location needs review before this guide can create or start a world.".into();
                        return report;
                    }
                }
            }
            report.can_create_world = true; report.world_state = "missing".into();
            report.message = "Create this server's first world, then start it. Existing worlds are preserved.".into();
        }
        Err(_) => {}
    }
    report
}

pub fn inspect_with_context(context: &DiscoveryContext, server_id: &str) -> Result<FirstStartReport, String> {
    if server_id.is_empty() || server_id.len() > 64 || !server_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte)) {
        return Err("Choose a registered server on this computer.".into());
    }
    let environment = discover_local_environment_with_context(context).map_err(|_| "The server inventory could not be inspected.")?;
    let server = environment.servers.iter().find(|entry| entry.id == server_id).ok_or("This server is no longer registered on this computer.")?;
    use std::io::Read;
    let file = std::fs::File::open(&server.path).map_err(|_| "The server definition could not be read.")?;
    if !file.metadata().map_err(|_| "The server definition could not be inspected.")?.is_file() {
        return Err("The server definition is not a regular file.".into());
    }
    let mut bytes = Vec::new();
    file.take(1_048_577).read_to_end(&mut bytes).map_err(|_| "The server definition could not be read.")?;
    if bytes.len() > 1_048_576 { return Err("The server definition is too large to inspect.".into()); }
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| "The server definition could not be inspected.")?;
    let module_id = data.get("module").and_then(Value::as_str).ok_or("The registered game could not be identified.")?;
    let root = resolve_config_paths(context).alphagsm_root.ok_or("The game server runtime is unavailable.")?;
    let python = resolve_venv_python(context, &root).ok_or("The game server runtime is unavailable.")?;
    let helper = resolve_support_script(context, "first_start_helper.py").ok_or("The first-world helper is unavailable.")?;
    let mut command = Command::new(python);
    configure_managed_command(&mut command, context, &root);
    let mut child = command.env("ALPHAGSM_ROOT", &root).args(["-I", "-B"]).arg(helper).arg(module_id)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_| "The world check could not start.")?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err("This game's first-world options could not be checked. Use Start or review its logs.".into()),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => { let _ = child.kill(); let _ = child.wait(); return Err("The world check timed out. Try again.".into()); }
        }
    }
    let output = child.wait_with_output().map_err(|_| "The world check did not finish.")?;
    let metadata: Value = serde_json::from_slice(&output.stdout).map_err(|_| "The game returned an invalid first-world declaration.")?;
    let mut report = world_report(server_id, &data, metadata.get("supportsAutocreate").and_then(Value::as_bool) == Some(true) && metadata.get("worldSettingsSupported").and_then(Value::as_bool) == Some(true));
    if let Some(canonical) = metadata.get("moduleId").and_then(Value::as_str).filter(|value| value.len() <= 128 && !value.chars().any(char::is_control)) {
        report.module_id = Some(canonical.to_string());
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offers_creation_only_for_declared_missing_safe_world() {
        let root = std::env::temp_dir().join(format!("alphagsm-first-world-{}", std::process::id()));
        std::fs::create_dir_all(root.join("Worlds")).unwrap();
        let data = serde_json::json!({"dir":root,"world":"Friday.wld"});
        assert!(world_report("friday", &data, true).can_create_world);
        assert!(!world_report("friday", &data, false).can_create_world);
        std::fs::write(root.join("Worlds/Friday.wld"), "existing world").unwrap();
        let report = world_report("friday", &data, true);
        assert!(!report.can_create_world);
        assert_eq!(report.world_state, "present");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn missing_or_escaping_world_metadata_never_enables_creation() {
        for world in ["../other.wld", "/tmp/other.wld", "nested/../other.wld", "C:outside.wld", "Friday", ""] {
            let report = world_report("friday", &serde_json::json!({"dir":"/tmp","world":world}), true);
            assert!(!report.can_create_world);
            assert_eq!(report.world_state, "unknown");
        }
    }
    #[test]
    fn legacy_executable_relative_world_blocks_duplicate_generation() {
        let root = std::env::temp_dir().join(format!("alphagsm-legacy-world-{}", std::process::id()));
        let legacy = root.join("Linux/Worlds/Friday.wld");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        std::fs::write(&legacy, "preserved world").unwrap();
        let report = world_report("friday", &serde_json::json!({"dir":root,"world":"Friday.wld","exe_name":"Linux/TerrariaServer.bin.x86_64"}), true);
        assert!(!report.can_create_world);
        assert!(report.legacy_world_detected);
        assert_eq!(report.world_state, "unknown");
        assert_eq!(std::fs::read_to_string(legacy).unwrap(), "preserved world");
        assert!(!root.join("Worlds/Friday.wld").exists());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn world_options_accept_only_a_bounded_name_and_native_size() {
        assert!(WorldSetupOptions { world_name: "Friday world".into(), world_size: 1 }.validate().is_ok());
        for (name, size) in [("", 1), ("Friday\nworld", 1), ("Friday", 0), ("Friday", 4)] {
            assert!(WorldSetupOptions { world_name: name.into(), world_size: size }.validate().is_err());
        }
        assert!(serde_json::from_str::<WorldSetupOptions>(r#"{"worldName":"Friday","worldSize":1,"seed":"unsupported"}"#).is_err());
    }
}
