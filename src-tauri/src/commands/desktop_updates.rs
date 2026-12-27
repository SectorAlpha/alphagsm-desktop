//! The webview can request update steps, but cannot choose URLs, versions or bytes.
use super::{desktop_update_policy as policy, update_activity};
use serde::Serialize;
use std::time::Duration;
use tauri::Emitter;
use tauri_plugin_updater::{Update, UpdaterExt};

pub const PROGRESS_EVENT: &str = "desktop-update:progress";

#[derive(Default)]
pub struct DesktopUpdater(tauri::async_runtime::Mutex<PendingUpdate>);
#[derive(Default)]
struct PendingUpdate {
    checked: Option<Update>,
    verified_bytes: Option<Vec<u8>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateStatus {
    current_version: String,
    installation_mode: &'static str,
    busy_reason: Option<String>,
}
#[derive(Serialize)]
pub struct DesktopUpdateAvailable {
    version: String,
    notes: Option<String>,
}
#[derive(Clone, Serialize)]
pub struct DownloadProgress {
    phase: &'static str,
    downloaded: u64,
    total: Option<u64>,
}

fn bundle_name() -> Option<String> {
    tauri::utils::platform::bundle_type().map(|kind| kind.to_string())
}
fn automatic_install() -> bool {
    let appimage =
        std::env::var_os("APPIMAGE").is_some_and(|path| std::path::Path::new(&path).is_file());
    let mac_app = std::env::current_exe().ok().is_some_and(|path| {
        path.parent().is_some_and(|macos| {
            macos.file_name().is_some_and(|name| name == "MacOS")
                && macos.parent().is_some_and(|contents| {
                    contents.file_name().is_some_and(|name| name == "Contents")
                        && contents
                            .parent()
                            .is_some_and(|app| app.extension().is_some_and(|ext| ext == "app"))
                })
        })
    });
    policy::automatic_install(
        std::env::consts::OS,
        bundle_name().as_deref(),
        cfg!(debug_assertions),
        appimage,
        mac_app,
    )
}
fn require_automatic_install() -> Result<(), String> {
    if automatic_install() {
        Ok(())
    } else {
        Err("This installation requires a manual update. Download the matching package from AlphaGSM Desktop GitHub Releases; development builds cannot replace themselves.".into())
    }
}

fn configured_updater(app: &tauri::AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    let config: tauri_plugin_updater::Config = serde_json::from_value(
        app.config()
            .plugins
            .0
            .get("updater")
            .cloned()
            .ok_or("Desktop updater configuration is missing.")?,
    )
    .map_err(|error| format!("Desktop updater configuration is invalid: {error}"))?;
    policy::validate_feed(
        &config
            .endpoints
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>(),
        &config.pubkey,
    )?;
    if !config.require_signed_version || config.allow_downgrades {
        return Err("Desktop updates require signed versions and prohibit downgrades.".into());
    }
    if config.dangerous_insecure_transport_protocol
        || config.dangerous_accept_invalid_certs
        || config.dangerous_accept_invalid_hostnames
    {
        return Err("Desktop updates require certificate and hostname verification.".into());
    }
    app.updater_builder()
        // Choose the exact MSI entry rather than allowing a fallback to NSIS.
        .target(policy::exact_target(
            std::env::consts::OS,
            std::env::consts::ARCH,
            bundle_name().as_deref(),
        ))
        .version_comparator(|current, release| {
            release.version > current && release.version.pre.is_empty()
        })
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|error| format!("Desktop updater could not start: {error}"))
}

#[tauri::command]
pub fn desktop_update_status(app: tauri::AppHandle) -> Result<DesktopUpdateStatus, String> {
    Ok(DesktopUpdateStatus {
        current_version: app.package_info().version.to_string(),
        installation_mode: if automatic_install() {
            "automatic"
        } else {
            "manual"
        },
        busy_reason: update_activity::gate().busy_reason()?,
    })
}

#[tauri::command]
pub async fn check_desktop_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopUpdater>,
) -> Result<Option<DesktopUpdateAvailable>, String> {
    let mut pending = state
        .0
        .try_lock()
        .map_err(|_| "A desktop update operation is already running.")?;
    // A new check invalidates prior metadata and bytes even when the feed fails.
    pending.checked = None;
    pending.verified_bytes = None;
    let mut update = configured_updater(&app)?.check().await.map_err(|error| {
        format!("Could not check AlphaGSM GitHub Releases: {error}. The stable latest.json feed may be unavailable or missing this package; check your connection or use GitHub Releases.")
    })?;
    if let Some(update) = update.as_mut() {
        policy::validate_artifact_url(update.download_url.as_str())?;
        update.timeout = Some(Duration::from_secs(15 * 60));
    }
    let available = update.as_ref().map(|update| DesktopUpdateAvailable {
        version: update.version.clone(),
        notes: update.body.clone(),
    });
    pending.checked = update;
    Ok(available)
}

#[tauri::command]
pub async fn download_desktop_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopUpdater>,
) -> Result<(), String> {
    require_automatic_install()?;
    let mut pending = state
        .0
        .try_lock()
        .map_err(|_| "A desktop update operation is already running.")?;
    if pending.verified_bytes.is_some() {
        return Ok(());
    }
    let update = pending
        .checked
        .as_ref()
        .ok_or("Check for a desktop update before downloading it.")?;
    let mut downloaded = 0u64;
    let bytes = update.download(|chunk, total| {
        downloaded = downloaded.saturating_add(chunk as u64);
        let _ = app.emit(PROGRESS_EVENT, DownloadProgress { phase: "downloading", downloaded, total });
    }, || {
        // The plugin calls download-finished immediately before mandatory signature verification.
        let _ = app.emit(PROGRESS_EVENT, DownloadProgress { phase: "verifying", downloaded: 0, total: None });
    }).await.map_err(|error| format!("Desktop update download or signature verification failed: {error}. Retry the download or use GitHub Releases."))?;
    // Update::download returns bytes only after the configured signature verifies.
    pending.verified_bytes = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn install_desktop_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopUpdater>,
) -> Result<(), String> {
    require_automatic_install()?;
    let mut pending = state
        .0
        .try_lock()
        .map_err(|_| "A desktop update operation is already running.")?;
    let update = pending
        .checked
        .as_ref()
        .ok_or("Check for a desktop update before installing it.")?
        .clone();
    if pending.verified_bytes.is_none() {
        return Err("Download and verify the desktop update before installing it.".into());
    }
    // Atomically reject active work and prevent new jobs/consoles through replacement.
    let install_guard = update_activity::gate().install()?;
    let bytes = pending
        .verified_bytes
        .take()
        .expect("verified bytes checked above");
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _install_guard = install_guard;
        // Update::install verifies the signature again before touching the installation.
        update.install(&bytes).map_err(|error| format!("Desktop update installation failed: {error}. Download it again or use GitHub Releases."))?;
        // Windows' installer exits/relaunches the app itself. Other platforms restart here.
        #[cfg(not(windows))]
        { app.restart() }
        #[cfg(windows)]
        { drop(app); Ok(()) }
    }).await.map_err(|error| format!("Desktop update installation task failed: {error}"))?;
    result
}

/// Opens one fixed official destination without exposing a general URL opener.
#[tauri::command]
pub async fn open_desktop_release_page() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        super::setup_actions::open_page("https://github.com/SectorAlpha/alphagsm-desktop/releases/latest")
            .spawn().map(|_| ()).map_err(|error| format!("Could not open GitHub Releases in your browser: {error}. Open the AlphaGSM Desktop releases page manually."))
    }).await.map_err(|error| format!("Could not open GitHub Releases: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    const PAYLOAD: &[u8] = include_bytes!("update_fixtures/payload.txt");
    const PUBLIC_KEY: &str = include_str!("update_fixtures/public.key");
    const SIGNATURE: &str = include_str!("update_fixtures/payload.sig");

    // Only this test seam uses loopback transport. Production accepts the fixed HTTPS feed.
    fn fixture_app() -> tauri::App<tauri::test::MockRuntime> {
        fixture_app_with_policy(PUBLIC_KEY.trim(), false)
    }
    fn fixture_app_with_policy(public_key: &str, signed_version: bool) -> tauri::App<tauri::test::MockRuntime> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier = "net.sector-alpha.alphagsm.updater-test".into();
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({
                "pubkey": public_key, "requireSignedVersion": signed_version, "dangerousInsecureTransportProtocol": true,
            }),
        );
        tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }
    fn serve(responses: Vec<(u16, Vec<u8>)>) -> (String, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            for (status, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(10)))
                    .unwrap();
                let mut request = [0u8; 8192];
                let _ = stream.read(&mut request).unwrap();
                write!(stream, "HTTP/1.1 {status} response\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n", body.len()).unwrap();
                stream.write_all(&body).unwrap();
            }
        });
        (base, handle)
    }
    fn manifest(version: &str, base: &str, signature: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "version": version, "notes": "Updater fixture", "platforms": {
                "fixture-target": {"url": format!("{base}/payload"), "signature": signature}
            }
        }))
        .unwrap()
    }
    #[test]
    fn configured_wrong_key_cannot_stage_a_validly_signed_fixture() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let app = fixture_app_with_policy(config["plugins"]["updater"]["pubkey"].as_str().unwrap(), false);
        let (download_base, download_server) = serve(vec![(200, PAYLOAD.to_vec())]);
        let (feed_base, feed_server) = serve(vec![(200, manifest("0.2.0", &download_base, SIGNATURE.trim()))]);
        let updater = app.updater_builder().no_proxy().target("fixture-target")
            .endpoints(vec![feed_base.parse().unwrap()]).unwrap().build().unwrap();
        let update = tauri::async_runtime::block_on(updater.check()).unwrap().unwrap();
        assert!(tauri::async_runtime::block_on(update.download(|_, _| {}, || {})).is_err());
        feed_server.join().unwrap(); download_server.join().unwrap();
    }
    #[test]
    #[ignore = "requires the ephemeral maintained-signer fixture generated by GitHub CI"]
    fn signed_version_rejects_substituted_metadata_and_install_recheck() {
        let path = std::env::var("ALPHAGSM_SIGNED_UPDATE_FIXTURE").expect("CI must supply generated fixture");
        let fixture: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let app = fixture_app_with_policy(fixture["publicKey"].as_str().unwrap(), true);
        for version in ["0.2.0", "9.9.9"] {
            let payload = fixture["payload"].as_str().unwrap().as_bytes().to_vec();
            let (download_base, download_server) = serve(vec![(200, payload.clone())]);
            let (feed_base, feed_server) = serve(vec![(200, manifest(version, &download_base, fixture["signature"].as_str().unwrap()))]);
            let updater = app.updater_builder().no_proxy().target("fixture-target")
                .endpoints(vec![feed_base.parse().unwrap()]).unwrap().build().unwrap();
            let mut update = tauri::async_runtime::block_on(updater.check()).unwrap().unwrap();
            let downloaded = tauri::async_runtime::block_on(update.download(|_, _| {}, || {}));
            if version == "0.2.0" {
                assert_eq!(downloaded.unwrap(), payload);
                update.version = "9.9.9".into();
                assert!(update.install(&payload).is_err());
            } else { assert!(downloaded.is_err()); }
            feed_server.join().unwrap(); download_server.join().unwrap();
        }
    }
    #[test]
    fn native_mutations_cannot_start_during_replacement() {
        // The process owns its gate, avoiding interference with parallel native tests.
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "commands::desktop_updates::tests::mutation_gate_probe",
                "--ignored",
            ])
            .status()
            .unwrap();
        assert!(status.success());
    }
    #[test]
    #[ignore = "subprocess fixture exercised by native_mutations_cannot_start_during_replacement"]
    fn mutation_gate_probe() {
        use crate::commands::{auth, config, server};
        let _install = update_activity::gate().install().unwrap();
        let commands: Vec<Box<dyn FnOnce() -> Result<(), String>>> = vec![
            Box::new(|| {
                tauri::async_runtime::block_on(server::create_local_server_directory(String::new(), None, "new".into())).map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::create_local_server_file(String::new(), "new".into(), "text".into()))
                    .map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::update_local_server_file(String::new(), "old".into(), "text".into()))
                    .map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::upload_local_server_file(String::new(), None, "new".into(), "text".into()))
                    .map(|_| ())
            }),
            Box::new(|| tauri::async_runtime::block_on(server::delete_local_server_path(String::new(), "old".into())).map(|_| ())),
            Box::new(|| {
                tauri::async_runtime::block_on(server::move_local_server_path(String::new(), "old".into(), "new".into()))
                    .map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::archive_local_server_path(String::new(), "old".into(), "archive.zip".into()))
                    .map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::extract_local_server_archive(String::new(), "archive.zip".into(), None))
                    .map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::write_local_server_setting_command(
                    "server".into(),
                    "key".into(),
                    "value".into(),
                ))
                .map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::create_local_server_schedule(
                    "server".into(),
                    "name".into(),
                    "restart".into(),
                    "daily".into(),
                    None,
                ))
                .map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::set_local_server_schedule_enabled("server".into(), "schedule".into(), true))
                    .map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::delete_local_server_schedule("server".into(), "schedule".into())).map(|_| ())
            }),
            Box::new(|| {
                tauri::async_runtime::block_on(server::remove_local_server_desired_mod_command("server".into(), "source".into(), 0))
                    .map(|_| ())
            }),
            Box::new(|| tauri::async_runtime::block_on(config::write_local_config("user".into(), "config".into(), None)).map(|_| ())),
            Box::new(|| auth::write_remote_auth_session(None)),
            Box::new(|| {
                auth::login_sector_alpha("name".into(), "password".into(), None).map(|_| ())
            }),
            Box::new(|| auth::logout_sector_alpha(None)),
            Box::new(|| {
                crate::alphagsm::install::install_local_alphagsm(std::path::Path::new(""))
                    .map(|_| ())
            }),
        ];
        for command in commands {
            assert!(command().unwrap_err().contains("desktop update"));
        }
    }
    #[test]
    fn updater_missing_feed_and_invalid_metadata_are_errors_not_up_to_date() {
        let app = fixture_app();
        for (status, body) in [
            (404, b"Not found".to_vec()),
            (200, b"malformed metadata".to_vec()),
        ] {
            let (base, server) = serve(vec![(status, body)]);
            let updater = app
                .updater_builder()
                .no_proxy()
                .target("fixture-target")
                .endpoints(vec![base.parse().unwrap()])
                .unwrap()
                .build()
                .unwrap();
            assert!(tauri::async_runtime::block_on(updater.check()).is_err());
            server.join().unwrap();
        }
    }
    #[test]
    fn updater_reports_no_update_and_missing_architecture_accurately() {
        let app = fixture_app();
        for (version, target, no_update) in [
            ("0.1.0", "fixture-target", true),
            ("0.2.0", "wrong-architecture", false),
        ] {
            let (base, server) = serve(vec![(
                200,
                manifest(version, "http://127.0.0.1", SIGNATURE.trim()),
            )]);
            let updater = app
                .updater_builder()
                .no_proxy()
                .target(target)
                .endpoints(vec![base.parse().unwrap()])
                .unwrap()
                .build()
                .unwrap();
            let result = tauri::async_runtime::block_on(updater.check());
            if no_update {
                assert!(result.unwrap().is_none());
            } else {
                assert!(result.is_err());
            }
            server.join().unwrap();
        }
    }
    #[test]
    fn downloaded_bytes_require_the_configured_signature_before_staging() {
        let app = fixture_app();
        // Metadata URLs are allocated by a separate listener to know their actual address.
        for valid in [true, false] {
            let payload = if valid {
                PAYLOAD.to_vec()
            } else {
                b"modified download".to_vec()
            };
            let (download_base, download_server) = serve(vec![(200, payload)]);
            let (feed_base, feed_server) = serve(vec![(
                200,
                manifest("0.2.0", &download_base, SIGNATURE.trim()),
            )]);
            let updater = app
                .updater_builder()
                .no_proxy()
                .target("fixture-target")
                .endpoints(vec![feed_base.parse().unwrap()])
                .unwrap()
                .build()
                .unwrap();
            let update = tauri::async_runtime::block_on(updater.check())
                .unwrap()
                .unwrap();
            let mut progress = 0;
            let result = tauri::async_runtime::block_on(
                update.download(|chunk, _| progress += chunk, || {}),
            );
            if valid {
                assert_eq!(result.unwrap(), PAYLOAD);
                assert_eq!(progress, PAYLOAD.len());
                assert!(update.verify(b"changed after staging").is_err());
                // `install` must verify first: malformed bytes must not reach any installer.
                assert!(update.install(b"changed after staging").is_err());
            } else {
                assert!(result.is_err());
            }
            feed_server.join().unwrap();
            download_server.join().unwrap();
        }
    }
}
