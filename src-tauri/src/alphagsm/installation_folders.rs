use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Component, Path};
use std::sync::Mutex;

static PREFERENCE_WRITER: Mutex<()> = Mutex::new(());
const FILE: &str = "installation-folders.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct InstallationFolder {
    pub folder: String,
}

fn key(node_id: Option<&str>) -> String {
    node_id
        .map(|id| format!("ssh:{id}"))
        .unwrap_or_else(|| "local".into())
}
fn read_preferences(dir: &Path) -> Result<BTreeMap<String, String>, String> {
    let bytes = match std::fs::read(dir.join(FILE)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(_) => return Err("Installation folder preferences could not be read.".into()),
    };
    if bytes.len() > 1_048_576 {
        return Err("Installation folder preferences are too large.".into());
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| "Installation folder preferences could not be read.".into())
}
pub fn saved_folder(dir: &Path, node_id: Option<&str>) -> Result<Option<String>, String> {
    let folder = read_preferences(dir)?.remove(&key(node_id));
    if let Some(folder) = &folder {
        validate_folder(folder, node_id.is_some())?;
    }
    Ok(folder)
}
pub fn save_folder(
    dir: &Path,
    node_id: Option<&str>,
    folder: &str,
) -> Result<InstallationFolder, String> {
    use std::io::Write;
    validate_folder(folder, node_id.is_some())?;
    let _writer = PREFERENCE_WRITER
        .lock()
        .map_err(|_| "Installation folder preferences are unavailable.")?;
    let mut preferences = read_preferences(dir)?;
    preferences.insert(key(node_id), folder.into());
    std::fs::create_dir_all(dir)
        .map_err(|_| "Installation folder preferences could not be saved.")?;
    let destination = dir.join(FILE);
    let temporary = dir.join(format!("installation-folders-{}.tmp", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&temporary)
        .map_err(|_| "Installation folder preferences could not be saved.")?;
    file.write_all(
        &serde_json::to_vec(&preferences)
            .map_err(|_| "Installation folder preferences could not be saved.")?,
    )
    .and_then(|_| file.sync_all())
    .map_err(|_| "Installation folder preferences could not be saved.")?;
    drop(file);
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
        }
        let from: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = destination
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 1 | 8) } == 0 {
            return Err("Installation folder preferences could not be saved.".into());
        }
    }
    #[cfg(not(windows))]
    std::fs::rename(temporary, destination)
        .map_err(|_| "Installation folder preferences could not be saved.")?;
    Ok(InstallationFolder {
        folder: folder.into(),
    })
}
pub fn installation_directory(
    root: &str,
    server_id: &str,
    explicit: Option<&str>,
    remote: bool,
) -> Result<String, String> {
    super::ssh_provision::validate_provisioning_ids(server_id, None)?;
    let folder = match explicit {
        Some(folder) => folder.to_string(),
        None => {
            validate_folder(root, remote)?;
            if remote {
                format!("{}/{}", root.trim_end_matches('/'), server_id)
            } else {
                Path::new(root)
                    .join(server_id)
                    .to_string_lossy()
                    .into_owned()
            }
        }
    };
    validate_folder(&folder, remote)?;
    Ok(folder)
}
pub fn validate_folder(folder: &str, remote: bool) -> Result<(), String> {
    let absolute = if remote {
        folder.starts_with('/')
    } else {
        Path::new(folder).is_absolute()
    };
    let parent = if remote {
        folder.split('/').any(|part| part == "..")
    } else {
        Path::new(folder)
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    };
    if folder.trim().is_empty()
        || !absolute
        || folder.len() > 4096
        || folder.chars().any(char::is_control)
        || parent
    {
        return Err("Choose an absolute installation folder without parent-directory components or line breaks.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "installation-folder-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
    #[test]
    fn preferences_persist_per_machine_and_separate_each_node() {
        let dir = temp_dir("prefs");
        let local = dir.join("Games").to_string_lossy().into_owned();
        assert_eq!(saved_folder(&dir, None).unwrap(), None);
        save_folder(&dir, None, &local).unwrap();
        save_folder(&dir, Some("west"), "/srv/West games").unwrap();
        save_folder(&dir, Some("east"), "/data/games").unwrap();
        assert_eq!(
            saved_folder(&dir, None).unwrap().as_deref(),
            Some(local.as_str())
        );
        assert_eq!(
            saved_folder(&dir, Some("west")).unwrap().as_deref(),
            Some("/srv/West games")
        );
        assert_eq!(
            saved_folder(&dir, Some("east")).unwrap().as_deref(),
            Some("/data/games")
        );
        assert_eq!(saved_folder(&dir, Some("new")).unwrap(), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn new_server_defaults_append_id_but_override_is_the_exact_directory() {
        assert_eq!(
            installation_directory("/srv/AlphaGSM/servers", "Friday", None, true).unwrap(),
            "/srv/AlphaGSM/servers/Friday"
        );
        assert_eq!(
            installation_directory(
                "/srv/default",
                "Friday",
                Some("/media/Games/Left 4 Dead"),
                true
            )
            .unwrap(),
            "/media/Games/Left 4 Dead"
        );
        assert_eq!(
            installation_directory("/", "Friday", None, true).unwrap(),
            "/Friday"
        );
        for id in ["..", "-R", "a/b", "all"] {
            assert!(installation_directory("/srv", id, None, true).is_err());
        }
    }
    #[test]
    fn paths_must_be_explicit_absolute_single_line_folders() {
        for value in [
            "",
            "relative",
            "~/Games",
            "/srv/../other",
            "/srv/games\nsecret",
            "/srv/games\0",
        ] {
            assert!(validate_folder(value, true).is_err(), "{value:?}");
        }
        assert!(validate_folder("/srv/Games with spaces", true).is_ok());
        assert!(validate_folder("C:\\Games", true).is_err());
        assert!(validate_folder(&"/".repeat(4097), true).is_err());
    }
    #[test]
    fn preference_changes_do_not_create_game_folders_or_modify_server_definitions() {
        let dir = temp_dir("no-move");
        let definition = dir.join("Friday.json");
        std::fs::write(&definition, r#"{"dir":"/existing/server"}"#).unwrap();
        let destination = dir.join("new location");
        save_folder(&dir, None, destination.to_str().unwrap()).unwrap();
        assert!(!destination.exists());
        assert_eq!(
            std::fs::read_to_string(definition).unwrap(),
            r#"{"dir":"/existing/server"}"#
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
