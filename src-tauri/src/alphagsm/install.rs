use super::config::write_config_file;
use super::console::resolve_alphagsm_executable;
use super::discovery::{
    desktop_install_root, resolve_config_paths, DiscoveryContext, SETUP_MARKER,
};
use super::runtime_paths::runtime_pack_directories;
use super::setup_checks::{inspect_local_setup_with_context, SetupCheckId, SetupCheckState};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_PACK_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const DISK_MARGIN: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstallLocalAlphaGsmResult {
    pub success: bool,
    pub source_root: String,
    pub install_root: String,
    pub system_config_path: String,
    pub command_preview: String,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuntimeManifest {
    schema_version: u32,
    packs: Vec<RuntimePack>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuntimePack {
    target: String,
    version: String,
    archive: String,
    sha256: String,
    archive_bytes: u64,
    unpacked_bytes: u64,
    #[serde(default)]
    desktop_patches: Vec<String>,
    entry_points: RuntimeEntryPoints,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuntimeEntryPoints {
    cli: String,
    python: String,
    catalog: String,
}

pub fn install_local_alphagsm(resources: &Path) -> Result<InstallLocalAlphaGsmResult, String> {
    install_local_alphagsm_with_progress(resources, &mut |_| {})
}

/// The command layer owns the single shared setup operation and forwards these
/// actual phases through the normal job event stream.
pub fn install_local_alphagsm_with_progress(
    resources: &Path,
    progress: &mut dyn FnMut(&str),
) -> Result<InstallLocalAlphaGsmResult, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    install_with_progress(&context, Some(resources), progress)
}

#[cfg(test)]
fn install_with_context(
    context: &DiscoveryContext,
    resources: Option<&Path>,
) -> Result<InstallLocalAlphaGsmResult, String> {
    install_with_progress(context, resources, &mut |_| {})
}

fn install_with_progress(
    context: &DiscoveryContext,
    resources: Option<&Path>,
    progress: &mut dyn FnMut(&str),
) -> Result<InstallLocalAlphaGsmResult, String> {
    progress("Preparing server software");
    let base = desktop_install_root(context);
    if let Some(executable) = resolve_alphagsm_executable(context) {
        let paths = resolve_config_paths(context);
        let report = inspect_local_setup_with_context(context, None)?;
        let ready = [SetupCheckId::Runtime, SetupCheckId::Catalog]
            .iter()
            .all(|id| {
                report
                    .checks
                    .iter()
                    .any(|check| check.id == *id && check.state == SetupCheckState::Ready)
            });
        if ready {
            let source = paths.alphagsm_root.as_deref().unwrap_or(&base);
            let mut reused = result(
                &base,
                source,
                &executable,
                format!(
                    "Using existing local AlphaGSM executable at {}",
                    executable.display()
                ),
            );
            if let Some(config) = paths.system_config_path {
                reused.system_config_path = config.display().to_string();
            }
            return Ok(reused);
        }
        if paths
            .alphagsm_root
            .as_ref()
            .is_some_and(|root| !root.starts_with(&base))
        {
            return Err("The existing AlphaGSM installation cannot run its CLI, helpers or catalog. Repair that installation or choose another configured location; your files have been preserved.".into());
        }
    }
    let (directory, pack) = resolve_runtime_pack(context, resources)?;
    let archive = directory.join(&pack.archive);
    let metadata =
        fs::metadata(&archive).map_err(|error| format!("Runtime pack is missing: {error}"))?;
    if metadata.len() != pack.archive_bytes || sha256_hex(&archive)? != pack.sha256 {
        return Err(
            "Runtime pack checksum verification failed. Reinstall the desktop app and retry setup."
                .into(),
        );
    }
    let parent = existing_parent(&base)?;
    check_disk_space(available_space(parent)?, pack.unpacked_bytes)?;
    fs::create_dir_all(base.join("runtimes")).map_err(|error| error.to_string())?;
    // Every retry gets a new sibling staging folder. Interrupted folders are
    // never discoverable and config, credentials and games are never replaced.
    let staging = unique_directory(&base, ".runtime-staging")?;
    let outcome = (|| {
        progress("Fetching server software files");
        extract_pack(&archive, &staging, &pack)?;
        progress("Verifying server software");
        smoke_test(&staging, &pack, context)?;
        fs::write(staging.join(".desktop-runtime.json"), serde_json::json!({
            "schemaVersion":1,"target":pack.target,"version":pack.version,"sha256":pack.sha256, "desktopPatches":pack.desktop_patches
        }).to_string()).map_err(|error| error.to_string())?;
        let version_name = format!("{}-{}", pack.sha256, unique_stamp()?);
        let version_root = base.join("runtimes").join(&version_name);
        fs::rename(&staging, &version_root).map_err(|error| error.to_string())?;
        ensure_template_config(&base, &version_root)?;
        let mut installed_context = context.clone();
        if installed_context.env_system_config.is_none() {
            installed_context.env_system_config = Some(base.join("alphagsm.conf").display().to_string());
        }
        let installed_environment = super::discovery::discover_local_environment_with_context(&installed_context)
            .map_err(|error| error.to_string())?;
        fs::create_dir_all(&installed_environment.server_data_path)
            .map_err(|error| error.to_string())?;
        let pointer = base.join(format!(".runtime-current-{}.tmp", unique_stamp()?));
        fs::write(&pointer, &version_name).map_err(|error| error.to_string())?;
        atomic_replace(&pointer, &base.join(".runtime-current"))?;
        // A legacy failed bootstrap marker must not hide the verified pack.
        if base.join(SETUP_MARKER).is_file() {
            fs::remove_file(base.join(SETUP_MARKER)).map_err(|error| error.to_string())?;
        }
        let executable = version_root.join(&pack.entry_points.cli);
        let mut installed = result(
            &base,
            &version_root,
            &executable,
            format!(
                "Verified AlphaGSM runtime {} ({}) and activated it at {}",
                pack.version,
                pack.target,
                version_root.display()
            ),
        );
        if let Some(path) = installed_context.env_system_config {
            installed.system_config_path = path;
        }
        Ok(installed)
    })();
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    outcome
}

fn result(
    base: &Path,
    source: &Path,
    executable: &Path,
    stdout: String,
) -> InstallLocalAlphaGsmResult {
    InstallLocalAlphaGsmResult {
        success: true,
        source_root: source.display().to_string(),
        install_root: base.display().to_string(),
        system_config_path: base.join("alphagsm.conf").display().to_string(),
        command_preview: executable.display().to_string(),
        stdout,
        stderr: String::new(),
    }
}

fn resolve_runtime_pack(
    context: &DiscoveryContext,
    resources: Option<&Path>,
) -> Result<(PathBuf, RuntimePack), String> {
    for directory in runtime_pack_directories(context, resources) {
        let manifest_path = directory.join("manifest.json");
        if !manifest_path.is_file() {
            continue;
        }
        let manifest: RuntimeManifest =
            serde_json::from_slice(&fs::read(&manifest_path).map_err(|error| error.to_string())?)
                .map_err(|error| format!("The bundled runtime manifest is invalid: {error}"))?;
        if manifest.schema_version != 1 {
            return Err("Unsupported runtime manifest version.".into());
        }
        let target = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
        let mut matching = manifest
            .packs
            .into_iter()
            .filter(|pack| pack.target == target);
        let pack = matching
            .next()
            .ok_or_else(|| format!("No verified runtime pack is available for {target}."))?;
        if matching.next().is_some() {
            return Err("The runtime manifest has duplicate targets.".into());
        }
        validate_pack(&pack)?;
        return Ok((directory, pack));
    }
    Err("The desktop app is missing its verified private runtime pack. Reinstall the desktop app and retry setup.".into())
}

fn validate_pack(pack: &RuntimePack) -> Result<(), String> {
    if pack.sha256.len() != 64
        || !pack
            .sha256
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        || pack.version.is_empty()
        || pack.archive_bytes == 0
        || pack.archive_bytes > MAX_PACK_BYTES
        || pack.unpacked_bytes == 0
        || pack.unpacked_bytes > MAX_PACK_BYTES
    {
        return Err("Invalid runtime pack metadata.".into());
    }
    let archive = safe_relative_path(&pack.archive)?;
    if archive.components().count() != 1 {
        return Err("Runtime archive must be adjacent to its manifest.".into());
    }
    for entry in [
        &pack.entry_points.cli,
        &pack.entry_points.python,
        &pack.entry_points.catalog,
    ] {
        safe_relative_path(entry)?;
    }
    Ok(())
}

fn safe_relative_path(value: &str) -> Result<&Path, String> {
    let path = Path::new(value);
    let invalid_segment = value.split('/').any(|segment| {
        let stem = segment.split('.').next().unwrap_or("").to_ascii_uppercase();
        segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.ends_with('.')
            || segment.ends_with(' ')
            || ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
            || (stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && matches!(stem.as_bytes()[3], b'1'..=b'9'))
    });
    if invalid_segment
        || value.is_empty()
        || value.contains('\\')
        || value.contains(':')
        || path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(format!("Unsafe runtime archive path: {value}"));
    }
    Ok(path)
}

fn extract_pack(archive: &Path, staging: &Path, pack: &RuntimePack) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let mut seen = HashSet::new();
    let mut unpacked = 0u64;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|e| e.to_string())?;
        let entry_name = entry.name().map_err(|error| error.to_string())?;
        let name = entry_name.trim_end_matches('/');
        let relative = safe_relative_path(name)?;
        // Match Windows case-insensitive path semantics on every builder.
        if !seen.insert(name.to_ascii_lowercase()) {
            return Err("Duplicate runtime archive path.".into());
        }
        let kind = entry.unix_mode().unwrap_or(0) & 0o170000;
        if kind != 0 && kind != 0o100000 && kind != 0o040000 {
            return Err("Runtime archives cannot contain links or special files.".into());
        }
        unpacked = unpacked
            .checked_add(entry.size())
            .ok_or("Runtime pack is too large.")?;
        if unpacked > pack.unpacked_bytes {
            return Err("Runtime pack exceeds its declared unpacked size.".into());
        }
        let target = staging.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|e| e.to_string())?;
        let written = std::io::copy(&mut entry, &mut output).map_err(|e| e.to_string())?;
        if written != entry.size() {
            return Err("Truncated runtime pack entry.".into());
        }
        output.flush().map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                &target,
                fs::Permissions::from_mode(entry.unix_mode().unwrap_or(0o644) & 0o777),
            )
            .map_err(|e| e.to_string())?;
        }
    }
    for entry in [
        &pack.entry_points.cli,
        &pack.entry_points.python,
        &pack.entry_points.catalog,
        "src/core/main.py",
        "src/server/module_aliases.json",
        "alphagsm.conf-template",
    ] {
        if !staging.join(entry).is_file() {
            return Err(format!("Runtime pack entry point is missing: {entry}"));
        }
    }
    Ok(())
}

fn smoke_test(root: &Path, pack: &RuntimePack, context: &DiscoveryContext) -> Result<(), String> {
    let mut cli = Command::new(root.join(&pack.entry_points.cli));
    cli.arg("--version");
    let output = bounded_smoke_command(&mut cli, root, context)?;
    if !output.contains("AlphaGSM") {
        return Err("The runtime CLI did not identify itself as AlphaGSM.".into());
    }
    let mut python = Command::new(root.join(&pack.entry_points.python));
    python
        .arg("-I")
        .arg("-B")
        .arg(root.join(&pack.entry_points.catalog));
    let output = bounded_smoke_command(&mut python, root, context)?;
    let catalog: serde_json::Value = serde_json::from_str(output.trim())
        .map_err(|_| "The private Python catalog check returned invalid data.")?;
    if catalog
        .get("modules")
        .and_then(|value| value.as_array())
        .filter(|modules| !modules.is_empty())
        .is_none()
    {
        return Err("The private Python catalog check found no game modules.".into());
    }
    Ok(())
}

fn bounded_smoke_command(
    command: &mut Command,
    root: &Path,
    context: &DiscoveryContext,
) -> Result<String, String> {
    // Smoke tests never inherit a developer's Python, site-packages or config.
    let capture = root.join(format!(".smoke-{}", unique_stamp()?));
    let file = fs::File::create(&capture).map_err(|e| e.to_string())?;
    let errors = file.try_clone().map_err(|e| e.to_string())?;
    command
        .current_dir(root)
        .env("PATH", context.path_env.as_deref().unwrap_or(""))
        .env_remove("PYTHONHOME")
        .env_remove("PYTHONPATH")
        .env("PYTHONNOUSERSITE", "1")
        .env(
            "ALPHAGSM_CONFIG_LOCATION",
            root.join("alphagsm.conf-template"),
        )
        .env(
            "ALPHAGSM_USERCONFIG_LOCATION",
            root.join(".smoke-user.conf"),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::from(file))
        .stderr(Stdio::from(errors));
    let mut child = command
        .spawn()
        .map_err(|e| format!("Cannot run private runtime check: {e}"))?;
    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if start.elapsed() > Duration::from_secs(30) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(&capture);
            return Err("Private runtime check timed out.".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let mut output = String::new();
    fs::File::open(&capture)
        .map_err(|e| e.to_string())?
        .take(64 * 1024)
        .read_to_string(&mut output)
        .map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&capture);
    if !status.success() {
        return Err(format!("Private runtime check failed: {}", output.trim()));
    }
    Ok(output)
}

fn ensure_template_config(base: &Path, runtime: &Path) -> Result<(), String> {
    let path = base.join("alphagsm.conf");
    if path.exists() {
        return Ok(());
    }
    let template =
        fs::read_to_string(runtime.join("alphagsm.conf-template")).map_err(|e| e.to_string())?;
    write_config_file(&path, super::config::ConfigScope::System, &template)
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn check_disk_space(available: u64, unpacked: u64) -> Result<(), String> {
    if available < unpacked.saturating_add(DISK_MARGIN) {
        return Err("There is not enough free space to prepare the private runtime. Choose another location or free some space and retry.".into());
    }
    Ok(())
}

fn existing_parent(path: &Path) -> Result<&Path, String> {
    path.ancestors()
        .find(|parent| parent.is_dir())
        .ok_or_else(|| "The runtime destination has no accessible parent.".into())
}

#[cfg(unix)]
fn available_space(path: &Path) -> Result<u64, String> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    if unsafe { libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let stats = unsafe { stats.assume_init() };
    Ok((stats.f_bavail as u64).saturating_mul(stats.f_frsize as u64))
}

#[cfg(windows)]
fn available_space(path: &Path) -> Result<u64, String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            path: *const u16,
            available: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
    }
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0;
    if unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(available)
}

#[cfg(not(any(unix, windows)))]
fn available_space(_: &Path) -> Result<u64, String> {
    Err("Storage checks are unsupported on this platform.".into())
}

#[cfg(not(windows))]
fn atomic_replace(source: &Path, target: &Path) -> Result<(), String> {
    fs::rename(source, target).map_err(|e| e.to_string())
}
#[cfg(windows)]
fn atomic_replace(source: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(source: *const u16, target: *const u16, flags: u32) -> i32;
    }
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let target: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), 0x1 | 0x8) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

fn sha256_hex(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut input = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(format!("{:x}", digest.finalize()))
}
fn unique_stamp() -> Result<u128, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_nanos())
        .map_err(|e| e.to_string())
}
fn unique_directory(parent: &Path, prefix: &str) -> Result<PathBuf, String> {
    let path = parent.join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        unique_stamp()?
    ));
    fs::create_dir(&path).map_err(|e| e.to_string())?;
    Ok(path)
}
#[cfg(test)]
fn unique_temp_dir(prefix: &str) -> Result<PathBuf, String> {
    unique_directory(&std::env::temp_dir(), prefix)
}
#[cfg(test)]
fn binary_name() -> &'static str {
    if cfg!(windows) {
        "alphagsm.exe"
    } else {
        "alphagsm"
    }
}

#[cfg(test)]
mod guided_setup_tests {
    use super::*;
    use crate::alphagsm::discovery::discover_local_environment_with_context;

    fn context(root: &Path) -> DiscoveryContext {
        fs::create_dir_all(root.join("working")).unwrap();
        DiscoveryContext {
            current_dir: root.join("working"),
            executable_dir: root.join("app"),
            home_dir: root.join("home"),
            local_app_data: Some(root.join("local")),
            env_system_config: None,
            env_user_config: None,
            path_env: None,
        }
    }

    #[test]
    #[cfg(unix)]
    fn installs_a_verified_pack_and_runs_private_python_without_system_python() {
        use zip::write::SimpleFileOptions as FileOptions;
        let root = unique_temp_dir("offline-runtime-pack").unwrap();
        let mut context = context(&root);
        let custom_config = root.join("custom.conf");
        fs::write(&custom_config, format!("[server]\ndatapath={}\n", root.join("custom-data/conf").display())).unwrap();
        context.env_system_config = Some(custom_config.display().to_string());
        let resources = root
            .join("resources")
            .join("resources")
            .join("runtime-packs");
        fs::create_dir_all(&resources).unwrap();
        let archive_path = resources.join("fixture.zip");
        let mut archive = zip::ZipWriter::new(fs::File::create(&archive_path).unwrap());
        for (name, content) in [
            ("bin/alphagsm", "#!/bin/sh\nprintf 'AlphaGSM fixture\\n'\n"),
            (
                "python/bin/python3",
                "#!/bin/sh\nprintf '{\"modules\":[\"tf2\"]}\\n'\n",
            ),
            ("scripts/runtime_catalog_smoke.py", "# fixture"),
            ("alphagsm.conf-template", "[runtime]\nbackend=process\n"),
            ("src/core/main.py", "# fixture"),
            ("src/server/module_aliases.json", "{}"),
            ("src/gamemodules/tf2.py", "# fixture"),
        ] {
            archive
                .start_file(name, FileOptions::default().unix_permissions(0o755))
                .unwrap();
            archive.write_all(content.as_bytes()).unwrap();
        }
        archive.finish().unwrap();
        let bytes = fs::metadata(&archive_path).unwrap().len();
        fs::write(resources.join("manifest.json"), serde_json::json!({
            "schemaVersion": 1,
            "packs": [{"target": format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
                "version":"fixture-1", "archive":"fixture.zip", "sha256":sha256_hex(&archive_path).unwrap(),
                "archiveBytes": bytes, "unpackedBytes": 1000,
                "entryPoints":{"cli":"bin/alphagsm","python":"python/bin/python3","catalog":"scripts/runtime_catalog_smoke.py"}}]
        }).to_string()).unwrap();
        let result = install_with_context(&context, Some(&root.join("resources")));
        assert!(
            result.is_ok(),
            "clean setup must use private Python: {result:?}"
        );
        let installed = result.unwrap();
        assert!(installed.success);
        assert_eq!(installed.system_config_path, custom_config.display().to_string());
        assert!(installed.stdout.contains("Verified"));
        assert!(desktop_install_root(&context)
            .join(".runtime-current")
            .is_file());
        assert!(root.join("custom-data/conf").is_dir());
        assert!(!context.home_dir.join(".alphagsm").exists(), "Preparing a configured installation must preserve its data location");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn existing_install_can_be_reused_without_a_system_python() {
        use std::os::unix::fs::PermissionsExt;
        let root = unique_temp_dir("existing-setup-test").unwrap();
        let context = context(&root);
        let base = desktop_install_root(&context);
        for name in ["bin/alphagsm", ".venv/bin/python"] {
            let path = base.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, "#!/bin/sh\nprintf 'AlphaGSM fixture\\n'\n").unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::create_dir_all(base.join("src/server")).unwrap();
        fs::create_dir_all(base.join("src/gamemodules")).unwrap();
        fs::write(base.join("src/server/module_aliases.json"), "{}").unwrap();
        fs::write(base.join("src/gamemodules/tf2.py"), "# fixture").unwrap();
        fs::write(base.join("alphagsm.conf-template"), "").unwrap();
        fs::write(base.join("alphagsm.conf"), "[runtime]\nbackend=docker\n").unwrap();
        fs::write(base.join("credentials"), "unchanged").unwrap();
        let result = install_with_context(&context, None).unwrap();
        assert!(result.stdout.contains("Using existing"));
        assert_eq!(
            fs::read_to_string(base.join("alphagsm.conf")).unwrap(),
            "[runtime]\nbackend=docker\n"
        );
        assert_eq!(
            fs::read_to_string(base.join("credentials")).unwrap(),
            "unchanged"
        );
        assert!(!base.join(".runtime-current").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires a real pack produced by scripts/build-runtime-pack.py"]
    fn installs_real_built_pack_without_system_python() {
        use crate::alphagsm::runtime_paths::{active_runtime_root, resolve_venv_python};
        let input = PathBuf::from(
            std::env::var_os("ALPHAGSM_TEST_RUNTIME_PACK_DIR")
                .expect("ALPHAGSM_TEST_RUNTIME_PACK_DIR must name the built pack directory"),
        );
        let root = unique_temp_dir("real-private-runtime-install").unwrap();
        let context = context(&root);
        let resources = root.join("packaged/resources/runtime-packs");
        fs::create_dir_all(&resources).unwrap();
        let manifest = fs::read(input.join("manifest.json")).unwrap();
        let parsed: RuntimeManifest = serde_json::from_slice(&manifest).unwrap();
        fs::write(resources.join("manifest.json"), &manifest).unwrap();
        for pack in &parsed.packs {
            fs::copy(input.join(&pack.archive), resources.join(&pack.archive)).unwrap();
        }
        let result = install_with_context(&context, Some(&root.join("packaged")))
            .expect("real pack must prepare clean profile with no system Python");
        assert!(result.success);
        let active = active_runtime_root(&desktop_install_root(&context)).unwrap();
        let python = resolve_venv_python(&context, &active).unwrap();
        assert!(python.starts_with(&active));
        let mut catalog = Command::new(&python);
        catalog
            .arg("-I")
            .arg("-B")
            .arg(active.join("scripts/runtime_catalog_smoke.py"));
        let output = bounded_smoke_command(&mut catalog, &active, &context).unwrap();
        let catalog: serde_json::Value = serde_json::from_str(&output).unwrap();
        assert!(catalog["modules"].as_array().unwrap().len() > 10);
        let patch_notes: serde_json::Value =
            serde_json::from_slice(&fs::read(active.join("runtime-patches/applied.json")).unwrap())
                .unwrap();
        assert_eq!(
            patch_notes[0]["id"],
            "desktop-preserve-existing-definition-v1"
        );
        let activation: serde_json::Value =
            serde_json::from_slice(&fs::read(active.join(".desktop-runtime.json")).unwrap())
                .unwrap();
        assert_eq!(
            activation["desktopPatches"][0],
            "desktop-preserve-existing-definition-v1"
        );
        assert!(fs::read_to_string(active.join("src/core/main.py"))
            .unwrap()
            .contains("if os.path.lexists(definition):"));
        let paths = super::super::discovery::resolve_config_paths(&context);
        assert_eq!(paths.alphagsm_root, Some(active));
        assert_eq!(
            paths.system_config_path,
            Some(desktop_install_root(&context).join("alphagsm.conf"))
        );
        assert!(
            discover_local_environment_with_context(&context)
                .unwrap()
                .alphagsm_installed
        );
        fs::remove_dir_all(root).unwrap();
    }

    fn metadata_pack(archive: &Path, target: &str) -> RuntimePack {
        RuntimePack {
            target: target.into(),
            version: "fixture".into(),
            archive: archive.file_name().unwrap().to_string_lossy().into_owned(),
            sha256: sha256_hex(archive).unwrap(),
            archive_bytes: fs::metadata(archive).unwrap().len(),
            unpacked_bytes: 4096,
            desktop_patches: Vec::new(),
            entry_points: RuntimeEntryPoints {
                cli: "bin/alphagsm".into(),
                python: "python/bin/python3".into(),
                catalog: "scripts/runtime_catalog_smoke.py".into(),
            },
        }
    }

    fn archive_entry(root: &Path, name: &str, mode: u32) -> PathBuf {
        use zip::write::SimpleFileOptions as FileOptions;
        let path = root.join("payload.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        zip.start_file(name, FileOptions::default().unix_permissions(mode))
            .unwrap();
        zip.write_all(b"payload").unwrap();
        zip.finish().unwrap();
        path
    }

    #[test]
    fn install_rejects_archive_traversal_and_never_writes_outside_staging() {
        let root = unique_temp_dir("unsafe-pack").unwrap();
        let archive = archive_entry(&root, "../escaped", 0o644);
        let staging = root.join("staging");
        fs::create_dir(&staging).unwrap();
        let pack = metadata_pack(&archive, "fixture-target");
        assert!(extract_pack(&archive, &staging, &pack)
            .unwrap_err()
            .contains("Unsafe"));
        assert!(!root.join("escaped").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn install_rejects_symlink_payloads() {
        use zip::write::SimpleFileOptions as FileOptions;
        let root = unique_temp_dir("symlink-runtime-pack").unwrap();
        let archive_path = root.join("payload.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&archive_path).unwrap());
        zip.add_symlink("escape", "../outside", FileOptions::default())
            .unwrap();
        zip.finish().unwrap();
        let staging = root.join("staging");
        fs::create_dir(&staging).unwrap();
        let pack = metadata_pack(&archive_path, "fixture-target");
        assert!(extract_pack(&archive_path, &staging, &pack)
            .unwrap_err()
            .contains("links or special files"));
        assert!(!root.join("outside").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn install_rejects_cross_platform_path_aliases() {
        for unsafe_path in [
            "C:/temp/file",
            "..\\outside",
            "/outside",
            "file:stream",
            "folder/CON.txt",
            "folder/file.",
            "folder/file ",
        ] {
            assert!(
                safe_relative_path(unsafe_path).is_err(),
                "accepted unsafe path {unsafe_path}"
            );
        }
    }

    #[test]
    fn install_rejects_insufficient_space_before_creating_a_staging_directory() {
        assert!(check_disk_space(1, 4096)
            .unwrap_err()
            .contains("free space"));
        assert!(check_disk_space(DISK_MARGIN + 4096, 4096).is_ok());
    }

    #[test]
    fn install_rejects_wrong_target_before_creating_managed_folders() {
        let root = unique_temp_dir("wrong-target-pack").unwrap();
        let context = context(&root);
        let resources = root.join("packaged/resources/runtime-packs");
        fs::create_dir_all(&resources).unwrap();
        let archive = archive_entry(&resources, "payload", 0o644);
        let pack = metadata_pack(&archive, "unsupported-os-architecture");
        fs::write(resources.join("manifest.json"), serde_json::json!({"schemaVersion":1,"packs":[{
            "target":pack.target,"version":pack.version,"archive":pack.archive,"sha256":pack.sha256,
            "archiveBytes":pack.archive_bytes,"unpackedBytes":pack.unpacked_bytes,
            "entryPoints":{"cli":pack.entry_points.cli,"python":pack.entry_points.python,"catalog":pack.entry_points.catalog}
        }]}).to_string()).unwrap();
        assert!(install_with_context(&context, Some(&root.join("packaged")))
            .unwrap_err()
            .contains("No verified runtime pack"));
        assert!(!desktop_install_root(&context).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn install_rejects_corrupt_payload_before_changing_existing_configuration() {
        let root = unique_temp_dir("corrupt-pack").unwrap();
        let context = context(&root);
        let base = desktop_install_root(&context);
        fs::create_dir_all(&base).unwrap();
        fs::write(base.join("alphagsm.conf"), "[runtime]\nbackend=docker\n").unwrap();
        fs::write(base.join("custom-key"), "preserved").unwrap();
        let resources = root.join("packaged/resources/runtime-packs");
        fs::create_dir_all(&resources).unwrap();
        fs::write(resources.join("payload.zip"), "corrupt").unwrap();
        fs::write(resources.join("manifest.json"), serde_json::json!({"schemaVersion":1,"packs":[{
            "target": format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH), "version":"fixture",
            "archive":"payload.zip","sha256":"0".repeat(64),"archiveBytes":7,"unpackedBytes":4096,
            "entryPoints":{"cli":"bin/alphagsm","python":"python/bin/python3","catalog":"scripts/runtime_catalog_smoke.py"}
        }]}).to_string()).unwrap();
        assert!(install_with_context(&context, Some(&root.join("packaged")))
            .unwrap_err()
            .contains("checksum"));
        assert_eq!(
            fs::read_to_string(base.join("alphagsm.conf")).unwrap(),
            "[runtime]\nbackend=docker\n"
        );
        assert_eq!(
            fs::read_to_string(base.join("custom-key")).unwrap(),
            "preserved"
        );
        assert!(!base.join(".runtime-current").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn partial_managed_setup_is_retryable_and_never_advertised_as_installed() {
        let root = unique_temp_dir("partial-setup-test").unwrap();
        let context = context(&root);
        let install_root = desktop_install_root(&context);
        fs::create_dir_all(install_root.join("bin")).unwrap();
        fs::write(
            install_root.join("bin").join(binary_name()),
            "partial binary",
        )
        .unwrap();
        fs::write(install_root.join("alphagsm.conf-template"), "").unwrap();
        fs::write(install_root.join(SETUP_MARKER), "").unwrap();
        assert!(
            !discover_local_environment_with_context(&context)
                .unwrap()
                .alphagsm_installed
        );
        assert!(resolve_alphagsm_executable(&context).is_none());
        assert!(install_with_context(&context, None)
            .unwrap_err()
            .contains("runtime pack"));
        fs::remove_dir_all(root).unwrap();
    }
}
