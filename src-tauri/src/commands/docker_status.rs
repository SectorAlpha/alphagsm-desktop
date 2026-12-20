//! Read-only engine status, independent of the user's AlphaGSM runtime choice.
use crate::alphagsm::discovery::DiscoveryContext;
use crate::alphagsm::windows_docker::{bounded_output, resolve_docker_cli};
use serde::Serialize;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerStatus {
    cli_available: bool,
    engine_state: &'static str,
    engine_type: Option<&'static str>,
    platform: &'static str,
    message: String,
}

#[tauri::command]
pub async fn inspect_docker_status() -> Result<DockerStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let context = DiscoveryContext::from_system().map_err(|_| {
            "Docker status could not be inspected. Check Docker and try again.".to_string()
        })?;
        let executable = resolve_docker_cli(&context);
        Ok(inspect_program(
            executable.as_deref(),
            platform(),
            Duration::from_secs(3),
        ))
    })
    .await
    .map_err(|_| {
        "Docker inspection stopped unexpectedly. Check Docker and try again.".to_string()
    })?
}
fn platform() -> &'static str {
    match std::env::consts::OS {
        "linux" => "linux",
        "windows" => "windows",
        "macos" => "macos",
        _ => "other",
    }
}
fn inspect_program(
    program: Option<&Path>,
    platform: &'static str,
    timeout: Duration,
) -> DockerStatus {
    let Some(program) = program else {
        return DockerStatus {
            cli_available: false, engine_state: "unavailable", engine_type: None, platform,
            message: "Docker CLI was not found. Use the official Docker installation guide, then check again.".into(),
        };
    };
    let output = bounded_output(
        Command::new(program).args(["info", "--format", "{{.OSType}}"]),
        timeout,
    );
    let engine = output
        .as_deref()
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
        .map(str::trim);
    let (engine_state, engine_type, message) = match engine {
        Some("linux") => ("running", Some("linux"), "Docker's Linux container engine is responding. Game support depends on this computer and the selected game."),
        Some("windows") => ("running", Some("windows"), "Docker is responding with Windows containers. Switch Docker Desktop to Linux containers before setting up AlphaGSM game servers."),
        Some(_) => ("unknown", None, "Docker replied, but its container engine type was not recognized. Check your Docker engine and try again."),
        None if output.is_some() => ("unknown", None, "Docker replied with unreadable engine status. Check your Docker engine and try again."),
        None if platform == "linux" => ("unavailable", None, "Docker CLI was found, but the engine did not respond. Start Docker Engine or check your Docker access, then try again."),
        None => ("unavailable", None, "Docker CLI was found, but the engine did not respond. Open Docker Desktop, complete any setup prompts and check again."),
    };
    DockerStatus {
        cli_available: true,
        engine_state,
        engine_type,
        platform,
        message: message.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn absent_cli_never_implies_a_running_engine() {
        let status = inspect_program(None, "linux", Duration::from_secs(1));
        assert!(!status.cli_available);
        assert_eq!(status.engine_state, "unavailable");
        assert_eq!(status.engine_type, None);
        assert_eq!(status.platform, "linux");
        assert!(status.message.contains("install"));
    }
    #[cfg(unix)]
    struct Fixture(std::path::PathBuf);
    #[cfg(unix)]
    impl Fixture {
        fn new(body: &str) -> Self {
            use std::os::unix::fs::PermissionsExt;
            let directory = std::env::temp_dir().join(format!(
                "alphagsm-docker-status-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir(&directory).unwrap();
            let executable = directory.join("docker");
            std::fs::write(&executable, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
            Self(directory)
        }
        fn inspect(&self, platform: &'static str, timeout: Duration) -> DockerStatus {
            inspect_program(Some(&self.0.join("docker")), platform, timeout)
        }
    }
    #[cfg(unix)]
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    #[cfg(unix)]
    #[test]
    fn cli_presence_and_failed_engine_response_are_separate() {
        let fixture = Fixture::new("printf linux; exit 1");
        let status = fixture.inspect("linux", Duration::from_secs(1));
        assert!(status.cli_available);
        assert_eq!(status.engine_state, "unavailable");
        assert_eq!(status.engine_type, None);
        assert!(status.message.contains("access"));
    }
    #[cfg(unix)]
    #[test]
    fn linux_and_windows_engines_require_successful_known_responses() {
        for engine in ["linux", "windows"] {
            let fixture = Fixture::new(&format!("printf '{engine}\\n'"));
            let status = fixture.inspect("windows", Duration::from_secs(1));
            assert!(status.cli_available);
            assert_eq!(status.engine_state, "running");
            assert_eq!(status.engine_type, Some(engine));
            assert_eq!(status.platform, "windows");
            if engine == "windows" {
                assert!(status.message.contains("Linux containers"));
            }
        }
    }
    #[cfg(unix)]
    #[test]
    fn successful_but_unrecognized_output_does_not_claim_running() {
        let fixture = Fixture::new("printf 'Docker client version 99'");
        let status = fixture.inspect("macos", Duration::from_secs(1));
        assert_eq!(status.engine_state, "unknown");
        assert_eq!(status.engine_type, None);
        assert!(status.message.contains("Docker"));
    }
    #[cfg(unix)]
    #[test]
    fn engine_probe_is_bounded_and_never_accepts_caller_arguments() {
        let fixture = Fixture::new("if [ \"$#\" = 3 ] && [ \"$1\" = info ] && [ \"$2\" = --format ] && [ \"$3\" = '{{.OSType}}' ]; then printf linux; else exit 1; fi");
        assert_eq!(
            fixture
                .inspect("linux", Duration::from_secs(1))
                .engine_state,
            "running"
        );
        let slow = Fixture::new("exec /bin/sleep 30");
        let start = std::time::Instant::now();
        assert_eq!(
            slow.inspect("linux", Duration::from_millis(100))
                .engine_state,
            "unavailable"
        );
        assert!(start.elapsed() < Duration::from_secs(1));
    }
}
