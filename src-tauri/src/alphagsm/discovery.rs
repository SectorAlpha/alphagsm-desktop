use super::config::{
    expand_home_path, inspect_config_file, parse_ini, unresolved_config_file, ConfigScope,
    LocalConfigFile, SettingsMap,
};
use super::health;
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

/// The environment as the user sees it: discovery plus checks that start programs.
/// Probe results are cached unless `refresh`; internal inventory lookups use plain discovery.
pub fn report_local_environment(refresh: bool) -> io::Result<LocalEnvironmentDiscovery> {
    let context = DiscoveryContext::from_system()?;
    report_local_environment_with_context(&context, &health::PROBES, refresh)
}

pub(crate) fn report_local_environment_with_context(
    context: &DiscoveryContext,
    probes: &health::ProbeCache,
    refresh: bool,
) -> io::Result<LocalEnvironmentDiscovery> {
    let mut environment = discover_local_environment_with_context(context)?;
    let mut issues = probes.issues(context, &environment.runtime_backend, refresh);
    issues.append(&mut environment.issues);
    environment.issues = issues;
    Ok(environment)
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
    let (servers, index_error) = match index_servers(&server_data_path) {
        Ok(servers) => (servers, None),
        Err(error) => (Vec::new(), Some(error)),
    };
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
    let executable = super::console::resolve_alphagsm_executable(context);
    let alphagsm_installed = executable.is_some();
    // No installation folder was resolved and the command isn't the managed one.
    let path_only = executable
        .filter(|path| resolved_paths.alphagsm_root.is_none() && !path.starts_with(&managed_root));
    let config_accessible =
        is_config_accessible(&system_config) || is_config_accessible(&user_config);

    let mut issues = Vec::new();
    if !alphagsm_installed {
        issues.push(
            "AlphaGSM installation could not be discovered from the local environment.".to_string(),
        );
    }
    if let Some(path) = path_only {
        issues.push(format!(
            "AlphaGSM was found only on PATH ({}), so the app can't locate its installation folder. Setup, game downloads and server settings may not work. Open Computer setup to install a copy the app manages.",
            display_path(&path)
        ));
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

    if let Some(error) = index_error {
        issues.push(format!(
            "Server definitions can't be read in {}: {error}. Check the folder and its permissions, then refresh discovery.",
            display_path(&server_data_path)
        ));
    }
    let unreadable = servers
        .iter()
        .filter(|server| server.corrupt)
        .map(|server| server.id.as_str())
        .collect::<Vec<_>>();
    if !unreadable.is_empty() {
        issues.push(format!(
            "Some server definitions can't be read: {}",
            unreadable.join(", ")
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

    /// An installation in `root/AlphaGSM`, with fake programs written as shell scripts.
    #[cfg(unix)]
    struct Installation {
        root: PathBuf,
        context: DiscoveryContext,
        /// Its own cache, so other tests can't invalidate it.
        probes: super::health::ProbeCache,
    }

    #[cfg(unix)]
    impl Installation {
        fn new(label: &str) -> Self {
            let root = unique_temp_dir(label);
            fs::create_dir_all(root.join("bin")).unwrap();
            fs::create_dir_all(root.join("home/.alphagsm/conf")).unwrap();
            let context = DiscoveryContext {
                current_dir: root.clone(),
                executable_dir: root.join("tauri-bin"),
                home_dir: root.join("home"),
                local_app_data: None,
                env_system_config: None,
                env_user_config: None,
                path_env: Some(root.join("bin").display().to_string()),
            };
            Self { root, context, probes: Default::default() }
        }

        fn script(&self, relative: &str, body: &str) {
            use std::os::unix::fs::PermissionsExt;
            let path = self.root.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        }

        fn alphagsm(&self, body: &str, config: &str) {
            self.script("AlphaGSM/alphagsm", body);
            fs::write(self.root.join("AlphaGSM/alphagsm.conf-template"), "").unwrap();
            fs::write(self.root.join("AlphaGSM/alphagsm.conf"), config).unwrap();
        }

        fn issues(&self) -> Vec<String> {
            self.report(false)
        }

        fn report(&self, refresh: bool) -> Vec<String> {
            super::report_local_environment_with_context(&self.context, &self.probes, refresh)
                .expect("discovery should succeed")
                .issues
        }
    }

    #[cfg(unix)]
    impl Drop for Installation {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[cfg(unix)]
    fn starting<'a>(issues: &'a [String], prefix: &str) -> Vec<&'a String> {
        issues.iter().filter(|issue| issue.starts_with(prefix)).collect()
    }

    #[cfg(unix)]
    const CANT_RUN: &str = "AlphaGSM was found but can't run: ";
    #[cfg(unix)]
    const NO_DOCKER: &str = "Docker runtime is configured but Docker isn't available: ";
    #[cfg(unix)]
    const DOCKER_BACKEND: &str = "[runtime]\nbackend = docker\n";

    #[test]
    #[cfg(unix)]
    fn a_working_install_reports_no_problem_and_is_probed_once() {
        let install = Installation::new("healthy");
        let calls = install.root.join("calls");
        install.alphagsm(&format!("echo \"$@\" >> '{}'", calls.display()), "");

        let issues = install.issues();

        assert!(starting(&issues, CANT_RUN).is_empty(), "{issues:?}");
        assert!(starting(&issues, NO_DOCKER).is_empty(), "{issues:?}");
        assert!(starting(&issues, "AlphaGSM was found only on PATH").is_empty(), "{issues:?}");
        assert_eq!(fs::read_to_string(calls).unwrap(), "--version\n");
    }

    #[test]
    #[cfg(unix)]
    fn probe_results_are_reused_until_refreshed_or_invalidated() {
        let install = Installation::new("probe-cache");
        let calls = install.root.join("calls");
        install.alphagsm(&format!("echo run >> '{}'; exit 1", calls.display()), "");
        let count = || fs::read_to_string(&calls).unwrap().lines().count();

        let first = install.issues();
        assert_eq!(install.issues(), first);
        assert_eq!(starting(&first, CANT_RUN).len(), 1, "{first:?}");
        assert_eq!(count(), 1);

        install.report(true);
        assert_eq!(count(), 2);

        install.probes.invalidate();
        install.issues();
        assert_eq!(count(), 3);
    }

    #[test]
    #[cfg(unix)]
    fn concurrent_discoveries_share_one_probe() {
        let install = Installation::new("probe-shared");
        let calls = install.root.join("calls");
        install.alphagsm(&format!("echo run >> '{}'; /bin/sleep 1", calls.display()), "");

        std::thread::scope(|scope| {
            for _ in 0..3 {
                scope.spawn(|| install.issues());
            }
        });

        assert_eq!(fs::read_to_string(calls).unwrap(), "run\n");
    }

    #[test]
    #[cfg(unix)]
    fn inventory_lookups_never_start_the_command_line() {
        let install = Installation::new("no-probe");
        let calls = install.root.join("calls");
        install.alphagsm(&format!("echo \"$@\" >> '{}'", calls.display()), "");

        discover_local_environment_with_context(&install.context).unwrap();

        assert!(!calls.exists());
    }

    #[test]
    #[cfg(unix)]
    fn an_install_that_fails_its_version_check_says_why() {
        let install = Installation::new("broken-cli");
        install.alphagsm("echo \"ModuleNotFoundError: No module named 'core'\" >&2; exit 1", "");

        let issues = install.issues();

        assert_eq!(
            starting(&issues, CANT_RUN),
            vec!["AlphaGSM was found but can't run: ModuleNotFoundError: No module named 'core'. Repair or reinstall AlphaGSM, then refresh discovery."]
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_hung_version_check_is_stopped_with_its_children() {
        let install = Installation::new("hung-cli");
        let pid_file = install.root.join("pid");
        install.alphagsm(
            &format!("/bin/sleep 30 & echo $! > '{}'; wait", pid_file.display()),
            "",
        );
        let start = std::time::Instant::now();

        let issue = super::health::cli_issue(&install.context, std::time::Duration::from_secs(1))
            .expect("a hung CLI is a problem");

        assert_eq!(
            issue,
            "AlphaGSM was found but can't run: it didn't respond within 1 seconds. Refresh discovery to try again."
        );
        assert!(start.elapsed() < std::time::Duration::from_secs(5));
        let pid: libc::pid_t = fs::read_to_string(pid_file).unwrap().trim().parse().unwrap();
        // The killed helper is reaped by init shortly after.
        let gone = (0..100).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(20));
            // SAFETY: signal 0 only tests whether the process exists.
            unsafe { libc::kill(pid, 0) != 0 }
        });
        assert!(gone, "the version check left a process running");
    }

    #[test]
    #[cfg(unix)]
    fn docker_backend_without_docker_is_reported() {
        let install = Installation::new("no-docker");
        install.alphagsm("exit 0", DOCKER_BACKEND);

        let issues = install.issues();

        assert_eq!(
            starting(&issues, NO_DOCKER),
            vec!["Docker runtime is configured but Docker isn't available: Docker was not found. Install Docker, then refresh discovery."]
        );
    }

    #[test]
    #[cfg(unix)]
    fn docker_backend_with_a_stopped_daemon_is_reported() {
        let install = Installation::new("daemon-down");
        install.alphagsm("exit 0", DOCKER_BACKEND);
        install.script("bin/docker", "echo 'Cannot connect to the Docker daemon.' >&2; exit 1");

        let issues = install.issues();

        assert_eq!(
            starting(&issues, NO_DOCKER),
            vec!["Docker runtime is configured but Docker isn't available: the Docker engine is not responding (Cannot connect to the Docker daemon). Start Docker or check your access to it, then refresh discovery."]
        );
    }

    #[test]
    #[cfg(unix)]
    fn docker_is_only_required_by_the_docker_backend() {
        let running = Installation::new("daemon-up");
        running.alphagsm("exit 0", DOCKER_BACKEND);
        running.script("bin/docker", "echo linux");
        assert!(starting(&running.issues(), NO_DOCKER).is_empty());

        let process = Installation::new("process-backend");
        process.alphagsm("exit 0", "");
        assert!(starting(&process.issues(), NO_DOCKER).is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn a_command_found_only_on_path_is_reported() {
        let install = Installation::new("path-only");
        install.script("bin/alphagsm", "exit 0");

        let issues = install.issues();

        assert_eq!(starting(&issues, "AlphaGSM was found only on PATH (").len(), 1, "{issues:?}");
        assert!(starting(&issues, CANT_RUN).is_empty(), "{issues:?}");
    }

    #[test]
    #[cfg(unix)]
    fn unreadable_definitions_are_named_beside_the_healthy_servers() {
        let install = Installation::new("corrupt-definitions");
        install.alphagsm("exit 0", "");
        let data = install.root.join("home/.alphagsm/conf");
        fs::write(data.join("healthy.json"), r#"{"module":"tf2"}"#).unwrap();
        fs::write(data.join("alpha.json"), "{broken").unwrap();
        fs::write(data.join("beta.json"), "").unwrap();

        let environment = discover_local_environment_with_context(&install.context).unwrap();

        assert_eq!(environment.servers.len(), 3);
        assert!(environment.issues.contains(&"Some server definitions can't be read: alpha, beta".to_string()));
    }

    #[test]
    #[cfg(unix)]
    fn an_unlistable_server_folder_is_an_issue_instead_of_a_failed_discovery() {
        let install = Installation::new("unlistable");
        install.alphagsm("exit 0", "");
        let data = install.root.join("home/.alphagsm/conf");
        fs::remove_dir(&data).unwrap();
        fs::write(&data, "not a folder").unwrap();

        let environment = discover_local_environment_with_context(&install.context)
            .expect("discovery should still succeed");

        assert!(environment.servers.is_empty());
        assert!(environment.issues.iter().any(|issue| issue.starts_with("Server definitions can't be read in ")));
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
