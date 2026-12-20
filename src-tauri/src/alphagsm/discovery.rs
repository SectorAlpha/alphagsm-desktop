use super::config::{
    expand_home_path, inspect_config_file, parse_ini, unresolved_config_file, ConfigScope,
    LocalConfigFile, SettingsMap,
};
use super::server_index::{index_servers, IndexedServer};
use serde::Serialize;
use std::env;
use std::io;
use std::path::{Path, PathBuf};

pub(crate) const SETUP_MARKER: &str = ".alphagsm-desktop-setup-incomplete";

#[derive(Debug, Clone)]
pub struct DiscoveryContext {
    pub current_dir: PathBuf,
    pub executable_dir: PathBuf,
    pub home_dir: PathBuf,
    /// LOCALAPPDATA on Windows; XDG_DATA_HOME on Linux. Relative XDG paths
    /// are ignored when resolving the managed runtime location.
    pub local_app_data: Option<PathBuf>,
    pub env_system_config: Option<String>,
    pub env_user_config: Option<String>,
    pub path_env: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalEnvironmentDiscovery {
    pub supported: bool,
    pub alphagsm_installed: bool,
    pub config_accessible: bool,
    pub docker_available: bool,
    pub runtime_backend: String,
    pub issues: Vec<String>,
    pub alphagsm_root: Option<String>,
    pub system_config: LocalConfigFile,
    pub user_config: LocalConfigFile,
    pub server_data_path: String,
    pub servers: Vec<IndexedServer>,
}

#[derive(Debug, Clone)]
struct ResolvedSystemConfig {
    alphagsm_root: Option<PathBuf>,
    system_config_path: Option<PathBuf>,
}

impl DiscoveryContext {
    pub fn from_system() -> io::Result<Self> {
        let current_dir = env::current_dir()?;
        let executable_dir = env::current_exe()?
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| current_dir.clone());
        let home_dir = resolve_home_dir()?;

        Ok(Self {
            current_dir,
            executable_dir,
            home_dir,
            local_app_data: env::var_os(if cfg!(target_os = "linux") { "XDG_DATA_HOME" } else { "LOCALAPPDATA" }).map(PathBuf::from),
            env_system_config: read_trimmed_env("ALPHAGSM_CONFIG_LOCATION"),
            env_user_config: read_trimmed_env("ALPHAGSM_USERCONFIG_LOCATION"),
            path_env: env::var("PATH").ok(),
        })
    }
}

pub fn discover_local_environment() -> io::Result<LocalEnvironmentDiscovery> {
    let context = DiscoveryContext::from_system()?;
    discover_local_environment_with_context(&context)
}

pub fn discover_local_environment_with_context(
    context: &DiscoveryContext,
) -> io::Result<LocalEnvironmentDiscovery> {
    let resolved_paths = resolve_config_paths(context);
    let system_config = resolved_paths
        .system_config_path
        .as_ref()
        .map(|path| inspect_config_file(path, ConfigScope::System))
        .unwrap_or_else(|| {
            unresolved_config_file(
                ConfigScope::System,
                "System AlphaGSM config location could not be resolved automatically.",
            )
        });
    let system_settings = parse_ini(&system_config.contents);

    let user_config = inspect_config_file(&resolved_paths.user_config_path, ConfigScope::User);
    let merged_settings = system_settings.merged(&parse_ini(&user_config.contents));

    let alphagsm_path = merged_settings
        .get("core", "alphagsm_path")
        .map(|value| expand_home_path(value, &context.home_dir))
        .unwrap_or_else(|| context.home_dir.join(".alphagsm"));
    let server_data_path = merged_settings
        .get("server", "datapath")
        .map(|value| expand_home_path(value, &context.home_dir))
        .unwrap_or_else(|| alphagsm_path.join("conf"));
    let runtime_backend = normalize_runtime_backend(merged_settings.get("runtime", "backend"));
    let servers = index_servers(&server_data_path)?;
    let docker_available = super::windows_docker::resolve_docker_cli(context).is_some();
    let managed_root = desktop_install_root(context);
    let managed_binary_install = !managed_root.join(SETUP_MARKER).is_file() && managed_root
        .join("bin")
        .join(if cfg!(windows) {
            "alphagsm.exe"
        } else {
            "alphagsm"
        })
        .is_file();
    let alphagsm_installed = super::console::resolve_alphagsm_executable(context).is_some();
    let config_accessible =
        is_config_accessible(&system_config) || is_config_accessible(&user_config);

    let mut issues = Vec::new();
    if !alphagsm_installed {
        issues.push(
            "AlphaGSM installation could not be discovered from the local environment.".to_string(),
        );
    }
    if !system_config.exists && !user_config.exists {
        issues.push(
            "No AlphaGSM config file was found at the resolved system or user defaults."
                .to_string(),
        );
    }
    if let Some(error) = &system_config.read_error {
        issues.push(format!("System config probe failed: {error}"));
    }
    if let Some(error) = &user_config.read_error {
        issues.push(format!("User config probe failed: {error}"));
    }
    if !server_data_path.is_dir() {
        issues.push(format!(
            "Server datastore directory not found at {}.",
            display_path(&server_data_path)
        ));
    }

    Ok(LocalEnvironmentDiscovery {
        supported: true,
        alphagsm_installed,
        config_accessible,
        docker_available,
        runtime_backend,
        issues,
        alphagsm_root: resolved_paths
            .alphagsm_root
            .as_ref()
            .map(|path| display_path(path))
            .or_else(|| {
                if managed_binary_install {
                    Some(display_path(&desktop_install_root(context)))
                } else {
                    None
                }
            }),
        system_config,
        user_config,
        server_data_path: display_path(&server_data_path),
        servers,
    })
}

pub fn resolve_config_paths(context: &DiscoveryContext) -> ResolvedConfigPaths {
    let resolved_system = resolve_system_config(context);
    let system_settings = resolved_system
        .system_config_path
        .as_ref()
        .map(|path| inspect_config_file(path, ConfigScope::System))
        .map(|config| parse_ini(&config.contents))
        .unwrap_or_default();
    let user_config_path = resolve_user_config_path(context, &system_settings);

    ResolvedConfigPaths {
        alphagsm_root: resolved_system.alphagsm_root,
        system_config_path: resolved_system.system_config_path,
        user_config_path,
    }
}

#[derive(Debug, Clone)]
pub struct ResolvedConfigPaths {
    pub alphagsm_root: Option<PathBuf>,
    pub system_config_path: Option<PathBuf>,
    pub user_config_path: PathBuf,
}

pub(crate) fn desktop_install_root(context: &DiscoveryContext) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        return context
            .local_app_data
            .clone()
            .unwrap_or_else(|| context.home_dir.clone())
            .join("AlphaGSMDesktop")
            .join("AlphaGSM");
    }

    #[cfg(target_os = "macos")]
    {
        return context
            .home_dir
            .join("Library")
            .join("Application Support")
            .join("AlphaGSMDesktop")
            .join("AlphaGSM");
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        context.local_app_data.as_ref().filter(|path| path.is_absolute()).cloned()
            .unwrap_or_else(|| context.home_dir.join(".local").join("share"))
            .join("alphagsm-desktop")
            .join("AlphaGSM")
    }
}

fn resolve_system_config(context: &DiscoveryContext) -> ResolvedSystemConfig {
    if let Some(path) = context.env_system_config.as_ref() {
        let system_config_path = expand_home_path(path, &context.home_dir);
        let alphagsm_root = system_config_path
            .parent()
            .filter(|path| looks_like_alphagsm_root(path) || native_cli(&path.join(super::console::cli_name())))
            .map(Path::to_path_buf)
            .or_else(|| discover_nearby_alphagsm_root(context));

        return ResolvedSystemConfig {
            alphagsm_root,
            system_config_path: Some(system_config_path),
        };
    }

    let alphagsm_root = discover_nearby_alphagsm_root(context);
    let base = desktop_install_root(context);
    let system_config_path = alphagsm_root.as_ref().map(|path| {
        if path.starts_with(base.join("runtimes")) {
            base.join("alphagsm.conf")
        } else if super::desktop_cli::uses_binary_api(path) && path.join("bin").join(super::console::cli_name()).is_file() {
            // An unpacked standalone release reads config alongside its executable.
            path.join("bin/alphagsm.conf")
        } else {
            path.join("alphagsm.conf")
        }
    });

    ResolvedSystemConfig {
        alphagsm_root,
        system_config_path,
    }
}

fn discover_nearby_alphagsm_root(context: &DiscoveryContext) -> Option<PathBuf> {
    let base = desktop_install_root(context);
    if let Some(active) = super::runtime_paths::active_runtime_root(&base) {
        if looks_like_alphagsm_root(&active) { return Some(active); }
    }
    let candidates = [
        base.clone(),
        context.current_dir.join("AlphaGSM"),
        context.executable_dir.join("AlphaGSM"),
        context.current_dir.clone(),
        context.executable_dir.clone(),
    ];

    candidates
        .into_iter()
        .find(|candidate| looks_like_alphagsm_root(candidate))
        .or_else(|| {
            // Frozen standalone releases use a config alongside the executable.
            // Existing source launch scripts keep their own discovery semantics.
            let executable = super::console::find_command_in_path("alphagsm", context)?;
            if base.join(SETUP_MARKER).is_file() && executable.starts_with(&base) {
                return None;
            }
            executable.parent().filter(|_| native_cli(&executable)).map(Path::to_owned)
        })
}

fn resolve_user_config_path(context: &DiscoveryContext, system_settings: &SettingsMap) -> PathBuf {
    if let Some(path) = context.env_user_config.as_ref() {
        return expand_home_path(path, &context.home_dir);
    }

    let user_root = system_settings
        .get("core", "userconf")
        .map(|value| expand_home_path(value, &context.home_dir))
        .unwrap_or_else(|| default_user_config_dir(context));

    user_root.join("alphagsm.conf")
}

fn default_user_config_dir(context: &DiscoveryContext) -> PathBuf {
    if cfg!(windows) {
        context
            .local_app_data
            .clone()
            .unwrap_or_else(|| context.home_dir.clone())
            .join("alphagsm")
    } else {
        context.home_dir.join(".alphagsm")
    }
}

fn native_cli(file: &Path) -> bool {
    use std::io::Read;
    if !file.is_file() { return false; }
    let mut magic = [0; 4];
    std::fs::File::open(file).and_then(|mut f| f.read_exact(&mut magic)).is_ok()
        && (magic == *b"\x7fELF" || magic.starts_with(b"MZ")
            || matches!(u32::from_be_bytes(magic), 0xfeedfacf | 0xcffaedfe | 0xcafebabe | 0xcafebabf))
}

pub(crate) fn looks_like_alphagsm_root(path: &Path) -> bool {
    !path.join(SETUP_MARKER).is_file()
        && (path.join("src").join("core").join("main.py").is_file()
            || path.join("alphagsm.conf-template").is_file()
            || (path.join("release.json").is_file() && path.join("bin").join(super::console::cli_name()).is_file()))
}

fn normalize_runtime_backend(value: Option<&str>) -> String {
    match value.unwrap_or("process").trim() {
        "process" | "subprocess" => "subprocess".to_string(),
        "docker" => "docker".to_string(),
        _ => "unknown".to_string(),
    }
}

fn is_config_accessible(config: &LocalConfigFile) -> bool {
    config.exists && config.read_error.is_none()
}

#[cfg(test)]
mod tests {
    use super::{
        discover_local_environment_with_context, normalize_runtime_backend, resolve_config_paths,
        DiscoveryContext,
    };
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!("alphagsm-desktop-discovery-{label}-{nanos}"));
        fs::create_dir_all(&path).expect("failed to create temp dir");
        path
    }

    #[test]
    fn maps_process_family_to_app_runtime_backend() {
        assert_eq!(normalize_runtime_backend(Some("process")), "subprocess");
        assert_eq!(normalize_runtime_backend(Some("subprocess")), "subprocess");
    }

    #[test]
    fn preserves_docker_and_unknown_runtime_backends() {
        assert_eq!(normalize_runtime_backend(Some("docker")), "docker");
        assert_eq!(normalize_runtime_backend(Some("screen")), "unknown");
        assert_eq!(normalize_runtime_backend(None), "subprocess");
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn managed_runtime_respects_absolute_xdg_data_home() {
        let root = unique_temp_dir("xdg-data");
        let mut context = DiscoveryContext {
            current_dir: root.clone(), executable_dir: root.clone(),
            home_dir: root.join("home"), local_app_data: Some(root.join("data")),
            env_system_config: None, env_user_config: None, path_env: None,
        };
        assert_eq!(super::desktop_install_root(&context), root.join("data/alphagsm-desktop/AlphaGSM"));
        context.local_app_data = Some(PathBuf::from("relative-data"));
        assert_eq!(super::desktop_install_root(&context), root.join("home/.local/share/alphagsm-desktop/AlphaGSM"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn config_paths_do_not_guess_system_config_beside_app_without_alphagsm_root() {
        let root = unique_temp_dir("unresolved-system");
        let home_dir = root.join("home");
        fs::create_dir_all(home_dir.join(".alphagsm")).expect("failed to create home config dir");

        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.join("tauri-bin"),
            home_dir: home_dir.clone(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: None,
        };

        let resolved = resolve_config_paths(&context);

        assert_eq!(resolved.system_config_path, None);
        assert_eq!(
            resolved.user_config_path,
            home_dir.join(".alphagsm").join("alphagsm.conf")
        );
    }

    #[test]
    fn discovery_marks_missing_or_unreadable_configs_as_inaccessible() {
        let root = unique_temp_dir("inaccessible-configs");
        let home_dir = root.join("home");
        let unreadable_user_config = home_dir.join(".alphagsm").join("alphagsm.conf");
        fs::create_dir_all(&unreadable_user_config).expect("failed to create directory probe");

        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.join("tauri-bin"),
            home_dir,
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: None,
        };

        let environment =
            discover_local_environment_with_context(&context).expect("discovery should succeed");

        assert!(!environment.config_accessible);
        assert!(environment.system_config.read_error.is_some());
        assert!(environment.user_config.read_error.is_some());
    }
}

fn read_trimmed_env(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn resolve_home_dir() -> io::Result<PathBuf> {
    if let Some(home) = env::var_os("HOME").filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(home));
    }

    if let Some(home) = env::var_os("USERPROFILE").filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(home));
    }

    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "Unable to resolve the current user's home directory.",
    ))
}

fn display_path(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}
