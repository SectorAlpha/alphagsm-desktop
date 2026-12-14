//! Compatibility with the filename-bearing restore listing in supported source CLIs.
use crate::alphagsm::{console::resolve_alphagsm_executable, discovery::DiscoveryContext};
use std::process::{Command, Stdio};

fn safe_archive(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with(['.', '-'])
        && name.ends_with(".zip")
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
}

fn parse_archives(output: &str) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    let mut recognized = false;
    for line in output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        if line == "No backups found." {
            recognized = true;
            continue;
        }
        if let Some((index, row)) = line.strip_prefix('[').and_then(|line| line.split_once(']')) {
            if index.is_empty() || !index.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err("Backup listing could not be read.".into());
            }
            let name = row
                .split_once(" (")
                .and_then(|(_, value)| value.strip_suffix(')'))
                .filter(|name| safe_archive(name))
                .ok_or("Backup listing contains an invalid archive name.")?;
            if names.iter().any(|existing| existing == name) {
                return Err("Backup listing contains duplicate archive names.".into());
            }
            names.push(name.to_string());
            recognized = true;
        }
    }
    if !recognized {
        return Err("This AlphaGSM installation does not provide a supported backup listing. Update AlphaGSM before restoring.".into());
    }
    Ok(names)
}

pub fn list_archives(context: &DiscoveryContext, server_id: &str) -> Result<Vec<String>, String> {
    if server_id.is_empty()
        || !server_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err("Choose a registered server before listing backups.".into());
    }
    let environment = crate::alphagsm::discovery::discover_local_environment_with_context(context)
        .map_err(|error| error.to_string())?;
    if !environment
        .servers
        .iter()
        .any(|server| server.id == server_id)
    {
        return Err("This server is no longer registered.".into());
    }
    let executable = resolve_alphagsm_executable(context).ok_or("AlphaGSM is unavailable.")?;
    // Legacy CLI restore without an argument is read-only archive enumeration.
    // Parse its exact filename field; never forward its mutable list index.
    let mut command = Command::new(executable);
    crate::alphagsm::runtime_paths::configure_local_cli_command(&mut command, context);
    let output = command
        .args([server_id, "restore"])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Backup listing failed: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "Backup listing failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    parse_archives(&String::from_utf8_lossy(&output.stdout))
}

pub fn restore_args(
    server_id: &str,
    archive: Option<&str>,
    available: &[String],
) -> Result<Vec<String>, String> {
    let name = archive
        .filter(|name| safe_archive(name))
        .ok_or("Select a backup archive before restoring.")?;
    if !available.iter().any(|entry| entry == name) {
        return Err("The selected archive is no longer available for this server. Refresh archives before restoring.".into());
    }
    Ok(vec![server_id.into(), "restore".into(), name.into()])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lists_exact_names_and_never_retains_cli_indices() {
        assert_eq!(parse_archives("[0]  full  2026-12-13 12:00:00  (full 2026.12.13 12:00:00.000.zip)\n[1] full time (full (copy).zip)\n").unwrap(), vec!["full 2026.12.13 12:00:00.000.zip", "full (copy).zip"]);
        assert!(parse_archives("No backups found.\n").unwrap().is_empty());
        assert!(parse_archives("Unrecognized command: restore").is_err());
    }
    #[test]
    fn refuses_unsafe_or_vanished_names_before_restore() {
        let names = vec!["full 2026.zip".to_string()];
        assert_eq!(
            restore_args("friday", Some("full 2026.zip"), &names).unwrap(),
            vec!["friday", "restore", "full 2026.zip"]
        );
        for name in [
            "../full.zip",
            "/tmp/full.zip",
            "a\\b.zip",
            "-option.zip",
            "0",
            "",
            "a\n.zip",
            "vanished.zip",
        ] {
            assert!(
                restore_args("friday", Some(name), &names).is_err(),
                "{name}"
            );
        }
        assert!(restore_args("friday", None, &names).is_err());
        assert!(parse_archives("[0] full time (../escape.zip)").is_err());
    }
    #[cfg(unix)]
    #[test]
    fn supported_dotted_server_ids_list_through_the_resolved_cli_and_failures_are_not_empty_lists()
    {
        use std::{fs, os::unix::fs::PermissionsExt};
        let root = std::env::temp_dir().join(format!(
            "alphagsm-archives-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("data/conf")).unwrap();
        fs::create_dir_all(root.join("bin")).unwrap();
        let config = root.join("alphagsm.conf");
        fs::write(
            &config,
            format!(
                "[core]\nalphagsm_path={}\n[server]\ndatapath={}\n",
                root.join("data").display(),
                root.join("data/conf").display()
            ),
        )
        .unwrap();
        fs::write(
            root.join("data/conf/friday.vanilla.json"),
            r#"{"module":"minecraft.vanilla"}"#,
        )
        .unwrap();
        let executable = root.join("bin/alphagsm");
        fs::write(&executable, "#!/bin/sh\n[ \"$1\" = friday.vanilla ] && [ \"$2\" = restore ] || exit 2\nprintf '[0]  full  2026-12-13 12:00:00  (full 2026.zip)\\n'\n").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: root.clone(),
            local_app_data: None,
            env_system_config: Some(config.display().to_string()),
            env_user_config: None,
            path_env: Some(root.join("bin").display().to_string()),
        };
        assert_eq!(
            list_archives(&context, "friday.vanilla").unwrap(),
            vec!["full 2026.zip"]
        );
        assert!(list_archives(&context, "saturday").is_err());
        // A managed binary must use the stable desktop configuration rather
        // than trying to infer it beside its versioned executable.
        fs::write(root.join(".desktop-runtime.json"), "{}").unwrap();
        fs::write(root.join("alphagsm.conf-template"), "[core]\n").unwrap();
        fs::write(&executable, format!("#!/bin/sh\n[ \"$ALPHAGSM_CONFIG_LOCATION\" = '{}' ] || exit 7\nprintf 'No backups found.\\n'\n", config.display())).unwrap();
        assert!(list_archives(&context, "friday.vanilla").unwrap().is_empty());

        fs::write(
            &executable,
            "#!/bin/sh\necho 'Archive listing failed' >&2\nexit 9\n",
        )
        .unwrap();
        assert!(list_archives(&context, "friday.vanilla")
            .unwrap_err()
            .contains("Archive listing failed"));
        fs::remove_dir_all(root).unwrap();
    }
}
