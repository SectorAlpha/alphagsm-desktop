use crate::alphagsm::control_access::{self as access, ControlProfile, ControlTransport, ProfileMetadata, UNAVAILABLE};
use crate::alphagsm::control_access_store::{SecretSlots, SlotProfileStore, TOO_LARGE, WINDOWS_ENTRY_LIMIT_UTF16_BYTES};
use crate::alphagsm::{console, control_process, discovery::DiscoveryContext, runtime_paths, ssh_nodes, ssh_target};
use keyring::Entry;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Manager;

const SERVICE: &str = "net.sector-alpha.alphagsm-desktop.control-access";
struct KeyringSlots;
impl SecretSlots for KeyringSlots {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        match Entry::new(SERVICE, account).map_err(|_| UNAVAILABLE)?.get_password() {
            Ok(raw) => Ok(Some(raw)), Err(keyring::Error::NoEntry) => Ok(None), Err(_) => Err(UNAVAILABLE.into()),
        }
    }
    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        Entry::new(SERVICE, account).map_err(|_| UNAVAILABLE)?.set_password(value).map_err(|_| UNAVAILABLE.into())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        match Entry::new(SERVICE, account).map_err(|_| UNAVAILABLE)?.delete_password() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()), Err(_) => Err(UNAVAILABLE.into()),
        }
    }
    fn max_entry_utf16_bytes(&self) -> Option<usize> {
        if cfg!(windows) { Some(WINDOWS_ENTRY_LIMIT_UTF16_BYTES) } else { None }
    }
}
const KEYRING_PROFILES: SlotProfileStore<KeyringSlots> = SlotProfileStore { slots: KeyringSlots };
fn store_lock() -> &'static Mutex<()> { static LOCK: OnceLock<Mutex<()>> = OnceLock::new(); LOCK.get_or_init(|| Mutex::new(())) }

struct NativeTransport { node_dir: PathBuf, context: DiscoveryContext }
impl ControlTransport for NativeTransport {
    fn execute(&self, profile: &ControlProfile, input: &[u8]) -> Result<Vec<u8>, String> {
        let mut command = match &profile.node_id {
            Some(node_id) => {
                let nodes = ssh_nodes::load_nodes(&self.node_dir).map_err(|_| UNAVAILABLE)?;
                let target = nodes.iter().find(|entry| &entry.id == node_id).ok_or("The SSH machine is unavailable or its host key is not trusted.")?;
                let known_hosts = self.node_dir.join("ssh-known-hosts");
                if matches!(ssh_nodes::host_key_state(&known_hosts, &target.host, target.port), ssh_nodes::HostKeyState::Unknown) { return Err("The SSH machine is unavailable or its host key is not trusted.".into()); }
                let program = console::find_command_in_path("ssh", &self.context).ok_or(UNAVAILABLE)?;
                let args = control_ssh_args(target, &known_hosts, &profile.socket_path)?;
                let mut command = Command::new(program); command.args(args); command
            }
            None => {
                let program = console::resolve_alphagsm_executable(&self.context).ok_or(UNAVAILABLE)?;
                let mut command = Command::new(program);
                command.args(["control", "request", "--socket", &profile.socket_path]);
                runtime_paths::configure_local_cli_command(&mut command, &self.context);
                command
            }
        };
        // No payload, credential, result or stderr is put in a preview or diagnostic.
        control_process::capture(&mut command, input, Duration::from_secs(12))
    }
}
fn control_ssh_args(target: &ssh_target::SshTarget, known_hosts: &Path, socket_path: &str) -> Result<Vec<String>, String> {
    ssh_target::ssh_bounded_exec_args(target, known_hosts, &[target.remote_bin.clone(), "control".into(), "request".into(), "--socket".into(), socket_path.into()]).map_err(|_| UNAVAILABLE.into())
}

#[tauri::command]
pub fn list_control_profiles() -> Result<Vec<ProfileMetadata>, String> {
    let _guard = store_lock().lock().map_err(|_| UNAVAILABLE)?;
    access::list_with(&KEYRING_PROFILES).map_err(|error| access::public_error(&error))
}
#[tauri::command]
pub fn import_control_profile(name: String, profile_json: String) -> Result<ProfileMetadata, String> {
    let _guard = store_lock().lock().map_err(|_| UNAVAILABLE)?;
    // Import failures are fixed messages; serde errors can contain the secret input.
    access::import_with(&KEYRING_PROFILES, &name, &profile_json).map_err(|error| import_error(&error))
}
/// Only fixed, non-secret messages leave an import; anything else could echo the secret input.
fn import_error(error: &str) -> String {
    if error == TOO_LARGE { TOO_LARGE.into() } else { "The access profile could not be saved. Check its version and unlock your system keyring.".into() }
}
#[tauri::command]
pub fn remove_control_profile(profile_id: String) -> Result<(), String> {
    let _guard = store_lock().lock().map_err(|_| UNAVAILABLE)?;
    access::remove_with(&KEYRING_PROFILES, &profile_id).map_err(|_| UNAVAILABLE.into())
}
#[tauri::command]
pub async fn request_control_access(app: tauri::AppHandle, profile_id: String, operation: String, params: Value) -> Result<Value, String> {
    let node_dir = app.path().app_config_dir().map_err(|_| UNAVAILABLE)?;
    tauri::async_runtime::spawn_blocking(move || {
        let context = DiscoveryContext::from_system().map_err(|_| UNAVAILABLE)?;
        access::request_with(&KEYRING_PROFILES, &NativeTransport { node_dir, context }, &profile_id, &operation, params)
            .map_err(|error| access::public_error(&error))
    }).await.map_err(|_| UNAVAILABLE)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn import_errors_surface_only_the_fixed_too_large_message() {
        assert_eq!(import_error(TOO_LARGE), TOO_LARGE);
        let masked = import_error("invalid type: string \"private-profile-secret\"");
        assert!(!masked.contains("private-profile-secret"));
        assert!(masked.contains("could not be saved"));
    }
    #[test]
    #[cfg(unix)]
    fn fake_local_cli_receives_only_control_request_arguments_and_stdin() {
        use std::os::unix::fs::PermissionsExt;
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("alphagsm-control-local-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let script = root.join("alphagsm");
        std::fs::write(&script, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"${0%/*}/args\"\n/bin/cat > \"${0%/*}/input\"\nprintf '%s' '{\"ok\":true,\"result\":{\"running\":false,\"containerId\":null}}'\n").unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        let bridge = NativeTransport { node_dir: root.clone(), context: DiscoveryContext { current_dir: root.clone(), executable_dir: root.clone(), home_dir: root.clone(), local_app_data: None, env_system_config: None, env_user_config: None, path_env: Some(root.display().to_string()) } };
        let profile = ControlProfile { protocol_version: 1, socket_path: "/run/control.sock".into(), client_id: "operator".into(), credential: "private-profile-secret".into(), node_id: None };
        bridge.execute(&profile, b"{\"credential\":\"private-profile-secret\"}\n").unwrap();
        assert_eq!(std::fs::read(root.join("input")).unwrap(), b"{\"credential\":\"private-profile-secret\"}\n");
        assert_eq!(std::fs::read_to_string(root.join("args")).unwrap(), "control\nrequest\n--socket\n/run/control.sock\n");
        let _ = std::fs::remove_dir_all(root);
    }
    #[test]
    #[cfg(unix)]
    fn fake_ssh_receives_fixed_arguments_and_json_only_on_stdin() {
        use std::os::unix::fs::PermissionsExt;
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("alphagsm-control-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let script = root.join("ssh");
        std::fs::write(&script, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/args\"\n/bin/cat > \"$(dirname \"$0\")/input\"\nprintf '%s' '{\"ok\":true,\"result\":{\"running\":false,\"containerId\":null}}'\n").unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        let target = ssh_target::parse_ssh_target(ssh_target::SshTargetInput { id: "games".into(), name: "Games".into(), host: "games.example".into(), user: "operator".into(), port: None, identity_file: None, jump: None, remote_bin: None, remote_data_path: None, remote_api_port: None }).unwrap();
        ssh_nodes::save_nodes(&root, &[target]).unwrap();
        ssh_nodes::remember_host_key(&root.join("ssh-known-hosts"), "games.example", 22, "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey").unwrap();
        let bridge = NativeTransport { node_dir: root.clone(), context: DiscoveryContext { current_dir: root.clone(), executable_dir: root.clone(), home_dir: root.clone(), local_app_data: None, env_system_config: None, env_user_config: None, path_env: Some(root.display().to_string()) } };
        let profile = ControlProfile { protocol_version: 1, socket_path: "/run/control.sock".into(), client_id: "operator".into(), credential: "private-profile-secret".into(), node_id: Some("games".into()) };
        bridge.execute(&profile, b"{\"credential\":\"private-profile-secret\"}\n").unwrap();
        assert_eq!(std::fs::read(root.join("input")).unwrap(), b"{\"credential\":\"private-profile-secret\"}\n");
        let args = std::fs::read_to_string(root.join("args")).unwrap();
        assert!(!args.contains("private-profile-secret")); assert!(!args.contains("owner-request"));
        assert!(args.contains("StrictHostKeyChecking=yes")); assert!(args.contains("'control' 'request'"));
        std::fs::remove_file(root.join("args")).unwrap();
        std::fs::remove_file(root.join("ssh-known-hosts")).unwrap();
        assert!(bridge.execute(&profile, b"{}\n").is_err());
        assert!(!root.join("args").exists());
        let _ = std::fs::remove_dir_all(root);
    }
    #[test]
    fn ssh_control_request_keeps_pinned_trust_and_has_no_secret_arguments() {
        let target = ssh_target::parse_ssh_target(ssh_target::SshTargetInput {
            id: "games".into(), name: "Games".into(), host: "games.example".into(), user: "operator".into(), port: Some(2222), identity_file: None, jump: None,
            remote_bin: Some("/usr/local/bin/alphagsm".into()), remote_data_path: None, remote_api_port: None,
        }).unwrap();
        let args = control_ssh_args(&target, Path::new("/tmp/known hosts"), "/run/control.sock").unwrap();
        assert!(args.iter().any(|arg| arg == "StrictHostKeyChecking=yes"));
        assert!(args.iter().any(|arg| arg == "-T"));
        assert!(!args.iter().any(|arg| arg == "-tt"));
        assert!(args.last().unwrap().contains("'control' 'request' '--socket' '/run/control.sock'"));
        assert!(!args.join(" ").contains("credential"));
        assert!(!args.join(" ").contains("owner-request"));
    }
}
