use super::console::find_command_in_path;
use super::discovery::{desktop_install_root, resolve_config_paths, DiscoveryContext};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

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
    support_script_candidates(context, script_name)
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

fn support_script_candidates(context: &DiscoveryContext, script_name: &str) -> Vec<PathBuf> {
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

    for resource_root in resource_root_candidates(context) {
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

fn resource_root_candidates(context: &DiscoveryContext) -> Vec<PathBuf> {
    let mut candidates = vec![
        context.current_dir.join("src-tauri").join("resources"),
        context.executable_dir.join("resources"),
    ];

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
        resource_root_candidates(context)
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

pub(crate) fn configure_managed_command(
    command: &mut Command,
    context: &DiscoveryContext,
    root: &Path,
) {
    configure_background_command(command);
    super::windows_docker::configure_docker_path(command, context);
    if root.join(".desktop-runtime.json").is_file() {
        let paths = resolve_config_paths(context);
        if let Some(config) = paths.system_config_path {
            command.env("ALPHAGSM_CONFIG_LOCATION", config);
        }
        command
            .env("ALPHAGSM_USERCONFIG_LOCATION", paths.user_config_path)
            .env_remove("PYTHONHOME")
            .env_remove("PYTHONPATH")
            .env("PYTHONNOUSERSITE", "1");
    }
}

#[cfg(test)]
mod managed_runtime_tests {
    use super::*;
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
