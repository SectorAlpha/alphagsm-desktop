use super::discovery::{desktop_install_root, resolve_config_paths, DiscoveryContext, SETUP_MARKER};
use std::env;
use std::path::PathBuf;

pub(crate) fn cli_name() -> &'static str {
    if cfg!(windows) { "alphagsm.exe" } else { "alphagsm" }
}

pub(crate) fn resolve_alphagsm_executable(context: &DiscoveryContext) -> Option<PathBuf> {
    let paths = resolve_config_paths(context);
    if let Some(root) = paths.alphagsm_root {
        let bundled_binary = root.join("bin").join(cli_name());
        if bundled_binary.is_file() {
            return Some(bundled_binary);
        }

        let binary = root.join(cli_name());
        if binary.is_file() { return Some(binary); }

        let script = root.join("alphagsm");
        if script.is_file() {
            return Some(script);
        }
    }

    let managed_root = desktop_install_root(context);
    let incomplete = managed_root.join(SETUP_MARKER).is_file();
    let managed_binary = managed_root
        .join("bin")
        .join(if cfg!(windows) {
            "alphagsm.exe"
        } else {
            "alphagsm"
        });
    if !incomplete && managed_binary.is_file() {
        return Some(managed_binary);
    }

    find_command_in_path("alphagsm", context).filter(|path| !incomplete || !path.starts_with(&managed_root))
}
pub(crate) fn find_command_in_path(command: &str, context: &DiscoveryContext) -> Option<PathBuf> {
    let path_env = context.path_env.as_ref()?;
    env::split_paths(path_env).find_map(|directory| {
        for candidate_name in command_candidate_names(command) {
            let candidate = directory.join(candidate_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }

        None
    })
}

fn command_candidate_names(command: &str) -> Vec<String> {
    let candidates = vec![command.to_string()];

    #[cfg(target_os = "windows")]
    if std::path::Path::new(command).extension().is_none() {
        let mut candidates = candidates;
        candidates.extend(
            ["exe", "cmd", "bat"]
                .into_iter()
                .map(|extension| format!("{command}.{extension}")),
        );

        return candidates;
    }

    candidates
}

#[cfg(test)]
mod tests {
    use super::find_command_in_path;
    use crate::alphagsm::discovery::DiscoveryContext;
    use std::fs;

    #[test]
    fn finds_command_in_configured_path() {
        let root = std::env::temp_dir().join(format!("alphagsm-console-{}", std::process::id()));
        let bin_dir = root.join("bin");
        fs::create_dir_all(&bin_dir).expect("failed to create bin dir");
        let command_path = bin_dir.join("alphagsm");
        fs::write(&command_path, "#!/bin/sh\n").expect("failed to write fake command");

        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: root.clone(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: Some(bin_dir.display().to_string()),
        };

        let resolved = find_command_in_path("alphagsm", &context);
        assert_eq!(resolved.as_deref(), Some(command_path.as_path()));

        let _ = fs::remove_file(command_path);
        let _ = fs::remove_dir_all(root);
    }
}
