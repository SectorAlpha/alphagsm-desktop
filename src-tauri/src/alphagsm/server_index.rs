use serde::Serialize;
use std::fs;
use std::io;
use std::path::Path;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndexedServer {
    pub id: String,
    pub path: String,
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
        if id.starts_with('.') || id.to_ascii_lowercase().ends_with(".secrets") || !path.is_file() {
            continue;
        }

        servers.push(IndexedServer {
            id: id.to_string(),
            path: path.to_string_lossy().into_owned(),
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
}
