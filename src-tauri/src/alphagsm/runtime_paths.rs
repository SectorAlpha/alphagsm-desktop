use super::console::find_command_in_path;
use super::discovery::{desktop_install_root, resolve_config_paths, DiscoveryContext};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

static APP_RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Capture Tauri's platform-specific resource location once at app startup.
/// This also covers installed Linux packages and AppImages, where resources
/// live separately from the executable and the configured AlphaGSM checkout.
pub(crate) fn set_app_resource_dir(path: PathBuf) {
    APP_RESOURCE_DIR.get_or_init(|| path);
}

pub(crate) fn resolve_system_python(context: &DiscoveryContext) -> Option<PathBuf> {
    find_command_in_path("python3", context).or_else(|| find_command_in_path("python", context))
}

pub(crate) fn resolve_venv_python(
    context: &DiscoveryContext,
    alphagsm_root: &Path,
) -> Option<PathBuf> {
    let venv_root = alphagsm_root.join(".venv");
    private_python_candidates(alphagsm_root)
        .into_iter()
        .chain(venv_python_candidates(&venv_root))
        .find(|candidate| candidate.is_file())
        .or_else(|| {
            if alphagsm_root.join(".desktop-runtime.json").is_file() {
                None
            } else {
                resolve_system_python(context)
            }
        })
}

pub(crate) fn resolve_support_script(
    context: &DiscoveryContext,
    script_name: &str,
) -> Option<PathBuf> {
    resolve_support_script_from(context, script_name, APP_RESOURCE_DIR.get().map(PathBuf::as_path))
}

fn resolve_support_script_from(
    context: &DiscoveryContext,
    script_name: &str,
    app_resources: Option<&Path>,
) -> Option<PathBuf> {
    support_script_candidates(context, script_name, app_resources)
        .into_iter()
        .find(|candidate| candidate.is_file())
}

fn venv_python_candidates(venv_root: &Path) -> Vec<PathBuf> {
    let mut candidates = Vec::new();

    #[cfg(target_os = "windows")]
    {
        candidates.push(venv_root.join("Scripts").join("python.exe"));
        candidates.push(venv_root.join("Scripts").join("python"));
    }

    candidates.push(venv_root.join("bin").join("python"));
    candidates.push(venv_root.join("bin").join("python3"));
    candidates
}

fn support_script_candidates(context: &DiscoveryContext, script_name: &str, app_resources: Option<&Path>) -> Vec<PathBuf> {
    let mut candidates = active_runtime_root(&desktop_install_root(context))
        .map(|root| vec![root.join("scripts").join(script_name)])
        .unwrap_or_default();
    candidates.extend(vec![
        context
            .current_dir
            .join("src-tauri")
            .join("scripts")
            .join(script_name),
        context
            .executable_dir
            .join("src-tauri")
            .join("scripts")
            .join(script_name),
    ]);

    for resource_root in resource_root_candidates(context, app_resources) {
        candidates.push(resource_root.join("scripts").join(script_name));
        candidates.push(
            resource_root
                .join("src-tauri")
                .join("scripts")
                .join(script_name),
        );
    }

    candidates
}

fn resource_root_candidates(context: &DiscoveryContext, app_resources: Option<&Path>) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(resources) = app_resources {
        // List-style Tauri resources preserve the configured "resources/"
        // prefix; map-style bundles may put helpers directly under the root.
        candidates.push(resources.join("resources"));
        candidates.push(resources.to_path_buf());
    }
    candidates.extend([
        context.current_dir.join("src-tauri").join("resources"),
        context.executable_dir.join("resources"),
    ]);

    if let Some(parent) = context.executable_dir.parent() {
        candidates.push(parent.join("Resources"));
    }

    candidates
}

/// Immutable, verified managed runtimes are activated through one small file.
/// Reject traversal even if a stale or manually edited pointer is encountered.
pub(crate) fn active_runtime_root(base: &Path) -> Option<PathBuf> {
    let version = fs::read_to_string(base.join(".runtime-current")).ok()?;
    let version = version.trim();
    if version.is_empty()
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
    {
        return None;
    }
    let root = base.join("runtimes").join(version);
    root.join(".desktop-runtime.json").is_file().then_some(root)
}

fn private_python_candidates(root: &Path) -> Vec<PathBuf> {
    if cfg!(windows) {
        vec![root.join("python/python.exe")]
    } else {
        vec![
            root.join("python/bin/python3"),
            root.join("python/bin/python"),
        ]
    }
}

pub(crate) fn runtime_pack_directories(
    context: &DiscoveryContext,
    resources: Option<&Path>,
) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(resources) = resources {
        roots.push(resources.join("resources/runtime-packs"));
        roots.push(resources.join("runtime-packs"));
    }
    roots.extend(
        resource_root_candidates(context, APP_RESOURCE_DIR.get().map(PathBuf::as_path))
            .into_iter()
            .map(|root| root.join("runtime-packs")),
    );
    roots
}

pub(crate) fn configure_background_command(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW for captured native helpers.
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// Native release executables cannot infer the desktop's stable (non-versioned)
/// configuration from their own installation directory.
pub(crate) fn configure_local_cli_command(command: &mut Command, context: &DiscoveryContext) {
    let paths = resolve_config_paths(context);
    if let Some(root) = paths.alphagsm_root {
        configure_managed_command(command, context, &root);
    } else {
        configure_background_command(command);
        super::windows_docker::configure_docker_path(command, context);
        configure_python_output(command);
    }
}

/// AlphaGSM's output is read through a pipe while it runs. Without these,
/// older installations hold it in Python's buffer and may not write UTF-8.
fn configure_python_output(command: &mut Command) {
    command
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8");
}

pub(crate) fn configure_managed_command(
    command: &mut Command,
    context: &DiscoveryContext,
    root: &Path,
) {
    configure_background_command(command);
    configure_python_output(command);
    if let Some(path) = &context.path_env {
        command.env("PATH", path);
    }
    super::windows_docker::configure_docker_path(command, context);
    if root.join(".desktop-runtime.json").is_file() {
        let paths = resolve_config_paths(context);
        if let Some(config) = paths.system_config_path {
            command.env("ALPHAGSM_CONFIG_LOCATION", config);
        }
        command
            .env("ALPHAGSM_USERCONFIG_LOCATION", paths.user_config_path)
            .env_remove("ALPHAGSM_VERSION")
            .env_remove("PYTHONHOME")
            .env_remove("PYTHONPATH")
            .env("PYTHONNOUSERSITE", "1");
    }
}

#[cfg(test)]
mod managed_runtime_tests {
    use super::*;
    fn resource_context(root: &Path) -> DiscoveryContext {
        DiscoveryContext {
            current_dir: root.join("working"),
            executable_dir: root.join("application/bin"),
            home_dir: root.join("home"),
            local_app_data: None,
            env_system_config: Some(root.join("external-cli/alphagsm.conf").display().to_string()),
            env_user_config: None,
            path_env: None,
        }
    }

    #[test]
    fn local_cli_commands_ask_python_for_live_utf8_output() {
        let root = std::env::temp_dir().join(format!("alphagsm-live-output-{}", std::process::id()));
        let context = resource_context(&root);
        let mut external = Command::new("alphagsm");
        configure_local_cli_command(&mut external, &context);
        let mut managed = Command::new("alphagsm");
        configure_managed_command(&mut managed, &context, &root);
        for command in [external, managed] {
            for (name, value) in [("PYTHONUNBUFFERED", "1"), ("PYTHONIOENCODING", "utf-8")] {
                assert!(command.get_envs().any(|(key, set)| key == name
                    && set == Some(std::ffi::OsStr::new(value))), "{name} is not set");
            }
        }
    }

    #[test]
    fn finds_packaged_helpers_for_an_external_cli_without_a_managed_runtime() {
        let root = std::env::temp_dir().join(format!("alphagsm-packaged-helper-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let context = resource_context(&root);
        let resources = root.join("installed-package/lib/alphagsm-desktop");
        let helper = resources.join("resources/scripts/game_requirements_helper.py");
        fs::create_dir_all(helper.parent().unwrap()).unwrap();
        fs::create_dir_all(root.join("external-cli")).unwrap();
        fs::write(root.join("external-cli/alphagsm.conf-template"), "").unwrap();
        fs::write(&helper, "# application-owned helper").unwrap();

        assert!(resolve_support_script_from(&context, "game_requirements_helper.py", None).is_none());
        assert_eq!(resolve_support_script_from(&context, "game_requirements_helper.py", Some(&resources)), Some(helper));
        assert!(!desktop_install_root(&context).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn verified_active_runtime_helpers_keep_precedence_over_packaged_helpers() {
        let root = std::env::temp_dir().join(format!("alphagsm-active-helper-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let context = resource_context(&root);
        let base = desktop_install_root(&context);
        let active = base.join("runtimes/abc123-1");
        let helper = active.join("scripts/game_requirements_helper.py");
        let resources = root.join("installed-package/lib/alphagsm-desktop");
        let packaged = resources.join("resources/scripts/game_requirements_helper.py");
        fs::create_dir_all(helper.parent().unwrap()).unwrap();
        fs::create_dir_all(packaged.parent().unwrap()).unwrap();
        fs::write(base.join(".runtime-current"), "abc123-1").unwrap();
        fs::write(active.join(".desktop-runtime.json"), "{}").unwrap();
        fs::write(&helper, "# verified runtime helper").unwrap();
        fs::write(packaged, "# packaged fallback").unwrap();

        assert_eq!(resolve_support_script_from(&context, "game_requirements_helper.py", Some(&resources)), Some(helper));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn broken_private_python_never_falls_back_to_system_python() {
        let root =
            std::env::temp_dir().join(format!("alphagsm-private-python-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("system-bin")).unwrap();
        fs::write(
            root.join("system-bin/python3"),
            "system Python must not be used",
        )
        .unwrap();
        fs::write(root.join(".desktop-runtime.json"), "{}").unwrap();
        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: root.clone(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: Some(root.join("system-bin").display().to_string()),
        };
        assert!(resolve_system_python(&context).is_some());
        assert!(resolve_venv_python(&context, &root).is_none());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn activation_pointer_cannot_escape_immutable_runtime_directory() {
        let root =
            std::env::temp_dir().join(format!("alphagsm-private-pointer-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join(".runtime-current"), "../outside").unwrap();
        assert!(active_runtime_root(&root).is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
