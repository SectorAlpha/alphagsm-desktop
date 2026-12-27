use serde::Serialize;
use std::fs;
use std::io::{self, Read};
use std::path::Path;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndexedServer {
    pub id: String,
    pub path: String,
    pub module: Option<String>,
    /// The definition exists but AlphaGSM can't read it either: not openable or not a JSON object.
    pub corrupt: bool,
}

const MAX_DEFINITION_METADATA_BYTES: u64 = 1024 * 1024;

/// Returns the module and whether the definition is corrupt.
fn read_definition(path: &Path) -> (Option<String>, bool) {
    let mut bytes = Vec::new();
    let read = fs::File::open(path).and_then(|file| {
        file.take(MAX_DEFINITION_METADATA_BYTES + 1)
            .read_to_end(&mut bytes)
    });
    if read.is_err() {
        return (None, true);
    }
    // Too large to inspect here; that alone says nothing about its contents.
    if bytes.len() > MAX_DEFINITION_METADATA_BYTES as usize {
        return (None, false);
    }
    match serde_json::from_slice::<serde_json::Value>(&bytes) {
        Ok(metadata) if metadata.is_object() => (module_name(&metadata), false),
        _ => (None, true),
    }
}

fn module_name(metadata: &serde_json::Value) -> Option<String> {
    let module = metadata.get("module")?.as_str()?;
    if module.len() > 128 || module.chars().any(char::is_control) {
        return None;
    }
    let module = module.trim();
    (!module.is_empty()).then(|| module.to_string())
}

pub fn index_servers(directory: &Path) -> io::Result<Vec<IndexedServer>> {
    let mut servers = Vec::new();

    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(servers),
        Err(error) => return Err(error),
    };

    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
            continue;
        }

        let Some(id) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        // Secret stores and hidden metadata share the server definition directory.
        if id.starts_with('.') || id.to_ascii_lowercase().ends_with(".secrets") {
            continue;
        }
        let (module, corrupt) = match fs::metadata(&path) {
            Ok(metadata) if metadata.is_file() => read_definition(&path),
            Ok(_) => continue,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => (None, true),
        };

        servers.push(IndexedServer {
            id: id.to_string(),
            path: path.to_string_lossy().into_owned(),
            module,
            corrupt,
        });
    }

    servers.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(servers)
}

#[cfg(test)]
mod tests {
    use super::index_servers;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct ServerDirectory(PathBuf);

    impl ServerDirectory {
        fn new() -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "alphagsm-server-index-{}-{unique}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn json(&self, name: &str) {
            fs::write(
                self.0.join(name),
                r#"{"module":"teamfortress2","name":"Test server"}"#,
            )
            .unwrap();
        }

        fn ids(&self) -> Vec<String> {
            index_servers(&self.0)
                .unwrap()
                .into_iter()
                .map(|server| server.id)
                .collect()
        }
    }

    impl Drop for ServerDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn excludes_secret_sidecars_without_excluding_dotted_server_ids() {
        let directory = ServerDirectory::new();
        for name in [
            "tf2-acceptance.json",
            "foo.bar.json",
            "secrets.friday.json",
            "tf2-acceptance.secrets.json",
            "foo.SECRETS.json",
            "bar.SeCrEtS.json",
        ] {
            directory.json(name);
        }

        assert_eq!(
            directory.ids(),
            vec!["foo.bar", "secrets.friday", "tf2-acceptance"]
        );
    }

    #[test]
    fn excludes_hidden_metadata_and_non_file_entries() {
        let directory = ServerDirectory::new();
        for name in ["friday.json", ".hidden.json", "..sidecar.json"] {
            directory.json(name);
        }
        fs::create_dir_all(directory.0.join(".provenance")).unwrap();
        directory.json(".provenance/friday.installation.json");
        fs::create_dir_all(directory.0.join("not-a-server.json")).unwrap();
        fs::write(directory.0.join("notes.txt"), "fixture").unwrap();

        assert_eq!(directory.ids(), vec!["friday"]);
    }

    #[test]
    fn exposes_only_module_metadata_from_main_definitions() {
        let directory = ServerDirectory::new();
        fs::write(directory.0.join("friday.legacy.json"),
            r#"{"module":"teamfortress2","serverpassword":"private-fixture-marker","other":{"token":"private-fixture-marker"}}"#).unwrap();
        fs::write(
            directory.0.join("friday.legacy.secrets.json"),
            r#"{"module":"secret-sidecar-module","serverpassword":"private-fixture-marker"}"#,
        )
        .unwrap();
        directory.json(".hidden.json");

        let servers = index_servers(&directory.0).unwrap();
        assert_eq!(servers.len(), 1);
        let metadata = serde_json::to_value(&servers[0]).unwrap();
        assert_eq!(metadata["id"], "friday.legacy");
        assert_eq!(metadata["module"], "teamfortress2");
        assert!(!metadata.to_string().contains("private-fixture-marker"));
        assert!(!metadata.to_string().contains("secret-sidecar-module"));
    }

    #[test]
    fn keeps_corrupt_and_oversized_definitions_visible_without_module_metadata() {
        let directory = ServerDirectory::new();
        fs::write(directory.0.join("corrupt.json"), "{broken JSON").unwrap();
        fs::write(
            directory.0.join("large.legacy.json"),
            serde_json::json!({
                "module": "teamfortress2", "padding": "x".repeat(1024 * 1024)
            })
            .to_string(),
        )
        .unwrap();

        let servers = index_servers(&directory.0).unwrap();
        assert_eq!(
            servers
                .iter()
                .map(|server| server.id.as_str())
                .collect::<Vec<_>>(),
            vec!["corrupt", "large.legacy"]
        );
        // A large definition is merely not inspected; broken JSON is unreadable.
        assert_eq!(
            servers.iter().map(|server| server.corrupt).collect::<Vec<_>>(),
            vec![true, false]
        );
        for server in servers {
            assert!(serde_json::to_value(server).unwrap()["module"].is_null());
        }
    }

    #[test]
    fn marks_only_unreadable_definitions_corrupt_and_keeps_healthy_ones() {
        let directory = ServerDirectory::new();
        directory.json("healthy.json");
        fs::write(directory.0.join("array.json"), "[]").unwrap();
        fs::write(directory.0.join("bytes.json"), [0xff, 0xfe, 0x00]).unwrap();
        fs::write(directory.0.join("empty.json"), "").unwrap();
        fs::write(directory.0.join("bare.json"), "{}").unwrap();

        let servers = index_servers(&directory.0).unwrap();
        assert_eq!(
            servers
                .iter()
                .map(|server| (server.id.as_str(), server.corrupt))
                .collect::<Vec<_>>(),
            vec![
                ("array", true),
                ("bare", false),
                ("bytes", true),
                ("empty", true),
                ("healthy", false)
            ]
        );
    }

    #[test]
    fn rejects_non_string_empty_control_and_oversized_module_values() {
        let directory = ServerDirectory::new();
        for (id, module) in [
            ("number", serde_json::json!(42)),
            ("object", serde_json::json!({"id":"teamfortress2"})),
            ("blank", serde_json::json!("   ")),
            (
                "control",
                serde_json::json!("teamfortress2\nprivate-fixture-marker"),
            ),
            ("long", serde_json::json!("x".repeat(129))),
            ("null", serde_json::Value::Null),
        ] {
            fs::write(
                directory.0.join(format!("{id}.json")),
                serde_json::json!({"module":module}).to_string(),
            )
            .unwrap();
        }
        fs::write(directory.0.join("missing.json"), "{}").unwrap();
        let servers = index_servers(&directory.0).unwrap();
        assert_eq!(servers.len(), 7);
        for server in servers {
            assert!(serde_json::to_value(server).unwrap()["module"].is_null());
        }
    }
}
