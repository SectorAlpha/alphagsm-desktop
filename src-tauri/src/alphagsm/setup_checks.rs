use super::catalog::{
    list_local_game_modules_with_context, local_module_install_platforms, LocalGameModule,
};
use super::config::{expand_home_path, inspect_config_file, parse_ini, ConfigScope, SettingsMap};
use super::console::{find_command_in_path, resolve_alphagsm_executable};
use super::discovery::{resolve_config_paths, DiscoveryContext};
use super::runtime_paths::{configure_managed_command, resolve_venv_python};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SetupCheckId {
    Host,
    Runtime,
    Backend,
    Storage,
    Catalog,
    Game,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SetupCheckState {
    Ready,
    NeedsInstall,
    NeedsUser,
    Unavailable,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SetupCheckAction {
    PrepareRuntime,
    OpenBackendInstaller,
    StartBackend,
    ChooseLocation,
    ReviewGameRequirement,
    CheckAgain,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetupCheck {
    pub id: SetupCheckId,
    pub state: SetupCheckState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<SetupCheckAction>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalSetupReport {
    pub module_id: Option<String>,
    pub checks: Vec<SetupCheck>,
    pub tools_update_available: bool,
}

fn validate_instance_filename(server_id: &str, windows: bool) -> Result<(), String> {
    if !windows {
        return Ok(());
    }
    // Windows reserves these stems even when the definition adds ".json".
    let name = server_id.to_ascii_uppercase();
    let device = matches!(name.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (name.len() == 4
            && (name.starts_with("COM") || name.starts_with("LPT"))
            && matches!(name.as_bytes()[3], b'1'..=b'9'));
    if device {
        return Err("This instance ID is reserved by Windows. Choose another ID or use the suggested name.".into());
    }
    Ok(())
}

#[cfg(test)]
mod instance_name_tests {
    use super::validate_instance_filename;

    #[test]
    fn windows_device_ids_are_rejected_without_changing_linux_ids() {
        for id in ["CON", "con", "PrN", "AUX", "nul", "COM1", "com9", "LPT1", "lpt9"] {
            assert!(validate_instance_filename(id, true).is_err(), "{id}");
            assert!(validate_instance_filename(id, false).is_ok(), "{id}");
        }
        for id in ["Conan", "com10", "lpt10", "game-con", "Friday-night"] {
            assert!(validate_instance_filename(id, true).is_ok(), "{id}");
        }
    }

    #[test]
    #[cfg(windows)]
    fn windows_device_id_fails_before_environment_inspection() {
        use crate::alphagsm::discovery::DiscoveryContext;
        let missing = std::env::temp_dir().join("alphagsm-id-preflight-missing");
        let context = DiscoveryContext {
            current_dir: missing.clone(), executable_dir: missing.clone(), home_dir: missing,
            local_app_data: None, env_system_config: None, env_user_config: None, path_env: None,
        };
        let error = super::validate_local_create_target(&context, "CON", "missing", false).unwrap_err();
        assert!(error.contains("reserved by Windows"), "{error}");
    }
}

/// Recheck immediately before a mutation; browser state is never authorization to download.
pub fn assert_local_setup_ready(
    context: &DiscoveryContext,
    module_id: &str,
    run_setup: bool,
) -> Result<(), String> {
    let report = inspect_local_setup_with_context(context, Some(module_id))?;
    for check in report.checks {
        // Registering a definition does not run the selected game backend.
        if check.id == SetupCheckId::Backend && !run_setup {
            continue;
        }
        if check.state != SetupCheckState::Ready {
            return Err(format!("Computer setup is not ready: {}", check.message));
        }
    }
    Ok(())
}

pub fn validate_local_create_target(
    context: &DiscoveryContext,
    server_id: &str,
    module_id: &str,
    run_setup: bool,
) -> Result<(), String> {
    validate_instance_filename(server_id, cfg!(windows))?;
    if server_id.is_empty()
        || server_id.len() > 64
        || server_id.bytes().all(|byte| byte.is_ascii_digit())
        || !server_id
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        || !server_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
        || [
            "help",
            "create",
            "up",
            "down",
            "shell",
            "logs",
            "compose",
            "ps",
            "self-update",
            "setup",
            "start",
            "stop",
            "restart",
            "kill",
            "activate",
            "deactivate",
            "status",
            "send",
            "message",
            "connect",
            "dump",
            "set",
            "backup",
            "restore",
            "wipe",
            "query",
            "info",
            "doctor",
        ]
        .contains(&server_id.to_ascii_lowercase().as_str())
    {
        return Err("Choose an instance ID of up to 64 letters, numbers, hyphens or underscores, starting with a letter or number.".into());
    }
    assert_local_setup_ready(context, module_id, run_setup)?;
    let (settings, _, _) = local_settings(context);
    let data_path = server_data_path(context, &settings);
    // symlink_metadata also catches dangling symlinks: never overwrite a reserved definition.
    match fs::symlink_metadata(data_path.join(format!("{server_id}.json"))) {
        Ok(_) => return Err("This instance ID is already registered on this computer. Open the existing server to continue its setup.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(format!("The server definition location cannot be inspected: {error}")),
    }
    Ok(())
}

pub fn inspect_local_setup_with_context(
    context: &DiscoveryContext,
    module_id: Option<&str>,
) -> Result<LocalSetupReport, String> {
    inspect_with_target(
        context,
        module_id,
        std::env::consts::OS,
        std::env::consts::ARCH,
    )
}

fn inspect_with_target(
    context: &DiscoveryContext,
    module_id: Option<&str>,
    os: &str,
    arch: &str,
) -> Result<LocalSetupReport, String> {
    let mut report = LocalSetupReport {
        module_id: module_id.map(str::to_string),
        checks: vec![],
        tools_update_available: false,
    };
    if !["linux", "macos", "windows"].contains(&os) || !["x86_64", "aarch64"].contains(&arch) {
        report.checks.push(item(SetupCheckId::Host, SetupCheckState::Unavailable, None,
            format!("Local hosting software is unavailable for {os} / {arch}. Choose a supported computer.")));
        return Ok(report);
    }
    report.checks.push(item(SetupCheckId::Host, SetupCheckState::Ready, None,
        format!("Desktop runtime target: {os} / {arch}. Individual game compatibility is checked separately.")));

    let paths = resolve_config_paths(context);
    report.tools_update_available = super::install::managed_runtime_update_available(context);
    let (settings, system_settings, config_error) = local_settings(context);
    let runtime = inspect_runtime(context, paths.alphagsm_root.as_deref());
    report.checks.push(runtime);
    report.checks.push(inspect_backend(context, &settings));
    report.checks.push(inspect_storage(
        context,
        &settings,
        &system_settings,
        config_error,
    ));

    match list_local_game_modules_with_context(context) {
        Ok(modules) if !modules.is_empty() => {
            report.checks.push(item(
                SetupCheckId::Catalog,
                SetupCheckState::Ready,
                None,
                format!("{} games found in this computer's catalog.", modules.len()),
            ));
            let (canonical, game) = inspect_game(context, module_id, &modules, os);
            if let Some(canonical) = canonical {
                report.module_id = Some(canonical);
            }
            report.checks.push(game);
        }
        result => {
            let message = match result {
                Err(_) => "Prepare the game catalog on this computer.",
                Ok(_) => "This computer's game catalog is empty. Repair its server software.",
            };
            report.checks.push(item(
                SetupCheckId::Catalog,
                SetupCheckState::NeedsInstall,
                Some(SetupCheckAction::PrepareRuntime),
                message,
            ));
            report.checks.push(item(
                SetupCheckId::Game,
                SetupCheckState::NeedsUser,
                Some(SetupCheckAction::CheckAgain),
                "Game requirements are unknown until this computer's catalog is available.",
            ));
        }
    }
    Ok(report)
}

fn item(
    id: SetupCheckId,
    state: SetupCheckState,
    action: Option<SetupCheckAction>,
    message: impl Into<String>,
) -> SetupCheck {
    SetupCheck {
        id,
        state,
        action,
        message: message.into(),
    }
}

fn local_settings(context: &DiscoveryContext) -> (SettingsMap, SettingsMap, Option<String>) {
    let paths = resolve_config_paths(context);
    let system = paths
        .system_config_path
        .as_ref()
        .map(|path| inspect_config_file(path, ConfigScope::System));
    let user = inspect_config_file(&paths.user_config_path, ConfigScope::User);
    let error = system
        .as_ref()
        .filter(|config| config.exists)
        .and_then(|config| config.read_error.clone())
        .or_else(|| {
            if user.exists {
                user.read_error.clone()
            } else {
                None
            }
        });
    let system_settings = system
        .map(|config| parse_ini(&config.contents))
        .unwrap_or_default();
    (
        system_settings.merged(&parse_ini(&user.contents)),
        system_settings,
        error,
    )
}

fn inspect_runtime(context: &DiscoveryContext, root: Option<&Path>) -> SetupCheck {
    let mut reported_version = None;
    let ready = (|| {
        let root = root?;
        let executable = resolve_alphagsm_executable(context)?;
        if super::desktop_cli::uses_binary_api(root) {
            let mut capabilities = super::desktop_cli::command(context, root, "capabilities").ok()?;
            let output = super::windows_docker::bounded_output(&mut capabilities, super::desktop_cli::COLD_START_TIMEOUT)?;
            let capabilities = super::desktop_cli::capabilities(&output)?;
            reported_version = capabilities.alpha_gsm_version.filter(|version| {
                !version.is_empty() && version.len() <= 80
                    && version.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-+".contains(&byte))
            });
            return Some(());
        }
        let python = resolve_venv_python(context, root)?;
        let mut cli = Command::new(executable);
        configure_managed_command(&mut cli, context, root);
        cli.arg("--version");
        if !probe(context, &mut cli, Duration::from_secs(3)) {
            return None;
        }
        let mut helpers = Command::new(python);
        configure_managed_command(&mut helpers, context, root);
        helpers
            .env("ALPHAGSM_ROOT", root)
            .args([
                "-B",
                "-c",
                "import sys; sys.path.insert(0, sys.argv[1]); import core; import server",
            ])
            .arg(root.join("src"));
        probe(context, &mut helpers, Duration::from_secs(3)).then_some(())
    })()
    .is_some();
    if ready {
        item(
            SetupCheckId::Runtime,
            SetupCheckState::Ready,
            None,
            reported_version.map(|version| format!("AlphaGSM {version} and its desktop operations are ready."))
                .unwrap_or_else(|| "Server software and its supporting tools can run.".into()),
        )
    } else {
        item(SetupCheckId::Runtime, SetupCheckState::NeedsInstall, Some(SetupCheckAction::PrepareRuntime),
            "Prepare server software and its runtime on this computer. A missing or interrupted installation cannot run games yet.")
    }
}

fn inspect_backend(context: &DiscoveryContext, settings: &SettingsMap) -> SetupCheck {
    match settings
        .get("runtime", "backend")
        .unwrap_or("process")
        .trim()
    {
        "process" | "subprocess" => {
            let process = settings.get("process", "backend").unwrap_or("auto").trim();
            match process {
                "auto" | "subprocess" => item(SetupCheckId::Backend, SetupCheckState::Ready, None,
                    "The configured process backend is available. Docker is not required."),
                "screen" | "tmux" => {
                    let ready = find_command_in_path(process, context).is_some_and(|path| {
                        let mut command = Command::new(path);
                        command.arg(if process == "tmux" { "-V" } else { "--version" });
                        probe(context, &mut command, Duration::from_secs(3))
                    });
                    if ready {
                        item(SetupCheckId::Backend, SetupCheckState::Ready, None, format!("The configured {process} backend is available."))
                    } else {
                        item(SetupCheckId::Backend, SetupCheckState::NeedsUser, Some(SetupCheckAction::CheckAgain),
                            format!("The configured {process} backend cannot run. Restore it or review Runtime settings, then check again."))
                    }
                }
                other => item(SetupCheckId::Backend, SetupCheckState::Unavailable, None,
                    format!("The configured process backend '{other}' is not supported by these checks.")),
            }
        }
        "docker" => {
            let Some(docker) = super::windows_docker::resolve_docker_cli(context) else {
                return item(
                    SetupCheckId::Backend,
                    SetupCheckState::NeedsInstall,
                    Some(SetupCheckAction::OpenBackendInstaller),
                    "The configured Docker backend needs Docker installed on this computer.",
                );
            };
            let mut command = Command::new(docker);
            command.args(["info", "--format", "{{.ServerVersion}}"]);
            let ready = if cfg!(windows) { super::windows_docker::linux_engine_ready(context) }
                else { probe(context, &mut command, Duration::from_secs(3)) };
            if ready {
                item(
                    SetupCheckId::Backend,
                    SetupCheckState::Ready,
                    None,
                    "The configured Docker engine is responding.",
                )
            } else {
                item(SetupCheckId::Backend, SetupCheckState::NeedsUser, Some(SetupCheckAction::StartBackend),
                    "Docker is installed, but its engine is unavailable or inaccessible. Start Docker or allow this user to connect, then check again.")
            }
        }
        other => item(
            SetupCheckId::Backend,
            SetupCheckState::Unavailable,
            None,
            format!("The configured runtime backend '{other}' is not supported by these checks."),
        ),
    }
}

fn configured_path(
    context: &DiscoveryContext,
    settings: &SettingsMap,
    section: &str,
    key: &str,
    default: PathBuf,
) -> PathBuf {
    let path = settings
        .get(section, key)
        .map(|value| expand_home_path(value, &context.home_dir))
        .unwrap_or(default);
    if path.is_absolute() {
        path
    } else {
        context.current_dir.join(path)
    }
}

fn data_root(context: &DiscoveryContext, settings: &SettingsMap) -> PathBuf {
    configured_path(
        context,
        settings,
        "core",
        "alphagsm_path",
        context.home_dir.join(".alphagsm"),
    )
}

fn server_data_path(context: &DiscoveryContext, settings: &SettingsMap) -> PathBuf {
    configured_path(
        context,
        settings,
        "server",
        "datapath",
        data_root(context, settings).join("conf"),
    )
}

fn inspect_storage(
    context: &DiscoveryContext,
    settings: &SettingsMap,
    system_settings: &SettingsMap,
    config_error: Option<String>,
) -> SetupCheck {
    if config_error.is_some() {
        return item(SetupCheckId::Storage, SetupCheckState::NeedsUser, Some(SetupCheckAction::ChooseLocation),
            "The configured storage locations cannot be read. Review this computer's configuration permissions.");
    }
    if system_settings
        .get("downloader", "user")
        .is_some_and(|user| !user.trim().is_empty())
    {
        return item(SetupCheckId::Storage, SetupCheckState::NeedsUser, Some(SetupCheckAction::ChooseLocation),
            "This installation uses a shared download account. Its effective storage permissions are unknown; review the downloader account and locations in Runtime settings before continuing.");
    }
    let root = data_root(context, settings);
    let database = configured_path(
        context,
        settings,
        "downloader",
        "db_path",
        root.join("downloads/downloads.txt"),
    );
    let directories = [
        server_data_path(context, settings),
        configured_path(
            context,
            system_settings,
            "downloader",
            "target_path",
            root.join("downloads/downloads"),
        ),
        database.parent().unwrap_or(&root).to_path_buf(),
    ];
    match fs::metadata(&database) {
        Ok(metadata)
            if !metadata.is_file() || check_write_permission(&database, false).is_err() =>
        {
            return item(SetupCheckId::Storage, SetupCheckState::NeedsUser, Some(SetupCheckAction::ChooseLocation),
                "The configured download database is unavailable or not writable. Review its location and permissions.");
        }
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            return item(SetupCheckId::Storage, SetupCheckState::NeedsUser, Some(SetupCheckAction::ChooseLocation),
                "The configured download database cannot be inspected. Review its location and permissions.");
        }
        _ => (),
    }
    for path in &directories {
        if writable_directory_or_parent(path).is_err() {
            return item(SetupCheckId::Storage, SetupCheckState::NeedsUser, Some(SetupCheckAction::ChooseLocation),
                format!("The configured storage location is unavailable or not writable: {}. Review this location's permissions.", path.display()));
        }
    }
    item(SetupCheckId::Storage, SetupCheckState::Ready, None,
        "Configured server and download locations permit writing. Required game download size is unknown.")
}

fn writable_directory_or_parent(path: &Path) -> std::io::Result<()> {
    for ancestor in path.ancestors() {
        match fs::metadata(ancestor) {
            Ok(metadata) if metadata.is_dir() => return check_write_permission(ancestor, true),
            Ok(_) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::NotADirectory,
                    "Not a folder",
                ))
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) =>
            {
                continue
            }
            Err(error) => return Err(error),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        "No existing parent folder",
    ))
}

#[cfg(unix)]
fn check_write_permission(path: &Path, directory: bool) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    unsafe extern "C" {
        fn access(path: *const std::ffi::c_char, mode: std::ffi::c_int) -> std::ffi::c_int;
    }
    let path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "Invalid path"))?;
    // POSIX access checks permissions and read-only mounts without creating a probe file.
    if unsafe { access(path.as_ptr(), if directory { 7 } else { 2 }) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn check_write_permission(path: &Path, directory: bool) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateFileW(
            name: *const u16,
            access: u32,
            share: u32,
            security: *const std::ffi::c_void,
            creation: u32,
            flags: u32,
            template: isize,
        ) -> isize;
        fn CloseHandle(handle: isize) -> i32;
    }
    let name: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // OPEN_EXISTING and directory access rights check the ACL without modifying the folder.
    let handle = unsafe {
        CreateFileW(
            name.as_ptr(),
            if directory {
                0x0002 | 0x0004 | 0x0020
            } else {
                0x40000000
            },
            7,
            std::ptr::null(),
            3,
            if directory { 0x02000000 } else { 0 },
            0,
        )
    };
    if handle == -1 {
        return Err(std::io::Error::last_os_error());
    }
    unsafe {
        CloseHandle(handle);
    }
    Ok(())
}

#[cfg(not(any(unix, windows)))]
fn check_write_permission(_path: &Path, _directory: bool) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Storage permissions cannot be inspected on this host",
    ))
}

fn inspect_game(
    context: &DiscoveryContext,
    module_id: Option<&str>,
    modules: &[LocalGameModule],
    os: &str,
) -> (Option<String>, SetupCheck) {
    let Some(selected) = module_id else {
        return (None, item(SetupCheckId::Game, SetupCheckState::Ready, None, "Choose a game to inspect its requirements. Required disk space and ports are unknown."));
    };
    let exact = modules.iter().find(|module| module.id == selected);
    let aliases: Vec<_> = modules
        .iter()
        .filter(|module| module.aliases.iter().any(|alias| alias == selected))
        .collect();
    let matched = exact.or_else(|| {
        if aliases.len() == 1 {
            Some(aliases[0])
        } else {
            None
        }
    });
    let Some(module) = matched else {
        return (None, item(SetupCheckId::Game, SetupCheckState::Unavailable, Some(SetupCheckAction::ReviewGameRequirement),
            "The selected game is unavailable or ambiguous in this computer's catalog. Choose the game again."));
    };
    if !module.supported {
        return (
            Some(module.id.clone()),
            item(
                SetupCheckId::Game,
                SetupCheckState::Unavailable,
                Some(SetupCheckAction::ReviewGameRequirement),
                module
                    .disabled_reason
                    .clone()
                    .unwrap_or_else(|| "This game is disabled in this computer's catalog.".into()),
            ),
        );
    }
    if let Some(platforms) = module.install_platforms.clone().or_else(|| local_module_install_platforms(context, &module.id)) {
        if !platforms.iter().any(|platform| platform == os) {
            return (Some(module.id.clone()), item(SetupCheckId::Game, SetupCheckState::Unavailable,
                Some(SetupCheckAction::ReviewGameRequirement),
                "This game's SteamCMD installer must run on Linux. Choose a Linux computer for this game. Selecting Docker for the game runtime still runs installation on this computer."));
        }
        return (Some(module.id.clone()), item(SetupCheckId::Game, SetupCheckState::Ready, None,
            "This game's installer supports Linux. Required disk space, ports and runtime compatibility remain unknown."));
    }
    (Some(module.id.clone()), item(SetupCheckId::Game, SetupCheckState::Ready, None,
        "Game is present in this computer's catalog. Game-specific disk space, required ports and host compatibility are unknown because this catalog does not declare them."))
}

/// All probes use fixed read-only arguments and bounded execution, with output discarded to
/// avoid pipe deadlocks or leaking local daemon/configuration details into the report.
fn probe(context: &DiscoveryContext, command: &mut Command, timeout: Duration) -> bool {
    command
        .current_dir(&context.current_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(path) = &context.path_env {
        command.env("PATH", path);
    }
    if let Some(path) = &context.env_system_config {
        command.env("ALPHAGSM_CONFIG_LOCATION", path);
    }
    if let Some(path) = &context.env_user_config {
        command.env("ALPHAGSM_USERCONFIG_LOCATION", path);
    }
    command.env("PYTHONDONTWRITEBYTECODE", "1");
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::alphagsm::discovery::{desktop_install_root, SETUP_MARKER};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    struct Fixture {
        root: PathBuf,
        context: DiscoveryContext,
    }

    impl Fixture {
        fn fresh() -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir().join(format!("alphagsm-setup-checks-{stamp}"));
            let home = root.join("home");
            fs::create_dir_all(&home).unwrap();
            let context = DiscoveryContext {
                current_dir: root.clone(),
                executable_dir: root.join("app"),
                home_dir: home,
                local_app_data: None,
                env_system_config: None,
                env_user_config: None,
                path_env: Some(root.join("bin").to_string_lossy().into_owned()),
            };
            Self { root, context }
        }

        fn installed(backend: &str) -> Self {
            let mut fixture = Self::fresh();
            let install = fixture.root.join("AlphaGSM");
            fs::create_dir_all(install.join("src/core")).unwrap();
            fs::create_dir_all(install.join("src/gamemodules")).unwrap();
            fs::create_dir_all(install.join("src/server")).unwrap();
            fs::write(install.join("src/core/main.py"), "").unwrap();
            fs::write(install.join("src/gamemodules/tf2.py"), "# fixture game").unwrap();
            fs::write(
                install.join("src/server/module_aliases.json"),
                r#"{"aliases":{"teamfortress2":"tf2"},"namespace_defaults":{}}"#,
            )
            .unwrap();
            fs::write(
                install.join("alphagsm.conf"),
                format!("[runtime]\nbackend={backend}\n"),
            )
            .unwrap();
            script(&install.join("bin/alphagsm"), "exit 0");
            script(&install.join(".venv/bin/python"), "exit 0");
            fixture.context.env_system_config =
                Some(install.join("alphagsm.conf").to_string_lossy().into_owned());
            fixture
        }

        fn inspect(&self, module: Option<&str>) -> LocalSetupReport {
            inspect_with_target(&self.context, module, "linux", "x86_64").unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn script(path: &Path, body: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fn check(report: &LocalSetupReport, id: SetupCheckId) -> &SetupCheck {
        report
            .checks
            .iter()
            .find(|item| item.id == id)
            .expect("required setup check")
    }

    #[test]
    fn setup_checks_fresh_system_offers_runtime_preparation_without_creating_folders() {
        let fixture = Fixture::fresh();
        let report = fixture.inspect(Some("tf2"));
        assert_eq!(
            check(&report, SetupCheckId::Runtime).state,
            SetupCheckState::NeedsInstall
        );
        assert_eq!(
            check(&report, SetupCheckId::Runtime).action,
            Some(SetupCheckAction::PrepareRuntime)
        );
        assert!(!desktop_install_root(&fixture.context).exists());
        assert!(!fixture.context.home_dir.join(".alphagsm").exists());
    }

    #[test]
    fn setup_checks_working_install_and_unique_alias_are_ready() {
        let fixture = Fixture::installed("process");
        let report = fixture.inspect(Some("teamfortress2"));
        assert_eq!(report.module_id.as_deref(), Some("tf2"));
        assert_eq!(
            report.checks.iter().map(|item| item.id).collect::<Vec<_>>(),
            vec![
                SetupCheckId::Host,
                SetupCheckId::Runtime,
                SetupCheckId::Backend,
                SetupCheckId::Storage,
                SetupCheckId::Catalog,
                SetupCheckId::Game
            ]
        );
        assert!(
            report
                .checks
                .iter()
                .all(|item| item.state == SetupCheckState::Ready),
            "{report:?}"
        );
        assert!(check(&report, SetupCheckId::Game)
            .message
            .contains("unknown"));
    }

    #[test]
    fn setup_checks_half_installed_managed_runtime_is_not_ready() {
        let fixture = Fixture::fresh();
        let install = desktop_install_root(&fixture.context);
        script(&install.join("bin/alphagsm"), "exit 0");
        fs::write(install.join(SETUP_MARKER), "incomplete").unwrap();
        assert_eq!(
            check(&fixture.inspect(None), SetupCheckId::Runtime).state,
            SetupCheckState::NeedsInstall
        );
    }

    #[test]
    fn setup_checks_unsupported_target_does_not_offer_installation() {
        let fixture = Fixture::fresh();
        let report =
            inspect_with_target(&fixture.context, Some("tf2"), "linux", "riscv64").unwrap();
        assert_eq!(
            check(&report, SetupCheckId::Host).state,
            SetupCheckState::Unavailable
        );
        assert!(report
            .checks
            .iter()
            .all(|item| item.action != Some(SetupCheckAction::PrepareRuntime)));
    }

    #[test]
    fn setup_checks_docker_on_path_does_not_imply_engine_is_ready() {
        let fixture = Fixture::installed("docker");
        script(&fixture.root.join("bin/docker"), "exit 1");
        let report = fixture.inspect(Some("tf2"));
        assert_eq!(
            check(&report, SetupCheckId::Backend).state,
            SetupCheckState::NeedsUser
        );
        assert_eq!(
            check(&report, SetupCheckId::Backend).action,
            Some(SetupCheckAction::StartBackend)
        );
    }

    #[test]
    fn setup_checks_configured_docker_engine_is_probed() {
        let fixture = Fixture::installed("docker");
        script(
            &fixture.root.join("bin/docker"),
            "[ \"$1\" = info ] && exit 0\nexit 1",
        );
        assert_eq!(
            check(&fixture.inspect(Some("tf2")), SetupCheckId::Backend).state,
            SetupCheckState::Ready
        );
    }

    #[test]
    fn setup_checks_missing_docker_offers_installer_only_for_docker_backend() {
        let fixture = Fixture::installed("docker");
        assert_eq!(
            check(&fixture.inspect(None), SetupCheckId::Backend).action,
            Some(SetupCheckAction::OpenBackendInstaller)
        );
        let process = Fixture::installed("process");
        assert_eq!(
            check(&process.inspect(None), SetupCheckId::Backend).state,
            SetupCheckState::Ready
        );
    }

    #[test]
    fn setup_checks_reject_broken_runtime_and_removed_or_disabled_game() {
        let fixture = Fixture::installed("process");
        script(&fixture.root.join("AlphaGSM/bin/alphagsm"), "exit 1");
        assert_ne!(
            check(&fixture.inspect(None), SetupCheckId::Runtime).state,
            SetupCheckState::Ready
        );
        assert_eq!(
            check(&fixture.inspect(Some("missing")), SetupCheckId::Game).state,
            SetupCheckState::Unavailable
        );
        fs::write(
            fixture.root.join("AlphaGSM/disabled_servers.conf"),
            "tf2\tPublisher download unavailable\n",
        )
        .unwrap();
        assert_eq!(
            check(&fixture.inspect(Some("tf2")), SetupCheckId::Game).state,
            SetupCheckState::Unavailable
        );
    }

    #[test]
    fn setup_checks_file_in_storage_path_blocks_download() {
        let fixture = Fixture::installed("process");
        fs::write(
            fixture.context.home_dir.join(".alphagsm"),
            "not a directory",
        )
        .unwrap();
        assert_eq!(
            check(&fixture.inspect(Some("tf2")), SetupCheckId::Storage).action,
            Some(SetupCheckAction::ChooseLocation)
        );
    }

    #[test]
    fn setup_checks_docker_probe_has_a_bounded_timeout() {
        let fixture = Fixture::installed("docker");
        script(&fixture.root.join("bin/docker"), "exec /bin/sleep 30");
        let start = Instant::now();
        let report = fixture.inspect(None);
        assert_eq!(
            check(&report, SetupCheckId::Backend).state,
            SetupCheckState::NeedsUser
        );
        assert!(start.elapsed() < Duration::from_secs(6));
    }

    #[test]
    fn setup_checks_register_only_does_not_require_docker_but_download_does() {
        let fixture = Fixture::installed("docker");
        assert!(assert_local_setup_ready(&fixture.context, "tf2", false).is_ok());
        assert!(assert_local_setup_ready(&fixture.context, "tf2", true).is_err());
    }

    #[test]
    fn setup_checks_create_rejects_unsafe_and_existing_instance_ids() {
        let fixture = Fixture::installed("process");
        for id in [
            "",
            "../other",
            "some/other",
            "*",
            "with space",
            "--help",
            "123",
            "start",
            "setup",
        ] {
            assert!(
                validate_local_create_target(&fixture.context, id, "tf2", false).is_err(),
                "{id}"
            );
        }
        assert!(
            validate_local_create_target(&fixture.context, "friday-night", "tf2", false).is_ok()
        );
        let data = fixture.context.home_dir.join(".alphagsm/conf");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("friday-night.json"), "{}").unwrap();
        assert!(
            validate_local_create_target(&fixture.context, "friday-night", "tf2", false)
                .unwrap_err()
                .contains("already")
        );
    }

    #[test]
    fn setup_checks_create_rechecks_catalog_after_inspection() {
        let fixture = Fixture::installed("process");
        assert!(assert_local_setup_ready(&fixture.context, "tf2", true).is_ok());
        fs::remove_file(fixture.root.join("AlphaGSM/src/gamemodules/tf2.py")).unwrap();
        assert!(validate_local_create_target(&fixture.context, "new-game", "tf2", true).is_err());
    }

    #[test]
    fn setup_checks_managed_runtime_probes_use_stable_configuration() {
        let mut fixture = Fixture::installed("process");
        let install = fixture.root.join("AlphaGSM");
        fs::write(install.join(".desktop-runtime.json"), "{}").unwrap();
        fixture.context.env_system_config = None;
        script(
            &install.join(".venv/bin/python"),
            &format!(
                "[ \"$ALPHAGSM_CONFIG_LOCATION\" = \"{}\" ]",
                install.join("alphagsm.conf").display()
            ),
        );
        assert_eq!(
            check(&fixture.inspect(None), SetupCheckId::Runtime).state,
            SetupCheckState::Ready
        );
    }

    #[test]
    fn setup_checks_read_only_download_database_is_not_ready() {
        let fixture = Fixture::installed("process");
        let database = fixture
            .context
            .home_dir
            .join(".alphagsm/downloads/downloads.txt");
        fs::create_dir_all(database.parent().unwrap()).unwrap();
        fs::write(&database, "downloads").unwrap();
        fs::set_permissions(&database, fs::Permissions::from_mode(0o444)).unwrap();
        assert_eq!(
            check(&fixture.inspect(None), SetupCheckId::Storage).state,
            SetupCheckState::NeedsUser
        );
    }

    #[test]
    fn setup_checks_inspect_the_downloaders_actual_system_target() {
        let mut fixture = Fixture::installed("process");
        let blocked = fixture.root.join("blocked");
        fs::write(&blocked, "file").unwrap();
        fs::write(
            fixture.root.join("AlphaGSM/alphagsm.conf"),
            format!(
                "[runtime]\nbackend=process\n[downloader]\ntarget_path={}\n",
                blocked.display()
            ),
        )
        .unwrap();
        let user_config = fixture.root.join("user.conf");
        fs::write(
            &user_config,
            format!(
                "[downloader]\ntarget_path={}\n",
                fixture.context.home_dir.display()
            ),
        )
        .unwrap();
        fixture.context.env_user_config = Some(user_config.to_string_lossy().into_owned());
        assert_eq!(
            check(&fixture.inspect(None), SetupCheckId::Storage).state,
            SetupCheckState::NeedsUser
        );
    }

    #[test]
    fn setup_checks_shared_downloader_storage_permissions_are_unknown() {
        let fixture = Fixture::installed("process");
        fs::write(
            fixture.root.join("AlphaGSM/alphagsm.conf"),
            "[runtime]\nbackend=process\n[downloader]\nuser=shared-games\n",
        )
        .unwrap();
        assert_eq!(
            check(&fixture.inspect(None), SetupCheckId::Storage).state,
            SetupCheckState::NeedsUser
        );
        assert!(check(&fixture.inspect(None), SetupCheckId::Storage)
            .message
            .contains("shared"));
    }

    fn linux_steamcmd_game(fixture: &Fixture) {
        let source = fixture.root.join("AlphaGSM/src");
        fs::remove_file(source.join("gamemodules/tf2.py")).unwrap();
        fs::create_dir_all(source.join("gamemodules/tf2")).unwrap();
        fs::create_dir_all(source.join("utils")).unwrap();
        fs::write(
            source.join("gamemodules/tf2/__init__.py"),
            "from .main import *\n",
        )
        .unwrap();
        fs::write(
            source.join("gamemodules/tf2/main.py"),
            "from utils import steamcmd\n",
        )
        .unwrap();
        fs::write(
            source.join("utils/steamcmd.py"),
            r#"def install_steamcmd():
    if PLATFORM != "linux":
        raise RuntimeError("Linux is required")
"#,
        )
        .unwrap();
    }

    #[test]
    fn setup_checks_linux_steamcmd_installer_blocks_windows_and_macos_even_with_docker() {
        for backend in ["process", "docker"] {
            let fixture = Fixture::installed(backend);
            linux_steamcmd_game(&fixture);
            script(&fixture.root.join("bin/docker"), "exit 0");
            for os in ["windows", "macos"] {
                let report =
                    inspect_with_target(&fixture.context, Some("tf2"), os, "x86_64").unwrap();
                assert_eq!(
                    check(&report, SetupCheckId::Game).state,
                    SetupCheckState::Unavailable,
                    "{os}, {backend}"
                );
                assert!(check(&report, SetupCheckId::Game).message.contains("Linux"));
            }
        }
    }

    #[test]
    fn setup_checks_linux_steamcmd_game_remains_available_on_linux() {
        let fixture = Fixture::installed("process");
        linux_steamcmd_game(&fixture);
        assert_eq!(
            check(&fixture.inspect(Some("tf2")), SetupCheckId::Game).state,
            SetupCheckState::Ready
        );
    }

    #[test]
    fn setup_checks_undeclared_non_steamcmd_game_remains_explicitly_unknown() {
        let fixture = Fixture::installed("process");
        fs::write(
            fixture.root.join("AlphaGSM/src/gamemodules/tf2.py"),
            "get_runtime_requirements = make_runtime_requirements_builder(family='java')\n",
        )
        .unwrap();
        for os in ["windows", "macos", "linux"] {
            let report = inspect_with_target(&fixture.context, Some("tf2"), os, "x86_64").unwrap();
            assert_eq!(
                check(&report, SetupCheckId::Game).state,
                SetupCheckState::Ready
            );
            assert!(check(&report, SetupCheckId::Game)
                .message
                .contains("unknown"));
        }
    }
}
