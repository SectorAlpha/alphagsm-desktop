use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInstallationReport {
    pub server_id: String,
    pub module_id: Option<String>,
    pub operation_status: String,
    pub registration: String,
    pub payload_status: String,
    pub runtime_status: String,
    pub message: String,
}

pub fn inspect_local_server_installation(
    server_id: &str,
    job_id: &str,
    operation_started_at: Option<u64>,
) -> Result<ServerInstallationReport, String> {
    if server_id.is_empty()
        || server_id.len() > 200
        || !server_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
    {
        return Err("Select a registered local server before checking its installation.".into());
    }
    if job_id.is_empty()
        || job_id.len() > 200
        || !job_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
    {
        return Err("The saved operation identifier could not be verified.".into());
    }
    if operation_started_at.is_some_and(|started| {
        started > 9_007_199_254_740_991
            || std::time::UNIX_EPOCH
                .checked_add(std::time::Duration::from_millis(started))
                .is_none_or(|time| {
                    time > std::time::SystemTime::now() + std::time::Duration::from_secs(60)
                })
    }) {
        return Err("The saved operation timestamp could not be verified.".into());
    }
    let context = super::discovery::DiscoveryContext::from_system()
        .map_err(|_| "Computer setup could not be inspected.".to_string())?;
    let environment =
        super::discovery::discover_local_environment_with_context(&context).map_err(|_| {
            "The local server library could not be inspected. Check computer setup.".to_string()
        })?;
    let data_path = Path::new(&environment.server_data_path);
    let operation = crate::commands::job_state::get_local_job_state(job_id.into())?;
    let active = operation_active(data_path, server_id);
    let operation_status = operation_status(&operation.status, active);
    // A held native lock survives a detached installer on supported platforms.
    // Inspect no payload while that worker could still be replacing it.
    if matches!(operation_status, "active" | "unknown") {
        let mut report = unknown(server_id);
        report.operation_status = operation_status.into();
        report.message = if operation_status == "active" {
            "An operation is still active for this server. Wait for it to finish, then check again."
        } else {
            "The operation lock could not be inspected. Check computer setup before retrying."
        }
        .into();
        return Ok(report);
    }
    let mut report = inspect_definition(
        &data_path.join(format!("{server_id}.json")),
        server_id,
        operation_started_at,
        configured_download_cache(
            &environment.system_config.contents,
            &environment.user_config.contents,
            &context.home_dir,
        )
        .as_deref(),
    );
    report.operation_status = operation_status.into();
    // The process connection helper constructs Server, which can migrate and
    // save its definition. Keep this recovery check read-only. Docker inspection
    // requests only state/ports and does not import or execute game modules.
    if report.registration == "registered" && report.payload_status == "installed" {
        let definition = read_json(&data_path.join(format!("{server_id}.json")));
        if definition
            .as_ref()
            .ok()
            .and_then(|value| value.get("runtime"))
            .and_then(Value::as_str)
            == Some("docker")
        {
            if let Ok(connection) =
                super::server_connection::inspect_local_server_connection(server_id)
            {
                report.runtime_status = connection.runtime_status;
            }
        }
    }
    Ok(report)
}

/// Called with the native operation lock held. Never replace files that appeared
/// since the UI inspection, even if their installation provenance is unknown.
pub fn assert_missing_payload(context: &super::discovery::DiscoveryContext, server_id: &str) -> Result<(), String> {
    let environment = super::discovery::discover_local_environment_with_context(context).map_err(|error| error.to_string())?;
    let server = environment.servers.iter().find(|server| server.id == server_id).ok_or("This server is no longer registered.")?;
    assert_missing_definition(Path::new(&server.path), server_id)
}

fn assert_missing_definition(path: &Path, server_id: &str) -> Result<(), String> {
    let report = inspect_definition(path, server_id, Some(0), None);
    if report.registration != "registered" || report.payload_status != "missing" {
        return Err("Game files now exist or could not be verified. Check the installation before downloading again.".into());
    }
    Ok(())
}

fn unknown(server_id: &str) -> ServerInstallationReport {
    ServerInstallationReport {
        server_id: server_id.into(),
        module_id: None,
        operation_status: "interrupted".into(),
        registration: "unknown".into(),
        payload_status: "unknown".into(),
        runtime_status: "unknown".into(),
        message: "The installation could not be verified.".into(),
    }
}

fn configured_download_cache(system: &str, user: &str, home: &Path) -> Option<PathBuf> {
    use super::config::{expand_home_path, parse_ini};
    let system_settings = parse_ini(system);
    // The downloader reads target_path from system settings, while its default
    // data root uses the user overlay. A shared download account has a different
    // home directory that this desktop context cannot safely resolve.
    if system_settings.get("downloader", "user").is_some() {
        return None;
    }
    let settings = system_settings.merged(&parse_ini(user));
    let root = settings
        .get("core", "alphagsm_path")
        .map(|value| expand_home_path(value, home))
        .unwrap_or_else(|| home.join(".alphagsm"));
    let cache = system_settings
        .get("downloader", "target_path")
        .filter(|value| !value.is_empty())
        .map(|value| expand_home_path(value, home))
        .unwrap_or_else(|| root.join("downloads/downloads"));
    cache.is_absolute().then_some(cache)
}

fn inspect_definition(
    path: &Path,
    server_id: &str,
    operation_started_at: Option<u64>,
    download_cache: Option<&Path>,
) -> ServerInstallationReport {
    let mut report = unknown(server_id);
    let definition = match read_json(path) {
        Ok(value) if value.is_object() => value,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            report.registration = "missing".into();
            report.payload_status = "missing".into();
            report.message = "Registration was not found on this computer. Return to game setup to choose an instance.".into();
            return report;
        }
        _ => {
            report.message = "The server definition could not be read. Review its settings before retrying setup.".into();
            return report;
        }
    };
    let Some(module) = definition
        .get("module")
        .and_then(Value::as_str)
        .filter(|module| {
            !module.is_empty()
                && module.len() <= 200
                && module
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        })
    else {
        report.message = "The registered definition has no verified game identity. Review its settings before retrying setup.".into();
        return report;
    };
    report.registration = "registered".into();
    report.module_id = Some(module.into());
    let Some(directory) = definition
        .get("dir")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty() && value.len() <= 4096)
        .map(Path::new)
    else {
        report.payload_status = "missing".into();
        report.message = "This instance is registered, but setup has not recorded its game files. Retry setup on this same instance.".into();
        return report;
    };
    if !directory.is_absolute() {
        report.message = "The configured game folder could not be verified. Review its location before retrying setup.".into();
        return report;
    }
    let Some(executable) = definition
        .get("exe_name")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty() && value.len() <= 4096)
        .map(Path::new)
    else {
        report.message = "The game payload has no declared executable to verify. Review setup details before continuing.".into();
        return report;
    };
    if executable.is_absolute()
        || executable.components().any(|part| {
            !matches!(
                part,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        })
    {
        report.message =
            "The game payload location could not be verified inside its installation folder."
                .into();
        return report;
    }
    let payload = directory.join(executable);
    match fs::metadata(&payload) {
        Ok(metadata) if metadata.is_file() && metadata.len() > 0 => {}
        Ok(_) => {
            report.payload_status = "missing".into();
            report.message =
                "Game files are missing or empty. Retry setup on this same registered instance."
                    .into();
            return report;
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            report.payload_status = "missing".into();
            report.message =
                "Game files are missing. Retry setup on this same registered instance.".into();
            return report;
        }
        Err(_) => {
            report.message =
                "Game files could not be read. Check folder access before retrying setup.".into();
            return report;
        }
    }
    let canonical_payload = fs::canonicalize(&payload).ok();
    let inside_game = matches!((fs::canonicalize(directory), canonical_payload.as_ref()), (Ok(root), Some(file)) if file.starts_with(&root));
    // AlphaGSM links downloaded Minecraft jars into the game directory. Trust
    // only that file link's canonical configured cache, then require its fresh
    // instance provenance and artifact hash below before accepting the payload.
    let cached_jar = !inside_game && module.starts_with("minecraft.")
        && executable.extension().is_some_and(|value| value.eq_ignore_ascii_case("jar"))
        && fs::symlink_metadata(&payload).is_ok_and(|metadata| metadata.file_type().is_symlink())
        && canonical_payload.as_ref().is_some_and(|file| {
            file.extension().is_some_and(|value| value.eq_ignore_ascii_case("jar"))
                && download_cache.filter(|cache| cache.is_absolute())
                    .and_then(|cache| fs::canonicalize(cache).ok())
                    .is_some_and(|cache| cache.parent().is_some() && cache.is_dir() && file.starts_with(cache))
        });
    if !inside_game && !cached_jar {
        report.message = "The declared executable resolves outside the game folder. Review its location before continuing.".into();
        return report;
    }
    let provenance_path = path
        .parent()
        .unwrap_or(Path::new(""))
        .join(".provenance")
        .join(format!("{server_id}.installation.json"));
    let provenance = read_json(&provenance_path).ok();
    let valid = provenance.as_ref().is_some_and(|value| {
        value.get("schema_version").and_then(Value::as_u64) == Some(1)
            && value.get("server").and_then(Value::as_str) == Some(server_id)
            && value.get("module").and_then(Value::as_str) == Some(module)
            && matches!(
                value.get("action").and_then(Value::as_str),
                Some("setup" | "update")
            )
            && value
                .get("recorded_at")
                .and_then(Value::as_str)
                .and_then(recorded_at_millis)
                .is_some()
    });
    if !valid {
        report.message = "Game files exist, but a successful setup record is unavailable. Setup completion is unknown; retry setup on this instance or review its details.".into();
        return report;
    }
    let provenance = provenance.unwrap();
    let fresh_record = operation_started_at.is_some_and(|started| {
        provenance
            .get("recorded_at")
            .and_then(Value::as_str)
            .and_then(recorded_at_millis)
            .is_some_and(|recorded| recorded >= started)
            && fs::metadata(&provenance_path)
                .ok()
                .and_then(|metadata| metadata.modified().ok())
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .is_some_and(|modified| modified.as_millis() >= u128::from(started))
    });
    if !fresh_record {
        report.message = "Game files and an older setup record exist, but this operation's completion is unknown. Retry setup on the same instance or review its details.".into();
        return report;
    }
    // The producer's Minecraft artifact is the installed jar. Other modules
    // may hash their downloaded archive instead of their runtime executable.
    if module.starts_with("minecraft.") {
        if cached_jar && provenance.get("artifact_sha256").and_then(Value::as_str).is_none() {
            report.message = "The cached Minecraft jar has no recorded artifact hash. Retry setup on this instance or review its files.".into();
            return report;
        }
        if let Some(expected) = provenance.get("artifact_sha256").and_then(Value::as_str) {
            if expected.len() != 64
                || !expected.bytes().all(|byte| byte.is_ascii_hexdigit())
                || canonical_payload.as_ref().and_then(|file| file_sha256(file)).as_deref() != Some(expected)
            {
                report.message = "The current game files do not match the last successful setup record. Retry setup on this instance or review its files.".into();
                return report;
            }
        }
    }
    if !steam_builds_match(directory, &provenance) {
        report.message = "The installed Steam payload could not be matched to its successful setup record. Retry setup on this instance or review its files.".into();
        return report;
    }
    report.payload_status = "installed".into();
    report.message = "Installed game files and the last successful setup record were verified. Check the server connection before playing.".into();
    report
}

fn read_json(path: &Path) -> io::Result<Value> {
    if !fs::metadata(path)?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Expected a regular file",
        ));
    }
    let file = fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Expected a regular file",
        ));
    }
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > 1024 * 1024 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Definition is too large",
        ));
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Invalid definition"))
}

fn file_sha256(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    if size > 512 * 1024 * 1024 {
        return None;
    }
    let mut remaining = size;
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    while remaining > 0 {
        let read = file
            .read(&mut buffer[..remaining.min(65536) as usize])
            .ok()?;
        if read == 0 {
            return None;
        }
        hash.update(&buffer[..read]);
        remaining -= read as u64;
    }
    if file.read(&mut buffer[..1]).ok()? != 0 {
        return None;
    }
    Some(format!("{:x}", hash.finalize()))
}

/// The producer records datetime.now(timezone.utc).isoformat(). Accept only
/// that UTC shape (or its Z equivalent), with a valid Gregorian date. Avoid
/// locale parsing and never treat malformed/relative timestamps as evidence.
fn recorded_at_millis(value: &str) -> Option<u64> {
    if !value.is_ascii() || value.len() > 40 {
        return None;
    }
    let (date, clock) = value.split_once('T')?;
    let clock = clock
        .strip_suffix("+00:00")
        .or_else(|| clock.strip_suffix('Z'))?;
    if date.len() != 10
        || &date[4..5] != "-"
        || &date[7..8] != "-"
        || clock.len() < 8
        || &clock[2..3] != ":"
        || &clock[5..6] != ":"
    {
        return None;
    }
    let numeric = |entry: &str| {
        if !entry.is_empty() && entry.bytes().all(|byte| byte.is_ascii_digit()) {
            entry.parse::<u64>().ok()
        } else {
            None
        }
    };
    let year = numeric(&date[..4])?;
    let month = numeric(&date[5..7])?;
    let day = numeric(&date[8..])?;
    let hour = numeric(&clock[..2])?;
    let minute = numeric(&clock[3..5])?;
    let second = numeric(&clock[6..8])?;
    let leap = |year: u64| year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    if !(1970..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let month_days = [
        31,
        if leap(year) { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if day == 0 || day > month_days[month as usize - 1] {
        return None;
    }
    let fraction = if clock.len() == 8 {
        0
    } else {
        let fraction = clock[8..].strip_prefix('.')?;
        if fraction.len() > 9 || numeric(fraction).is_none() {
            return None;
        }
        let padded = format!("{fraction:0<3}");
        numeric(&padded[..3])?
    };
    let days = (1970..year)
        .map(|year| if leap(year) { 366 } else { 365 })
        .sum::<u64>()
        + month_days[..month as usize - 1].iter().sum::<u64>()
        + day
        - 1;
    Some((((days * 24 + hour) * 60 + minute) * 60 + second) * 1000 + fraction)
}

fn steam_builds_match(directory: &Path, provenance: &Value) -> bool {
    let Some(builds) = provenance.get("steam_app_builds").and_then(Value::as_array) else {
        return false;
    };
    if builds.len() > 32 {
        return false;
    }
    builds.iter().all(|build| {
        let numeric = |key| {
            build.get(key).and_then(Value::as_str).filter(|value| {
                !value.is_empty()
                    && value.len() <= 32
                    && value.bytes().all(|byte| byte.is_ascii_digit())
            })
        };
        let (Some(app), Some(expected_build)) = (numeric("app_id"), numeric("build_id")) else {
            return false;
        };
        let path = directory
            .join("steamapps")
            .join(format!("appmanifest_{app}.acf"));
        if !matches!(fs::metadata(&path), Ok(metadata) if metadata.is_file()) {
            return false;
        }
        let Ok(file) = fs::File::open(path) else {
            return false;
        };
        if !matches!(file.metadata(), Ok(metadata) if metadata.is_file()) {
            return false;
        }
        let mut bytes = Vec::new();
        if file.take(1024 * 1024 + 1).read_to_end(&mut bytes).is_err() || bytes.len() > 1024 * 1024
        {
            return false;
        }
        let text = String::from_utf8_lossy(&bytes);
        let field = |key: &str| -> Option<String> {
            regex::Regex::new(&format!(r#""{}"\s+"([0-9]+)""#, regex::escape(key)))
                .ok()?
                .captures(&text)?
                .get(1)
                .map(|value| value.as_str().into())
        };
        field("appid").as_deref() == Some(app)
            && field("buildid").as_deref() == Some(expected_build)
            && field("StateFlags").as_deref() == Some("4")
    })
}

fn operation_active(data_path: &Path, server_id: &str) -> io::Result<bool> {
    let key = format!("{:x}", Sha256::digest(server_id.as_bytes()));
    let definition = data_path.join(format!("{server_id}.json"));
    // AlphaGSM's state_lock resolves the datastore before appending .lock.
    let definition = fs::canonicalize(&definition).unwrap_or(definition);
    let mut cli_lock = definition.into_os_string();
    cli_lock.push(".lock");
    let mut failure = None;
    for path in [
        data_path.join(".desktop-operations").join(key),
        cli_lock.into(),
    ] {
        match existing_lock_active(&path) {
            Ok(true) => return Ok(true),
            Ok(false) => {}
            Err(error) => failure = Some(error),
        }
    }
    if let Some(error) = failure {
        Err(error)
    } else {
        Ok(false)
    }
}

fn existing_lock_active(path: &Path) -> io::Result<bool> {
    match fs::metadata(path) {
        Ok(metadata) if !metadata.is_file() => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid operation lock",
            ))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
        _ => {}
    }
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid operation lock",
        ));
    }
    match file.try_lock() {
        Ok(()) => Ok(false),
        Err(std::fs::TryLockError::WouldBlock) => Ok(true),
        Err(std::fs::TryLockError::Error(error)) => Err(error),
    }
}

fn operation_status(worker_status: &str, active: io::Result<bool>) -> &'static str {
    match active {
        Ok(true) => "active",
        Err(_) => "unknown",
        Ok(false) => match worker_status {
            "completed" => "completed",
            "failed" => "failed",
            _ => "interrupted",
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sha2::{Digest, Sha256};

    static NEXT_FIXTURE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    struct Fixture {
        root: std::path::PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            Self::at_timestamp(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
            )
        }
        fn at_timestamp(timestamp: u128) -> Self {
            let root = loop {
                let sequence = NEXT_FIXTURE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let root = std::env::temp_dir().join(format!(
                    "alphagsm-installation-{}-{timestamp}-{sequence}",
                    std::process::id(),
                ));
                match fs::create_dir(&root) {
                    Ok(()) => break root,
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => panic!("Could not claim an installation test fixture: {error}"),
                }
            };
            let fixture = Self { root };
            fs::create_dir_all(fixture.root.join("definitions/.provenance")).unwrap();
            fixture
        }
        fn path(&self) -> std::path::PathBuf {
            self.root.join("definitions/friday.json")
        }
        fn register(&self) {
            fs::write(self.path(), json!({"module":"minecraft.vanilla", "runtime":"process", "dir":self.root.join("game"), "exe_name":"server.jar"}).to_string()).unwrap();
        }
        fn payload(&self) {
            fs::create_dir_all(self.root.join("game")).unwrap();
            fs::write(
                self.root.join("game/server.jar"),
                "actual downloaded game files",
            )
            .unwrap();
        }
        fn provenance(&self) {
            fs::write(self.root.join("definitions/.provenance/friday.installation.json"), json!({
                "schema_version":1, "server":"friday", "module":"minecraft.vanilla", "action":"setup",
                "recorded_at":"2026-12-05T12:00:00+00:00",
                "artifact_sha256":format!("{:x}", Sha256::digest(b"actual downloaded game files")), "steam_app_builds":[],
            }).to_string()).unwrap();
        }
        fn inspect(&self) -> ServerInstallationReport {
            inspect_definition(&self.path(), "friday", Some(0), Some(&self.root.join("cache")))
        }
        fn cached_payload(&self, target: &Path) {
            fs::create_dir_all(self.root.join("game")).unwrap();
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(target, "actual downloaded game files").unwrap();
            let link = self.root.join("game/server.jar");
            #[cfg(unix)]
            std::os::unix::fs::symlink(target, link).unwrap();
            #[cfg(windows)]
            std::os::windows::fs::symlink_file(target, link)
                .expect("Native acceptance requires a real Minecraft file symlink");
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn parallel_fixtures_with_the_same_clock_tick_own_distinct_directories() {
        let fixtures = std::thread::scope(|scope| {
            let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
            let workers: Vec<_> = (0..8)
                .map(|_| {
                    let barrier = barrier.clone();
                    scope.spawn(move || {
                        barrier.wait();
                        Fixture::at_timestamp(0)
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .collect::<Vec<_>>()
        });
        let paths: std::collections::HashSet<_> =
            fixtures.iter().map(|fixture| &fixture.root).collect();
        assert_eq!(
            paths.len(),
            fixtures.len(),
            "Parallel fixtures reused a directory on one clock tick."
        );
        for (index, fixture) in fixtures.iter().enumerate() {
            fs::write(fixture.root.join("owner"), index.to_string()).unwrap();
        }
        let mut fixtures = fixtures;
        drop(fixtures.pop());
        for (index, fixture) in fixtures.iter().enumerate() {
            assert_eq!(
                fs::read_to_string(fixture.root.join("owner")).unwrap(),
                index.to_string()
            );
        }
    }

    #[test]
    fn download_only_rechecks_the_current_payload_instead_of_trusting_a_previous_check() {
        let fixture = Fixture::new();
        fixture.register();
        assert!(assert_missing_definition(&fixture.path(), "friday").is_ok());
        fixture.payload();
        assert!(assert_missing_definition(&fixture.path(), "friday").is_err());
        fixture.provenance();
        assert!(assert_missing_definition(&fixture.path(), "friday").is_err());
        fs::remove_file(fixture.path()).unwrap();
        assert!(assert_missing_definition(&fixture.path(), "friday").is_err());
    }

    #[test]
    fn registered_definition_does_not_claim_installed_files() {
        let fixture = Fixture::new();
        fixture.register();
        let report = fixture.inspect();
        assert_eq!(report.registration, "registered");
        assert_eq!(report.payload_status, "missing");
        assert_eq!(report.operation_status, "interrupted");
    }

    #[test]
    fn payload_without_a_successful_setup_record_stays_unknown() {
        let fixture = Fixture::new();
        fixture.register();
        fixture.payload();
        assert_eq!(fixture.inspect().payload_status, "unknown");
    }

    #[test]
    fn successful_setup_provenance_is_checked_against_the_actual_payload() {
        let fixture = Fixture::new();
        fixture.register();
        fixture.payload();
        fixture.provenance();
        let before = fs::read(fixture.path()).unwrap();
        assert_eq!(fixture.inspect().payload_status, "installed");
        assert_eq!(fs::read(fixture.path()).unwrap(), before);
        fs::write(fixture.root.join("game/server.jar"), "truncated download").unwrap();
        assert_eq!(fixture.inspect().payload_status, "unknown");
        fs::remove_file(fixture.root.join("game/server.jar")).unwrap();
        assert_eq!(fixture.inspect().payload_status, "missing");
    }

    #[test]
    fn a_cached_minecraft_jar_link_with_matching_setup_record_is_installed() {
        let fixture = Fixture::new();
        fixture.register();
        fixture.cached_payload(&fixture.root.join("cache/d/download/server.jar"));
        fixture.provenance();
        let before = fs::read(fixture.path()).unwrap();
        let report = fixture.inspect();
        assert_eq!(report.payload_status, "installed", "{}", report.message);
        assert_eq!(fs::read(fixture.path()).unwrap(), before);
    }

    #[test]
    fn cached_jar_exceptions_reject_untrusted_paths_or_provenance() {
        for case in [
            "outside-cache", "cache-prefix-sibling", "unknown-cache", "filesystem-root-cache", "arbitrary-module",
            "non-jar-link", "non-jar-target", "absolute-executable", "parent-executable",
            "missing-provenance", "missing-hash", "null-hash", "malformed-hash", "mismatched-hash",
            "wrong-server", "wrong-module", "wrong-action", "wrong-schema", "invalid-record-date",
            "old-record-date", "old-record-mtime", "unknown-operation-start",
        ] {
            let fixture = Fixture::new();
            fixture.register();
            let target = fixture.root.join(match case {
                "outside-cache" => "outside/server.jar",
                "cache-prefix-sibling" => "cache-other/server.jar",
                "non-jar-target" => "cache/download/server.bin",
                _ => "cache/download/server.jar",
            });
            fs::create_dir_all(fixture.root.join("cache")).unwrap();
            fixture.cached_payload(&target);
            fixture.provenance();
            let record_path = fixture.root.join("definitions/.provenance/friday.installation.json");
            let mut record: Value = serde_json::from_slice(&fs::read(&record_path).unwrap()).unwrap();
            let mut definition: Value = serde_json::from_slice(&fs::read(fixture.path()).unwrap()).unwrap();
            match case {
                "arbitrary-module" => {
                    definition["module"] = json!("tf2");
                    record["module"] = json!("tf2");
                }
                "non-jar-link" => {
                    fs::rename(fixture.root.join("game/server.jar"), fixture.root.join("game/server.bin")).unwrap();
                    definition["exe_name"] = json!("server.bin");
                }
                "absolute-executable" => definition["exe_name"] = json!(target),
                "parent-executable" => definition["exe_name"] = json!("../cache/download/server.jar"),
                "missing-hash" => { record.as_object_mut().unwrap().remove("artifact_sha256"); }
                "null-hash" => record["artifact_sha256"] = Value::Null,
                "malformed-hash" => record["artifact_sha256"] = json!("not-a-sha256"),
                "mismatched-hash" => { fs::write(&target, "changed cached jar").unwrap(); }
                "wrong-server" => record["server"] = json!("saturday"),
                "wrong-module" => record["module"] = json!("minecraft.fabric"),
                "wrong-action" => record["action"] = json!("start"),
                "wrong-schema" => record["schema_version"] = json!(2),
                "invalid-record-date" => record["recorded_at"] = json!("yesterday"),
                "old-record-date" => record["recorded_at"] = json!("1970-01-01T00:00:00Z"),
                _ => {}
            }
            fs::write(fixture.path(), definition.to_string()).unwrap();
            fs::write(&record_path, record.to_string()).unwrap();
            if case == "missing-provenance" { fs::remove_file(&record_path).unwrap(); }
            if case == "old-record-mtime" {
                fs::File::options().write(true).open(&record_path).unwrap()
                    .set_times(fs::FileTimes::new().set_modified(std::time::UNIX_EPOCH)).unwrap();
            }
            let cache = fixture.root.join("cache");
            let report = inspect_definition(&fixture.path(), "friday",
                if case == "unknown-operation-start" { None } else { Some(1) },
                if case == "unknown-cache" { None }
                else if case == "filesystem-root-cache" { fixture.root.ancestors().last() }
                else { Some(&cache) });
            assert_eq!(report.payload_status, "unknown", "{case}: {}", report.message);
        }
    }

    #[test]
    fn a_cache_subdirectory_symlink_cannot_escape_the_canonical_cache() {
        let fixture = Fixture::new();
        fixture.register();
        let cache = fixture.root.join("cache");
        let outside = fixture.root.join("outside");
        fs::create_dir_all(&cache).unwrap();
        fs::create_dir_all(&outside).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, cache.join("escape")).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_dir(&outside, cache.join("escape"))
            .expect("Native acceptance requires a real directory symlink");
        fixture.cached_payload(&cache.join("escape/server.jar"));
        fixture.provenance();
        assert_eq!(fixture.inspect().payload_status, "unknown");
    }

    #[test]
    fn download_cache_resolution_uses_the_actual_system_target_and_home_expansion() {
        let fixture = Fixture::new();
        let home = fixture.root.join("home");
        assert_eq!(configured_download_cache(
            "[core]\nalphagsm_path=~/system\n[downloader]\ntarget_path=~/system-cache\n",
            "[downloader]\ntarget_path=~/user-cache\n", &home), Some(home.join("system-cache")));
        assert_eq!(configured_download_cache(
            "[downloader]\ntarget_path=~/system-cache\n", "[core]\nalphagsm_path=~/user\n", &home),
            Some(home.join("system-cache")));
        assert_eq!(configured_download_cache("[downloader]\ntarget_path=~\\cache\n", "", &home), Some(home.join("cache")));
        assert_eq!(configured_download_cache("", "[downloader]\ntarget_path=~/ignored-cache\n", &home),
            Some(home.join(".alphagsm/downloads/downloads")));
    }

    #[test]
    fn download_cache_defaults_follow_the_native_merged_core_root() {
        let fixture = Fixture::new();
        let home = fixture.root.join("home");
        assert_eq!(configured_download_cache("", "", &home), Some(home.join(".alphagsm/downloads/downloads")));
        assert_eq!(configured_download_cache("[downloader]\ntarget_path=\n", "", &home), Some(home.join(".alphagsm/downloads/downloads")));
        assert_eq!(configured_download_cache("[core]\nalphagsm_path=~/system\n", "", &home),
            Some(home.join("system/downloads/downloads")));
        assert_eq!(configured_download_cache("[core]\nalphagsm_path=~/system\n", "[core]\nalphagsm_path=~/user\n", &home),
            Some(home.join("user/downloads/downloads")));
    }

    #[test]
    fn relative_cache_paths_or_a_shared_download_account_do_not_create_an_allowlist() {
        let fixture = Fixture::new();
        for config in ["[downloader]\ntarget_path=relative-cache\n", "[downloader]\nuser=shared-games\n", "[core]\nalphagsm_path=relative-root\n"] {
            assert_eq!(configured_download_cache(config, "", &fixture.root), None);
        }
    }

    #[test]
    fn missing_and_malformed_definitions_are_not_registered() {
        let fixture = Fixture::new();
        assert_eq!(fixture.inspect().registration, "missing");
        fs::write(fixture.path(), "{unfinished").unwrap();
        assert_eq!(fixture.inspect().registration, "unknown");
    }

    #[test]
    fn another_instances_provenance_cannot_confirm_this_install() {
        let fixture = Fixture::new();
        fixture.register();
        fixture.payload();
        fixture.provenance();
        let path = fixture
            .root
            .join("definitions/.provenance/friday.installation.json");
        let mut value: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        value["server"] = json!("saturday");
        fs::write(path, value.to_string()).unwrap();
        assert_eq!(fixture.inspect().payload_status, "unknown");
    }

    #[test]
    fn lock_inspection_never_creates_a_file_and_detects_the_live_worker() {
        let fixture = Fixture::new();
        let data = fixture.root.join("definitions");
        assert!(!operation_active(&data, "friday").unwrap());
        assert!(!data.join(".desktop-operations").exists());
        fs::create_dir(data.join(".desktop-operations")).unwrap();
        let lock_path = data
            .join(".desktop-operations")
            .join(format!("{:x}", Sha256::digest(b"friday")));
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&lock_path)
            .unwrap();
        lock.try_lock().unwrap();
        assert!(operation_active(&data, "friday").unwrap());
        drop(lock);
        assert!(!operation_active(&data, "friday").unwrap());
        assert_eq!(fs::metadata(lock_path).unwrap().len(), 0);
    }

    #[test]
    fn authoritative_cli_lock_detects_a_worker_after_the_desktop_lock_is_gone() {
        let fixture = Fixture::new();
        fixture.register();
        let data = fixture.root.join("definitions");
        let cli_lock = data.join("friday.json.lock");
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&cli_lock)
            .unwrap();
        lock.try_lock().unwrap();
        assert!(operation_active(&data, "friday").unwrap());
        assert_eq!(
            operation_status("interrupted", operation_active(&data, "friday")),
            "active"
        );
        assert!(!data.join(".desktop-operations").exists());
        drop(lock);
        assert!(!operation_active(&data, "friday").unwrap());
        assert_eq!(fs::metadata(cli_lock).unwrap().len(), 0);
    }

    #[test]
    fn a_stale_steam_record_cannot_confirm_an_incomplete_or_changed_build() {
        let fixture = Fixture::new();
        fixture.register();
        fixture.payload();
        fixture.provenance();
        let definition_path = fixture.path();
        let mut definition: Value =
            serde_json::from_slice(&fs::read(&definition_path).unwrap()).unwrap();
        definition["module"] = json!("tf2");
        fs::write(&definition_path, definition.to_string()).unwrap();
        let record_path = fixture
            .root
            .join("definitions/.provenance/friday.installation.json");
        let mut record: Value = serde_json::from_slice(&fs::read(&record_path).unwrap()).unwrap();
        record["module"] = json!("tf2");
        record["steam_app_builds"] = json!([{"app_id":"232250","build_id":"123"}]);
        fs::write(record_path, record.to_string()).unwrap();
        let steam = fixture.root.join("game/steamapps");
        fs::create_dir(&steam).unwrap();
        let manifest = steam.join("appmanifest_232250.acf");
        fs::write(
            &manifest,
            "\"appid\" \"232250\"\n\"buildid\" \"123\"\n\"StateFlags\" \"4\"",
        )
        .unwrap();
        assert_eq!(fixture.inspect().payload_status, "installed");
        fs::write(
            &manifest,
            "\"appid\" \"232250\"\n\"buildid\" \"123\"\n\"StateFlags\" \"1024\"",
        )
        .unwrap();
        assert_eq!(fixture.inspect().payload_status, "unknown");
        fs::write(
            &manifest,
            "\"appid\" \"232250\"\n\"buildid\" \"124\"\n\"StateFlags\" \"4\"",
        )
        .unwrap();
        assert_eq!(fixture.inspect().payload_status, "unknown");
    }

    #[test]
    fn installed_payload_cannot_be_confirmed_by_a_record_without_files() {
        let fixture = Fixture::new();
        fixture.register();
        fixture.provenance();
        assert_eq!(fixture.inspect().payload_status, "missing");
        fs::write(
            fixture.root.join("definitions/saturday.json"),
            "other instance",
        )
        .unwrap();
        fixture.inspect();
        assert_eq!(
            fs::read_to_string(fixture.root.join("definitions/saturday.json")).unwrap(),
            "other instance"
        );
    }

    #[test]
    fn a_saved_running_status_without_a_live_lock_is_interrupted() {
        assert_eq!(operation_status("running", Ok(false)), "interrupted");
        assert_eq!(operation_status("interrupted", Ok(true)), "active");
        assert_eq!(operation_status("completed", Ok(false)), "completed");
        assert_eq!(operation_status("failed", Ok(false)), "failed");
        assert_eq!(
            operation_status(
                "running",
                Err(io::Error::from(io::ErrorKind::PermissionDenied))
            ),
            "unknown"
        );
    }

    #[test]
    fn an_older_success_record_cannot_confirm_the_interrupted_operation() {
        let fixture = Fixture::new();
        fixture.register();
        fixture.payload();
        fixture.provenance();
        let record = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(
                fixture
                    .root
                    .join("definitions/.provenance/friday.installation.json"),
            )
            .unwrap();
        record
            .set_times(
                fs::FileTimes::new()
                    .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1)),
            )
            .unwrap();
        assert_eq!(
            inspect_definition(&fixture.path(), "friday", Some(2000), None).payload_status,
            "unknown"
        );
        assert_eq!(
            inspect_definition(&fixture.path(), "friday", None, None).payload_status,
            "unknown"
        );
        assert_eq!(
            inspect_definition(&fixture.path(), "friday", Some(0), None).payload_status,
            "installed"
        );
        let path = fixture
            .root
            .join("definitions/.provenance/friday.installation.json");
        let mut value: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        value["recorded_at"] = json!("1970-01-01T00:00:01+00:00");
        fs::write(path, value.to_string()).unwrap();
        assert_eq!(
            inspect_definition(&fixture.path(), "friday", Some(2000), None).payload_status,
            "unknown"
        );
    }

    #[test]
    fn setup_timestamps_must_be_valid_absolute_utc_dates() {
        assert_eq!(recorded_at_millis("1970-01-01T00:00:00+00:00"), Some(0));
        assert_eq!(
            recorded_at_millis("1970-01-02T00:00:01.123456Z"),
            Some(86_401_123)
        );
        assert_eq!(
            recorded_at_millis("2000-02-29T12:00:00Z"),
            Some(951_825_600_000)
        );
        for invalid in [
            "yesterday",
            "2026-02-29T00:00:00Z",
            "2026-13-01T00:00:00Z",
            "2026-01-01T25:00:00Z",
            "2026-01-01T00:00:00",
            "2026-01-01T00:00:00.NaNZ",
            "2026-01-01T00:00:00+01:00",
        ] {
            assert_eq!(recorded_at_millis(invalid), None, "{invalid}");
        }
    }
}
