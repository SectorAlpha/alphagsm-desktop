use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerPort {
    pub host: Option<u16>,
    pub container: Option<u16>,
    pub protocol: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerMount {
    pub source: Option<String>,
    pub target: Option<String>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerBackupProfile {
    pub name: String,
    pub base: Option<String>,
    pub replace_targets: bool,
    pub targets: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerBackupScheduleEntry {
    pub profile: String,
    pub max_age: i64,
    pub age_unit: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerDetails {
    pub id: String,
    pub path: String,
    pub module: Option<String>,
    pub runtime_backend: String,
    pub runtime_family: Option<String>,
    pub directory: Option<String>,
    pub executable_name: Option<String>,
    pub container_name: Option<String>,
    pub image: Option<String>,
    pub network_mode: Option<String>,
    pub stop_mode: Option<String>,
    pub version: Option<String>,
    pub primary_port: Option<u16>,
    pub query_port: Option<u16>,
    pub mounts: Vec<LocalServerMount>,
    pub ports: Vec<LocalServerPort>,
    pub backup_files: Vec<String>,
    pub backup_profiles: Vec<LocalServerBackupProfile>,
    pub backup_schedule: Vec<LocalServerBackupScheduleEntry>,
    pub modified_at_unix_ms: Option<u128>,
    pub console_supported: bool,
}

pub fn read_server_details(path: &Path) -> io::Result<LocalServerDetails> {
    let raw = fs::read_to_string(path)?;
    let value: Value = serde_json::from_str(&raw)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error.to_string()))?;
    let metadata = fs::metadata(path)?;
    let modified_at_unix_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis());
    let id = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or_default()
        .to_string();

    Ok(LocalServerDetails {
        id,
        path: path.to_string_lossy().into_owned(),
        module: read_string(&value, "module"),
        runtime_backend: read_string(&value, "runtime").unwrap_or_else(|| "unknown".to_string()),
        runtime_family: read_string(&value, "runtime_family"),
        directory: read_string(&value, "dir"),
        executable_name: read_string(&value, "exe_name"),
        container_name: read_string(&value, "container_name"),
        image: read_string(&value, "image"),
        network_mode: read_string(&value, "network_mode"),
        stop_mode: read_string(&value, "stop_mode"),
        version: read_string(&value, "version"),
        primary_port: read_u16(&value, "port"),
        query_port: read_u16(&value, "queryport"),
        mounts: read_mounts(&value),
        ports: read_ports(&value),
        backup_files: read_string_array(&value, "backupfiles"),
        backup_profiles: read_backup_profiles(&value),
        backup_schedule: read_backup_schedule(&value),
        modified_at_unix_ms,
        console_supported: true,
    })
}

fn read_string(value: &Value, key: &str) -> Option<String> {
    value.get(key)?.as_str().map(|entry| entry.to_string())
}

fn read_u16(value: &Value, key: &str) -> Option<u16> {
    value
        .get(key)?
        .as_u64()
        .and_then(|entry| u16::try_from(entry).ok())
}

fn read_string_array(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(|entry| entry.to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn read_ports(value: &Value) -> Vec<LocalServerPort> {
    value
        .get("ports")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .map(|entry| LocalServerPort {
                    host: entry
                        .get("host")
                        .and_then(Value::as_u64)
                        .and_then(|port| u16::try_from(port).ok()),
                    container: entry
                        .get("container")
                        .and_then(Value::as_u64)
                        .and_then(|port| u16::try_from(port).ok()),
                    protocol: entry
                        .get("protocol")
                        .and_then(Value::as_str)
                        .map(|protocol| protocol.to_string()),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn read_backup_profiles(value: &Value) -> Vec<LocalServerBackupProfile> {
    let Some(entries) = value
        .get("backup")
        .and_then(|backup| backup.get("profiles"))
        .and_then(Value::as_object)
    else {
        return Vec::new();
    };

    let mut profiles = entries
        .iter()
        .map(|(name, entry)| LocalServerBackupProfile {
            name: name.clone(),
            base: entry
                .get("base")
                .and_then(Value::as_str)
                .map(|value| value.to_string()),
            replace_targets: entry
                .get("replace_targets")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            targets: read_backup_profile_targets(entry),
        })
        .collect::<Vec<_>>();
    profiles.sort_by(|left, right| left.name.cmp(&right.name));
    profiles
}

fn read_backup_profile_targets(value: &Value) -> Vec<String> {
    match value.get("targets") {
        Some(Value::Array(entries)) => entries
            .iter()
            .filter_map(Value::as_str)
            .map(|entry| entry.to_string())
            .collect(),
        Some(Value::Object(entries)) => {
            let mut targets = entries.keys().cloned().collect::<Vec<_>>();
            targets.sort();
            targets
        }
        _ => Vec::new(),
    }
}

fn read_backup_schedule(value: &Value) -> Vec<LocalServerBackupScheduleEntry> {
    value
        .get("backup")
        .and_then(|backup| backup.get("schedule"))
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    let schedule_entry = entry.as_array()?;
                    let profile = schedule_entry.first()?.as_str()?.to_string();
                    let max_age = schedule_entry.get(1).and_then(Value::as_i64).or_else(|| {
                        schedule_entry
                            .get(1)
                            .and_then(Value::as_u64)
                            .and_then(|value| i64::try_from(value).ok())
                    })?;
                    let age_unit = schedule_entry.get(2)?.as_str()?.to_string();

                    Some(LocalServerBackupScheduleEntry {
                        profile,
                        max_age,
                        age_unit,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn read_mounts(value: &Value) -> Vec<LocalServerMount> {
    value
        .get("mounts")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .map(|entry| LocalServerMount {
                    source: entry
                        .get("source")
                        .and_then(Value::as_str)
                        .map(|source| source.to_string()),
                    target: entry
                        .get("target")
                        .and_then(Value::as_str)
                        .map(|target| target.to_string()),
                    mode: entry
                        .get("mode")
                        .and_then(Value::as_str)
                        .map(|mode| mode.to_string()),
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::read_server_details;
    use std::fs;

    #[test]
    fn reads_core_server_metadata() {
        let temp_path = std::env::temp_dir().join(format!(
            "alphagsm-server-details-{}.json",
            std::process::id()
        ));
        fs::write(
            &temp_path,
            r#"{
                "module":"minecraft.vanilla",
                "runtime":"docker",
                "runtime_family":"java",
                "dir":"/srv/mymc",
                "exe_name":"server.jar",
                "container_name":"alphagsm-mymc",
                "image":"ghcr.io/sectoralpha/test",
                "network_mode":"bridge",
                "stop_mode":"exec-console",
                "version":"1.21.5",
                "port":25565,
                "queryport":25566,
                "backupfiles":["world","server.properties"],
                "backup":{
                    "profiles":{
                        "default":{"targets":["world","server.properties"]},
                        "config-only":{"targets":{"server.properties":true},"replace_targets":true}
                    },
                    "schedule":[["default",30,"days"],["config-only",12,"hours"]]
                },
                "ports":[{"host":25565,"container":25565,"protocol":"tcp"}],
                "mounts":[{"source":"/srv/mymc","target":"/srv/server","mode":"rw"}]
            }"#,
        )
        .expect("failed to write datastore");

        let details = read_server_details(&temp_path).expect("failed to read server details");

        assert_eq!(details.id, temp_path.file_stem().unwrap().to_string_lossy());
        assert_eq!(details.module.as_deref(), Some("minecraft.vanilla"));
        assert_eq!(details.runtime_backend, "docker");
        assert_eq!(details.primary_port, Some(25565));
        assert_eq!(details.query_port, Some(25566));
        assert_eq!(details.ports.len(), 1);
        assert_eq!(details.mounts.len(), 1);
        assert_eq!(details.backup_files, vec!["world", "server.properties"]);
        assert_eq!(details.backup_profiles.len(), 2);
        assert_eq!(details.backup_profiles[0].name, "config-only");
        assert_eq!(
            details.backup_profiles[0].targets,
            vec!["server.properties"]
        );
        assert_eq!(details.backup_schedule.len(), 2);
        assert_eq!(details.backup_schedule[0].profile, "default");

        let _ = fs::remove_file(temp_path);
    }
}
