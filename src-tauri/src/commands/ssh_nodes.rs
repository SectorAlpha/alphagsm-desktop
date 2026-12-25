use crate::alphagsm::actions::LocalServerCommandResult;
use crate::alphagsm::catalog::LocalGameModule;
use crate::alphagsm::console::find_command_in_path;
use crate::alphagsm::console_session::ConsoleLaunchResult;
use crate::alphagsm::discovery::DiscoveryContext;
use crate::alphagsm::ssh_nodes::{
    host_key_line_fingerprint, load_nodes, remember_host_key, replace_host_key, save_nodes,
    trusted_host_key_fingerprint, trusted_host_key_type, trusted_key_moved, HOST_KEY_TYPES,
};
use crate::alphagsm::ssh_failure::{
    classify_keyscan_failure, classify_ssh_failure, SshError, SshFailure,
};
use crate::alphagsm::ssh_inventory::{capture, CaptureError, DISCOVERY_DEADLINE};
use crate::alphagsm::ssh_preflight::{test_ssh_target, SshNodeHealth};
use crate::alphagsm::ssh_provision::{
    list_remote_game_modules, stream_remote_provision, validate_provisioning_ids, ProvisionAction,
};
use crate::alphagsm::ssh_session::{
    list_remote_server_ids, run_remote_command, stream_remote_command, SshConsoleSession,
    SshExecRequest,
};
use crate::alphagsm::ssh_target::{parse_ssh_target, SshTarget, SshTargetInput};
use serde::Serialize;
use serde_json::Value;
use std::io::{ErrorKind, Read};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

const KNOWN_HOSTS_FILE: &str = "ssh-known-hosts";
/// ssh-keyscan's `-T`: how long it waits for a silent host before giving up.
const KEYSCAN_TIMEOUT_SECS: u64 = 5;
/// Enough of the jump tunnel's last diagnostics to classify them.
const TUNNEL_STDERR_LIMIT: usize = 8192;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshNodeRecord {
    pub id: String,
    pub name: String,
    pub user: String,
    pub host: String,
    pub port: u16,
    pub identity_file: Option<String>,
    pub jump: Option<String>,
    pub remote_bin: String,
    pub remote_data_path: String,
    pub remote_api_port: Option<u16>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshNodeServer {
    pub node_id: String,
    pub server_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshHostKeyOffer {
    /// The exact line to save if the user trusts it.
    pub line: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshHostKeyChange {
    pub old_key_type: String,
    pub old_fingerprint: String,
    pub new_key_type: String,
    pub new_fingerprint: String,
}

#[derive(Debug, Clone)]
struct SshNodeWrite {
    id: String,
    name: String,
    user: String,
    host: String,
    port: Option<u16>,
    identity_file: Option<String>,
    jump: Option<String>,
    remote_bin: Option<String>,
    remote_data_path: Option<String>,
    remote_api_port: Option<u16>,
}

#[tauri::command]
pub fn list_ssh_nodes(app: tauri::AppHandle) -> Result<Vec<SshNodeRecord>, String> {
    list_ssh_nodes_in(&node_config_dir(&app)?)
}

#[tauri::command]
pub fn save_ssh_node(
    app: tauri::AppHandle,
    id: String,
    name: String,
    user: String,
    host: String,
    port: Option<u16>,
    identity_file: Option<String>,
    jump: Option<String>,
    remote_bin: Option<String>,
    remote_data_path: Option<String>,
    remote_api_port: Option<u16>,
) -> Result<SshNodeRecord, String> {
    let _activity = super::update_activity::begin_job()?;
    save_ssh_node_in(
        &node_config_dir(&app)?,
        SshNodeWrite {
            id,
            name,
            user,
            host,
            port,
            identity_file,
            jump,
            remote_bin,
            remote_data_path,
            remote_api_port,
        },
    )
}

#[tauri::command]
pub fn delete_ssh_node(app: tauri::AppHandle, node_id: String) -> Result<(), String> {
    let _activity = super::update_activity::begin_job()?;
    delete_ssh_node_in(&node_config_dir(&app)?, &node_id)
}

#[tauri::command]
pub fn trust_ssh_host_key(
    app: tauri::AppHandle,
    node_id: String,
    key_line: String,
) -> Result<(), String> {
    let _activity = super::update_activity::begin_job()?;
    trust_ssh_host_key_in(&node_config_dir(&app)?, &node_id, &key_line)
}

#[tauri::command]
pub async fn read_ssh_host_key(
    app: tauri::AppHandle,
    node_id: String,
) -> Result<SshHostKeyOffer, SshError> {
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let program = resolve_command(&context, "ssh-keyscan")?;
    tauri::async_runtime::spawn_blocking(move || offer_ssh_host_key_in(&dir, &program, &node_id))
        .await
        .map_err(|_| SshError::Other("SSH host key scan task failed.".to_string()))?
}

/// The trusted and the offered fingerprint of a node whose host key changed.
/// Nothing is written.
#[tauri::command]
pub async fn read_ssh_host_key_change(
    app: tauri::AppHandle,
    node_id: String,
) -> Result<SshHostKeyChange, SshError> {
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let program = resolve_command(&context, "ssh-keyscan")?;
    tauri::async_runtime::spawn_blocking(move || {
        read_ssh_host_key_change_in(&dir, &program, &node_id)
    })
    .await
    .map_err(|_| SshError::Other("SSH host key scan task failed.".to_string()))?
}

/// Only for an explicit user action that showed both fingerprints.
#[tauri::command]
pub async fn replace_ssh_host_key(
    app: tauri::AppHandle,
    node_id: String,
    expected_old_fingerprint: String,
    new_fingerprint: String,
) -> Result<(), SshError> {
    let _activity = super::update_activity::begin_job()?;
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let program = resolve_command(&context, "ssh-keyscan")?;
    tauri::async_runtime::spawn_blocking(move || {
        replace_ssh_host_key_in(
            &dir,
            &program,
            &node_id,
            &expected_old_fingerprint,
            &new_fingerprint,
        )
    })
    .await
    .map_err(|_| SshError::Other("SSH host key replacement task failed.".to_string()))?
}

/// Checks the connection and what the machine needs. Changes nothing.
#[tauri::command]
pub async fn test_ssh_node(
    app: tauri::AppHandle,
    node_id: String,
) -> Result<SshNodeHealth, SshError> {
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let (program, node, known_hosts) = prepare_ssh_job(&dir, &context, &node_id)?;
        test_ssh_target(&program, &node, &known_hosts)
    })
    .await
    .map_err(|_| SshError::Other("SSH connection check task failed.".to_string()))?
}

#[tauri::command]
pub async fn list_ssh_node_servers(
    app: tauri::AppHandle,
    node_id: String,
) -> Result<Vec<SshNodeServer>, SshError> {
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let program = resolve_command(&context, "ssh")?;
    tauri::async_runtime::spawn_blocking(move || {
        list_ssh_node_servers_with(&dir, &program, &node_id)
    })
    .await
    .map_err(|_| SshError::Other("SSH server inventory task failed.".to_string()))?
}

#[tauri::command]
pub async fn list_ssh_game_modules(
    app: tauri::AppHandle,
    node_id: String,
) -> Result<Vec<LocalGameModule>, SshError> {
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let (program, node, known_hosts) = prepare_ssh_job(&dir, &context, &node_id)?;
        list_remote_game_modules(&program, &node, &known_hosts)
    })
    .await
    .map_err(|_| SshError::Other("SSH module catalog task failed.".to_string()))?
}

#[tauri::command]
pub async fn create_ssh_server_streaming(
    app: tauri::AppHandle,
    job_id: String,
    node_id: String,
    server_id: String,
    module_id: String,
    run_setup: bool,
    install_directory: Option<String>,
) -> Result<String, SshError> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_provisioning_ids(&server_id, Some(&module_id))?;
        let dir = node_config_dir(&app)?;
        let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
        let (program, node, known_hosts) =
            begin_provisioning_job(&dir, &context, &node_id, &server_id, Some(&module_id))?;
        let install_directory = match install_directory {
            Some(folder) => folder,
            None => format!(
                "{}/{}",
                crate::commands::installation_folders::folder_for_target(&app, Some(&node_id))?
                    .trim_end_matches('/'),
                server_id
            ),
        };
        crate::alphagsm::ssh_provision::validate_remote_install_directory(&install_directory)?;
        stream_remote_provision(
            app,
            job_id.clone(),
            &program,
            &node,
            &known_hosts,
            ProvisionAction::Create {
                server_id: &server_id,
                module_id: &module_id,
                run_setup,
                install_directory: Some(&install_directory),
            },
        )?;
        Ok(job_id)
    })
    .await
    .map_err(|_| SshError::Other("The SSH server creation task could not start.".to_string()))?
}

#[tauri::command]
pub fn setup_ssh_server_streaming(
    app: tauri::AppHandle,
    job_id: String,
    node_id: String,
    server_id: String,
    install_directory: Option<String>,
) -> Result<String, SshError> {
    validate_provisioning_ids(&server_id, None)?;
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let (program, node, known_hosts) =
        begin_provisioning_job(&dir, &context, &node_id, &server_id, None)?;
    if let Some(folder) = install_directory.as_deref() {
        crate::alphagsm::ssh_provision::validate_remote_install_directory(folder)?;
    }
    stream_remote_provision(
        app,
        job_id.clone(),
        &program,
        &node,
        &known_hosts,
        ProvisionAction::Setup {
            server_id: &server_id,
            install_directory: install_directory.as_deref(),
        },
    )?;
    Ok(job_id)
}

#[tauri::command]
pub async fn run_ssh_server_command(
    app: tauri::AppHandle,
    node_id: String,
    server_id: String,
    command: String,
    input: Option<String>,
    lines: Option<u32>,
) -> Result<LocalServerCommandResult, SshError> {
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let program = resolve_command(&context, "ssh")?;
    tauri::async_runtime::spawn_blocking(move || {
        run_ssh_server_command_with(
            &dir,
            &program,
            &node_id,
            &server_id,
            &command,
            input.as_deref(),
            lines,
        )
    })
    .await
    .map_err(|_| SshError::Other("SSH server command task failed.".to_string()))?
}

#[tauri::command]
pub fn run_ssh_server_job_streaming(
    app: tauri::AppHandle,
    job_id: String,
    node_id: String,
    server_id: String,
    command: String,
) -> Result<String, SshError> {
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let (program, node, known_hosts) = begin_streaming_job(&dir, &context, &node_id, &command)?;
    stream_remote_command(
        app,
        job_id.clone(),
        &program,
        &node,
        &known_hosts,
        &server_id,
        &command,
    )?;
    Ok(job_id)
}

/// Stop a running SSH job by killing the local ssh. Start, restart and restore
/// are refused. The remote command may keep running.
#[tauri::command]
pub async fn cancel_ssh_job(job_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::alphagsm::ssh_session::cancel_ssh_job(&job_id))
        .await
        .map_err(|_| "The cancel task failed.".to_string())?
}

#[tauri::command]
pub fn connect_ssh_server_console(
    node_id: String,
    server_id: String,
    app: tauri::AppHandle,
    sessions: tauri::State<SshConsoleSession>,
) -> Result<ConsoleLaunchResult, SshError> {
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let program = resolve_command(&context, "ssh")?;
    let emit_app = app.clone();
    connect_ssh_server_console_with(
        &dir,
        &program,
        &node_id,
        &server_id,
        sessions.inner(),
        move |event, payload| {
            let _ = emit_app.emit(event, payload);
        },
    )
}

#[tauri::command]
pub async fn send_ssh_server_console_input(
    session_id: String,
    input: String,
    sessions: tauri::State<'_, SshConsoleSession>,
) -> Result<(), String> {
    let sessions = sessions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || sessions.send_input(&session_id, &input))
        .await
        .map_err(|_| "SSH console input delivery task failed.".to_string())?
}

#[tauri::command]
pub fn close_ssh_server_console_session(
    session_id: String,
    app: tauri::AppHandle,
    sessions: tauri::State<SshConsoleSession>,
) -> Result<(), String> {
    sessions.close(
        move |event, payload| {
            let _ = app.emit(event, payload);
        },
        &session_id,
    )
}

#[tauri::command]
pub fn start_ssh_node_forward(
    node_id: String,
    app: tauri::AppHandle,
    sessions: tauri::State<SshConsoleSession>,
) -> Result<u16, SshError> {
    let _activity = super::update_activity::begin_job()?;
    let dir = node_config_dir(&app)?;
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let program = resolve_command(&context, "ssh")?;
    start_ssh_node_forward_with(&dir, &program, &node_id, sessions.inner())
}

#[tauri::command]
pub fn stop_ssh_node_forward(
    node_id: String,
    sessions: tauri::State<SshConsoleSession>,
) -> Result<(), String> {
    let _activity = super::update_activity::begin_job()?;
    stop_ssh_node_forward_with(sessions.inner(), &node_id)
}

fn connect_ssh_server_console_with<F>(
    dir: &Path,
    program: &Path,
    node_id: &str,
    server_id: &str,
    sessions: &SshConsoleSession,
    emit: F,
) -> Result<ConsoleLaunchResult, SshError>
where
    F: Fn(&str, Value) + Clone + Send + 'static,
{
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    Ok(sessions.start(emit, program, &node, &known_hosts_path(dir), server_id)?)
}

fn start_ssh_node_forward_with(
    dir: &Path,
    program: &Path,
    node_id: &str,
    sessions: &SshConsoleSession,
) -> Result<u16, SshError> {
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    sessions.open_node_forward(node_id, program, &node, &known_hosts_path(dir))
}

fn stop_ssh_node_forward_with(sessions: &SshConsoleSession, node_id: &str) -> Result<(), String> {
    sessions.stop_node_forward(node_id)
}

fn list_ssh_nodes_in(dir: &Path) -> Result<Vec<SshNodeRecord>, String> {
    Ok(load_nodes(dir)?.iter().map(record_from_target).collect())
}

fn save_ssh_node_in(dir: &Path, input: SshNodeWrite) -> Result<SshNodeRecord, String> {
    let target = parse_ssh_target(target_input(&input))?;
    let mut nodes = load_nodes(dir)?;
    if let Some(existing) = nodes.iter_mut().find(|node| node.id == target.id) {
        *existing = target.clone();
    } else {
        nodes.push(target.clone());
    }
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    save_nodes(dir, &nodes)?;
    Ok(record_from_target(&target))
}

fn delete_ssh_node_in(dir: &Path, node_id: &str) -> Result<(), String> {
    let mut nodes = load_nodes(dir)?;
    let before = nodes.len();
    nodes.retain(|node| node.id != node_id);
    if nodes.len() == before {
        return Err(missing_node(node_id));
    }
    save_nodes(dir, &nodes)
}

fn trust_ssh_host_key_in(dir: &Path, node_id: &str, key_line: &str) -> Result<(), String> {
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    remember_host_key(&known_hosts_path(dir), &node.host, node.port, key_line)
}

fn offer_ssh_host_key_in(
    dir: &Path,
    program: &Path,
    node_id: &str,
) -> Result<SshHostKeyOffer, SshError> {
    let line = read_ssh_host_key_in(dir, program, node_id)?;
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    let fingerprint = host_key_line_fingerprint(&line, &node.host, node.port)?;
    Ok(SshHostKeyOffer { line, fingerprint })
}

fn read_ssh_host_key_in(dir: &Path, program: &Path, node_id: &str) -> Result<String, SshError> {
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    let trusted = trusted_host_key_type(&known_hosts_path(dir), &node.host, node.port);
    let line = scan_node_key(dir, program, &node, trusted)?;
    // Another type is never offered for trust beside a trusted line.
    if trusted.is_some_and(|key_type| key_line_type(&line) != key_type) {
        return Err(SshFailure::HostKeyChanged { host: node.host }.into());
    }
    Ok(line)
}

fn scan_node_key(
    dir: &Path,
    program: &Path,
    node: &SshTarget,
    key_type: Option<&str>,
) -> Result<String, SshError> {
    read_offered_host_key(
        program,
        &node.host,
        node.port,
        node.jump.as_deref(),
        &known_hosts_path(dir),
        node.identity_file.as_deref(),
        key_type,
    )
}

fn read_ssh_host_key_change_in(
    dir: &Path,
    program: &Path,
    node_id: &str,
) -> Result<SshHostKeyChange, SshError> {
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    let known_hosts = known_hosts_path(dir);
    let old_fingerprint = trusted_host_key_fingerprint(&known_hosts, &node.host, node.port)
        .ok_or_else(|| format!("No trusted host key is saved for {}.", node.host))?;
    let old_key_type = trusted_host_key_type(&known_hosts, &node.host, node.port);
    // The trusted type if the host still offers it; otherwise the type changed too.
    let offered = scan_node_key(dir, program, &node, old_key_type)?;
    Ok(SshHostKeyChange {
        old_key_type: old_key_type.unwrap_or_default().to_string(),
        old_fingerprint,
        new_key_type: key_line_type(&offered).to_string(),
        new_fingerprint: host_key_line_fingerprint(&offered, &node.host, node.port)?,
    })
}

fn replace_ssh_host_key_in(
    dir: &Path,
    program: &Path,
    node_id: &str,
    expected_old_fingerprint: &str,
    new_fingerprint: &str,
) -> Result<(), SshError> {
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    let known_hosts = known_hosts_path(dir);
    if trusted_host_key_fingerprint(&known_hosts, &node.host, node.port).as_deref()
        != Some(expected_old_fingerprint)
    {
        return Err(trusted_key_moved(&node.host).into());
    }
    // Scan again, so only the key the user saw can be saved.
    let key_type = trusted_host_key_type(&known_hosts, &node.host, node.port);
    let offered = scan_node_key(dir, program, &node, key_type)?;
    if host_key_line_fingerprint(&offered, &node.host, node.port)? != new_fingerprint {
        return Err(format!(
            "{} now offers a different key from the one you reviewed. Nothing was replaced.",
            node.host
        )
        .into());
    }
    replace_host_key(
        &known_hosts,
        &node.host,
        node.port,
        expected_old_fingerprint,
        &offered,
    )?;
    Ok(())
}

fn list_ssh_node_servers_with(
    dir: &Path,
    program: &Path,
    node_id: &str,
) -> Result<Vec<SshNodeServer>, SshError> {
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    let known_hosts = known_hosts_path(dir);
    // Older Python installations or unreadable definitions must not remove a
    // server from the existing filename inventory. Enrichment is best effort.
    let (sender, receiver) = std::sync::mpsc::channel();
    {
        let (program, node, known_hosts) =
            (program.to_path_buf(), node.clone(), known_hosts.clone());
        std::thread::spawn(move || {
            let modules = crate::alphagsm::ssh_inventory::list_remote_server_modules(
                &program,
                &node,
                &known_hosts,
            );
            let _ = sender.send(modules.unwrap_or_default());
        });
    }
    // A failed list returns at once. The probe is left to end at its own deadline.
    let ids = list_remote_server_ids(program, &node, &known_hosts)?;
    let modules = receiver.recv().unwrap_or_default();
    Ok(ids
        .into_iter()
        .map(|server_id| SshNodeServer {
            node_id: node.id.clone(),
            module_id: modules.get(&server_id).cloned(),
            server_id,
        })
        .collect())
}

fn run_ssh_server_command_with(
    dir: &Path,
    program: &Path,
    node_id: &str,
    server_id: &str,
    command: &str,
    input: Option<&str>,
    lines: Option<u32>,
) -> Result<LocalServerCommandResult, SshError> {
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    run_remote_command(SshExecRequest {
        program,
        target: &node,
        known_hosts: &known_hosts_path(dir),
        server_id,
        command,
        input,
        lines,
    })
}

fn begin_streaming_job(
    dir: &Path,
    context: &DiscoveryContext,
    node_id: &str,
    command: &str,
) -> Result<(PathBuf, SshTarget, PathBuf), SshError> {
    let _parsed = crate::alphagsm::actions::MirroredServerCommand::parse(command)?;
    prepare_ssh_job(dir, context, node_id)
}

fn begin_provisioning_job(
    dir: &Path,
    context: &DiscoveryContext,
    node_id: &str,
    server_id: &str,
    module_id: Option<&str>,
) -> Result<(PathBuf, SshTarget, PathBuf), SshError> {
    validate_provisioning_ids(server_id, module_id)?;
    prepare_ssh_job(dir, context, node_id)
}

fn prepare_ssh_job(
    dir: &Path,
    context: &DiscoveryContext,
    node_id: &str,
) -> Result<(PathBuf, SshTarget, PathBuf), SshError> {
    let nodes = load_nodes(dir)?;
    let node = find_node(&nodes, node_id)?;
    let program = resolve_command(context, "ssh")?;
    Ok((program, node, known_hosts_path(dir)))
}

fn read_offered_host_key(
    program: &Path,
    host: &str,
    port: u16,
    jump: Option<&str>,
    known_hosts: &Path,
    identity: Option<&Path>,
    key_type: Option<&str>,
) -> Result<String, SshError> {
    // A leading hyphen is an ssh-keyscan option, not a host. Do not spawn.
    if host.starts_with('-') {
        return Err("SSH host must not start with a hyphen.".to_string().into());
    }
    if let Some(jump) = jump {
        let route = jump_route(jump, host, port)?;
        return read_offered_host_key_through_jump(
            program,
            &route,
            known_hosts,
            identity,
            key_type,
        );
    }
    scan_host_key(program, host, port, host, port, key_type, true)
}

/// The machine as reached through its jump, after the same jump grammar that
/// exec, console, and forward reject before ssh exists.
fn jump_route(jump: &str, host: &str, port: u16) -> Result<SshTarget, String> {
    let mut route = parse_ssh_target(SshTargetInput {
        id: "jump-check".into(),
        name: "jump-check".into(),
        user: "operator".into(),
        host: host.to_string(),
        port: Some(port),
        identity_file: None,
        jump: Some(jump.to_string()),
        remote_bin: None,
        remote_data_path: None,
        remote_api_port: None,
    })?;
    // For a diagnostic that names no user, such as too many authentication failures.
    if let Some((user, _)) = jump.split_once('@') {
        route.user = user.to_string();
    }
    Ok(route)
}

fn read_offered_host_key_through_jump(
    keyscan: &Path,
    route: &SshTarget,
    known_hosts: &Path,
    identity: Option<&Path>,
    key_type: Option<&str>,
) -> Result<String, SshError> {
    // ssh-keyscan has no -J. Forward the target's SSH port through the jump, then
    // scan that socket. The operator still confirms the line; nothing is written
    // to known_hosts here, and StrictHostKeyChecking stays yes.
    let (host, port) = (route.host.as_str(), route.port);
    let jump = route.jump.as_deref().unwrap_or_default();
    let local_port = reserve_scan_port()?;
    let args = jump_tunnel_args(jump, host, port, local_port, known_hosts, identity)?;
    let ssh = ssh_beside_keyscan(keyscan);
    let mut child = spawn_jump_tunnel(&ssh, &args)?;
    let diagnostics = drain_tunnel_stderr(&mut child);
    let (listening, reaped) = tunnel_is_listening(&mut child, local_port);
    let scanned = listening.then(|| {
        scan_host_key(
            keyscan,
            "127.0.0.1",
            local_port,
            host,
            port,
            key_type,
            false,
        )
    });
    finish_jump_tunnel(&mut child, reaped);
    if let Some(Ok(line)) = scanned {
        return Ok(line);
    }
    // The scan only saw the loopback end, so ssh knows better why it failed.
    let stderr = diagnostics
        .recv_timeout(Duration::from_secs(1))
        .unwrap_or_default();
    if let Some(failure) = classify_ssh_failure(Some(255), &stderr, route, false) {
        return Err(failure.knowing_trusted_keys(known_hosts, route).into());
    }
    scanned.unwrap_or_else(|| Err(no_host_key(host)))
}

/// Reads the tunnel's stderr to its end, keeping the last few lines.
fn drain_tunnel_stderr(child: &mut Child) -> std::sync::mpsc::Receiver<String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    if let Some(mut stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut kept = Vec::new();
            let mut chunk = [0u8; 1024];
            while let Ok(read @ 1..) = stderr.read(&mut chunk) {
                kept.extend_from_slice(&chunk[..read]);
                let excess = kept.len().saturating_sub(TUNNEL_STDERR_LIMIT);
                kept.drain(..excess);
            }
            let _ = sender.send(String::from_utf8_lossy(&kept).into_owned());
        });
    }
    receiver
}

fn jump_tunnel_args(
    jump: &str,
    host: &str,
    port: u16,
    local_port: u16,
    known_hosts: &Path,
    identity: Option<&Path>,
) -> Result<Vec<String>, String> {
    let (destination, jump_port) = split_jump(jump);
    let known_hosts_value = quote_known_hosts_path(known_hosts)?;
    let null_device = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut args = vec![
        "-F".to_string(),
        null_device.to_string(),
        "-N".to_string(),
        "-o".to_string(),
        "BatchMode=yes".to_string(),
        "-o".to_string(),
        "StrictHostKeyChecking=yes".to_string(),
        "-o".to_string(),
        "UpdateHostKeys=no".to_string(),
        "-o".to_string(),
        format!("UserKnownHostsFile={known_hosts_value}"),
        "-o".to_string(),
        format!("GlobalKnownHostsFile={null_device}"),
        "-o".to_string(),
        "ExitOnForwardFailure=yes".to_string(),
        "-L".to_string(),
        format!("127.0.0.1:{local_port}:{host}:{port}"),
        "-p".to_string(),
        jump_port,
    ];
    if let Some(identity) = identity {
        let display = identity.display().to_string();
        if display.starts_with('-') {
            return Err("SSH identity file must not start with a hyphen.".to_string());
        }
        args.push("-i".to_string());
        args.push(display);
        args.push("-o".to_string());
        args.push("IdentitiesOnly=yes".to_string());
    }
    args.extend(crate::alphagsm::ssh_target::bounded_option_args());
    args.push(destination);
    Ok(args)
}

fn split_jump(jump: &str) -> (String, String) {
    if let Some((destination, port)) = jump.rsplit_once(':') {
        if !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()) {
            return (destination.to_string(), port.to_string());
        }
    }
    (jump.to_string(), "22".to_string())
}

fn quote_known_hosts_path(path: &Path) -> Result<String, String> {
    let value = path.display().to_string();
    if value.contains('"') {
        return Err("SSH known hosts path must not contain a double quote.".to_string());
    }
    Ok(format!("\"{value}\""))
}

fn ssh_beside_keyscan(keyscan: &Path) -> PathBuf {
    let name = if cfg!(windows) { "ssh.exe" } else { "ssh" };
    match keyscan.parent() {
        Some(dir) => dir.join(name),
        None => PathBuf::from(name),
    }
}

fn spawn_jump_tunnel(program: &Path, args: &[String]) -> Result<Child, SshError> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command.spawn().map_err(|error| {
        if error.kind() == ErrorKind::NotFound {
            SshFailure::ClientMissing.into()
        } else {
            error.to_string().into()
        }
    })
}

fn tunnel_is_listening(child: &mut Child, port: u16) -> (bool, bool) {
    // The bool pair is (listening, reaped). try_wait reaps, so a later kill(-pid)
    // must not run after that or it can hit a recycled process group.
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return (false, true),
            Ok(None) => {
                if TcpStream::connect_timeout(
                    &SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
                    Duration::from_millis(20),
                )
                .is_ok()
                {
                    return (true, false);
                }
                if Instant::now() >= deadline {
                    return (false, false);
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return (false, false),
        }
    }
}

fn finish_jump_tunnel(child: &mut Child, already_reaped: bool) {
    if already_reaped {
        return;
    }
    signal_child_group(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

fn signal_child_group(pid: u32) {
    if pid <= 1 {
        return;
    }
    let Some(pid) = i32::try_from(pid).ok().filter(|pid| *pid > 0) else {
        return;
    };
    #[cfg(unix)]
    {
        extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        const SIGKILL: i32 = 9;
        unsafe {
            let _ = kill(-pid, SIGKILL);
        }
    }
}

fn reserve_scan_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("Could not reserve a loopback port: {error}"))?;
    listener
        .local_addr()
        .map(|address| address.port())
        .map_err(|error| format!("Could not read the reserved loopback port: {error}"))
}

fn scan_host_key(
    program: &Path,
    scan_host: &str,
    scan_port: u16,
    marker_host: &str,
    marker_port: u16,
    key_type: Option<&str>,
    direct: bool,
) -> Result<String, SshError> {
    let timeout_arg = KEYSCAN_TIMEOUT_SECS.to_string();
    let port_arg = scan_port.to_string();
    let args = [
        "-T",
        timeout_arg.as_str(),
        "-p",
        port_arg.as_str(),
        scan_host,
    ];
    if program.is_absolute() && !program.is_file() {
        return Err(SshFailure::ClientMissing.into());
    }
    let started = Instant::now();
    let output = capture(Command::new(program).args(args), DISCOVERY_DEADLINE).map_err(
        |error| match error {
            CaptureError::Spawn(error) => SshError::Other(error),
            CaptureError::TimedOut => SshFailure::TimedOut {
                host: marker_host.to_string(),
            }
            .into(),
            CaptureError::TooMuchOutput => no_host_key(marker_host),
        },
    )?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let offered = offered_keys(&stdout);
    // marker_host is the node, even when the scan socket is the jump forward.
    if let Some(line) = offered_key_line(&offered, key_type, marker_host, marker_port) {
        return Ok(line);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    if let Some(failure) = classify_keyscan_failure(&stderr, marker_host, marker_port) {
        return Err(failure.into());
    }
    let silent = stderr.trim().is_empty();
    let only_banners = stderr
        .lines()
        .all(|line| line.trim().is_empty() || line.starts_with('#'));
    // Half a second of slack for keyscan's own clock.
    let waited_out =
        started.elapsed() >= Duration::from_secs(KEYSCAN_TIMEOUT_SECS) - Duration::from_millis(500);
    if only_banners && waited_out {
        return Err(SshFailure::TimedOut {
            host: marker_host.to_string(),
        }
        .into());
    }
    // A quick, silent failure is how keyscan reports a refused connection.
    if direct && silent && !output.status.success() {
        return Err(SshFailure::Refused {
            host: marker_host.to_string(),
            port: marker_port,
        }
        .into());
    }
    Err(no_host_key(marker_host))
}

fn no_host_key(host: &str) -> SshError {
    SshError::Other(format!("No SSH host key was offered by {host}."))
}

/// The `(known_hosts key type, blob)` pairs in ssh-keyscan's output.
fn offered_keys(stdout: &str) -> Vec<(&'static str, &str)> {
    stdout
        .lines()
        .filter_map(|raw| {
            let line = raw.trim();
            if line.starts_with('#') {
                return None;
            }
            let mut parts = line.split_whitespace().skip(1);
            let key_type = match parts.next()? {
                // Signature algorithms of an RSA key, not key types of their own.
                "rsa-sha2-512" | "rsa-sha2-256" => "ssh-rsa",
                other => HOST_KEY_TYPES
                    .into_iter()
                    .find(|supported| *supported == other)?,
            };
            let blob = parts.next().filter(|blob| is_key_blob(blob))?;
            Some((key_type, blob))
        })
        .collect()
}

/// The known_hosts line for `key_type` when the host offers it, otherwise for
/// the most preferred type offered. Callers check which they got.
fn offered_key_line(
    offered: &[(&str, &str)],
    key_type: Option<&str>,
    host: &str,
    port: u16,
) -> Option<String> {
    key_type
        .into_iter()
        .chain(HOST_KEY_TYPES)
        .find_map(|candidate| offered.iter().find(|(offered, _)| *offered == candidate))
        .map(|(key_type, blob)| format!("{}{key_type} {blob}", host_marker(host, port)))
}

/// The key type of a `marker type blob` line.
fn key_line_type(line: &str) -> &str {
    line.split(' ').nth(1).unwrap_or_default()
}

fn is_key_blob(blob: &str) -> bool {
    !blob.is_empty()
        && blob.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '+' | '/' | '=')
        })
}

fn host_marker(host: &str, port: u16) -> String {
    if port == 22 {
        format!("{host} ")
    } else {
        format!("[{host}]:{port} ")
    }
}

fn node_config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|error| error.to_string())
}

fn known_hosts_path(dir: &Path) -> PathBuf {
    dir.join(KNOWN_HOSTS_FILE)
}

fn resolve_command(context: &DiscoveryContext, command: &str) -> Result<PathBuf, SshError> {
    find_command_in_path(command, context).ok_or_else(|| SshFailure::ClientMissing.into())
}

fn find_node(nodes: &[SshTarget], node_id: &str) -> Result<SshTarget, String> {
    nodes
        .iter()
        .find(|node| node.id == node_id)
        .cloned()
        .ok_or_else(|| missing_node(node_id))
}

fn missing_node(node_id: &str) -> String {
    if node_id
        .chars()
        .any(|character| character == '\n' || character == '\r')
    {
        "SSH node was not found.".to_string()
    } else {
        format!("SSH node {node_id} was not found.")
    }
}

fn record_from_target(target: &SshTarget) -> SshNodeRecord {
    SshNodeRecord {
        id: target.id.clone(),
        name: target.name.clone(),
        user: target.user.clone(),
        host: target.host.clone(),
        port: target.port,
        identity_file: target
            .identity_file
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned()),
        jump: target.jump.clone(),
        remote_bin: target.remote_bin.clone(),
        remote_data_path: target.remote_data_path.clone(),
        remote_api_port: target.remote_api_port,
    }
}

fn target_input(input: &SshNodeWrite) -> SshTargetInput {
    SshTargetInput {
        id: input.id.clone(),
        name: input.name.clone(),
        user: input.user.clone(),
        host: input.host.clone(),
        port: input.port,
        identity_file: blank_to_none(input.identity_file.clone()).map(PathBuf::from),
        jump: blank_to_none(input.jump.clone()),
        remote_bin: blank_to_none(input.remote_bin.clone()),
        remote_data_path: blank_to_none(input.remote_data_path.clone()),
        remote_api_port: input.remote_api_port,
    }
}

fn blank_to_none(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "alphagsm-desktop-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("failed to create temp dir");
        path
    }

    fn sample_write() -> SshNodeWrite {
        SshNodeWrite {
            id: "games-1".into(),
            name: "Games".into(),
            user: "operator".into(),
            host: "games.example".into(),
            port: None,
            identity_file: None,
            jump: None,
            remote_bin: None,
            remote_data_path: None,
            remote_api_port: None,
        }
    }

    fn context_with_path(root: &Path, path_env: &Path) -> DiscoveryContext {
        DiscoveryContext {
            current_dir: root.to_path_buf(),
            executable_dir: root.to_path_buf(),
            home_dir: root.to_path_buf(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: Some(path_env.display().to_string()),
        }
    }

    #[cfg(unix)]
    fn write_executable(path: &Path, script: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("failed to create fake program directory");
        }
        fs::write(path, script).expect("failed to write fake program");
        let mut permissions = fs::metadata(path)
            .expect("failed to stat fake program")
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(path, permissions).expect("failed to mark fake program executable");
    }

    #[test]
    fn saves_lists_and_deletes_nodes_in_the_config_directory() {
        let dir = temp_dir("ssh-cmd-nodes");
        assert_eq!(
            list_ssh_nodes_in(&dir).unwrap(),
            Vec::<SshNodeRecord>::new()
        );

        let mut invalid = sample_write();
        invalid.jump = Some("-bad@jump.example".into());
        assert!(save_ssh_node_in(&dir, invalid).is_err());
        assert!(!dir.join("ssh-nodes.json").exists());

        let saved = save_ssh_node_in(&dir, sample_write()).unwrap();
        assert_eq!(saved.port, 22);
        assert_eq!(saved.remote_bin, "alphagsm");
        assert_eq!(saved.remote_data_path, ".alphagsm/conf");
        assert_eq!(saved.remote_api_port, None);
        assert_eq!(list_ssh_nodes_in(&dir).unwrap(), vec![saved.clone()]);

        let mut replaced = sample_write();
        replaced.host = "192.168.1.20".into();
        replaced.port = Some(2222);
        replaced.identity_file = Some("  ".into());
        replaced.remote_bin = Some("/usr/local/bin/alphagsm".into());
        let updated = save_ssh_node_in(&dir, replaced).unwrap();
        assert_eq!(updated.host, "192.168.1.20");
        assert_eq!(updated.port, 2222);
        assert_eq!(updated.identity_file, None);
        assert_eq!(updated.remote_bin, "/usr/local/bin/alphagsm");
        assert_eq!(list_ssh_nodes_in(&dir).unwrap(), vec![updated]);

        let missing = delete_ssh_node_in(&dir, "missing").unwrap_err();
        assert_eq!(missing, "SSH node missing was not found.");
        assert!(!missing.contains('\n'));
        delete_ssh_node_in(&dir, "games-1").unwrap();
        assert_eq!(
            list_ssh_nodes_in(&dir).unwrap(),
            Vec::<SshNodeRecord>::new()
        );
        assert_eq!(
            fs::read_to_string(dir.join("ssh-nodes.json")).unwrap(),
            "[]\n"
        );
    }

    #[test]
    fn trust_pins_the_node_host_and_refuses_a_replacement() {
        let dir = temp_dir("ssh-cmd-trust");
        let mut input = sample_write();
        input.port = Some(2222);
        save_ssh_node_in(&dir, input).unwrap();
        let wrong = trust_ssh_host_key_in(
            &dir,
            "games-1",
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap_err();
        assert!(!wrong.contains("already trusted"));
        assert!(!dir.join(KNOWN_HOSTS_FILE).exists());

        let line = "[games.example]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey";
        trust_ssh_host_key_in(&dir, "games-1", line).unwrap();
        let stored = fs::read_to_string(dir.join(KNOWN_HOSTS_FILE)).unwrap();
        assert_eq!(stored, format!("{line}\n"));
        let error = trust_ssh_host_key_in(
            &dir,
            "games-1",
            "[games.example]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther",
        )
        .unwrap_err();
        assert_eq!(
            error,
            "Host key for games.example is already trusted. Refusing to replace it."
        );
        assert_eq!(
            fs::read_to_string(dir.join(KNOWN_HOSTS_FILE)).unwrap(),
            stored
        );

        let absent = temp_dir("ssh-cmd-trust-missing");
        let missing = trust_ssh_host_key_in(&absent, "games-1", line).unwrap_err();
        assert_eq!(missing, "SSH node games-1 was not found.");
        assert!(!absent.join(KNOWN_HOSTS_FILE).exists());
    }

    #[test]
    fn picks_one_supported_key_line() {
        let all = "host ssh-rsa UlNB\nhost ecdsa-sha2-nistp521 NTIx\nhost ecdsa-sha2-nistp256 MjU2\nhost ssh-ed25519 RUQ= extra\n";
        let pick =
            |stdout: &str| offered_key_line(&offered_keys(stdout), None, "games.example", 22);
        assert_eq!(pick(all).as_deref(), Some("games.example ssh-ed25519 RUQ="));
        assert_eq!(
            pick("host ssh-rsa UlNB\nhost ecdsa-sha2-nistp384 Mzg0\n").as_deref(),
            Some("games.example ecdsa-sha2-nistp384 Mzg0")
        );
        for signature in ["ssh-rsa", "rsa-sha2-512", "rsa-sha2-256"] {
            assert_eq!(
                pick(&format!("host {signature} UlNB\n")).as_deref(),
                Some("games.example ssh-rsa UlNB")
            );
        }
        assert_eq!(
            offered_key_line(&offered_keys(all), Some("ssh-rsa"), "games.example", 22).as_deref(),
            Some("games.example ssh-rsa UlNB")
        );
        assert_eq!(
            pick("# ssh-ed25519 RUQ=\nhost ssh-dss RFNT\ngames.example ssh-ed25519 not!valid\n"),
            None
        );
    }

    /// A keyscan that offers exactly these `type blob` pairs for games.example.
    #[cfg(unix)]
    fn offering_keyscan(program: &Path, keys: &[&str]) {
        let lines: String = keys
            .iter()
            .map(|key| format!("printf '%s\\n' 'games.example {key}'\n"))
            .collect();
        write_executable(program, &format!("#!/bin/sh\n{lines}"));
    }

    #[cfg(unix)]
    #[test]
    fn rsa_only_host_can_be_trusted() {
        for key_type in ["ssh-rsa", "ecdsa-sha2-nistp256"] {
            let root = temp_dir("ssh-cmd-rsa");
            let program = root.join("bin").join("ssh-keyscan");
            let dir = root.join("config");
            fs::create_dir_all(&dir).unwrap();
            save_ssh_node_in(&dir, sample_write()).unwrap();
            offering_keyscan(&program, &[&format!("{key_type} b2xk")]);
            let line = read_ssh_host_key_in(&dir, &program, "games-1").unwrap();
            assert_eq!(line, format!("games.example {key_type} b2xk"));
            let offer = offer_ssh_host_key_in(&dir, &program, "games-1").unwrap();
            assert_eq!(offer.line, line);
            assert_eq!(
                offer.fingerprint,
                host_key_line_fingerprint(&line, "games.example", 22).unwrap()
            );
            assert!(offer.fingerprint.starts_with("SHA256:"));
            trust_ssh_host_key_in(&dir, "games-1", &line).unwrap();

            // The rebuilt host offers ed25519 too; the comparison keeps the trusted type.
            offering_keyscan(&program, &["ssh-ed25519 ZWQ=", &format!("{key_type} bmV3")]);
            let change = read_ssh_host_key_change_in(&dir, &program, "games-1").unwrap();
            let new_line = format!("games.example {key_type} bmV3");
            assert_eq!(
                change.new_fingerprint,
                host_key_line_fingerprint(&new_line, "games.example", 22).unwrap()
            );
            assert_ne!(change.old_fingerprint, change.new_fingerprint);
            replace_ssh_host_key_in(
                &dir,
                &program,
                "games-1",
                &change.old_fingerprint,
                &change.new_fingerprint,
            )
            .unwrap();
            assert_eq!(
                fs::read_to_string(dir.join(KNOWN_HOSTS_FILE)).unwrap(),
                format!("{new_line}\n")
            );
            let _ = fs::remove_dir_all(root);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_host_that_dropped_its_trusted_key_type_is_a_key_change() {
        let root = temp_dir("ssh-cmd-type-gone");
        let keyscan = root.join("bin").join("ssh-keyscan");
        let ssh = root.join("bin").join("ssh");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        save_ssh_node_in(&dir, sample_write()).unwrap();
        let known_hosts = dir.join(KNOWN_HOSTS_FILE);
        let other = "other.example ssh-rsa b3RoZXI=";
        remember_host_key(&known_hosts, "other.example", 22, other).unwrap();
        let trusted = "games.example ssh-rsa b2xk";
        trust_ssh_host_key_in(&dir, "games-1", trusted).unwrap();
        let stored = format!("{other}\n{trusted}\n");
        let changed = || {
            SshError::Failure(SshFailure::HostKeyChanged {
                host: "games.example".into(),
            })
        };

        // ssh itself calls this an unknown key.
        write_executable(&ssh, "#!/bin/sh\nprintf '%s\\n' 'No ED25519 host key is known for games.example and you have requested strict checking.' 'Host key verification failed.' >&2\nexit 255\n");
        let error = list_ssh_node_servers_with(&dir, &ssh, "games-1").unwrap_err();
        assert_eq!(error, changed());

        offering_keyscan(&keyscan, &["ssh-ed25519 ZWQ="]);
        let error = read_ssh_host_key_in(&dir, &keyscan, "games-1").unwrap_err();
        assert_eq!(error, changed());
        let new_line = "games.example ssh-ed25519 ZWQ=";
        let error = trust_ssh_host_key_in(&dir, "games-1", new_line).unwrap_err();
        assert!(error.contains("already trusted"), "{error}");
        assert_eq!(fs::read_to_string(&known_hosts).unwrap(), stored);

        let change = read_ssh_host_key_change_in(&dir, &keyscan, "games-1").unwrap();
        let fingerprint =
            |line: &str| host_key_line_fingerprint(line, "games.example", 22).unwrap();
        assert_eq!(
            change,
            SshHostKeyChange {
                old_key_type: "ssh-rsa".into(),
                old_fingerprint: fingerprint(trusted),
                new_key_type: "ssh-ed25519".into(),
                new_fingerprint: fingerprint(new_line),
            }
        );
        assert_eq!(fs::read_to_string(&known_hosts).unwrap(), stored);
        replace_ssh_host_key_in(
            &dir,
            &keyscan,
            "games-1",
            &change.old_fingerprint,
            &change.new_fingerprint,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(&known_hosts).unwrap(),
            format!("{other}\n{new_line}\n")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_host_that_still_offers_its_trusted_key_type_shows_no_change() {
        let root = temp_dir("ssh-cmd-type-kept");
        let keyscan = root.join("bin").join("ssh-keyscan");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        save_ssh_node_in(&dir, sample_write()).unwrap();
        trust_ssh_host_key_in(&dir, "games-1", "games.example ssh-rsa b2xk").unwrap();
        offering_keyscan(&keyscan, &["ssh-ed25519 ZWQ=", "ssh-rsa b2xk"]);
        assert_eq!(
            read_ssh_host_key_in(&dir, &keyscan, "games-1").unwrap(),
            "games.example ssh-rsa b2xk"
        );
        let change = read_ssh_host_key_change_in(&dir, &keyscan, "games-1").unwrap();
        assert_eq!(change.old_fingerprint, change.new_fingerprint);
        assert_eq!(change.old_key_type, change.new_key_type);
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn scan_unreachable_reports_reason() {
        let root = temp_dir("ssh-cmd-scan-reason");
        let program = root.join("bin").join("ssh-keyscan");
        let scan = |script: &str| {
            write_executable(&program, script);
            read_offered_host_key(
                &program,
                "games.example",
                22,
                None,
                &root.join("kh"),
                None,
                None,
            )
            .unwrap_err()
        };
        let host = || "games.example".to_string();
        let failure = |failure: SshFailure| SshError::Failure(failure);
        assert_eq!(
            scan("#!/bin/sh\nprintf 'getaddrinfo games.example: Name or service not known\\r\\n' >&2\nexit 1\n"),
            failure(SshFailure::DnsFailed { host: host() })
        );
        assert_eq!(
            scan("#!/bin/sh\necho \"connect (\\`games.example'): Network is unreachable\" >&2\nexit 1\n"),
            failure(SshFailure::Unreachable { host: host() })
        );
        // ssh-keyscan says nothing about a refused connection or its own -T timeout.
        assert_eq!(
            scan("#!/bin/sh\nexit 1\n"),
            failure(SshFailure::Refused {
                host: host(),
                port: 22
            })
        );
        assert_eq!(
            scan("#!/bin/sh\nsleep 5\nexit 1\n"),
            failure(SshFailure::TimedOut { host: host() })
        );
        assert_eq!(
            scan("#!/bin/sh\necho '# games.example:22 SSH-2.0-OpenSSH_9.6' >&2\n").to_string(),
            "No SSH host key was offered by games.example."
        );
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn scan_through_a_jump_reports_why_the_tunnel_failed() {
        let root = temp_dir("ssh-cmd-jump-reason");
        let keyscan = root.join("bin").join("ssh-keyscan");
        let ssh = root.join("bin").join("ssh");
        write_executable(&keyscan, "#!/bin/sh\nexit 1\n");
        let scan = |script: &str| {
            write_executable(&ssh, script);
            read_offered_host_key(
                &keyscan,
                "games.example",
                22,
                Some("bastion@jump.example:2201"),
                &root.join("kh"),
                None,
                None,
            )
            .unwrap_err()
        };
        assert_eq!(
            scan("#!/bin/sh\necho 'ssh: connect to host jump.example port 2201: Connection refused' >&2\nexit 255\n"),
            SshError::Failure(SshFailure::Refused {
                host: "jump.example".into(),
                port: 2201
            })
        );
        assert_eq!(
            scan("#!/bin/sh\nprintf '%s\\n' 'No ED25519 host key is known for [jump.example]:2201 and you have requested strict checking.' 'Host key verification failed.' >&2\nexit 255\n"),
            SshError::Failure(SshFailure::JumpHostKey {
                jump: "jump.example".into()
            })
        );
        // The tunnel is up, but the jump cannot reach the machine.
        assert_eq!(
            scan(
                r#"#!/bin/sh
echo 'channel 2: open failed: connect failed: No route to host' >&2
prev=""
for arg in "$@"; do
  if [ "$prev" = "-L" ]; then forward=$arg; fi
  prev=$arg
done
exec python3 -c 'import socket,sys,time
s=socket.socket(); s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(8); time.sleep(30)' "$(printf '%s\n' "$forward" | cut -d: -f2)"
"#
            ),
            SshError::Failure(SshFailure::Unreachable {
                host: "games.example".into()
            })
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn keyscan_refuses_a_hyphen_host_without_spawning() {
        let error = read_offered_host_key(
            Path::new("/no/such/ssh-keyscan"),
            "-oProxyCommand",
            22,
            None,
            Path::new("/tmp/known_hosts"),
            None,
            None,
        )
        .unwrap_err()
        .to_string();
        assert_eq!(error, "SSH host must not start with a hyphen.");
        assert!(!error.contains("-oProxyCommand"));
        assert!(!error.contains('\n'));
    }

    #[cfg(unix)]
    #[test]
    fn reads_an_ed25519_key_from_the_injected_keyscan_program() {
        let root = temp_dir("ssh-cmd-keyscan");
        let program = root.join("bin").join("ssh-keyscan");
        write_executable(
            &program,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/../args\"\nprintf '%s\\n' '# games.example:2222 SSH-2.0-OpenSSH_9.6' '[games.example]:2222 ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7' '[games.example]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey comment' 'other.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther'\nexit 1\n",
        );
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        let mut input = sample_write();
        input.port = Some(2222);
        save_ssh_node_in(&dir, input).unwrap();
        let line = read_ssh_host_key_in(&dir, &program, "games-1").unwrap();
        assert_eq!(
            line,
            "[games.example]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey"
        );
        let recorded = fs::read_to_string(root.join("args")).unwrap();
        assert_eq!(
            recorded.lines().collect::<Vec<_>>(),
            ["-T", "5", "-p", "2222", "games.example"]
        );
        assert!(!recorded.lines().any(|arg| arg == "sh" || arg == "-c"));
        trust_ssh_host_key_in(&dir, "games-1", &line).unwrap();
        let stored = fs::read_to_string(dir.join(KNOWN_HOSTS_FILE)).unwrap();
        assert_eq!(stored, format!("{line}\n"));

        write_executable(
            &program,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/../args\"\nprintf '%s\\n' 'connection refused' >&2\nexit 1\n",
        );
        let error = read_ssh_host_key_in(&dir, &program, "games-1")
            .unwrap_err()
            .to_string();
        assert_eq!(error, "No SSH host key was offered by games.example.");
        assert!(!error.contains("connection refused"));
        assert!(!error.contains('\n'));
        assert_eq!(
            fs::read_to_string(root.join("args"))
                .unwrap()
                .lines()
                .collect::<Vec<_>>(),
            ["-T", "5", "-p", "2222", "games.example"]
        );
        let missing = read_offered_host_key(
            &root.join("missing-keyscan"),
            "games.example",
            22,
            None,
            &root.join("known_hosts"),
            None,
            None,
        )
        .unwrap_err();
        assert_eq!(missing, SshError::Failure(SshFailure::ClientMissing));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn keyscan_rejects_a_bad_jump_without_spawning() {
        let root = temp_dir("ssh-cmd-jump-bad");
        let keyscan = root.join("bin").join("ssh-keyscan");
        let ssh = root.join("bin").join("ssh");
        write_executable(
            &keyscan,
            "#!/bin/sh\nprintf spawned > \"$(dirname \"$0\")/../spawned\"\n",
        );
        write_executable(
            &ssh,
            "#!/bin/sh\nprintf spawned > \"$(dirname \"$0\")/../spawned\"\n",
        );
        for jump in ["-evil@example", "op..erator@jump.example", "operator@jump.example,evil"] {
            let error = read_offered_host_key(
                &keyscan,
                "games.example",
                22,
                Some(jump),
                &root.join("known_hosts"),
                None,
                None,
            )
            .unwrap_err()
            .to_string();
            assert_eq!(
                error,
                "SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'."
            );
            assert!(!error.contains('\n'));
            assert!(!root.join("spawned").exists(), "{jump}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn keyscan_through_a_jump_pins_the_target_key_without_trusting_it() {
        let root = temp_dir("ssh-cmd-jump-scan");
        let keyscan = root.join("bin").join("ssh-keyscan");
        let ssh = root.join("bin").join("ssh");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        let mut input = sample_write();
        input.port = Some(2222);
        input.jump = Some("bastion@jump.example:2201".into());
        save_ssh_node_in(&dir, input).unwrap();
        write_executable(
            &ssh,
            r#"#!/bin/sh
printf '%s\n' "$@" > "$(dirname "$0")/../ssh-args"
printf '%s\n' "$$" > "$(dirname "$0")/../ssh.pid"
forward=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-L" ]; then forward=$arg; fi
  prev=$arg
done
port=$(printf '%s\n' "$forward" | cut -d: -f2)
python3 -c 'import socket,sys,time
s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(8)
while True: time.sleep(30)' "$port"
"#,
        );
        write_executable(
            &keyscan,
            r#"#!/bin/sh
printf '%s\n' "$@" > "$(dirname "$0")/../keyscan-args"
printf '%s\n' '127.0.0.1 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey'
"#,
        );
        let line = read_ssh_host_key_in(&dir, &keyscan, "games-1").unwrap();
        assert_eq!(
            line,
            "[games.example]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey"
        );
        assert!(!dir.join(KNOWN_HOSTS_FILE).exists());
        let ssh_args = fs::read_to_string(root.join("ssh-args")).unwrap();
        assert!(ssh_args.lines().any(|arg| arg == "-N"));
        assert!(ssh_args.lines().any(|arg| arg == "StrictHostKeyChecking=yes"));
        for option in [
            "ConnectTimeout=10",
            "ServerAliveInterval=15",
            "ServerAliveCountMax=3",
        ] {
            assert!(ssh_args.lines().any(|arg| arg == option), "{option}");
        }
        assert!(!ssh_args.contains("StrictHostKeyChecking=no"));
        assert!(ssh_args.lines().any(|arg| arg == "bastion@jump.example"));
        assert!(ssh_args.lines().any(|arg| arg == "2201"));
        assert!(ssh_args.contains("games.example:2222"));
        assert!(!ssh_args.lines().any(|arg| arg == "sh" || arg == "-c" || arg == "-J"));
        let keyscan_args = fs::read_to_string(root.join("keyscan-args")).unwrap();
        let keyscan_lines: Vec<_> = keyscan_args.lines().collect();
        assert_eq!(keyscan_lines[0], "-T");
        assert_eq!(keyscan_lines[1], "5");
        assert_eq!(keyscan_lines[2], "-p");
        assert_ne!(keyscan_lines[3], "2222");
        assert_eq!(keyscan_lines[4], "127.0.0.1");
        assert!(!keyscan_args.contains("games.example"));
        assert!(!keyscan_args.contains("StrictHostKeyChecking=no"));
        let missing_dir = root.join("missing-bin");
        fs::create_dir_all(&missing_dir).unwrap();
        let missing_ssh = missing_dir.join("other-keyscan");
        write_executable(&missing_ssh, "#!/bin/sh\nprintf spawned > \"$(dirname \"$0\")/../spawned\"\n");
        let error = read_offered_host_key(
            &missing_ssh,
            "games.example",
            22,
            Some("bastion@jump.example"),
            &root.join("known_hosts"),
            None,
            None,
        )
        .unwrap_err();
        assert_eq!(error, SshError::Failure(SshFailure::ClientMissing));
        assert!(!root.join("spawned").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn inventory_enriches_game_modules_and_keeps_ids_when_metadata_is_unavailable() {
        let root = temp_dir("ssh-inventory-module");
        let program = root.join("bin").join("ssh");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        save_ssh_node_in(&dir, sample_write()).unwrap();
        write_executable(&program, "#!/bin/sh\ncase \"$*\" in\n*\"'python3'\"*) printf '%s' '[{\"serverId\":\"l4d2\",\"moduleId\":\"l4d2server\",\"password\":\"private\"},{\"serverId\":\"ghost\",\"moduleId\":\"rust\"}]';;\n*) printf '%s\\n' 'l4d2.json' 'l4d2.secrets.json' 'minecraft.json';;\nesac\n");
        let servers = list_ssh_node_servers_with(&dir, &program, "games-1").unwrap();
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[0].server_id, "l4d2");
        assert_eq!(servers[0].module_id.as_deref(), Some("l4d2server"));
        assert_eq!(serde_json::to_value(&servers[0]).unwrap()["moduleId"], "l4d2server");
        assert_eq!(servers[1].module_id, None);
        assert!(!serde_json::to_string(&servers).unwrap().contains("private"));
        write_executable(&program, "#!/bin/sh\ncase \"$*\" in\n*\"'python3'\"*) exit 127;;\n*) printf '%s\\n' 'l4d2.json' 'minecraft.json';;\nesac\n");
        let fallback = list_ssh_node_servers_with(&dir, &program, "games-1").unwrap();
        assert_eq!(fallback.len(), 2);
        assert!(fallback.iter().all(|server| server.module_id.is_none()));
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn inventory_and_list_probes_run_together() {
        let root = temp_dir("ssh-inventory-parallel");
        let program = root.join("bin").join("ssh");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        save_ssh_node_in(&dir, sample_write()).unwrap();
        // Each probe waits for the other to start, so running them in turn fails.
        write_executable(&program, "#!/bin/sh\nroot=\"$(dirname \"$0\")/..\"\nmeet() {\n  : > \"$root/$1\"\n  for i in $(seq 200); do [ -e \"$root/$2\" ] && return 0; sleep 0.01; done\n  return 1\n}\ncase \"$*\" in\n*\"'python3'\"*) meet probe list || exit 1; printf '%s' '[{\"serverId\":\"cs2\",\"moduleId\":\"cs2server\"}]';;\n*) meet list probe || exit 1; printf '%s\\n' 'cs2.json';;\nesac\n");
        let servers = list_ssh_node_servers_with(&dir, &program, "games-1").unwrap();
        assert_eq!(servers[0].module_id.as_deref(), Some("cs2server"));
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_list_failure_does_not_wait_for_the_inventory_probe() {
        let root = temp_dir("ssh-inventory-skip");
        let program = root.join("bin").join("ssh");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        save_ssh_node_in(&dir, sample_write()).unwrap();
        write_executable(
            &program,
            "#!/bin/sh\ncase \"$*\" in\n*\"'python3'\"*) sleep 4;;\n*) exit 1;;\nesac\n",
        );
        let began = std::time::Instant::now();
        assert!(list_ssh_node_servers_with(&dir, &program, "games-1").is_err());
        assert!(began.elapsed() < std::time::Duration::from_secs(2));
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn lists_and_runs_through_the_injected_ssh_program() {
        let root = temp_dir("ssh-cmd-run");
        let program = root.join("bin").join("ssh");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        save_ssh_node_in(&dir, sample_write()).unwrap();
        write_executable(
            &program,
            "#!/bin/sh\ncase \"$*\" in *\"'ls'\"*) printf '%s\\n' \"$@\" > \"$(dirname \"$0\")/../args\";; esac\nprintf '%s\\n' 'cs2.json' 'bad id.json' '../escape.json' 'valheim.json'\n",
        );
        let servers = list_ssh_node_servers_with(&dir, &program, "games-1").unwrap();
        assert_eq!(
            servers,
            vec![
                SshNodeServer {
                    node_id: "games-1".into(),
                    server_id: "cs2".into(),
                    module_id: None,
                },
                SshNodeServer {
                    node_id: "games-1".into(),
                    server_id: "valheim".into(),
                    module_id: None,
                },
            ]
        );
        let listed = fs::read_to_string(root.join("args")).unwrap();
        let remote_list = "'ls' '-1' '--' '.alphagsm/conf'";
        assert!(listed.lines().any(|line| line == remote_list));
        assert!(listed.lines().any(|line| line == "--"));
        assert!(listed.lines().any(|line| line == "BatchMode=yes"));
        assert!(!listed.lines().any(|line| {
            line == "ls" || line == "-1" || line == ".alphagsm/conf" || line == "sh" || line == "-c"
        }));

        write_executable(&program, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n");
        let result = run_ssh_server_command_with(
            &dir,
            &program,
            "games-1",
            "cs2",
            "status",
            Some("secret"),
            Some(3),
        )
        .unwrap();
        assert!(result.success);
        assert_eq!(result.command, "status");
        assert!(result
            .stdout
            .lines()
            .any(|line| line == "'alphagsm' 'cs2' 'status'"));
        assert!(result.stdout.lines().any(|line| line == "BatchMode=yes"));
        assert!(!result.stdout.contains("secret"));
        assert!(!result.command_preview.contains("secret"));
        assert!(!result
            .stdout
            .lines()
            .any(|line| line == "status" || line == "sh" || line == "-c"));

        let sent = run_ssh_server_command_with(
            &dir,
            &program,
            "games-1",
            "cs2",
            "send",
            Some("say hello"),
            None,
        )
        .unwrap();
        let sent_remote = "'alphagsm' 'cs2' 'send' 'say hello'";
        assert!(sent.stdout.lines().any(|line| line == sent_remote));
        assert!(!sent.stdout.lines().any(|line| line == "say hello"));
        let injected = run_ssh_server_command_with(
            &dir,
            &program,
            "games-1",
            "cs2",
            "send",
            Some("say hello;id"),
            None,
        )
        .unwrap();
        let injected_remote = "'alphagsm' 'cs2' 'send' 'say hello;id'";
        assert!(injected.stdout.lines().any(|line| line == injected_remote));
        assert!(injected_remote.contains("'say hello;id'"));
        assert!(!injected.stdout.lines().any(|line| {
            line == "say hello;id" || line == "id" || line == ";" || line == "say"
        }));

        let marker = root.join("spawned");
        write_executable(
            &program,
            "#!/bin/sh\nprintf spawned > \"$(dirname \"$0\")/../spawned\"\n",
        );
        let rejected =
            run_ssh_server_command_with(&dir, &program, "games-1", "cs2", "dump", None, None)
                .unwrap_err().to_string();
        assert_eq!(rejected, "Unsupported mirrored AlphaGSM command: dump");
        assert!(!marker.exists());
        let missing = list_ssh_node_servers_with(&dir, &program, "missing").unwrap_err().to_string();
        assert_eq!(missing, "SSH node missing was not found.");
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn prepares_a_job_from_the_discovery_path_without_spawning() {
        let root = temp_dir("ssh-cmd-prepare");
        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let marker = root.join("spawned");
        write_executable(
            &bin.join("ssh"),
            "#!/bin/sh\nprintf spawned > \"$(dirname \"$0\")/../spawned\"\n",
        );
        fs::write(
            bin.join("sh"),
            "#!/bin/sh\nprintf spawned > \"$(dirname \"$0\")/../spawned\"\n",
        )
        .unwrap();
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        save_ssh_node_in(&dir, sample_write()).unwrap();
        let (program, node, known_hosts) =
            prepare_ssh_job(&dir, &context_with_path(&root, &bin), "games-1").unwrap();
        assert_eq!(program, bin.join("ssh"));
        assert_eq!(node.id, "games-1");
        assert_eq!(known_hosts, dir.join(KNOWN_HOSTS_FILE));
        assert!(!marker.exists());

        let empty = root.join("empty");
        fs::create_dir_all(&empty).unwrap();
        let missing =
            prepare_ssh_job(&dir, &context_with_path(&root, &empty), "games-1").unwrap_err().to_string();
        assert_eq!(missing, SshFailure::ClientMissing.user_message());
        assert_eq!(
            prepare_ssh_job(&dir, &context_with_path(&root, &empty), "games-1").unwrap_err(),
            SshError::Failure(SshFailure::ClientMissing)
        );
        assert!(!marker.exists());
        let absent = prepare_ssh_job(&dir, &context_with_path(&root, &bin), "missing").unwrap_err().to_string();
        assert_eq!(absent, "SSH node missing was not found.");
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn streaming_rejects_an_unsupported_command_before_the_ssh_lookup() {
        let root = temp_dir("ssh-cmd-parse-first");
        let empty = root.join("empty");
        fs::create_dir_all(&empty).unwrap();
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        save_ssh_node_in(&dir, sample_write()).unwrap();
        let error = begin_streaming_job(
            &dir,
            &context_with_path(&root, &empty),
            "games-1",
            "dump",
        )
        .unwrap_err().to_string();
        assert_eq!(error, "Unsupported mirrored AlphaGSM command: dump");
        assert_ne!(error, SshFailure::ClientMissing.user_message());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn ssh_provision_validates_ids_before_node_and_executable_lookup() {
        let root = temp_dir("ssh-provision-validation");
        let empty = root.join("empty");
        fs::create_dir_all(&empty).unwrap();
        let context = context_with_path(&root, &empty);
        let dir = root.join("config");
        for bad in ["--help", "all", "12", "..", "../escape", "start"] {
            let error =
                begin_provisioning_job(&dir, &context, "missing", bad, Some("tf2")).unwrap_err().to_string();
            assert!(error.starts_with("Server id"), "{bad}: {error}");
            let error = begin_provisioning_job(&dir, &context, "missing", "game-01", Some(bad))
                .unwrap_err().to_string();
            assert!(error.starts_with("Module id"), "{bad}: {error}");
        }
        let error = begin_provisioning_job(&dir, &context, "missing", "game-01", None).unwrap_err().to_string();
        assert_eq!(error, "SSH node missing was not found.");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn ssh_provision_registers_typed_tauri_commands() {
        let main = include_str!("../main.rs");
        for command in [
            "list_ssh_game_modules",
            "create_ssh_server_streaming",
            "setup_ssh_server_streaming",
        ] {
            assert!(
                main.contains(&format!("commands::ssh_nodes::{command},")),
                "{command}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn connects_a_stored_node_console_without_a_local_pty() {
        let root = temp_dir("ssh-cmd-console");
        let program = root.join("bin").join("ssh");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        let mut input = sample_write();
        input.remote_bin = Some("/usr/local/bin/alphagsm".into());
        save_ssh_node_in(&dir, input).unwrap();
        write_executable(
            &program,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/../args\"\nexit 0\n",
        );
        let sessions = SshConsoleSession::default();
        let (tx, rx) = std::sync::mpsc::channel();
        let launch = connect_ssh_server_console_with(
            &dir,
            &program,
            "games-1",
            "cs2",
            &sessions,
            move |event, payload| {
                let _ = tx.send((event.to_string(), payload));
            },
        )
        .unwrap();
        let exit = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("timed out waiting for the ssh console to exit");
        assert_eq!(exit.0, crate::alphagsm::console_session::CONSOLE_EXIT_EVENT);
        assert_eq!(exit.1["sessionId"], launch.session_id);
        assert_eq!(exit.1["exitCode"], 0);
        assert!(launch.command_preview.contains("'-tt'"));
        assert!(!launch.command_preview.contains("'-T'"));
        let nodes = load_nodes(&dir).unwrap();
        let node = nodes.into_iter().find(|node| node.id == "games-1").unwrap();
        let expected = crate::alphagsm::ssh_target::ssh_console_args(
            &node,
            &dir.join(KNOWN_HOSTS_FILE),
            "cs2",
        )
        .unwrap();
        let recorded = fs::read_to_string(root.join("args")).unwrap();
        assert_eq!(recorded.lines().collect::<Vec<_>>(), expected);
        assert!(!recorded
            .lines()
            .any(|line| line == "sh" || line == "-c" || line == "-T"));

        let marker = root.join("spawned");
        write_executable(
            &program,
            "#!/bin/sh\nprintf spawned > \"$(dirname \"$0\")/../spawned\"\n",
        );
        for server_id in [".", ".."] {
            let error = connect_ssh_server_console_with(
                &dir,
                &program,
                "games-1",
                server_id,
                &sessions,
                |_, _| {},
            )
            .unwrap_err().to_string();
            assert!(error.contains("must not be '.' or '..'"), "{error}");
            assert!(!error.contains('\n'));
            assert!(!marker.exists(), "{server_id}");
        }
        let missing =
            connect_ssh_server_console_with(&dir, &program, "missing", "cs2", &sessions, |_, _| {})
                .unwrap_err().to_string();
        assert_eq!(missing, "SSH node missing was not found.");
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn starts_a_loopback_forward_for_a_stored_node_and_returns_the_port() {
        let root = temp_dir("ssh-cmd-forward");
        let program = root.join("bin").join("ssh");
        let dir = root.join("config");
        fs::create_dir_all(&dir).unwrap();
        let identity = root.join("id_ed25519");
        let secret = "BEGIN OPENSSH PRIVATE KEY secret-marker";
        fs::write(&identity, secret).unwrap();
        let mut input = sample_write();
        input.identity_file = Some(identity.display().to_string());
        input.remote_api_port = Some(8787);
        save_ssh_node_in(&dir, input).unwrap();
        write_executable(
            &program,
            r#"#!/bin/sh
printf '%s\n' "$@" > "$(dirname "$0")/../args"
printf '%s\n' "$$" > "$(dirname "$0")/../ssh.pid"
port=
for arg in "$@"; do
  case "$arg" in
    127.0.0.1:*) port=$(printf '%s' "$arg" | cut -d: -f2) ;;
  esac
done
python3 -c 'import socket, time, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen(8)
time.sleep(120)' "$port" &
while true; do sleep 30; done
"#,
        );
        let sessions = SshConsoleSession::default();

        let absent = start_ssh_node_forward_with(&dir, &program, "missing", &sessions).unwrap_err().to_string();
        assert_eq!(absent, "SSH node missing was not found.");
        assert!(!root.join("args").exists());

        let mut without_port = sample_write();
        without_port.id = "games-2".into();
        save_ssh_node_in(&dir, without_port).unwrap();
        let no_port =
            start_ssh_node_forward_with(&dir, &program, "games-2", &sessions).unwrap_err().to_string();
        assert!(no_port.contains("remote API port"), "{no_port}");
        assert!(!root.join("args").exists());

        let port = start_ssh_node_forward_with(&dir, &program, "games-1", &sessions).unwrap();
        assert!(port > 0);
        let recorded = fs::read_to_string(root.join("args")).unwrap();
        assert!(recorded.contains(&format!("127.0.0.1:{port}:127.0.0.1:8787")));
        assert!(!recorded.contains("0.0.0.0"));
        assert!(!recorded.contains("http://"));
        assert!(!recorded.contains("https://"));
        assert!(!recorded.contains(secret));
        assert!(!recorded
            .lines()
            .any(|line| line == "sh" || line == "-c" || line == "-T"));
        let nodes = load_nodes(&dir).unwrap();
        let node = nodes.into_iter().find(|node| node.id == "games-1").unwrap();
        let expected =
            crate::alphagsm::ssh_target::ssh_forward_args(&node, &dir.join(KNOWN_HOSTS_FILE), port)
                .unwrap();
        assert_eq!(recorded.lines().collect::<Vec<_>>(), expected);

        let replacement =
            start_ssh_node_forward_with(&dir, &program, "games-1", &sessions).unwrap();
        assert!(replacement > 0);
        let replaced_args = fs::read_to_string(root.join("args")).unwrap();
        assert!(replaced_args.contains(&format!("127.0.0.1:{replacement}:127.0.0.1:8787")));
        assert!(!replaced_args.contains(secret));
        stop_ssh_node_forward_with(&sessions, "games-1").unwrap();
        let missing_forward = stop_ssh_node_forward_with(&sessions, "games-1").unwrap_err();
        assert_eq!(missing_forward, "SSH forward for games-1 was not found.");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    #[cfg(unix)]
    fn replacing_a_host_key_needs_the_trusted_and_the_offered_fingerprints_the_user_saw() {
        let root = temp_dir("ssh-cmd-replace");
        let dir = root.join("config");
        save_ssh_node_in(&dir, sample_write()).unwrap();
        trust_ssh_host_key_in(&dir, "games-1", "games.example ssh-ed25519 aGVsbG8=").unwrap();
        let program = root.join("ssh-keyscan");
        write_executable(
            &program,
            "#!/bin/sh\nprintf '%s\\n' 'games.example ssh-ed25519 d29ybGQ='\n",
        );

        let change = read_ssh_host_key_change_in(&dir, &program, "games-1").unwrap();
        assert_eq!(
            change.old_fingerprint,
            "SHA256:LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ"
        );
        assert_ne!(change.new_fingerprint, change.old_fingerprint);
        let stored = || fs::read_to_string(known_hosts_path(&dir)).unwrap();

        // The host now offers a key other than the one the user confirmed.
        let error = replace_ssh_host_key_in(
            &dir,
            &program,
            "games-1",
            &change.old_fingerprint,
            "SHA256:somethingelse",
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("different key"), "{error}");
        assert!(stored().contains("aGVsbG8="));

        let error = replace_ssh_host_key_in(
            &dir,
            &program,
            "games-1",
            "SHA256:stale",
            &change.new_fingerprint,
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("changed since"), "{error}");
        assert!(stored().contains("aGVsbG8="));

        replace_ssh_host_key_in(
            &dir,
            &program,
            "games-1",
            &change.old_fingerprint,
            &change.new_fingerprint,
        )
        .unwrap();
        assert!(stored().contains("d29ybGQ="));
        assert!(!stored().contains("aGVsbG8="));
    }
}
