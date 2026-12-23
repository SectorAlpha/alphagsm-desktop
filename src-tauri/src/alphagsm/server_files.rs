use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::{self, Seek, Write};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use zip::read::ZipArchive;
use zip::write::SimpleFileOptions as FileOptions;
use zip::{CompressionMethod, ZipWriter};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerFileEntry {
    pub name: String,
    pub path: String,
    pub entry_type: String,
    pub size_bytes: Option<u64>,
    pub modified_at_unix_ms: Option<u128>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerFileListing {
    pub root_path: String,
    pub current_path: String,
    pub parent_path: Option<String>,
    pub entries: Vec<LocalServerFileEntry>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerFileContent {
    pub name: String,
    pub path: String,
    pub content: Option<String>,
    pub editable: bool,
    pub size_bytes: u64,
    pub modified_at_unix_ms: Option<u128>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerFileOperationResult {
    pub path: String,
    pub entry_type: String,
    pub message: String,
}

pub fn archive_server_path(
    root_path: &Path,
    source_path: &str,
    destination_path: &str,
) -> io::Result<LocalServerFileOperationResult> {
    let canonical_root = canonicalize_root(root_path)?;
    let (canonical_source_path, relative_source_path) =
        resolve_existing_path(&canonical_root, Some(source_path))?;
    let (canonical_destination_path, relative_destination_path) =
        resolve_create_target_path(&canonical_root, destination_path)?;

    if relative_source_path.as_os_str().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Archiving the server root is not allowed.",
        ));
    }

    // create_new never follows or truncates a file or symlink already at the name:
    // the game process can write into this folder.
    let archive_file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&canonical_destination_path)?;
    let mut archive = ZipWriter::new(archive_file);
    let options = FileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o755);

    if canonical_source_path.is_dir() {
        write_directory_to_archive(
            &mut archive,
            &canonical_root,
            &canonical_source_path,
            options,
        )?;
    } else {
        write_file_to_archive(
            &mut archive,
            &canonical_root,
            &canonical_source_path,
            options,
        )?;
    }

    archive.finish().map_err(zip_error)?;

    let entry_type = if canonical_source_path.is_dir() {
        "directory"
    } else {
        "file"
    };

    Ok(LocalServerFileOperationResult {
        path: to_display_path(&relative_destination_path),
        entry_type: "file".to_string(),
        message: format!(
            "Archived {} {} to {}.",
            entry_type,
            to_display_path(&relative_source_path),
            to_display_path(&relative_destination_path)
        ),
    })
}

pub fn extract_server_archive(
    root_path: &Path,
    archive_path: &str,
    destination_path: Option<&str>,
) -> io::Result<LocalServerFileOperationResult> {
    let canonical_root = canonicalize_root(root_path)?;
    let (canonical_archive_path, relative_archive_path) =
        resolve_existing_path(&canonical_root, Some(archive_path))?;

    if !canonical_archive_path.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Requested archive path is not a file.",
        ));
    }

    let (canonical_destination_root, relative_destination_root) =
        resolve_extract_destination_path(&canonical_root, destination_path)?;

    let archive_file = fs::File::open(&canonical_archive_path)?;
    let mut archive = ZipArchive::new(archive_file).map_err(zip_error)?;

    let mut planned = Vec::new();
    let mut planned_paths = HashMap::new();
    // Validate every destination before creating any extracted files. A
    // later entry must not follow an existing game-folder link outside root.
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(zip_error)?;
        let enclosed_name = entry.enclosed_name().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Archive entry escapes the server root.",
            )
        })?;
        let normalized_entry_path =
            normalize_relative_path(Some(&enclosed_name.to_string_lossy()))?;
        if normalized_entry_path.as_os_str().is_empty() {
            continue;
        }

        let target_path = canonical_destination_root.join(&normalized_entry_path);
        ensure_archive_target(&canonical_root, &target_path)?;
        if planned_paths
            .insert(normalized_entry_path.clone(), entry.is_dir())
            .is_some()
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Archive contains a duplicate extraction path.",
            ));
        }
        planned.push((index, normalized_entry_path, entry.is_dir()));
    }

    for (_, relative_path, _) in &planned {
        for parent in relative_path.ancestors().skip(1) {
            if planned_paths.get(parent) == Some(&false) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Archive file conflicts with an extraction directory.",
                ));
            }
        }
    }

    for (index, relative_path, is_directory) in planned {
        let target_path = canonical_destination_root.join(relative_path);
        // Recheck filesystem state immediately before each creation as well.
        ensure_archive_target(&canonical_root, &target_path)?;
        if is_directory {
            fs::create_dir_all(&target_path)?;
            ensure_canonical_within_root(&canonical_root, &target_path)?;
            continue;
        }

        if let Some(parent) = target_path.parent() {
            fs::create_dir_all(parent)?;
            ensure_canonical_within_root(&canonical_root, parent)?;
        }

        let mut entry = archive.by_index(index).map_err(zip_error)?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target_path)?;
        io::copy(&mut entry, &mut output)?;
    }

    let destination_display_path = to_display_path(&relative_destination_root);
    let destination_label = if destination_display_path.is_empty() {
        "the current path".to_string()
    } else {
        destination_display_path.clone()
    };

    Ok(LocalServerFileOperationResult {
        path: destination_display_path,
        entry_type: "directory".to_string(),
        message: format!(
            "Extracted archive {} into {}.",
            to_display_path(&relative_archive_path),
            destination_label
        ),
    })
}

fn ensure_archive_target(canonical_root: &Path, target: &Path) -> io::Result<()> {
    match fs::symlink_metadata(target) {
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "Archive extraction would overwrite an existing path.",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let mut ancestor = target.parent();
    while let Some(path) = ancestor {
        match fs::symlink_metadata(path) {
            Ok(metadata) => {
                ensure_canonical_within_root(canonical_root, path)?;
                if !metadata.is_dir() {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "Archive extraction requires an existing directory inside the server root.",
                    ));
                }
                return Ok(());
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => ancestor = path.parent(),
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Archive extraction destination could not be verified.",
    ))
}

pub fn move_server_path(
    root_path: &Path,
    source_path: &str,
    destination_path: &str,
) -> io::Result<LocalServerFileOperationResult> {
    let canonical_root = canonicalize_root(root_path)?;
    let (canonical_source_path, relative_source_path) =
        resolve_existing_path(&canonical_root, Some(source_path))?;
    let normalized_destination_path = normalize_relative_path(Some(destination_path))?;

    if relative_source_path.as_os_str().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Moving the server root is not allowed.",
        ));
    }

    if normalized_destination_path.as_os_str().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Destination file path is required.",
        ));
    }

    if normalized_destination_path == relative_source_path {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Source and destination paths must be different.",
        ));
    }

    if normalized_destination_path.starts_with(&relative_source_path) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Cannot move a directory into itself.",
        ));
    }

    let destination_parent_relative = normalized_destination_path
        .parent()
        .map(|value| value.to_path_buf())
        .unwrap_or_default();
    let destination_name = normalized_destination_path.file_name().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Destination file path is required.",
        )
    })?;
    let canonical_destination_parent = ensure_canonical_within_root(
        &canonical_root,
        &canonical_root.join(&destination_parent_relative),
    )?;

    if !canonical_destination_parent.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Target path is not a directory.",
        ));
    }

    let canonical_destination_path = canonical_destination_parent.join(destination_name);
    if canonical_destination_path.exists() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Requested file path already exists.",
        ));
    }

    let entry_type = if canonical_source_path.is_dir() {
        "directory"
    } else {
        "file"
    };

    fs::rename(&canonical_source_path, &canonical_destination_path)?;

    Ok(LocalServerFileOperationResult {
        path: to_display_path(&normalized_destination_path),
        entry_type: entry_type.to_string(),
        message: format!(
            "Moved {} {} to {}.",
            entry_type,
            to_display_path(&relative_source_path),
            to_display_path(&normalized_destination_path)
        ),
    })
}

fn write_directory_to_archive<W: Write + Seek>(
    archive: &mut ZipWriter<W>,
    canonical_root: &Path,
    canonical_path: &Path,
    options: FileOptions,
) -> io::Result<()> {
    let relative_path = canonical_path
        .strip_prefix(canonical_root)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error.to_string()))?;
    let display_path = to_display_path(relative_path);
    if !display_path.is_empty() {
        archive
            .add_directory(format!("{display_path}/"), options)
            .map_err(zip_error)?;
    }

    let mut entries = fs::read_dir(canonical_path)?
        .filter_map(|entry| entry.ok())
        .collect::<Vec<_>>();
    entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_lowercase());

    for entry in entries {
        let path = entry.path();
        // file_type does not follow symlinks. A link planted by the game process
        // must not pull files from outside the server folder into the archive.
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            write_directory_to_archive(archive, canonical_root, &path, options)?;
        } else if file_type.is_file() {
            write_file_to_archive(archive, canonical_root, &path, options)?;
        }
    }

    Ok(())
}

fn write_file_to_archive<W: Write + Seek>(
    archive: &mut ZipWriter<W>,
    canonical_root: &Path,
    canonical_path: &Path,
    options: FileOptions,
) -> io::Result<()> {
    let relative_path = canonical_path
        .strip_prefix(canonical_root)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error.to_string()))?;
    archive
        .start_file(to_display_path(relative_path), options)
        .map_err(zip_error)?;
    let mut source_file = fs::File::open(canonical_path)?;
    io::copy(&mut source_file, archive)?;
    Ok(())
}

fn resolve_extract_destination_path(
    canonical_root: &Path,
    destination_path: Option<&str>,
) -> io::Result<(PathBuf, PathBuf)> {
    let normalized_destination_path = normalize_relative_path(destination_path)?;
    if normalized_destination_path.as_os_str().is_empty() {
        return Ok((canonical_root.to_path_buf(), PathBuf::new()));
    }

    let destination_parent_relative = normalized_destination_path
        .parent()
        .map(|value| value.to_path_buf())
        .unwrap_or_default();
    let destination_name = normalized_destination_path.file_name().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Destination directory path is required.",
        )
    })?;
    let canonical_destination_parent = ensure_canonical_within_root(
        canonical_root,
        &canonical_root.join(&destination_parent_relative),
    )?;

    if !canonical_destination_parent.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Target path is not a directory.",
        ));
    }

    let destination_path = canonical_destination_parent.join(destination_name);
    if destination_path.exists() {
        let canonical_destination_path =
            ensure_canonical_within_root(canonical_root, &destination_path)?;
        if !canonical_destination_path.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Target path is not a directory.",
            ));
        }
        return Ok((canonical_destination_path, normalized_destination_path));
    }

    fs::create_dir_all(&destination_path)?;
    Ok((destination_path, normalized_destination_path))
}

fn zip_error(error: zip::result::ZipError) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error.to_string())
}

pub fn read_server_files(
    root_path: &Path,
    relative_path: Option<&str>,
) -> io::Result<LocalServerFileListing> {
    let canonical_root = canonicalize_root(root_path)?;
    let (canonical_directory, current_relative_path) =
        resolve_existing_path(&canonical_root, relative_path)?;

    if !canonical_directory.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Requested file path is not a directory.",
        ));
    }

    let current_path = to_display_path(&current_relative_path);
    let parent_path = current_relative_path.parent().and_then(|parent| {
        let display = to_display_path(parent);
        if display.is_empty() {
            None
        } else {
            Some(display)
        }
    });

    let mut entries = fs::read_dir(&canonical_directory)?
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| serialize_entry(&canonical_root, entry).ok())
        .collect::<Vec<_>>();

    entries.sort_by(|left, right| {
        let left_directory = left.entry_type == "directory";
        let right_directory = right.entry_type == "directory";
        right_directory
            .cmp(&left_directory)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });

    Ok(LocalServerFileListing {
        root_path: canonical_root.to_string_lossy().into_owned(),
        current_path,
        parent_path,
        entries,
    })
}

pub fn read_server_file_content(
    root_path: &Path,
    relative_path: &str,
) -> io::Result<LocalServerFileContent> {
    let canonical_root = canonicalize_root(root_path)?;
    let (canonical_file, relative_file_path) =
        resolve_existing_path(&canonical_root, Some(relative_path))?;

    if !canonical_file.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Requested file path is not a file.",
        ));
    }

    let metadata = fs::metadata(&canonical_file)?;
    let content = fs::read_to_string(&canonical_file).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Requested file could not be read as UTF-8 text: {error}"),
        )
    })?;

    Ok(LocalServerFileContent {
        name: canonical_file
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: to_display_path(&relative_file_path),
        content: Some(content),
        editable: true,
        size_bytes: metadata.len(),
        modified_at_unix_ms: metadata
            .modified()
            .ok()
            .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis()),
    })
}

pub fn create_server_directory(
    root_path: &Path,
    parent_path: Option<&str>,
    name: &str,
) -> io::Result<LocalServerFileOperationResult> {
    let canonical_root = canonicalize_root(root_path)?;
    let normalized_parent = normalize_relative_path(parent_path)?;
    let directory_name = normalize_single_segment(name)?;
    let parent_directory =
        ensure_canonical_within_root(&canonical_root, &canonical_root.join(&normalized_parent))?;

    if !parent_directory.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Target path is not a directory.",
        ));
    }

    let target_relative_path = if normalized_parent.as_os_str().is_empty() {
        PathBuf::from(&directory_name)
    } else {
        normalized_parent.join(&directory_name)
    };
    let target_path = parent_directory.join(&directory_name);

    if target_path.exists() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Requested file path already exists.",
        ));
    }

    fs::create_dir(&target_path)?;

    Ok(LocalServerFileOperationResult {
        path: to_display_path(&target_relative_path),
        entry_type: "directory".to_string(),
        message: format!(
            "Created directory {}.",
            to_display_path(&target_relative_path)
        ),
    })
}

pub fn create_server_file(
    root_path: &Path,
    relative_path: &str,
    content: &str,
) -> io::Result<LocalServerFileOperationResult> {
    let canonical_root = canonicalize_root(root_path)?;
    let (target_path, relative_target_path) =
        resolve_create_target_path(&canonical_root, relative_path)?;

    // create_new refuses any existing name, including a dangling symlink that
    // exists() reports as missing and fs::write would follow outside the folder.
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target_path)
        .map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                io::Error::new(io::ErrorKind::AlreadyExists, "Requested file path already exists.")
            } else {
                error
            }
        })?;
    file.write_all(content.as_bytes())?;

    Ok(LocalServerFileOperationResult {
        path: to_display_path(&relative_target_path),
        entry_type: "file".to_string(),
        message: format!("Created file {}.", to_display_path(&relative_target_path)),
    })
}

pub fn update_server_file(
    root_path: &Path,
    relative_path: &str,
    content: &str,
) -> io::Result<LocalServerFileOperationResult> {
    let canonical_root = canonicalize_root(root_path)?;
    let (canonical_file, relative_file_path) =
        resolve_existing_path(&canonical_root, Some(relative_path))?;

    if !canonical_file.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Requested file path is not a file.",
        ));
    }

    fs::write(&canonical_file, content)?;

    Ok(LocalServerFileOperationResult {
        path: to_display_path(&relative_file_path),
        entry_type: "file".to_string(),
        message: format!("Saved file {}.", to_display_path(&relative_file_path)),
    })
}

pub fn upload_server_file(
    root_path: &Path,
    target_path: Option<&str>,
    file_name: &str,
    content: &str,
) -> io::Result<LocalServerFileOperationResult> {
    let normalized_target_path = normalize_relative_path(target_path)?;
    let normalized_file_name = normalize_single_segment(file_name)?;
    let relative_file_path = if normalized_target_path.as_os_str().is_empty() {
        PathBuf::from(&normalized_file_name)
    } else {
        normalized_target_path.join(&normalized_file_name)
    };

    create_server_file(root_path, &to_display_path(&relative_file_path), content).map(|_| {
        LocalServerFileOperationResult {
            path: to_display_path(&relative_file_path),
            entry_type: "file".to_string(),
            message: format!("Uploaded file {}.", to_display_path(&relative_file_path)),
        }
    })
}

pub fn delete_server_path(
    root_path: &Path,
    relative_path: &str,
) -> io::Result<LocalServerFileOperationResult> {
    let canonical_root = canonicalize_root(root_path)?;
    let (canonical_path, relative_target_path) =
        resolve_existing_path(&canonical_root, Some(relative_path))?;

    if relative_target_path.as_os_str().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Deleting the server root is not allowed.",
        ));
    }

    let entry_type = if canonical_path.is_dir() {
        fs::remove_dir_all(&canonical_path)?;
        "directory"
    } else {
        fs::remove_file(&canonical_path)?;
        "file"
    };

    Ok(LocalServerFileOperationResult {
        path: to_display_path(&relative_target_path),
        entry_type: entry_type.to_string(),
        message: format!(
            "Deleted {} {}.",
            entry_type,
            to_display_path(&relative_target_path)
        ),
    })
}

fn canonicalize_root(root_path: &Path) -> io::Result<PathBuf> {
    let canonical_root = fs::canonicalize(root_path)?;
    if !canonical_root.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Server root path is not a directory.",
        ));
    }
    Ok(canonical_root)
}

fn ensure_canonical_within_root(canonical_root: &Path, candidate: &Path) -> io::Result<PathBuf> {
    let canonical_candidate = fs::canonicalize(candidate)?;
    if !canonical_candidate.starts_with(canonical_root) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Requested file path escapes the server root.",
        ));
    }
    Ok(canonical_candidate)
}

fn resolve_existing_path(
    canonical_root: &Path,
    relative_path: Option<&str>,
) -> io::Result<(PathBuf, PathBuf)> {
    let normalized_relative_path = normalize_relative_path(relative_path)?;
    let canonical_path = ensure_canonical_within_root(
        canonical_root,
        &canonical_root.join(&normalized_relative_path),
    )?;
    let current_relative_path = canonical_path
        .strip_prefix(canonical_root)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error.to_string()))?
        .to_path_buf();
    Ok((canonical_path, current_relative_path))
}

fn resolve_create_target_path(
    canonical_root: &Path,
    relative_path: &str,
) -> io::Result<(PathBuf, PathBuf)> {
    let normalized_relative_path = normalize_relative_path(Some(relative_path))?;
    if normalized_relative_path.as_os_str().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Server file path is required.",
        ));
    }

    let parent_relative_path = normalized_relative_path
        .parent()
        .map(|value| value.to_path_buf())
        .unwrap_or_default();
    let file_name = normalized_relative_path.file_name().ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidInput, "Server file path is required.")
    })?;
    let canonical_parent =
        ensure_canonical_within_root(canonical_root, &canonical_root.join(&parent_relative_path))?;

    if !canonical_parent.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Target path is not a directory.",
        ));
    }

    Ok((canonical_parent.join(file_name), normalized_relative_path))
}

fn normalize_relative_path(relative_path: Option<&str>) -> io::Result<PathBuf> {
    let mut normalized = PathBuf::new();

    for component in Path::new(relative_path.unwrap_or_default()).components() {
        match component {
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::ParentDir => {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "Parent directory traversal is not allowed.",
                ));
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Absolute file paths are not allowed.",
                ));
            }
        }
    }

    Ok(normalized)
}

fn normalize_single_segment(value: &str) -> io::Result<String> {
    let normalized = normalize_relative_path(Some(value))?;
    if normalized.as_os_str().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Server file name is required.",
        ));
    }
    if normalized.components().count() != 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Server file name must be a single path segment.",
        ));
    }
    Ok(to_display_path(&normalized))
}

fn serialize_entry(root: &Path, entry: fs::DirEntry) -> io::Result<LocalServerFileEntry> {
    let metadata = entry.metadata()?;
    let path = entry.path();
    let relative_path = path
        .strip_prefix(root)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error.to_string()))?;

    Ok(LocalServerFileEntry {
        name: entry.file_name().to_string_lossy().into_owned(),
        path: to_display_path(relative_path),
        entry_type: if metadata.is_dir() {
            "directory".to_string()
        } else {
            "file".to_string()
        },
        size_bytes: if metadata.is_file() {
            Some(metadata.len())
        } else {
            None
        },
        modified_at_unix_ms: metadata
            .modified()
            .ok()
            .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis()),
    })
}

fn to_display_path(path: &Path) -> String {
    path.components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    use super::{
        archive_server_path, create_server_directory, create_server_file, delete_server_path,
        extract_server_archive, move_server_path, read_server_file_content, read_server_files,
        update_server_file, upload_server_file,
    };
    use std::fs;

    #[cfg(unix)]
    fn link_test_folders(name: &str) -> (std::path::PathBuf, std::path::PathBuf, std::path::PathBuf) {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let temporary = std::env::temp_dir().join(format!("alphagsm-{name}-{}-{unique}", std::process::id()));
        let root = temporary.join("server");
        let outside = temporary.join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        (temporary, root, outside)
    }

    #[test]
    #[cfg(unix)]
    fn archiving_skips_symlinks_planted_inside_the_server_folder() {
        use std::os::unix::fs::symlink;
        let (temporary, root, outside) = link_test_folders("archive-link");
        fs::write(outside.join("id_ed25519"), "PRIVATE KEY").unwrap();
        fs::create_dir_all(root.join("world")).unwrap();
        fs::write(root.join("world/level.dat"), "level").unwrap();
        symlink(&outside, root.join("world/keys")).unwrap();
        symlink(outside.join("id_ed25519"), root.join("world/key-file")).unwrap();

        archive_server_path(&root, "world", "world.zip").expect("archive");
        let archive = zip::ZipArchive::new(fs::File::open(root.join("world.zip")).unwrap()).unwrap();
        let names: Vec<String> = archive.file_names().map(|name| name.unwrap().to_string()).collect();
        assert!(names.contains(&"world/level.dat".to_string()), "{names:?}");
        assert!(names.iter().all(|name| !name.contains("keys") && !name.contains("key-file")), "{names:?}");
        fs::remove_dir_all(temporary).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn creating_or_archiving_never_writes_through_a_planted_symlink() {
        use std::os::unix::fs::symlink;
        let (temporary, root, outside) = link_test_folders("create-link");
        fs::write(root.join("level.dat"), "level").unwrap();
        // Dangling: exists() reports false, but fs::write would create the target.
        symlink(outside.join("autostart.desktop"), root.join("evil.desktop")).unwrap();
        assert!(create_server_file(&root, "evil.desktop", "Exec=evil").is_err());
        assert!(upload_server_file(&root, None, "evil.desktop", "Exec=evil").is_err());
        assert!(!outside.join("autostart.desktop").exists());

        fs::write(outside.join("victim.txt"), "keep").unwrap();
        symlink(outside.join("victim.txt"), root.join("level.zip")).unwrap();
        assert!(archive_server_path(&root, "level.dat", "level.zip").is_err());
        assert_eq!(fs::read_to_string(outside.join("victim.txt")).unwrap(), "keep");
        fs::remove_dir_all(temporary).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn extraction_rejects_existing_link_parents_before_writing_any_entry() {
        use std::io::Write;
        use std::os::unix::fs::symlink;
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let temporary = std::env::temp_dir().join(format!("alphagsm-extract-link-{}-{unique}", std::process::id()));
        let root = temporary.join("server");
        let outside = temporary.join("other-server");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("sentinel.txt"), "keep this server unchanged").unwrap();
        symlink(&outside, root.join("linked-folder")).unwrap();
        let mut archive = zip::ZipWriter::new(fs::File::create(root.join("files.zip")).unwrap());
        archive.start_file("safe.txt", zip::write::SimpleFileOptions::default()).unwrap();
        archive.write_all(b"safe entry before the unsafe one").unwrap();
        archive.start_file("linked-folder/escaped.txt", zip::write::SimpleFileOptions::default()).unwrap();
        archive.write_all(b"must not leave the selected server").unwrap();
        archive.finish().unwrap();

        assert!(extract_server_archive(&root, "files.zip", None).is_err());
        assert!(!root.join("safe.txt").exists());
        assert!(!outside.join("escaped.txt").exists());
        assert_eq!(fs::read_to_string(outside.join("sentinel.txt")).unwrap(), "keep this server unchanged");
        fs::remove_dir_all(temporary).unwrap();
    }

    #[test]
    fn lists_nested_server_files_without_escaping_root() {
        let temp_root =
            std::env::temp_dir().join(format!("alphagsm-server-files-{}", std::process::id()));
        let nested_dir = temp_root.join("cfg");
        fs::create_dir_all(&nested_dir).expect("failed to create nested dir");
        fs::write(temp_root.join("server.cfg"), "hostname=Alpha\n")
            .expect("failed to write root file");
        fs::write(nested_dir.join("mapcycle.txt"), "cp_badlands\n")
            .expect("failed to write nested file");

        let root_listing =
            read_server_files(&temp_root, None).expect("root listing should succeed");
        assert_eq!(root_listing.current_path, "");
        assert_eq!(root_listing.parent_path, None);
        assert_eq!(root_listing.entries.len(), 2);
        assert_eq!(root_listing.entries[0].entry_type, "directory");
        assert_eq!(root_listing.entries[0].path, "cfg");

        let nested_listing =
            read_server_files(&temp_root, Some("cfg")).expect("nested listing should succeed");
        assert_eq!(nested_listing.current_path, "cfg");
        assert_eq!(nested_listing.parent_path, None);
        assert_eq!(nested_listing.entries[0].path, "cfg/mapcycle.txt");

        let escape_attempt = read_server_files(&temp_root, Some("../etc"));
        assert!(escape_attempt.is_err());

        let _ = fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn manages_local_server_files_inside_root() {
        let temp_root = std::env::temp_dir().join(format!(
            "alphagsm-server-file-mutations-{}",
            std::process::id()
        ));
        let cfg_dir = temp_root.join("cfg");
        fs::create_dir_all(&cfg_dir).expect("failed to create cfg dir");
        fs::write(cfg_dir.join("server.cfg"), "hostname=Alpha\n")
            .expect("failed to seed config file");

        let created_directory =
            create_server_directory(&temp_root, Some("cfg"), "extra").expect("create dir");
        assert_eq!(created_directory.path, "cfg/extra");

        let created_file =
            create_server_file(&temp_root, "cfg/extra/motd.txt", "Welcome\n").expect("create file");
        assert_eq!(created_file.path, "cfg/extra/motd.txt");

        let read_file =
            read_server_file_content(&temp_root, "cfg/extra/motd.txt").expect("read file");
        assert_eq!(read_file.content.as_deref(), Some("Welcome\n"));

        let updated_file =
            update_server_file(&temp_root, "cfg/extra/motd.txt", "Updated\n").expect("update file");
        assert_eq!(updated_file.message, "Saved file cfg/extra/motd.txt.");

        let uploaded_file = upload_server_file(&temp_root, Some("cfg"), "upload.txt", "Uploaded\n")
            .expect("upload file");
        assert_eq!(uploaded_file.path, "cfg/upload.txt");

        let moved_file = move_server_path(&temp_root, "cfg/upload.txt", "cfg/upload-renamed.txt")
            .expect("move file");
        assert_eq!(moved_file.path, "cfg/upload-renamed.txt");
        assert_eq!(
            moved_file.message,
            "Moved file cfg/upload.txt to cfg/upload-renamed.txt."
        );

        let moved_directory =
            move_server_path(&temp_root, "cfg/extra", "extra").expect("move directory");
        assert_eq!(moved_directory.path, "extra");
        assert_eq!(
            moved_directory.message,
            "Moved directory cfg/extra to extra."
        );

        let archived_directory =
            archive_server_path(&temp_root, "cfg", "cfg.zip").expect("archive directory");
        assert_eq!(archived_directory.path, "cfg.zip");

        delete_server_path(&temp_root, "cfg").expect("delete archived directory");

        let extracted_directory =
            extract_server_archive(&temp_root, "cfg.zip", None).expect("extract archive");
        assert_eq!(extracted_directory.path, "");

        let restored_file =
            read_server_file_content(&temp_root, "cfg/server.cfg").expect("read restored file");
        assert_eq!(restored_file.content.as_deref(), Some("hostname=Alpha\n"));

        let deleted_file =
            delete_server_path(&temp_root, "cfg/upload-renamed.txt").expect("delete file");
        assert_eq!(deleted_file.message, "Deleted file cfg/upload-renamed.txt.");

        let deleted_directory = delete_server_path(&temp_root, "extra").expect("delete directory");
        assert_eq!(deleted_directory.message, "Deleted directory extra.");

        let _ = fs::remove_dir_all(&temp_root);
    }
}
