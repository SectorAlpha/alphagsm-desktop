use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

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
        }),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(LocalConfigFile {
            scope: scope.as_str().to_string(),
            path: display_path(path),
            exists: false,
            contents: String::new(),
            read_error: None,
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
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => LocalConfigFile {
            scope: scope.as_str().to_string(),
            path: display_path(path),
            exists: false,
            contents: String::new(),
            read_error: None,
        },
        Err(error) => LocalConfigFile {
            scope: scope.as_str().to_string(),
            path: display_path(path),
            exists: path.exists(),
            contents: String::new(),
            read_error: Some(error.to_string()),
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
    }
}

pub fn write_config_file(
    path: &Path,
    scope: ConfigScope,
    contents: &str,
) -> io::Result<LocalConfigFile> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, contents)?;

    Ok(LocalConfigFile {
        scope: scope.as_str().to_string(),
        path: display_path(path),
        exists: true,
        contents: contents.to_string(),
        read_error: None,
    })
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
        write_config_file, ConfigScope,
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

        let written = write_config_file(&config_path, ConfigScope::User, contents)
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
}
