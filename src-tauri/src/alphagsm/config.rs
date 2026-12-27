use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Returned when the file on disk is not the one the editor opened.
pub const CONFIG_CONFLICT_MESSAGE: &str =
    "Config changed on disk since it was opened. Reload before saving.";

const RUNTIME_BACKENDS: &[&str] = &["process", "docker"];
const PROCESS_BACKENDS: &[&str] = &["auto", "subprocess", "screen", "tmux"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigScope {
    System,
    User,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalConfigFile {
    pub scope: String,
    pub path: String,
    pub exists: bool,
    pub contents: String,
    pub read_error: Option<String>,
    /// Modified time in milliseconds since the Unix epoch. The editor sends it back on save
    /// so a file changed by someone else in the meantime is not overwritten.
    pub modified_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WriteConfigResult {
    pub file: LocalConfigFile,
    /// Problems found in the saved contents. The file is still written.
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SettingsMap {
    sections: BTreeMap<String, BTreeMap<String, String>>,
}

impl ConfigScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::User => "user",
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim() {
            "system" => Ok(Self::System),
            "user" => Ok(Self::User),
            _ => Err(format!("Unsupported config scope '{value}'.")),
        }
    }
}

impl SettingsMap {
    pub fn get(&self, section: &str, key: &str) -> Option<&str> {
        self.sections
            .get(&section.to_ascii_lowercase())?
            .get(&key.to_ascii_lowercase())
            .map(String::as_str)
    }

    pub fn merged(&self, overlay: &Self) -> Self {
        let mut merged = self.clone();

        for (section, values) in &overlay.sections {
            let target_section = merged.sections.entry(section.clone()).or_default();
            for (key, value) in values {
                target_section.insert(key.clone(), value.clone());
            }
        }

        merged
    }
}

pub fn parse_ini(contents: &str) -> SettingsMap {
    let mut settings = SettingsMap::default();
    let mut current_section = String::new();

    for raw_line in contents.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }

        if line.starts_with('[') && line.ends_with(']') {
            current_section = line[1..line.len() - 1].trim().to_ascii_lowercase();
            settings
                .sections
                .entry(current_section.clone())
                .or_default();
            continue;
        }

        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim().to_string();
        settings
            .sections
            .entry(current_section.clone())
            .or_default()
            .insert(key, value);
    }

    settings
}

pub fn read_config_file(path: &Path, scope: ConfigScope) -> io::Result<LocalConfigFile> {
    match fs::read_to_string(path) {
        Ok(contents) => Ok(LocalConfigFile {
            scope: scope.as_str().to_string(),
            path: display_path(path),
            exists: true,
            contents,
            read_error: None,
            modified_ms: file_modified_ms(path),
        }),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(LocalConfigFile {
            scope: scope.as_str().to_string(),
            path: display_path(path),
            exists: false,
            contents: String::new(),
            read_error: None,
            modified_ms: None,
        }),
        Err(error) => Err(error),
    }
}

pub fn inspect_config_file(path: &Path, scope: ConfigScope) -> LocalConfigFile {
    match fs::read_to_string(path) {
        Ok(contents) => LocalConfigFile {
            scope: scope.as_str().to_string(),
            path: display_path(path),
            exists: true,
            contents,
            read_error: None,
            modified_ms: file_modified_ms(path),
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => LocalConfigFile {
            scope: scope.as_str().to_string(),
            path: display_path(path),
            exists: false,
            contents: String::new(),
            read_error: None,
            modified_ms: None,
        },
        Err(error) => LocalConfigFile {
            scope: scope.as_str().to_string(),
            path: display_path(path),
            exists: path.exists(),
            contents: String::new(),
            read_error: Some(error.to_string()),
            modified_ms: None,
        },
    }
}

pub fn unresolved_config_file(scope: ConfigScope, reason: &str) -> LocalConfigFile {
    LocalConfigFile {
        scope: scope.as_str().to_string(),
        path: String::new(),
        exists: false,
        contents: String::new(),
        read_error: Some(reason.to_string()),
        modified_ms: None,
    }
}

/// Writes a config file, atomically whenever its folder allows it.
///
/// When `expected_modified_ms` is given (the modified time the editor read), the write is refused
/// with [`CONFIG_CONFLICT_MESSAGE`] if the file has since changed or been deleted. `None` skips
/// the check, for files that did not exist when opened and for internal callers.
///
/// The new contents go to a temp file in the same directory, are flushed to disk and then
/// renamed over the target, so a crash or full disk leaves the old file intact.
///
/// Exception: when the folder is read-only but the file is writable (for example a system
/// config in a root-owned install folder), no temp file can be created, so the file is
/// rewritten in place instead. That fallback is not atomic: a crash or full disk part-way
/// can leave a partly written file.
pub fn write_config_file(
    path: &Path,
    scope: ConfigScope,
    contents: &str,
    expected_modified_ms: Option<u64>,
) -> io::Result<LocalConfigFile> {
    if let Some(expected) = expected_modified_ms {
        if file_modified_ms(path) != Some(expected) {
            return Err(io::Error::other(CONFIG_CONFLICT_MESSAGE));
        }
    }

    // Write through a symlinked config to its real file instead of replacing the link.
    let target = match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => fs::canonicalize(path)?,
        _ => path.to_path_buf(),
    };
    let parent = match target.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_path_buf(),
        _ => PathBuf::from("."),
    };
    fs::create_dir_all(&parent)?;

    let file_name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "alphagsm.conf".to_string());
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    let temp_path = parent.join(format!(".{file_name}.{}.{nanos}.tmp", std::process::id()));

    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
    {
        Ok(temp_file) => {
            let result = write_temp_and_replace(temp_file, &temp_path, &target, contents);
            if result.is_err() {
                let _ = fs::remove_file(&temp_path);
            }
            result?;
        }
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
            // The directory is not writable (e.g. a system config in a root-owned install dir),
            // but the file itself may be. Fall back to rewriting the file in place, as earlier
            // versions did. This path is NOT atomic: a crash mid-write can leave a partial file.
            write_in_place(&target, contents).map_err(|error| {
                // NotFound: the file does not exist yet and the directory forbids creating it.
                if matches!(
                    error.kind(),
                    io::ErrorKind::PermissionDenied | io::ErrorKind::NotFound
                ) {
                    io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        format!(
                            "Can't save {}: permission denied. Check that your user can write to this file.",
                            display_path(path)
                        ),
                    )
                } else {
                    error
                }
            })?;
        }
        Err(error) => return Err(error),
    }

    Ok(LocalConfigFile {
        scope: scope.as_str().to_string(),
        path: display_path(path),
        exists: true,
        contents: contents.to_string(),
        read_error: None,
        modified_ms: file_modified_ms(&target),
    })
}

fn write_in_place(target: &Path, contents: &str) -> io::Result<()> {
    // `create(false)`: never create a file here, the directory would not allow it anyway.
    let mut file = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(target)?;
    file.write_all(contents.as_bytes())?;
    file.sync_all()
}

fn write_temp_and_replace(
    mut file: fs::File,
    temp_path: &Path,
    target: &Path,
    contents: &str,
) -> io::Result<()> {
    file.write_all(contents.as_bytes())?;
    file.sync_all()?;
    drop(file);

    // Keep the original file's mode (e.g. 0640) rather than the temp file's default.
    // Ownership is not carried over: the replaced file is owned by the user running the app.
    #[cfg(unix)]
    if let Ok(metadata) = fs::metadata(target) {
        fs::set_permissions(temp_path, metadata.permissions())?;
    }

    // `rename` replaces an existing target on both Unix and Windows (MoveFileExW with
    // MOVEFILE_REPLACE_EXISTING). On Windows it fails if another program holds the config open
    // without sharing delete access; the error is returned and the original file is untouched.
    fs::rename(temp_path, target)?;

    // Persist the rename itself. Best effort: not every platform can open a directory.
    #[cfg(unix)]
    if let Some(parent) = target.parent() {
        if let Ok(directory) = fs::File::open(parent) {
            let _ = directory.sync_all();
        }
    }

    Ok(())
}

fn file_modified_ms(path: &Path) -> Option<u64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let elapsed = modified.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(elapsed.as_millis()).ok()
}

/// Checks config text the way AlphaGSM's Python `configparser` reads it and returns
/// plain-language warnings. Nothing here blocks a save.
pub fn validate_config_contents(contents: &str) -> Vec<String> {
    let mut warnings = Vec::new();
    let mut unreadable = false;
    let mut seen_sections: BTreeSet<String> = BTreeSet::new();
    let mut seen_keys: BTreeSet<String> = BTreeSet::new();
    let mut current_section: Option<String> = None;
    let mut in_value = false;
    let mut backend_warnings = Vec::new();

    // AlphaGSM opens the file as utf-8-sig, so a leading byte-order mark is fine.
    let contents = contents.strip_prefix('\u{feff}').unwrap_or(contents);

    for (index, raw_line) in contents.lines().enumerate() {
        let line_number = index + 1;
        let line = raw_line.trim();

        if line.is_empty() {
            in_value = false;
            continue;
        }
        if line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if in_value && raw_line.starts_with(char::is_whitespace) {
            // An indented line continues the value above it.
            continue;
        }
        in_value = false;

        if line.starts_with('[') {
            let header = line
                .rfind(']')
                .map(|end| &line[1..end])
                .filter(|header| !header.is_empty());
            let Some(header) = header else {
                unreadable = true;
                warnings.push(format!(
                    "Line {line_number}: '{line}' is not a valid [section] header."
                ));
                continue;
            };
            if !seen_sections.insert(header.to_string()) {
                unreadable = true;
                warnings.push(format!(
                    "Line {line_number}: [{header}] appears more than once. Merge its settings into one section."
                ));
            }
            current_section = Some(header.to_string());
            seen_keys.clear();
            continue;
        }

        let delimiter = line.find(['=', ':']);
        let Some(delimiter) = delimiter else {
            unreadable = true;
            warnings.push(format!(
                "Line {line_number}: '{line}' is not a [section] header or a key = value setting."
            ));
            continue;
        };
        let key = line[..delimiter].trim().to_ascii_lowercase();
        let value = line[delimiter + 1..].trim();
        if key.is_empty() {
            unreadable = true;
            warnings.push(format!(
                "Line {line_number}: '{line}' has a value but no setting name."
            ));
            continue;
        }
        let Some(section) = current_section.as_deref() else {
            unreadable = true;
            warnings.push(format!(
                "Line {line_number}: '{key}' appears before any [section] header."
            ));
            continue;
        };
        in_value = true;
        if !seen_keys.insert(key.clone()) {
            unreadable = true;
            warnings.push(format!(
                "Line {line_number}: '{key}' is set more than once in [{section}]. Keep only one."
            ));
        }

        if key == "backend" {
            let allowed = match section {
                "runtime" => Some(RUNTIME_BACKENDS),
                "process" => Some(PROCESS_BACKENDS),
                _ => None,
            };
            if let Some(allowed) = allowed {
                if !allowed.contains(&value.to_ascii_lowercase().as_str()) {
                    backend_warnings.push(format!(
                        "[{section}] backend is '{value}', but AlphaGSM expects one of: {}.",
                        allowed.join(", ")
                    ));
                }
            }
        }
    }

    warnings.extend(backend_warnings);
    if unreadable {
        warnings.push(
            "AlphaGSM cannot read this file until the lines above are fixed, and will ignore all of its settings."
                .to_string(),
        );
    }
    warnings
}

pub fn expand_home_path(value: &str, home_dir: &Path) -> PathBuf {
    if value == "~" {
        return home_dir.to_path_buf();
    }

    if let Some(rest) = value.strip_prefix("~/") {
        return home_dir.join(rest);
    }

    if let Some(rest) = value.strip_prefix("~\\") {
        return home_dir.join(rest);
    }

    PathBuf::from(value)
}

fn display_path(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::super::discovery::{discover_local_environment_with_context, DiscoveryContext};
    use super::{
        inspect_config_file, parse_ini, read_config_file, unresolved_config_file,
        validate_config_contents, write_config_file, ConfigScope, CONFIG_CONFLICT_MESSAGE,
    };
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!("alphagsm-desktop-{label}-{nanos}"));
        fs::create_dir_all(&path).expect("failed to create temp dir");
        path
    }

    #[test]
    fn parser_reads_sections_and_keys_case_insensitively() {
        let settings = parse_ini("[Runtime]\nbackend = docker\n");

        assert_eq!(settings.get("runtime", "backend"), Some("docker"));
    }

    #[test]
    fn write_and_read_config_round_trip() {
        let root = unique_temp_dir("config-round-trip");
        let config_path = root.join(".alphagsm").join("alphagsm.conf");
        let contents = "[runtime]\nbackend = process\n";

        let written = write_config_file(&config_path, ConfigScope::User, contents, None)
            .expect("write should succeed");
        let read = read_config_file(&config_path, ConfigScope::User).expect("read should succeed");

        assert!(written.exists);
        assert_eq!(read.contents, contents);
        assert_eq!(read.path, config_path.display().to_string());
        assert_eq!(read.read_error, None);
    }

    #[test]
    fn discovery_prefers_nearby_alphagsm_repo_and_merged_config_defaults() {
        let root = unique_temp_dir("nearby-root");
        let repo_root = root.join("AlphaGSM");
        let src_core = repo_root.join("src").join("core");
        let home_dir = root.join("home");

        fs::create_dir_all(&src_core).expect("failed to create AlphaGSM source tree");
        fs::create_dir_all(home_dir.join(".alphagsm-custom"))
            .expect("failed to create user config dir");
        fs::write(src_core.join("main.py"), "print('AlphaGSM')\n")
            .expect("failed to create main.py");
        fs::write(
            repo_root.join("alphagsm.conf"),
            "[core]\nuserconf = ~/.alphagsm-custom\n\n[runtime]\nbackend = docker\n",
        )
        .expect("failed to create system config");
        fs::write(
            home_dir.join(".alphagsm-custom").join("alphagsm.conf"),
            "[core]\nalphagsm_path = ~/.alpha-runtime\n",
        )
        .expect("failed to create user config");

        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: home_dir.clone(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: None,
        };

        let environment =
            discover_local_environment_with_context(&context).expect("discovery should succeed");

        assert_eq!(
            environment.alphagsm_root,
            Some(repo_root.display().to_string())
        );
        assert_eq!(
            environment.system_config.path,
            repo_root.join("alphagsm.conf").display().to_string()
        );
        assert_eq!(
            environment.user_config.path,
            home_dir
                .join(".alphagsm-custom")
                .join("alphagsm.conf")
                .display()
                .to_string()
        );
        assert_eq!(environment.runtime_backend, "docker");
        assert_eq!(
            environment.server_data_path,
            home_dir
                .join(".alpha-runtime")
                .join("conf")
                .display()
                .to_string()
        );
    }

    #[test]
    fn discovery_uses_server_datapath_override_and_indexes_json_servers() {
        let root = unique_temp_dir("server-index");
        let home_dir = root.join("home");
        let data_dir = root.join("server-data");

        fs::create_dir_all(&data_dir).expect("failed to create data dir");
        fs::create_dir_all(home_dir.join(".alphagsm")).expect("failed to create ~/.alphagsm");
        fs::write(data_dir.join("alpha.json"), "{ \"name\": \"Alpha\" }\n")
            .expect("failed to create alpha server file");
        fs::write(data_dir.join("bravo.json"), "{ \"name\": \"Bravo\" }\n")
            .expect("failed to create bravo server file");
        fs::write(data_dir.join("README.txt"), "ignore me\n").expect("failed to create txt file");
        fs::write(
            home_dir.join(".alphagsm").join("alphagsm.conf"),
            format!("[server]\ndatapath = {}\n", data_dir.display()),
        )
        .expect("failed to create user config");

        let context = DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: home_dir.clone(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: None,
        };

        let environment =
            discover_local_environment_with_context(&context).expect("discovery should succeed");

        let server_ids: Vec<String> = environment
            .servers
            .into_iter()
            .map(|server| server.id)
            .collect();
        assert_eq!(server_ids, vec!["alpha".to_string(), "bravo".to_string()]);
        assert_eq!(environment.server_data_path, data_dir.display().to_string());
    }

    #[test]
    fn inspect_config_distinguishes_missing_from_unreadable() {
        let root = unique_temp_dir("inspect-config");
        let missing_path = root.join("missing.conf");
        let unreadable_path = root.join("not-a-file.conf");
        fs::create_dir_all(&unreadable_path).expect("failed to create directory probe");

        let missing = inspect_config_file(&missing_path, ConfigScope::System);
        let unreadable = inspect_config_file(&unreadable_path, ConfigScope::User);
        let unresolved = unresolved_config_file(
            ConfigScope::System,
            "System config location could not be resolved.",
        );

        assert!(!missing.exists);
        assert_eq!(missing.read_error, None);
        assert!(unreadable.exists);
        assert!(unreadable.read_error.is_some());
        assert_eq!(unresolved.path, "");
        assert!(unresolved.read_error.is_some());
    }

    #[test]
    fn write_is_atomic_and_rejects_stale_mtime() {
        let root = unique_temp_dir("config-atomic");
        let config_path = root.join("alphagsm.conf");
        fs::write(&config_path, "[runtime]\nbackend = process\n").expect("failed to seed config");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&config_path, fs::Permissions::from_mode(0o640))
                .expect("failed to set seed permissions");
        }

        let opened =
            read_config_file(&config_path, ConfigScope::User).expect("read should succeed");
        let opened_mtime = opened
            .modified_ms
            .expect("read should report a modified time");

        // A save against the mtime the editor opened succeeds and replaces the file.
        let saved = write_config_file(
            &config_path,
            ConfigScope::User,
            "[runtime]\nbackend = docker\n",
            Some(opened_mtime),
        )
        .expect("write with the current mtime should succeed");
        assert_eq!(
            fs::read_to_string(&config_path).expect("read back"),
            "[runtime]\nbackend = docker\n"
        );
        assert!(saved.modified_ms.is_some());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&config_path)
                .expect("metadata")
                .permissions()
                .mode();
            assert_eq!(
                mode & 0o777,
                0o640,
                "atomic write must keep the original permissions"
            );
        }

        // No temp files are left beside the config.
        let leftovers: Vec<String> = fs::read_dir(&root)
            .expect("read dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .filter(|name| name != "alphagsm.conf")
            .collect();
        assert!(leftovers.is_empty(), "unexpected leftovers: {leftovers:?}");

        // Someone else edits the file after it was opened: the stale save is refused
        // and the file on disk is left untouched.
        let stale = opened_mtime.saturating_sub(60_000);
        let error = write_config_file(&config_path, ConfigScope::User, "", Some(stale))
            .expect_err("a stale mtime must be rejected");
        assert_eq!(error.to_string(), CONFIG_CONFLICT_MESSAGE);
        assert_eq!(
            fs::read_to_string(&config_path).expect("read back"),
            "[runtime]\nbackend = docker\n"
        );

        // A file that was deleted since it was opened is also a conflict.
        let missing = root.join("gone.conf");
        let error = write_config_file(&missing, ConfigScope::User, "x = 1\n", Some(opened_mtime))
            .expect_err("a deleted file must be rejected");
        assert_eq!(error.to_string(), CONFIG_CONFLICT_MESSAGE);
        assert!(!missing.exists());
    }

    #[cfg(unix)]
    #[test]
    fn writable_config_in_read_only_directory_is_saved_in_place() {
        use std::os::unix::fs::PermissionsExt;

        let root = unique_temp_dir("config-readonly-dir");
        let config_path = root.join("alphagsm.conf");
        let blocked_path = root.join("new.conf");
        fs::write(&config_path, "[runtime]\nbackend = process\n").expect("failed to seed config");
        fs::set_permissions(&config_path, fs::Permissions::from_mode(0o666))
            .expect("failed to make config writable");
        fs::set_permissions(&root, fs::Permissions::from_mode(0o555))
            .expect("failed to make dir read-only");

        // Root ignores directory permissions, so the scenario cannot be reproduced.
        let probe = root.join(".probe");
        if fs::write(&probe, "").is_ok() {
            let _ = fs::remove_file(&probe);
            let _ = fs::set_permissions(&root, fs::Permissions::from_mode(0o755));
            return;
        }

        let opened = read_config_file(&config_path, ConfigScope::System).expect("read");
        let saved = write_config_file(
            &config_path,
            ConfigScope::System,
            "[runtime]\nbackend = docker\n",
            opened.modified_ms,
        );
        let created = write_config_file(&blocked_path, ConfigScope::System, "a = 1\n", None);
        let _ = fs::set_permissions(&root, fs::Permissions::from_mode(0o755));

        let saved = saved.expect("a writable file in a read-only dir should still save");
        assert_eq!(saved.contents, "[runtime]\nbackend = docker\n");
        assert_eq!(
            fs::read_to_string(&config_path).expect("read back"),
            "[runtime]\nbackend = docker\n"
        );
        let entries = fs::read_dir(&root).expect("read dir").count();
        assert_eq!(entries, 1, "no temp files should be left behind");

        let error = created.expect_err("a new file in a read-only dir cannot be created");
        assert_eq!(
            error.to_string(),
            format!(
                "Can't save {}: permission denied. Check that your user can write to this file.",
                blocked_path.display()
            )
        );
    }

    #[test]
    fn invalid_runtime_backend_returns_warning() {
        let warnings = validate_config_contents("[runtime]\nbackend = dokcer\n");
        assert_eq!(
            warnings,
            vec![
                "[runtime] backend is 'dokcer', but AlphaGSM expects one of: process, docker."
                    .to_string()
            ]
        );

        let warnings = validate_config_contents("[process]\nbackend = systemd\n");
        assert_eq!(
            warnings,
            vec![
                "[process] backend is 'systemd', but AlphaGSM expects one of: auto, subprocess, screen, tmux."
                    .to_string()
            ]
        );

        assert!(validate_config_contents(
            "# comment\n[runtime]\nbackend = docker\n\n[process]\nbackend: tmux\n"
        )
        .is_empty());
        assert!(validate_config_contents("").is_empty());
    }

    #[test]
    fn unparseable_lines_return_warnings() {
        let warnings =
            validate_config_contents("orphan = 1\n[core]\nnot a setting\n[core]\n[broken\n");
        assert!(warnings
            .iter()
            .any(|w| w.contains("Line 1") && w.contains("before any [section]")));
        assert!(warnings.iter().any(|w| w.contains("Line 3")));
        assert!(warnings
            .iter()
            .any(|w| w.contains("Line 4") && w.contains("[core]")));
        assert!(warnings.iter().any(|w| w.contains("Line 5")));
        assert!(warnings
            .last()
            .expect("summary warning")
            .contains("AlphaGSM cannot read this file"));

        let duplicate_key = validate_config_contents("[core]\nA = 1\na = 2\n");
        assert!(duplicate_key
            .iter()
            .any(|w| w.contains("Line 3") && w.contains("'a'")));

        // Indented continuation lines belong to the value above.
        assert!(validate_config_contents("[core]\nlist = one\n  two\n").is_empty());
    }

    #[test]
    fn written_config_reports_modified_time_and_write_ignores_mtime_when_not_given() {
        let root = unique_temp_dir("config-no-mtime");
        let config_path = root.join("nested").join("alphagsm.conf");

        let written = write_config_file(&config_path, ConfigScope::System, "a = 1\n", None)
            .expect("write without an expected mtime should create the file");
        assert!(written.modified_ms.is_some());
        let missing = read_config_file(&root.join("missing.conf"), ConfigScope::User)
            .expect("missing reads succeed");
        assert_eq!(missing.modified_ms, None);
    }
}
