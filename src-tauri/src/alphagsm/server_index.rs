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
        if !path.is_file() {
            continue;
        }

        if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
            continue;
        }

        let Some(id) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };

        servers.push(IndexedServer {
            id: id.to_string(),
            path: path.to_string_lossy().into_owned(),
        });
    }

    servers.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(servers)
}
