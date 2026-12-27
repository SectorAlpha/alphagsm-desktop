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
    alpha_gsm: Option<ReleaseIdentity>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuntimeEntryPoints {
    cli: String,
    python: Option<String>,
    catalog: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReleaseIdentity {
    version: String,
    revision: String,
    asset: String,
    sha256: String,
    protocol_version: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseRecord {
    schema_version: u32,
    version: String,
    target: String,
    revision: String,
    repository: String,
    protocol_version: u32,
    binary: ReleaseExecutable,
}

#[derive(Deserialize)]
struct ReleaseExecutable {
    path: String,
    sha256: String,
}

pub fn install_local_alphagsm(resources: &Path) -> Result<InstallLocalAlphaGsmResult, String> {
    let _activity = crate::commands::update_activity::begin_job()?;
    install_local_alphagsm_with_progress(resources, &mut |_| {})
}

/// The command layer owns the single shared setup operation and forwards these
/// actual phases through the normal job event stream.
pub fn install_local_alphagsm_with_progress(
    resources: &Path,
    progress: &mut dyn FnMut(&str),
) -> Result<InstallLocalAlphaGsmResult, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let result = install_with_progress(&context, Some(resources), progress);
    // A failed attempt may have changed files too.
    super::health::PROBES.invalidate();
    result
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
    let mut bundled_refresh = None;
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
            let refresh_needed = if let Some(current) = active_managed_runtime_digest(context)? {
                let candidate = resolve_runtime_pack(context, resources)?;
                if current != candidate.1.sha256 {
                    bundled_refresh = Some(candidate);
                    true
                } else {
                    false
                }
            } else {
                false
            };
            if refresh_needed {
                progress("Updating server tools");
            } else {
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
        } else if paths
            .alphagsm_root
            .as_ref()
            .is_some_and(|root| !root.starts_with(&base))
        {
            return Err("The existing AlphaGSM installation cannot run its CLI, helpers or catalog. Repair that installation or choose another configured location; your files have been preserved.".into());
        }
    }
    let (directory, pack) = match bundled_refresh {
        Some(candidate) => candidate,
        None => resolve_runtime_pack(context, resources)?,
    };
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
            "schemaVersion":if pack.alpha_gsm.is_some() { 2 } else { 1 },
            "target":pack.target,"version":pack.version,"sha256":pack.sha256,
            "desktopPatches":pack.desktop_patches,"alphaGsm":pack.alpha_gsm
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
        let cleanup_detail = activate_runtime_pointer(&pointer, &base.join(".runtime-current"), || {
            if base.join(SETUP_MARKER).is_file() { fs::remove_file(base.join(SETUP_MARKER)) }
            else { Ok(()) }
        })?;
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
        installed.stderr = cleanup_detail.unwrap_or_default();
        Ok(installed)
    })();
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    outcome
}

fn activate_runtime_pointer(
    pointer: &Path,
    target: &Path,
    cleanup_legacy_marker: impl FnOnce() -> std::io::Result<()>,
) -> Result<Option<String>, String> {
    atomic_replace(pointer, target)?;
    // The verified runtime is now committed. Retiring an obsolete base marker
    // is noncritical because discovery resolves the activated version first.
    Ok(cleanup_legacy_marker().err().map(|_| {
        "Server tools were activated. An obsolete setup marker could not be removed.".to_string()
    }))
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

fn active_managed_runtime_digest(context: &DiscoveryContext) -> Result<Option<String>, String> {
    let base = desktop_install_root(context);
    let Some(active) = super::runtime_paths::active_runtime_root(&base) else {
        return Ok(None);
    };
    let paths = resolve_config_paths(context);
    let Some(source) = paths.alphagsm_root else { return Ok(None); };
    let Some(executable) = resolve_alphagsm_executable(context) else { return Ok(None); };
    let managed = match (fs::canonicalize(&active), fs::canonicalize(base.join("runtimes")),
        fs::canonicalize(source), fs::canonicalize(executable)) {
        (Ok(active), Ok(versions), Ok(source), Ok(executable)) =>
            active.parent() == Some(versions.as_path()) && source == active && executable.starts_with(&active),
        _ => false,
    };
    if !managed { return Ok(None); }
    let invalid = || "The active managed runtime marker could not be verified. Its files have been preserved.".to_string();
    let marker: serde_json::Value = serde_json::from_slice(&fs::read(active.join(".desktop-runtime.json")).map_err(|_| invalid())?)
        .map_err(|_| invalid())?;
    let digest = marker.get("sha256").and_then(serde_json::Value::as_str)
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()))
        .ok_or_else(invalid)?;
    Ok(Some(digest.to_string()))
}

/// Inspection only compares immutable runtime metadata. Verification and
/// activation still happen exclusively through explicit install/setup jobs.
pub(crate) fn managed_runtime_update_available(context: &DiscoveryContext) -> bool {
    let Ok(Some(current)) = active_managed_runtime_digest(context) else { return false; };
    resolve_runtime_pack(context, None).is_ok_and(|(_, pack)| current != pack.sha256)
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
        if !matches!(manifest.schema_version, 1 | 2) {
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
        if (manifest.schema_version == 2) != pack.alpha_gsm.is_some() {
            return Err("The runtime's release identity does not match its manifest version.".into());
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
    safe_relative_path(&pack.entry_points.cli)?;
    if let Some(identity) = &pack.alpha_gsm {
        if identity.protocol_version != 1 || identity.version != pack.version
            || identity.asset != pack.archive || identity.sha256 != pack.sha256
            || identity.revision.len() != 40 || !identity.revision.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            || pack.entry_points.cli != format!("bin/{}", super::console::cli_name())
            || pack.entry_points.python.is_some() || pack.entry_points.catalog.is_some()
        {
            return Err("Invalid published AlphaGSM release identity.".into());
        }
    } else {
        safe_relative_path(pack.entry_points.python.as_deref().ok_or("Missing runtime Python entry point.")?)?;
        safe_relative_path(pack.entry_points.catalog.as_deref().ok_or("Missing runtime catalog entry point.")?)?;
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
    let mut required = vec![pack.entry_points.cli.as_str(), "alphagsm.conf-template"];
    if pack.alpha_gsm.is_some() {
        required.extend(["release.json", "LICENSE", "CREDITS"]);
    } else {
        required.extend([
            pack.entry_points.python.as_deref().ok_or("Missing runtime Python entry point.")?,
            pack.entry_points.catalog.as_deref().ok_or("Missing runtime catalog entry point.")?,
            "src/core/main.py", "src/server/module_aliases.json",
        ]);
    }
    for entry in required {
        if !staging.join(entry).is_file() {
            return Err(format!("Runtime pack entry point is missing: {entry}"));
        }
    }
    if let Some(identity) = &pack.alpha_gsm {
        let record: ReleaseRecord = serde_json::from_reader(fs::File::open(staging.join("release.json")).map_err(|e| e.to_string())?)
            .map_err(|e| format!("Invalid AlphaGSM release record: {e}"))?;
        if record.schema_version != 1 || record.version != pack.version || record.target != pack.target
            || record.revision != identity.revision || record.repository != "SectorAlpha/AlphaGSM"
            || record.protocol_version != identity.protocol_version || record.binary.path != pack.entry_points.cli
        {
            return Err("The executable's release record differs from its pinned identity.".into());
        }
        if sha256_hex(&staging.join(&pack.entry_points.cli))? != record.binary.sha256 {
            return Err("The released AlphaGSM executable checksum differs from its release record.".into());
        }
    }
    Ok(())
}

fn smoke_test(root: &Path, pack: &RuntimePack, context: &DiscoveryContext) -> Result<(), String> {
    let profile = unique_directory(root, ".smoke-profile")?;
    fs::write(profile.join("user.conf"), "").map_err(|e| e.to_string())?;
    let mut cli = Command::new(root.join(&pack.entry_points.cli));
    cli.arg("--version");
    let output = bounded_smoke_command(&mut cli, root, &profile, context)?;
    let output = if pack.alpha_gsm.is_some() {
        if output.trim() != format!("AlphaGSM {}", pack.version) {
            return Err("The executable did not report the pinned AlphaGSM version.".into());
        }
        let mut capabilities = Command::new(root.join(&pack.entry_points.cli));
        capabilities.args(["desktop", "capabilities"]);
        let data = bounded_smoke_command(&mut capabilities, root, &profile, context)?;
        let capabilities = super::desktop_cli::capabilities(data.as_bytes())
            .ok_or("The executable does not support the required desktop operations.")?;
        if capabilities.alpha_gsm_version.as_deref().is_some_and(|reported| reported != pack.version) {
            return Err("The desktop protocol did not identify the pinned AlphaGSM version.".into());
        }
        let mut catalog = Command::new(root.join(&pack.entry_points.cli));
        catalog.args(["desktop", "catalog"]);
        bounded_smoke_command(&mut catalog, root, &profile, context)?
    } else {
        if !output.contains("AlphaGSM") {
            return Err("The runtime CLI did not identify itself as AlphaGSM.".into());
        }
        let mut python = Command::new(root.join(pack.entry_points.python.as_deref().ok_or("Missing runtime Python entry point.")?));
        python.args(["-I", "-B"]).arg(root.join(pack.entry_points.catalog.as_deref().ok_or("Missing runtime catalog entry point.")?));
        bounded_smoke_command(&mut python, root, &profile, context)?
    };
    let catalog: serde_json::Value = serde_json::from_str(output.trim())
        .map_err(|_| "The AlphaGSM catalog check returned invalid data.")?;
    if catalog
        .get("modules")
        .and_then(|value| value.as_array())
        .filter(|modules| !modules.is_empty())
        .is_none()
    {
        return Err("The AlphaGSM catalog check found no game modules.".into());
    }
    fs::remove_dir_all(profile).map_err(|e| e.to_string())
}

fn bounded_smoke_command(
    command: &mut Command,
    root: &Path,
    profile: &Path,
    context: &DiscoveryContext,
) -> Result<String, String> {
    // Smoke tests never inherit a developer's Python, site-packages or config.
    let capture = profile.join("output");
    let file = fs::File::create(&capture).map_err(|e| e.to_string())?;
    let errors = file.try_clone().map_err(|e| e.to_string())?;
    command
        .current_dir(root)
        .env("HOME", profile)
        .env("USERPROFILE", profile)
        .env("LOCALAPPDATA", profile)
        .env("APPDATA", profile)
        .env("XDG_DATA_HOME", profile)
        .env("XDG_CONFIG_HOME", profile)
        .env("PATH", context.path_env.as_deref().unwrap_or(""))
        .env_remove("ALPHAGSM_VERSION")
        .env_remove("PYTHONHOME")
        .env_remove("PYTHONPATH")
        .env("PYTHONNOUSERSITE", "1")
        .env(
            "ALPHAGSM_CONFIG_LOCATION",
            root.join("alphagsm.conf-template"),
        )
        .env(
            "ALPHAGSM_USERCONFIG_LOCATION",
            profile.join("user.conf"),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::from(file))
        .stderr(Stdio::from(errors));
    let start = Instant::now();
    // A concurrent fork can briefly retain the just-extracted file's write
    // descriptor until exec closes it. ETXTBSY means the check never started.
    let mut child = loop {
        match command.spawn() {
            Ok(child) => break child,
            #[cfg(unix)]
            Err(error) if error.raw_os_error() == Some(libc::ETXTBSY)
                && start.elapsed() < Duration::from_millis(500) =>
                std::thread::sleep(Duration::from_millis(20)),
            Err(error) => return Err(format!("Cannot run private runtime check: {error}")),
        }
    };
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
    write_config_file(&path, super::config::ConfigScope::System, &template, None)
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
    fn activation_cleanup_failure_reports_committed_success() {
        let root = unique_temp_dir("runtime-activation-cleanup").unwrap();
        let pointer = root.join(".runtime-current-new.tmp");
        let target = root.join(".runtime-current");
        fs::write(&pointer, "new-runtime").unwrap();
        fs::write(&target, "old-runtime").unwrap();
        let result = activate_runtime_pointer(&pointer, &target, || {
            Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
        });
        assert!(result.is_ok(), "Legacy marker cleanup cannot turn committed activation into failure");
        assert!(result.unwrap().is_some(), "Committed activation should return the noncritical cleanup detail");
        assert_eq!(fs::read_to_string(target).unwrap(), "new-runtime");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn activation_commit_failure_preserves_old_pointer_and_skips_cleanup() {
        let root = unique_temp_dir("runtime-activation-rejected").unwrap();
        let target = root.join(".runtime-current");
        fs::write(&target, "old-runtime").unwrap();
        let cleanup_called = std::cell::Cell::new(false);
        let result = activate_runtime_pointer(&root.join("missing-pointer"), &target, || {
            cleanup_called.set(true);
            Ok(())
        });
        assert!(result.is_err());
        assert!(!cleanup_called.get());
        assert_eq!(fs::read_to_string(target).unwrap(), "old-runtime");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn managed_runtime_metadata_only_matches_the_current_activated_cli() {
        let root = unique_temp_dir("managed-runtime-ownership").unwrap();
        let mut context = context(&root);
        let base = desktop_install_root(&context);
        let active = base.join("runtimes/abc123");
        for runtime in [&active, &root.join("external-cli")] {
            fs::create_dir_all(runtime.join("src/core")).unwrap();
            fs::create_dir_all(runtime.join("bin")).unwrap();
            fs::write(runtime.join("src/core/main.py"), "# fixture").unwrap();
            fs::write(runtime.join("bin").join(binary_name()), "fixture binary").unwrap();
            fs::write(runtime.join("alphagsm.conf"), "# fixture configuration").unwrap();
        }
        fs::write(base.join(".runtime-current"), "abc123").unwrap();
        fs::write(active.join(".desktop-runtime.json"), serde_json::json!({"sha256":"a".repeat(64)}).to_string()).unwrap();
        assert_eq!(active_managed_runtime_digest(&context).unwrap(), Some("a".repeat(64)));
        context.env_system_config = Some(root.join("external-cli/alphagsm.conf").display().to_string());
        assert_eq!(active_managed_runtime_digest(&context).unwrap(), None,
            "A configured external CLI stays external even when a managed activation also exists");
        assert_eq!(fs::read_to_string(base.join(".runtime-current")).unwrap(), "abc123");
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn smoke_waits_for_a_transient_executable_write_descriptor_to_close() {
        use std::os::unix::fs::PermissionsExt;
        let root = unique_temp_dir("runtime-executable-busy").unwrap();
        let context = context(&root);
        let executable = root.join("probe");
        fs::write(&executable, "#!/bin/sh\necho ready\n").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        let writer = fs::OpenOptions::new().write(true).open(&executable).unwrap();
        let closer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            drop(writer);
        });
        let profile = unique_directory(&root, "profile").unwrap();
        let result = bounded_smoke_command(&mut Command::new(executable), &root, &profile, &context);
        closer.join().unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(result.unwrap().trim(), "ready");
    }

    #[cfg(unix)]
    #[test]
    fn installs_binary_pack_and_reads_catalog_without_python_or_sources() {
        use zip::write::SimpleFileOptions;
        let root = unique_temp_dir("released-binary-install").unwrap();
        let context = context(&root);
        let resources = root.join("packaged");
        let packs = resources.join("resources/runtime-packs");
        fs::create_dir_all(&packs).unwrap();
        let archive = packs.join("binary.zip");
        let cli = r#"#!/bin/sh
case "$*" in
    --version) echo 'AlphaGSM 1.2.3';;
    "desktop capabilities") echo '{"protocolVersion":1,"alphaGsmVersion":"1.2.3","operations":["catalog","mod-state","module-commands","settings","connection","game-requirements","first-start"]}';;
    "desktop catalog") echo '{"modules":["tf2"],"aliases":{"teamfortress2":"tf2"},"disabled":{"tf2":"maintenance"},"installPlatforms":{"tf2":["linux"]}}';;
    "desktop game-requirements tf2") echo '{"moduleId":"tf2","requirementsKnown":true,"fields":[],"unsupportedInputs":[],"requiresManualSetup":false,"agreement":null,"directoryRequiresPort":false}';;
    *) exit 2;;
esac
"#;
        let source_cli = root.join("release-asset");
        fs::write(&source_cli, cli).unwrap();
        let target = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
        let write_pack = |executable_digest: String| {
            let record = serde_json::json!({
                "schemaVersion":1,"version":"1.2.3","revision":"a".repeat(40),"target":target,
                "protocolVersion":1,"repository":"SectorAlpha/AlphaGSM",
                "binary":{"path":"bin/alphagsm","sha256":executable_digest}
            }).to_string();
            let mut zip = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
            for (name, content) in [("bin/alphagsm", cli), ("alphagsm.conf-template", "[runtime]\nbackend=process\n"),
                                    ("release.json", record.as_str()), ("LICENSE", "fixture license"), ("CREDITS", "fixture credits"),
                                    ("notices/runtime.txt", "fixture notice")] {
                zip.start_file(name, SimpleFileOptions::default().unix_permissions(0o755)).unwrap();
                zip.write_all(content.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
            let digest = sha256_hex(&archive).unwrap();
            let manifest = serde_json::json!({
                "schemaVersion":2,"packs":[{
                    "target":target, "version":"1.2.3", "archive":"binary.zip", "sha256":digest,
                    "archiveBytes":archive.metadata().unwrap().len(), "unpackedBytes":4096,
                    "entryPoints":{"cli":"bin/alphagsm"},
                    "alphaGsm":{"version":"1.2.3","revision":"a".repeat(40),"asset":"binary.zip",
                                "sha256":digest,"protocolVersion":1}
                }]
            });
            fs::write(packs.join("manifest.json"), manifest.to_string()).unwrap();
        };
        write_pack("0".repeat(64));
        let rejected = install_with_context(&context, Some(&resources)).unwrap_err();
        assert!(rejected.contains("executable checksum"), "{rejected}");
        assert!(!desktop_install_root(&context).join(".runtime-current").exists());
        write_pack(sha256_hex(&source_cli).unwrap());
        install_with_context(&context, Some(&resources)).unwrap();
        let installed = resolve_config_paths(&context).alphagsm_root.unwrap();
        assert!(!installed.join("python").exists());
        assert!(!installed.join("src").exists());
        let modules = crate::alphagsm::catalog::list_local_game_modules_with_context(&context).unwrap();
        assert_eq!(modules[0].aliases, ["teamfortress2"]);
        assert_eq!(modules[0].disabled_reason.as_deref(), Some("maintenance"));
        assert!(!modules[0].supported);
        assert!(crate::alphagsm::game_requirements::inspect_with_context(&context, "tf2").unwrap().requirements_known);
        let report = inspect_local_setup_with_context(&context, None).unwrap();
        let runtime = report.checks.iter().find(|check| check.id == SetupCheckId::Runtime).unwrap();
        assert_eq!(runtime.state, SetupCheckState::Ready);
        assert!(runtime.message.contains("1.2.3"));
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    fn refresh_fixture_pack(root: &Path, version: &str, smoke_ok: bool) -> PathBuf {
        use zip::write::SimpleFileOptions as FileOptions;
        let resources = root.join("packaged");
        let packs = resources.join("resources/runtime-packs");
        fs::create_dir_all(&packs).unwrap();
        let archive_path = packs.join(format!("{version}.zip"));
        let mut archive = zip::ZipWriter::new(fs::File::create(&archive_path).unwrap());
        let cli = if smoke_ok { format!("#!/bin/sh\nprintf 'AlphaGSM {version}\\n'\n") }
            else { "#!/bin/sh\nexit 1\n".into() };
        for (name, content) in [
            ("bin/alphagsm", cli.as_str()),
            ("python/bin/python3", "#!/bin/sh\nprintf '{\"modules\":[\"tf2\"]}\\n'\n"),
            ("scripts/runtime_catalog_smoke.py", "# fixture"),
            ("alphagsm.conf-template", "[runtime]\nbackend=process\n"),
            ("src/core/main.py", "# fixture"),
            ("src/server/module_aliases.json", "{}"),
            ("src/gamemodules/tf2.py", "# fixture"),
        ] {
            archive.start_file(name, FileOptions::default().unix_permissions(0o755)).unwrap();
            archive.write_all(content.as_bytes()).unwrap();
        }
        archive.finish().unwrap();
        fs::write(packs.join("manifest.json"), serde_json::json!({
            "schemaVersion": 1,
            "packs": [{"target": format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
                "version": version, "archive": format!("{version}.zip"), "sha256": sha256_hex(&archive_path).unwrap(),
                "archiveBytes": fs::metadata(&archive_path).unwrap().len(), "unpackedBytes": 4096,
                "entryPoints": {"cli":"bin/alphagsm", "python":"python/bin/python3", "catalog":"scripts/runtime_catalog_smoke.py"}}]
        }).to_string()).unwrap();
        resources
    }

    #[cfg(unix)]
    fn refresh_fixture(root: &Path) -> (DiscoveryContext, PathBuf, Vec<(PathBuf, Vec<u8>)>) {
        let mut context = context(root);
        let base = desktop_install_root(&context);
        let data = root.join("game-data");
        fs::create_dir_all(&base).unwrap();
        fs::create_dir_all(data.join("conf/.provenance")).unwrap();
        fs::create_dir_all(data.join("servers/friday")).unwrap();
        let config = format!("[core]\nalphagsm_path={}\n[server]\ndatapath={}\n[runtime]\nbackend=process\n[process]\nbackend=subprocess\n", data.display(), data.join("conf").display());
        let user_config = root.join("user.conf");
        context.env_user_config = Some(user_config.display().to_string());
        let mut protected = vec![];
        for (file, content) in [
            (base.join("alphagsm.conf"), config.into_bytes()),
            (user_config, b"# private fixture configuration must survive\n".to_vec()),
            (data.join("conf/friday.json"), serde_json::json!({"module":"tf2", "dir":data.join("servers/friday"), "exe_name":"server.bin", "port":27015}).to_string().into_bytes()),
            (data.join("conf/.provenance/friday.installation.json"), b"preserved installation provenance".to_vec()),
            (data.join("servers/friday/server.bin"), b"existing game download".to_vec()),
        ] {
            fs::write(&file, &content).unwrap();
            protected.push((file, content));
        }
        let resources = refresh_fixture_pack(root, "version-1", true);
        install_with_context(&context, Some(&resources)).unwrap();
        (context, resources, protected)
    }

    #[test]
    #[cfg(unix)]
    fn managed_runtime_refreshes_a_ready_install_without_replacing_user_data() {
        let root = unique_temp_dir("managed-runtime-refresh").unwrap();
        let (context, resources, protected) = refresh_fixture(&root);
        let base = desktop_install_root(&context);
        let original_pointer = fs::read(base.join(".runtime-current")).unwrap();
        let original_runtime = super::super::runtime_paths::active_runtime_root(&base).unwrap();
        let original_cli = fs::read(original_runtime.join("bin/alphagsm")).unwrap();
        refresh_fixture_pack(&root, "version-2", true);
        let refreshed = install_with_context(&context, Some(&resources)).unwrap();
        assert!(refreshed.stdout.contains("Verified"), "A newer bundled managed pack must be installed");
        assert_ne!(fs::read(base.join(".runtime-current")).unwrap(), original_pointer);
        assert_ne!(PathBuf::from(refreshed.source_root), original_runtime);
        assert_eq!(fs::read(original_runtime.join("bin/alphagsm")).unwrap(), original_cli);
        for (file, content) in protected { assert_eq!(fs::read(file).unwrap(), content); }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn managed_runtime_reuses_the_same_bundled_digest() {
        let root = unique_temp_dir("managed-runtime-same-pack").unwrap();
        let (context, resources, protected) = refresh_fixture(&root);
        let base = desktop_install_root(&context);
        let pointer = fs::read(base.join(".runtime-current")).unwrap();
        let count = fs::read_dir(base.join("runtimes")).unwrap().count();
        let reused = install_with_context(&context, Some(&resources)).unwrap();
        assert!(reused.stdout.contains("Using existing"));
        assert_eq!(fs::read(base.join(".runtime-current")).unwrap(), pointer);
        assert_eq!(fs::read_dir(base.join("runtimes")).unwrap().count(), count);
        for (file, content) in protected { assert_eq!(fs::read(file).unwrap(), content); }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn managed_runtime_update_inspection_is_read_only_and_keeps_runtime_ready() {
        let root = unique_temp_dir("managed-runtime-update-inspection").unwrap();
        let (mut context, resources, protected) = refresh_fixture(&root);
        context.executable_dir = resources;
        let base = desktop_install_root(&context);
        let pointer = fs::read(base.join(".runtime-current")).unwrap();
        assert!(!managed_runtime_update_available(&context));
        refresh_fixture_pack(&root, "version-2", true);
        let report = inspect_local_setup_with_context(&context, None).unwrap();
        assert!(report.tools_update_available, "A changed bundled managed pack must offer an explicit update");
        assert!(report.checks.iter().any(|check| check.id == SetupCheckId::Runtime && check.state == SetupCheckState::Ready));
        assert_eq!(fs::read(base.join(".runtime-current")).unwrap(), pointer);
        for (file, content) in protected { assert_eq!(fs::read(file).unwrap(), content); }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn managed_runtime_failed_refresh_preserves_pointer_config_games_and_provenance() {
        for corruption in ["checksum", "smoke"] {
            let root = unique_temp_dir("managed-runtime-rejected-refresh").unwrap();
            let (context, resources, protected) = refresh_fixture(&root);
            let base = desktop_install_root(&context);
            let pointer = fs::read(base.join(".runtime-current")).unwrap();
            let old_runtime = super::super::runtime_paths::active_runtime_root(&base).unwrap();
            let old_marker = fs::read(old_runtime.join(".desktop-runtime.json")).unwrap();
            refresh_fixture_pack(&root, "version-2", corruption != "smoke");
            if corruption == "checksum" { fs::write(resources.join("resources/runtime-packs/version-2.zip"), "corrupt").unwrap(); }
            assert!(install_with_context(&context, Some(&resources)).is_err(), "A failed {corruption} refresh must not claim success");
            assert_eq!(fs::read(base.join(".runtime-current")).unwrap(), pointer);
            assert_eq!(fs::read(old_runtime.join(".desktop-runtime.json")).unwrap(), old_marker);
            for (file, content) in protected { assert_eq!(fs::read(file).unwrap(), content); }
            assert!(!fs::read_dir(&base).unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().starts_with(".runtime-staging-")));
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    #[cfg(unix)]
    fn managed_runtime_refresh_keeps_a_healthy_external_cli_without_bundled_resources() {
        use std::os::unix::fs::PermissionsExt;
        let root = unique_temp_dir("managed-runtime-external-reuse").unwrap();
        let mut context = context(&root);
        let external = root.join("external-cli");
        for name in ["bin/alphagsm", ".venv/bin/python"] {
            let file = external.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, "#!/bin/sh\nprintf 'AlphaGSM external\\n'\n").unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        for name in ["src/gamemodules/tf2.py", "src/server/module_aliases.json", "alphagsm.conf-template", "alphagsm.conf"] {
            let file = external.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, if name.ends_with(".json") { "{}" } else { "# external fixture\n" }).unwrap();
        }
        context.env_system_config = Some(external.join("alphagsm.conf").display().to_string());
        let reused = install_with_context(&context, None).unwrap();
        assert_eq!(PathBuf::from(reused.source_root), external);
        assert!(reused.stdout.contains("Using existing"));
        assert!(!desktop_install_root(&context).join(".runtime-current").exists());
        fs::remove_dir_all(root).unwrap();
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
    #[ignore = "requires a released binary pack produced by scripts/build-binary-runtime-pack.py"]
    fn installs_real_built_pack_without_system_python() {
        use crate::alphagsm::runtime_paths::{active_runtime_root, resolve_venv_python};
        let input = PathBuf::from(
            std::env::var_os("ALPHAGSM_TEST_RUNTIME_PACK_DIR")
                .expect("ALPHAGSM_TEST_RUNTIME_PACK_DIR must name the built pack directory"),
        );
        let root = unique_temp_dir("real-private-runtime-install").unwrap();
        let mut context = context(&root);
        context.path_env = Some(String::new());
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
        assert!(resolve_venv_python(&context, &active).is_none());
        assert!(!active.join("src").exists());
        let identity: serde_json::Value = serde_json::from_slice(&fs::read(active.join("release.json")).unwrap()).unwrap();
        let activation: serde_json::Value = serde_json::from_slice(&fs::read(active.join(".desktop-runtime.json")).unwrap()).unwrap();
        assert_eq!(activation["alphaGsm"]["version"], identity["version"]);
        assert_eq!(activation["alphaGsm"]["revision"], identity["revision"]);
        let paths = resolve_config_paths(&context);
        let test_config = format!(
            "[core]\nalphagsm_path={}\n[server]\ndatapath={}\n[runtime]\nbackend=process\n[process]\nbackend=subprocess\n",
            root.join("data").display(), root.join("data/conf").display()
        );
        fs::write(paths.system_config_path.as_ref().unwrap(), test_config).unwrap();
        fs::create_dir_all(paths.user_config_path.parent().unwrap()).unwrap();
        fs::write(&paths.user_config_path, "").unwrap();
        let mut create = Command::new(resolve_alphagsm_executable(&context).unwrap());
        super::super::runtime_paths::configure_local_cli_command(&mut create, &context);
        let created = create.args(["desktop-test", "create", "terraria.vanilla"]).output().unwrap();
        assert!(created.status.success(), "{}", String::from_utf8_lossy(&created.stderr));
        assert!(root.join("data/conf/desktop-test.json").is_file());
        let query = |operation, args: &[&str]| {
            let output = super::super::desktop_cli::command(&context, &active, operation).unwrap()
                .args(args).output().unwrap();
            assert!(output.status.success(), "{operation}: {}", String::from_utf8_lossy(&output.stderr));
            serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap()
        };
        assert!(query("settings", &["read", "desktop-test"])["settings"].as_array().is_some_and(|items| !items.is_empty()));
        assert_eq!(query("mod-state", &["desktop-test"])["serverId"], "desktop-test");
        assert!(query("module-commands", &["read", "desktop-test"])["commands"].is_array());
        assert_eq!(query("connection", &["desktop-test"])["running"], false);
        assert_eq!(super::super::first_start::inspect_with_context(&context, "desktop-test").unwrap().module_id.as_deref(), Some("terraria.vanilla"));
        let modules = super::super::catalog::list_local_game_modules_with_context(&context).unwrap();
        assert!(modules.len() > 10);
        let tf2 = modules.iter().find(|module| module.id == "teamfortress2").unwrap();
        assert!(tf2.aliases.iter().any(|alias| alias == "tf2"));
        assert_eq!(tf2.install_platforms.as_deref(), Some(["linux".to_string()].as_slice()));
        assert!(modules.iter().any(|module| module.id == "terraria.vanilla"));
        assert_eq!(
            super::super::game_requirements::inspect_with_context(&context, "terraria.vanilla").unwrap().module_id,
            "terraria.vanilla"
        );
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
        // A separately installed release can also be discovered solely on PATH.
        let standalone_root = root.join("standalone");
        let standalone_bin = standalone_root.join("commands");
        fs::create_dir_all(&standalone_bin).unwrap();
        let executable = standalone_bin.join(binary_name());
        fs::copy(&result.command_preview, &executable).unwrap();
        let mut standalone = self::context(&standalone_root);
        standalone.path_env = Some(standalone_bin.display().to_string());
        assert_eq!(resolve_config_paths(&standalone).alphagsm_root.as_deref(), Some(standalone_bin.as_path()));
        assert_eq!(resolve_alphagsm_executable(&standalone), Some(executable));
        assert!(super::super::catalog::list_local_game_modules_with_context(&standalone)
            .unwrap().iter().any(|module| module.id == "terraria.vanilla"));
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
            alpha_gsm: None,
            entry_points: RuntimeEntryPoints {
                cli: "bin/alphagsm".into(),
                python: Some("python/bin/python3".into()),
                catalog: Some("scripts/runtime_catalog_smoke.py".into()),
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
