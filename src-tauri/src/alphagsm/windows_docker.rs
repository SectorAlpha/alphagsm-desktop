use super::discovery::DiscoveryContext;
use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::process::Stdio;
use std::time::{Duration, Instant};

pub const DOCKER_WINDOWS_GUIDE: &str =
    "https://docs.docker.com/desktop/setup/install/windows-install/";
pub const WSL_GUIDE: &str = "https://learn.microsoft.com/en-us/windows/wsl/install";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsDockerCheck {
    pub id: String,
    pub state: String,
    pub message: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsDockerSetupReport {
    pub platform: String,
    pub desktop_installed: bool,
    pub cli_available: bool,
    pub engine_status: String,
    pub checks: Vec<WindowsDockerCheck>,
}

#[tauri::command]
pub async fn inspect_windows_docker_setup() -> Result<WindowsDockerSetupReport, String> {
    if !cfg!(windows) {
        return Ok(WindowsDockerSetupReport {
            platform: "other".into(),
            desktop_installed: false,
            cli_available: false,
            engine_status: "unknown".into(),
            checks: vec![],
        });
    }
    tauri::async_runtime::spawn_blocking(|| {
        let context = DiscoveryContext::from_system().map_err(|_| "Windows setup could not be inspected.".to_string())?;
        let desktop = resolve_docker_desktop(&context).is_some();
        let cli = resolve_docker_cli(&context);
        // No module, config, environment or inventory data is serialized by this
        // fixed system query. Unknown CIM properties remain unknown in the UI.
        let script = "$ErrorActionPreference='Stop'; $OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $os=Get-CimInstance Win32_OperatingSystem; $cs=Get-CimInstance Win32_ComputerSystem; $cpu=Get-CimInstance Win32_Processor | Select-Object -First 1; $ram=(Get-CimInstance Win32_PhysicalMemory | Measure-Object Capacity -Sum).Sum; @{build=[int]$os.BuildNumber;productType=[int]$os.ProductType;memoryBytes=$ram;virtualizationEnabled=$cpu.VirtualizationFirmwareEnabled;hypervisorPresent=$cs.HypervisorPresent;slat=$cpu.SecondLevelAddressTranslationExtensions} | ConvertTo-Json -Compress";
        let hardware = windows_system_tool("WindowsPowerShell/v1.0/powershell.exe").and_then(|path| bounded_output(Command::new(path).args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script]), Duration::from_secs(4))).and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        let wsl = windows_system_tool("wsl.exe").and_then(|path| bounded_output(Command::new(path).arg("--version"), Duration::from_secs(3))).and_then(|bytes| decode_windows_output(&bytes));
        let engine = cli.as_ref().and_then(|path| engine_status(path));
        Ok(report(hardware.as_ref(), wsl.as_deref(), desktop, cli.is_some(), engine.as_deref().unwrap_or("unavailable")))
    }).await.map_err(|_| "Windows setup inspection stopped unexpectedly. Recheck Docker.".to_string())?
}
pub fn resolve_docker_cli(context: &DiscoveryContext) -> Option<PathBuf> {
    if cfg!(windows) {
        if let Some(path) = known_installation(
            context.local_app_data.as_deref(),
            &program_files(),
            "resources/bin/docker.exe",
        ) {
            return Some(path);
        }
    }
    super::console::find_command_in_path("docker", context)
}
pub fn configure_docker_path(command: &mut Command, context: &DiscoveryContext) {
    if let Some(path) = docker_child_path(context) {
        command.env("PATH", path);
    }
}
pub fn docker_child_path(context: &DiscoveryContext) -> Option<std::ffi::OsString> {
    if !cfg!(windows) {
        return None;
    }
    let cli = resolve_docker_cli(context)?;
    let bin = cli.parent()?;
    let mut paths = vec![bin.to_path_buf()];
    if let Some(current) = context.path_env.as_deref() {
        paths.extend(std::env::split_paths(current).filter(|path| path != bin));
    }
    std::env::join_paths(paths).ok()
}
pub fn linux_engine_ready(context: &DiscoveryContext) -> bool {
    resolve_docker_cli(context)
        .and_then(|path| engine_status(&path))
        .as_deref()
        == Some("linux")
}
pub fn resolve_docker_desktop(context: &DiscoveryContext) -> Option<PathBuf> {
    known_installation(
        context.local_app_data.as_deref(),
        &program_files(),
        "Docker Desktop.exe",
    )
    .or_else(|| {
        let cli = super::console::find_command_in_path("docker", context)?;
        let bin = cli.parent()?;
        if bin.file_name()? != "bin" || bin.parent()?.file_name()? != "resources" {
            return None;
        }
        let candidate = bin.parent()?.parent()?.join("Docker Desktop.exe");
        candidate.is_file().then_some(candidate)
    })
}
fn program_files() -> PathBuf {
    std::env::var_os("ProgramFiles")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"))
}
pub fn windows_system_tool(relative: &str) -> Option<PathBuf> {
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let path = root.join("System32").join(relative);
    path.is_file().then_some(path)
}
fn known_installation(local: Option<&Path>, program_files: &Path, name: &str) -> Option<PathBuf> {
    local
        .map(|path| path.join("Programs/DockerDesktop").join(name))
        .into_iter()
        .chain(std::iter::once(
            program_files.join("Docker/Docker").join(name),
        ))
        .find(|path| path.is_file())
}
fn engine_status(path: &Path) -> Option<String> {
    let bytes = bounded_output(
        Command::new(path).args(["info", "--format", "{{.OSType}}"]),
        Duration::from_secs(3),
    )?;
    let result = std::str::from_utf8(&bytes).ok()?.trim();
    Some(
        if matches!(result, "linux" | "windows") {
            result
        } else {
            "unknown"
        }
        .into(),
    )
}
pub(crate) fn bounded_output(command: &mut Command, timeout: Duration) -> Option<Vec<u8>> {
    bounded_output_with_limit(command, timeout, 16 * 1024)
}

pub(crate) fn bounded_output_with_limit(command: &mut Command, timeout: Duration, limit: usize) -> Option<Vec<u8>> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let read = stdout.take(limit as u64 + 1).read_to_end(&mut bytes);
        let _ = send.send(read.ok().filter(|_| bytes.len() <= limit).map(|_| bytes));
    });
    let deadline = Instant::now() + timeout;
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    if !success {
        return None;
    }
    receive
        .recv_timeout(Duration::from_millis(200))
        .ok()
        .flatten()
}
fn decode_windows_output(bytes: &[u8]) -> Option<String> {
    if bytes.starts_with(&[0xff, 0xfe])
        || bytes.iter().take(32).filter(|byte| **byte == 0).count() > 4
    {
        if bytes.len() % 2 != 0 {
            return None;
        }
        let bytes = bytes.strip_prefix(&[0xff, 0xfe]).unwrap_or(bytes);
        String::from_utf16(
            &bytes
                .chunks_exact(2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect::<Vec<_>>(),
        )
        .ok()
    } else {
        String::from_utf8(bytes.to_vec()).ok()
    }
}
fn report(
    hardware: Option<&Value>,
    wsl: Option<&str>,
    desktop: bool,
    cli: bool,
    engine: &str,
) -> WindowsDockerSetupReport {
    let mut checks = Vec::new();
    let mut check = |id: &str, state: &str, message: &str| {
        checks.push(WindowsDockerCheck {
            id: id.into(),
            state: state.into(),
            message: message.into(),
        })
    };
    let number = |key| {
        hardware
            .and_then(|value| value.get(key))
            .and_then(Value::as_u64)
    };
    let boolean = |key| {
        hardware
            .and_then(|value| value.get(key))
            .and_then(Value::as_bool)
    };
    match (number("build"), number("productType")) {
        (_, Some(product)) if product != 1 => check("windows","unavailable","Docker Desktop needs a supported Windows client edition. Windows Server is not supported."),
        (Some(build), _) if build < 19045 || (22000..22631).contains(&build) => check("windows","unavailable","This Windows build is below Docker's published baseline. Review the current system requirements before installing."),
        (Some(build), Some(1)) if build >= 22631 => check("windows","ready","Windows build meets the checked baseline. Confirm your edition is supported in Docker's current requirements."),
        _ => check("windows","unknown","Windows support could not be confirmed. Review Docker's current supported Windows versions and editions."),
    }
    match number("memoryBytes") {
        Some(bytes) if bytes >= 8_000_000_000 => check("memory","ready","At least 8 GB of installed memory was detected."),
        Some(_) => check("memory","needsUser","Less than 8 GB of installed memory was detected. Review Docker's hardware requirements."),
        None => check("memory","unknown","Installed memory could not be verified. Docker lists at least 8 GB for this setup."),
    }
    if boolean("hypervisorPresent") == Some(true)
        || (boolean("virtualizationEnabled") == Some(true) && boolean("slat") == Some(true))
    {
        check(
            "virtualization",
            "ready",
            "Windows reports an active hypervisor or supported hardware virtualization.",
        );
    } else if boolean("virtualizationEnabled") == Some(false) || boolean("slat") == Some(false) {
        check("virtualization","needsUser","Windows did not confirm the required virtualization features. Review firmware or virtual-machine settings with the computer's administrator.");
    } else {
        check("virtualization","unknown","Windows could not verify hardware virtualization. This does not mean it is disabled. Review the system requirements.");
    }
    let version = wsl.and_then(|text| {
        regex::Regex::new(r"(?im)^[^:\r\n]*\bWSL\b[^:\r\n]*:\s*(\d+)\.(\d+)\.(\d+)(?:\.\d+)?\s*$")
            .ok()?
            .captures(text)
            .and_then(|found| {
                Some((
                    found[1].parse::<u32>().ok()?,
                    found[2].parse::<u32>().ok()?,
                    found[3].parse::<u32>().ok()?,
                ))
            })
    });
    match version {
        Some(version) if version >= (2,1,5) => check("wsl","ready","WSL version meets the checked 2.1.5 minimum for the WSL 2 setup path."),
        Some(_) => check("wsl","needsUser","Update WSL through Microsoft's setup instructions, then recheck Docker."),
        None => check("wsl","unknown","WSL version could not be verified. Review Microsoft's WSL installation or update instructions; Windows may request permission and a restart."),
    }
    match engine {
        "linux" => check("docker","ready","Docker's Linux container engine is responding."),
        "windows" => check("docker","needsUser","Docker is responding in Windows-container mode. Switch to Linux containers in Docker Desktop."),
        _ if desktop => check("docker","needsUser","Docker Desktop is installed. Open it, complete its prompts and wait for the Linux engine, then recheck."),
        _ if cli => check("docker","needsUser","The Docker CLI is available, but a Linux engine is not responding. Review your Docker Desktop or engine setup."),
        _ => check("docker","needsUser","Docker Desktop and its CLI were not found. Open the official installer page to get started."),
    }
    WindowsDockerSetupReport {
        platform: "windows".into(),
        desktop_installed: desktop,
        cli_available: cli,
        engine_status: engine.into(),
        checks,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn hardware() -> Value {
        json!({"build":22631,"productType":1,"memoryBytes":17179869184_u64,"virtualizationEnabled":true,"hypervisorPresent":true,"slat":true})
    }
    fn state(report: &WindowsDockerSetupReport, id: &str) -> String {
        report
            .checks
            .iter()
            .find(|check| check.id == id)
            .unwrap()
            .state
            .clone()
    }

    #[test]
    fn finds_fresh_per_user_and_all_user_installations_without_path() {
        let root =
            std::env::temp_dir().join(format!("alphagsm-docker-path-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let local = root.join("local");
        let program = root.join("program");
        let per_user = local.join("Programs/DockerDesktop/resources/bin/docker.exe");
        let all_users = program.join("Docker/Docker/resources/bin/docker.exe");
        std::fs::create_dir_all(per_user.parent().unwrap()).unwrap();
        std::fs::create_dir_all(all_users.parent().unwrap()).unwrap();
        std::fs::write(&per_user, "fixture CLI").unwrap();
        std::fs::write(&all_users, "fixture CLI").unwrap();
        assert_eq!(
            known_installation(Some(&local), &program, "resources/bin/docker.exe"),
            Some(per_user.clone())
        );
        std::fs::remove_file(per_user).unwrap();
        assert_eq!(
            known_installation(Some(&local), &program, "resources/bin/docker.exe"),
            Some(all_users)
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_a_responding_linux_engine_is_ready() {
        assert_eq!(
            state(
                &report(
                    Some(&hardware()),
                    Some("WSL version: 2.1.5.0"),
                    true,
                    true,
                    "linux"
                ),
                "docker"
            ),
            "ready"
        );
        for engine in ["windows", "unavailable", "unknown"] {
            assert_ne!(
                state(
                    &report(
                        Some(&hardware()),
                        Some("WSL version: 2.1.5.0"),
                        true,
                        true,
                        engine
                    ),
                    "docker"
                ),
                "ready"
            );
        }
    }

    #[test]
    fn missing_virtualization_evidence_is_unknown_and_never_claims_bios_is_disabled() {
        let report = report(None, None, false, false, "unavailable");
        assert_eq!(state(&report, "virtualization"), "unknown");
        assert_eq!(state(&report, "windows"), "unknown");
        assert!(!report
            .checks
            .iter()
            .any(|check| check.message.contains("BIOS is disabled")));
    }

    #[test]
    fn wsl_versions_are_checked_including_localized_and_utf16_command_output() {
        assert_eq!(
            state(
                &report(
                    Some(&hardware()),
                    Some("Version WSL : 2.6.3.0\nVersion du noyau : 6.6.87.2"),
                    false,
                    false,
                    "unavailable"
                ),
                "wsl"
            ),
            "ready"
        );
        assert_eq!(
            state(
                &report(
                    Some(&hardware()),
                    Some("WSL version: 2.1.4.0"),
                    false,
                    false,
                    "unavailable"
                ),
                "wsl"
            ),
            "needsUser"
        );
        assert_eq!(
            state(
                &report(
                    Some(&hardware()),
                    Some("Usage: wsl.exe [options]"),
                    false,
                    false,
                    "unavailable"
                ),
                "wsl"
            ),
            "unknown"
        );
        assert_eq!(
            state(
                &report(
                    Some(&hardware()),
                    Some("Kernel version: 6.6.87.2"),
                    false,
                    false,
                    "unavailable"
                ),
                "wsl"
            ),
            "unknown"
        );
        let utf16: Vec<u8> = "WSL version: 2.6.3.0"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(
            decode_windows_output(&utf16).as_deref(),
            Some("WSL version: 2.6.3.0")
        );
    }

    #[test]
    fn windows_server_and_old_client_builds_are_not_labelled_supported() {
        let mut old = hardware();
        old["build"] = json!(19041);
        assert_eq!(
            state(
                &report(Some(&old), None, false, false, "unavailable"),
                "windows"
            ),
            "unavailable"
        );
        let mut server = hardware();
        server["productType"] = json!(3);
        assert_eq!(
            state(
                &report(Some(&server), None, false, false, "unavailable"),
                "windows"
            ),
            "unavailable"
        );
    }

    #[cfg(unix)]
    #[test]
    fn process_probes_have_bounded_time_and_output() {
        assert_eq!(
            bounded_output(
                Command::new("/bin/sh").args(["-c", "printf linux"]),
                Duration::from_secs(1)
            ),
            Some(b"linux".to_vec())
        );
        assert!(bounded_output(
            Command::new("/bin/sh").args(["-c", "printf '%020000d' 0"]),
            Duration::from_secs(1)
        )
        .is_none());
        let start = Instant::now();
        assert!(bounded_output(
            Command::new("/bin/sh").args(["-c", "exec /bin/sleep 3"]),
            Duration::from_millis(100)
        )
        .is_none());
        assert!(start.elapsed() < Duration::from_secs(1));
    }
}
