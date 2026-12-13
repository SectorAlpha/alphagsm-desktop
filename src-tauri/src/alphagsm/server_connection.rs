use super::discovery::{discover_local_environment, resolve_config_paths, DiscoveryContext};
use super::runtime_paths::{configure_managed_command, resolve_support_script, resolve_venv_python};
use super::server_details::{read_server_details, LocalServerDetails};
use serde::Serialize;
use serde_json::Value;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerConnectionReport {
    pub server_id: String,
    pub runtime_status: String,
    pub local_address: Option<String>,
    pub lan_address: Option<String>,
    pub externally_verified: bool,
    pub message: String,
}
fn unknown(id: &str, message: &str) -> ServerConnectionReport {
    ServerConnectionReport { server_id: id.into(), runtime_status: "unknown".into(), local_address: None,
        lan_address: None, externally_verified: false, message: message.into() }
}

pub fn inspect_local_server_connection(server_id: &str) -> Result<ServerConnectionReport, String> {
    let environment = discover_local_environment().map_err(|error| error.to_string())?;
    let server = environment.servers.iter().find(|entry| entry.id == server_id)
        .ok_or_else(|| "The server is not registered on this computer.".to_string())?;
    let details = read_server_details(std::path::Path::new(&server.path)).map_err(|error| error.to_string())?;
    if details.runtime_backend != "docker" {
        return inspect_process_connection(&details);
    }
    let Some(name) = details.container_name.as_deref().filter(|name| !name.is_empty() && !name.starts_with('-')) else {
        return Ok(unknown(server_id, "The runtime container name is unknown. Review runtime settings."));
    };
    // Request only runtime state and published ports; container environment can contain secrets.
    let format = r#"{"running":{{json .State.Running}},"ports":{{json .NetworkSettings.Ports}},"networkMode":{{json .HostConfig.NetworkMode}}}"#;
    let context = DiscoveryContext::from_system().map_err(|_| "Docker setup could not be inspected.".to_string())?;
    let Some(docker) = super::windows_docker::resolve_docker_cli(&context) else { return Ok(unknown(server_id, "Docker could not be inspected. Open Docker Desktop and check connection again.")); };
    let mut command = Command::new(docker);
    super::runtime_paths::configure_background_command(&mut command);
    super::windows_docker::configure_docker_path(&mut command, &context);
    let mut child = match command.args(["inspect", "--format", format, name])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() {
        Ok(child) => child,
        Err(_) => return Ok(unknown(server_id, "Docker could not be inspected. Start Docker and check connection again.")),
    };
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Ok(unknown(server_id, "The server container could not be inspected. Check Docker and server logs.")),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(30)),
            _ => { let _ = child.kill(); let _ = child.wait(); return Ok(unknown(server_id, "The runtime check timed out. Check Docker and try again.")); }
        }
    }
    let output = child.wait_with_output().map_err(|error| error.to_string())?;
    if output.stdout.len() > 65536 { return Ok(unknown(server_id, "The runtime response was too large to verify.")); }
    let value: Value = serde_json::from_slice(&output.stdout).map_err(|_| "The runtime returned an invalid connection report.".to_string())?;
    Ok(from_docker_inspect(&details, &value))
}

fn inspect_process_connection(details: &LocalServerDetails) -> Result<ServerConnectionReport, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let Some(root) = resolve_config_paths(&context).alphagsm_root else {
        return Ok(unknown(&details.id, "AlphaGSM runtime location is unavailable. Check computer setup."));
    };
    let Some(python) = resolve_venv_python(&context, &root) else {
        return Ok(unknown(&details.id, "The private game runtime is unavailable. Check computer setup."));
    };
    let Some(helper) = resolve_support_script(&context, "server_connection_helper.py") else {
        return Ok(unknown(&details.id, "The connection helper is unavailable. Check the desktop installation."));
    };
    let mut command = Command::new(python);
    configure_managed_command(&mut command, &context, &root);
    let mut child = command.env("ALPHAGSM_ROOT", root).arg(helper).arg(&details.id)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_| "The runtime connection check could not start.".to_string())?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Ok(unknown(&details.id, "The runtime could not verify this server. Check computer setup and server logs.")),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(30)),
            _ => { let _ = child.kill(); let _ = child.wait(); return Ok(unknown(&details.id, "The runtime check timed out. Check server logs and try again.")); }
        }
    }
    let output = child.wait_with_output().map_err(|_| "The runtime connection check failed.".to_string())?;
    let value: Value = serde_json::from_slice(&output.stdout).map_err(|_| "The runtime returned an invalid state.".to_string())?;
    let mut report = unknown(&details.id, "The runtime did not report a running state.");
    if value.get("runtime").and_then(Value::as_str) != Some("process") {
        return Ok(unknown(&details.id, "The effective runtime is not a process backend. Refresh runtime settings to verify its published game port."));
    }
    if let Some(running) = value.get("running").and_then(Value::as_bool) {
        report.runtime_status = if running { "running" } else { "stopped" }.into();
        report.message = if running { "AlphaGSM reports the server runtime running. Join in the game client to check readiness." } else { "AlphaGSM reports the server stopped. Start the server or inspect its logs." }.into();
        if running {
            report.local_address = details.primary_port.filter(|port| *port > 0).map(|port| format!("127.0.0.1:{port}"));
            report.lan_address = details.primary_port.filter(|port| *port > 0).and_then(|port| routed_lan_ip().map(|ip| format!("{ip}:{port}")));
        }
    }
    Ok(report)
}

fn routed_lan_ip() -> Option<std::net::Ipv4Addr> {
    // UDP connect performs a route lookup only. No packet is sent to TEST-NET.
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if ip.is_private() && !ip.is_loopback() => Some(ip),
        _ => None,
    }
}

fn from_docker_inspect(details: &LocalServerDetails, value: &Value) -> ServerConnectionReport {
    from_docker_inspect_with_lan(details, value, routed_lan_ip())
}
fn from_docker_inspect_with_lan(details: &LocalServerDetails, value: &Value, lan_ip: Option<std::net::Ipv4Addr>) -> ServerConnectionReport {
    let mut report = unknown(&details.id, "The runtime did not report a running state.");
    let Some(running) = value.get("running").and_then(Value::as_bool) else { return report; };
    report.runtime_status = if running { "running" } else { "stopped" }.into();
    report.message = if running { "Docker reports the server container running. Game client readiness still needs to be checked by joining." } else { "Docker reports the server container stopped. Start the server or inspect its logs." }.into();
    if !running { return report; }
    let Some(port) = details.primary_port.filter(|port| *port > 0) else { return report; };
    if value.get("networkMode").and_then(Value::as_str) == Some("host") {
        report.local_address = Some(format!("127.0.0.1:{port}"));
        report.lan_address = lan_ip.map(|ip| format!("{ip}:{port}"));
        return report;
    }
    let Some(mappings) = value.get("ports").and_then(Value::as_object) else { return report; };
    let mut endpoints = Vec::new();
    for (key, bindings) in mappings {
        if key.split('/').next().and_then(|value| value.parse::<u16>().ok()) != Some(port) { continue; }
        for binding in bindings.as_array().into_iter().flatten() {
            let Some(host_port) = binding.get("HostPort").and_then(Value::as_str).and_then(|value| value.parse::<u16>().ok()).filter(|port| *port > 0) else { continue; };
            let Some(ip) = binding.get("HostIp").and_then(Value::as_str).and_then(|value| value.parse::<std::net::IpAddr>().ok()) else { continue; };
            let host = if ip.is_unspecified() { if ip.is_ipv6() { "[::1]".to_string() } else { "127.0.0.1".to_string() } } else if ip.is_ipv6() { format!("[{ip}]") } else { ip.to_string() };
            endpoints.push((format!("{host}:{host_port}"), ip));
        }
    }
    if endpoints.iter().any(|(_, ip)| ip.is_ipv4()) { endpoints.retain(|(_, ip)| ip.is_ipv4()); }
    endpoints.sort_by(|left, right| left.0.cmp(&right.0));
    endpoints.dedup_by(|left, right| left.0 == right.0);
    // Different protocol bindings can publish different ports; do not choose an arbitrary one.
    if endpoints.len() == 1 {
        report.local_address = Some(endpoints[0].0.clone());
        let ip = endpoints[0].1;
        if ip.is_unspecified() && ip.is_ipv4() {
            if let Some((_, port)) = endpoints[0].0.rsplit_once(':') {
                report.lan_address = lan_ip.map(|ip| format!("{ip}:{port}"));
            }
        } else if !ip.is_loopback() && !ip.is_unspecified() { report.lan_address = report.local_address.clone(); }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;
    fn details(primary: Option<u16>) -> LocalServerDetails {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!("alphagsm-connection-{}-{}.json", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        std::fs::write(&path, serde_json::json!({ "runtime": "docker", "primary_port": primary, "port": primary, "query_port": 27020 }).to_string()).unwrap();
        let result = read_server_details(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        result
    }
    #[test]
    fn server_connection_uses_observed_game_mapping_not_query_port() {
        let report = from_docker_inspect(&details(Some(27015)), &serde_json::json!({ "running": true, "ports": {
            "27015/udp": [{"HostIp": "0.0.0.0", "HostPort": "27016"}],
            "27020/udp": [{"HostIp": "0.0.0.0", "HostPort": "27021"}]
        }, "networkMode": "bridge" }));
        assert_eq!(report.runtime_status, "running");
        assert_eq!(report.local_address.as_deref(), Some("127.0.0.1:27016"));
        assert!(!report.externally_verified);
    }
    #[test]
    fn server_connection_lan_uses_actual_mapped_game_port_and_respects_loopback_binding() {
        let payload = serde_json::json!({ "running": true, "ports": { "27015/udp": [{"HostIp":"0.0.0.0", "HostPort":"27016"}] }, "networkMode":"bridge" });
        let report = from_docker_inspect_with_lan(&details(Some(27015)), &payload, Some("192.168.1.42".parse().unwrap()));
        assert_eq!(report.lan_address.as_deref(), Some("192.168.1.42:27016"));
        assert!(!report.externally_verified);
        let loopback = serde_json::json!({ "running": true, "ports": { "27015/udp": [{"HostIp":"127.0.0.1", "HostPort":"27016"}] }, "networkMode":"bridge" });
        let report = from_docker_inspect_with_lan(&details(Some(27015)), &loopback, Some("192.168.1.42".parse().unwrap()));
        assert_eq!(report.lan_address, None);
        let ipv6_only = serde_json::json!({ "running": true, "ports": { "27015/udp": [{"HostIp":"::", "HostPort":"27016"}] }, "networkMode":"bridge" });
        let report = from_docker_inspect_with_lan(&details(Some(27015)), &ipv6_only, Some("192.168.1.42".parse().unwrap()));
        assert_eq!(report.local_address.as_deref(), Some("[::1]:27016"));
        assert_eq!(report.lan_address, None);
    }
    #[test]
    fn server_connection_never_guesses_a_game_port_from_query_port() {
        let report = from_docker_inspect(&details(None), &serde_json::json!({ "running": true, "ports": {"27020/udp": [{"HostIp":"0.0.0.0","HostPort":"27021"}]}, "networkMode":"bridge" }));
        assert_eq!(report.runtime_status, "running");
        assert_eq!(report.local_address, None);
    }
    #[test]
    fn server_connection_stopped_does_not_return_join_address() {
        let report = from_docker_inspect(&details(Some(27015)), &serde_json::json!({ "running": false, "ports": {}, "networkMode":"host" }));
        assert_eq!(report.runtime_status, "stopped");
        assert_eq!(report.local_address, None);
    }
}
