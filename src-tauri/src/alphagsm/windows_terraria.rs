use super::config::{inspect_config_file, parse_ini, ConfigScope};
use super::discovery::{desktop_install_root, resolve_config_paths, DiscoveryContext};
use super::vc2010_runtime::{self, RuntimeState};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Emitter;

#[derive(Clone, Copy)]
enum PackageKind {
    Executable,
    DirectX,
    Msi,
}
#[derive(Clone, Copy)]
struct Package {
    id: &'static str,
    name: &'static str,
    page: &'static str,
    url: &'static str,
    bytes: u64,
    sha256: &'static str,
    kind: PackageKind,
}
const VC: Package = Package {
    kind: PackageKind::Executable,
    id: "vc2010-sp1-x86", name: "Microsoft Visual C++ 2010 SP1 (x86)",
    page: "https://www.microsoft.com/en-us/download/details.aspx?id=26999",
    url: "https://download.microsoft.com/download/1/6/5/165255E7-1014-4D0A-B094-B6A430A6BFFC/vcredist_x86.exe",
    bytes: 8_993_744, sha256: "99dce3c841cc6028560830f7866c9ce2928c98cf3256892ef8e6cf755147b0d8",
};
const DX: Package = Package {
    kind: PackageKind::DirectX,
    id: "directx-june2010-x86", name: "Microsoft DirectX June 2010 support (x86)",
    page: "https://www.microsoft.com/en-us/download/details.aspx?id=8109",
    url: "https://download.microsoft.com/download/8/4/a/84a35bf1-dafe-4ae8-82af-ad2ae20b6b14/directx_Jun2010_redist.exe",
    bytes: 100_275_120, sha256: "053f76dcbb28802e23341b6a787e3b0791c0fa5c8d4d011b1044172dbf89c73b",
};
const XNA: Package = Package {
    id: "xna-framework40-x86", name: "Microsoft XNA Framework 4.0 Refresh (x86)",
    page: "https://www.microsoft.com/en-us/download/details.aspx?id=27598",
    url: "https://download.microsoft.com/download/5/3/A/53A804C8-EC78-43CD-A0F0-2FB4D45603D3/xnafx40_redist.msi",
    bytes: 7_059_456, sha256: "2b03c130c4bb5f106b9619bea8150201f7e982709cfe9a0cc8bde75ff0a83b27",
    kind: PackageKind::Msi,
};
const DX_HELPERS: &[(&str, u64, &str)] = &[
    (
        "DXSETUP.exe",
        517976,
        "8f47d7121ef6532ad9ad9901e44e237f5c30448b752028c58a9d19521414e40d",
    ),
    (
        "DSETUP.dll",
        95576,
        "2a61679eeedabf7d0d0ac14e5447486575622d6b7cfa56f136c1576ff96da21f",
    ),
    (
        "dsetup32.dll",
        1566040,
        "fb0e534f9b0926e518f1c2980640dfd29f14217cdfa37cf3a0c13349127ed9a8",
    ),
];
const RESTART_MARKER: &str = ".terraria-windows-restart-required-v1";
const SIGNATURE_SCRIPT: &str = "$ErrorActionPreference='Stop'; try { $s=Get-AuthenticodeSignature -LiteralPath $env:ALPHAGSM_WINDOWS_SUPPORT_INSTALLER; if ($s.Status -ne 'Valid' -or $null -eq $s.SignerCertificate -or $s.SignerCertificate.Subject -notmatch '(^|,\\s*)CN=Microsoft Corporation(,|$)' -or $s.SignerCertificate.Subject -notmatch '(^|,\\s*)O=Microsoft Corporation(,|$)') { exit 1 }; exit 0 } catch { exit 1 }";
const INTERACTIVE_SCRIPT: &str = include_str!("../../scripts/windows_support_interactive.ps1");
const XNA_PROBE_SCRIPT: &str = include_str!("../../scripts/windows_xna_probe.ps1");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsTerrariaRequirement {
    pub id: String,
    pub name: String,
    pub status: String,
    pub message: String,
    pub official_url: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsTerrariaSetupReport {
    pub platform: String,
    pub applicable: bool,
    pub status: String,
    pub prerequisite_id: String,
    pub name: String,
    pub message: String,
    pub official_url: String,
    pub can_install: bool,
    pub requirements: Vec<WindowsTerrariaRequirement>,
}
fn report(
    windows: bool,
    native: bool,
    module: &str,
    vc: RuntimeState,
    dx: RuntimeState,
    xna: RuntimeState,
    installer: bool,
    pending: bool,
) -> WindowsTerrariaSetupReport {
    let applicable = windows && native && matches!(module.trim(), "terraria" | "terraria.vanilla");
    let requirements: Vec<_> = if applicable {
        [(VC,vc),(DX,dx),(XNA,xna)].iter().map(|(package,state)| {
        let (status,message) = match state {
            RuntimeState::Ready => ("ready","The required x86 files and versions were verified."),
            RuntimeState::Missing => ("missing","Install this official Microsoft support package before starting Terraria."),
            RuntimeState::Unverified => ("unavailable","These required x86 files could not be verified. Install or repair the official package, then check again."),
        };
        WindowsTerrariaRequirement { id: package.id.into(), name: package.name.into(), status: status.into(), message: message.into(), official_url: package.page.into() }
    }).collect()
    } else {
        vec![]
    };
    let next = requirements
        .iter()
        .find(|requirement| requirement.status != "ready");
    let mut result = WindowsTerrariaSetupReport {
        platform: if windows {"windows"} else {"other"}.into(), applicable,
        status: next.map(|value|value.status.clone()).unwrap_or_else(||"ready".into()), prerequisite_id:"terraria-windows".into(),
        name: next.map(|value|value.name.clone()).unwrap_or_else(||"Terraria Windows support".into()),
        message: next.map(|value|value.message.clone()).unwrap_or_else(|| if applicable {"Microsoft's required x86 Visual C++, legacy DirectX and XNA support is ready for Terraria.".into()} else {"This setup does not require Windows Terraria support.".into()}),
        official_url: next.map(|value|value.official_url.clone()).unwrap_or_else(||VC.page.into()),
        can_install: applicable && next.is_some() && installer, requirements,
    };
    if applicable && pending {
        result.status = "restart-required".into();
        result.can_install = false;
        result.message = "Restart Windows to finish Microsoft support setup. After restarting, check support again before starting Terraria.".into();
    }
    result
}
fn native_backend(context: &DiscoveryContext) -> Result<bool, String> {
    let paths = resolve_config_paths(context);
    let system = paths
        .system_config_path
        .as_ref()
        .map(|path| inspect_config_file(path, ConfigScope::System));
    let user = inspect_config_file(&paths.user_config_path, ConfigScope::User);
    if system
        .as_ref()
        .is_some_and(|file| file.exists && file.read_error.is_some())
        || (user.exists && user.read_error.is_some())
    {
        return Err("The configured runtime could not be read. Review Runtime & Config, then check Windows support again.".into());
    }
    let settings = system
        .map(|file| parse_ini(&file.contents))
        .unwrap_or_default()
        .merged(&parse_ini(&user.contents));
    Ok(matches!(
        settings
            .get("runtime", "backend")
            .unwrap_or("process")
            .trim(),
        "process" | "subprocess"
    ))
}
fn powershell() -> Option<PathBuf> {
    super::windows_docker::windows_system_tool("WindowsPowerShell/v1.0/powershell.exe")
}
fn powershell_command_at(executable: &Path) -> Command {
    let mut command = Command::new(executable);
    // An app launched by PowerShell 7 can inherit Core-only module paths that
    // break Windows PowerShell's built-in Authenticode cmdlet. Use only the
    // matching Windows installation's modules in this child process.
    command.env(
        "PSModulePath",
        executable
            .parent()
            .expect("The fixed Windows PowerShell executable has a parent")
            .join("Modules"),
    );
    command
}
fn xna_state() -> RuntimeState {
    let Some(path) = powershell() else {
        return RuntimeState::Unverified;
    };
    let mut command = powershell_command_at(&path);
    command.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        XNA_PROBE_SCRIPT,
    ]);
    let Some(output) = super::windows_docker::bounded_output(&mut command, Duration::from_secs(4))
    else {
        return RuntimeState::Unverified;
    };
    match std::str::from_utf8(&output).ok().map(str::trim) {
        Some("ready") => RuntimeState::Ready,
        Some("missing") => RuntimeState::Missing,
        _ => RuntimeState::Unverified,
    }
}
fn boot_id() -> Option<String> {
    let mut command = powershell_command_at(&powershell()?);
    command.args(["-NoLogo","-NoProfile","-NonInteractive","-Command", "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); [Console]::Write([string](Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks)"]);
    // A healthy cold Windows ARM64 PowerShell/CIM query took 4.953 seconds in
    // native CI. Keep this bounded while allowing the first query to initialize.
    let bytes = super::windows_docker::bounded_output(&mut command, Duration::from_secs(10))?;
    let value = std::str::from_utf8(&bytes).ok()?.trim();
    (!value.is_empty() && value.len() <= 32 && value.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| value.to_string())
}
fn pending_with_boot(base: &Path, current: Option<&str>) -> bool {
    let marker = base.join(RESTART_MARKER);
    match fs::File::open(marker) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(_) => true,
        Ok(file) => {
            let mut value = String::new();
            if file.take(129).read_to_string(&mut value).is_err() || value.len() > 128 {
                return true;
            }
            vc2010_runtime::restart_pending(&value, current)
        }
    }
}
fn pending(context: &DiscoveryContext) -> bool {
    let base = desktop_install_root(context);
    match base.join(RESTART_MARKER).try_exists() {
        Ok(false) => false,
        Err(_) => true,
        _ => pending_with_boot(&base, boot_id().as_deref()),
    }
}
pub fn inspect_with_context(
    context: &DiscoveryContext,
    module: &str,
) -> Result<WindowsTerrariaSetupReport, String> {
    if !cfg!(windows) || !matches!(module.trim(), "terraria" | "terraria.vanilla") {
        return Ok(report(
            cfg!(windows),
            false,
            module,
            RuntimeState::Unverified,
            RuntimeState::Unverified,
            RuntimeState::Unverified,
            false,
            false,
        ));
    }
    let native = native_backend(context)?;
    Ok(report(
        true,
        native,
        module,
        if native {
            vc2010_runtime::inspect_native()
        } else {
            RuntimeState::Unverified
        },
        if native {
            vc2010_runtime::inspect_directx_native()
        } else {
            RuntimeState::Unverified
        },
        if native {
            xna_state()
        } else {
            RuntimeState::Unverified
        },
        powershell().is_some(),
        native && pending(context),
    ))
}
#[tauri::command]
pub async fn inspect_windows_terraria_setup(
    module_id: String,
) -> Result<WindowsTerrariaSetupReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let context = DiscoveryContext::from_system()
            .map_err(|_| "Windows support could not be inspected.".to_string())?;
        inspect_with_context(&context, &module_id)
    })
    .await
    .map_err(|_| "Windows support inspection stopped. Check again.".to_string())?
}
pub fn assert_server_ready(context: &DiscoveryContext, server_id: &str) -> Result<(), String> {
    if !cfg!(windows) {
        return Ok(());
    }
    let environment = super::discovery::discover_local_environment_with_context(context)
        .map_err(|_| "The local server could not be inspected.".to_string())?;
    let server = environment
        .servers
        .iter()
        .find(|server| server.id == server_id)
        .ok_or("Refresh the library and choose a registered local server.")?;
    if let Some(module) = &server.module {
        let report = inspect_with_context(context, module)?;
        if report.applicable && report.status != "ready" {
            return Err(report.message);
        }
    }
    Ok(())
}
fn command(script: &str, installer: &Path) -> Result<Command, String> {
    let mut command=powershell_command_at(&powershell().ok_or("Windows PowerShell is unavailable. Use the official Microsoft installer page, then check again.")?);
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ])
        .env("ALPHAGSM_WINDOWS_SUPPORT_INSTALLER", installer);
    super::runtime_paths::configure_background_command(&mut command);
    Ok(command)
}
fn wait(command: &mut Command, timeout: Duration) -> Result<i32, String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| {
            "Microsoft setup could not start. Retry or use its official page.".to_string()
        })?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status.code().unwrap_or(1)),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Microsoft setup has not finished. Complete any open installer, then check support again.".into());
            }
        }
    }
}
fn verify_integrity(path: &Path, bytes: u64, sha256: &str) -> Result<(), String> {
    let mut file = fs::File::open(path)
        .map_err(|_| "The downloaded installer could not be read.".to_string())?;
    if file
        .metadata()
        .map_err(|_| "The installer could not be inspected.")?
        .len()
        != bytes
    {
        return Err("The installer download is incomplete. It was not run.".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "The installer could not be verified.")?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    if format!("{:x}", hash.finalize()) != sha256 {
        return Err(
            "The Microsoft installer checksum did not match. It was not run. Retry the download."
                .into(),
        );
    }
    Ok(())
}
fn lock_file(path: &Path) -> Result<fs::File, String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    options
        .open(path)
        .map_err(|_| "The installer could not be locked for verification.".into())
}
fn verify_signature(path: &Path) -> Result<(), String> {
    if wait(
        &mut command(SIGNATURE_SCRIPT, path)?,
        Duration::from_secs(45),
    )? != 0
    {
        return Err("Windows could not verify the installer's Microsoft signature. It was not run. Retry or use the official Microsoft page.".into());
    }
    Ok(())
}
fn selected_package(
    report: &WindowsTerrariaSetupReport,
    expected: &str,
) -> Result<Package, String> {
    let next = report
        .requirements
        .iter()
        .find(|item| item.status != "ready");
    if !report.applicable || !report.can_install || next.is_none_or(|next| next.id != expected) {
        return Err(if report.status == "restart-required" {
            report.message.clone()
        } else {
            "Windows support requirements changed. Check support again and choose the displayed Microsoft package.".into()
        });
    }
    [VC, DX, XNA]
        .into_iter()
        .find(|package| package.id == expected)
        .ok_or("Choose a supported Microsoft package.".into())
}
fn reserve_restart_marker(context: &DiscoveryContext, boot: &str) -> Result<(), String> {
    let base = desktop_install_root(context);
    fs::create_dir_all(&base).map_err(|_| {
        "Windows restart state could not be saved. Microsoft setup was not started."
    })?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "The installer state could not be prepared.")?
        .as_nanos();
    let temporary = base.join(format!(
        ".windows-support-{}-{stamp}.tmp",
        std::process::id()
    ));
    let outcome = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(boot.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temporary, base.join(RESTART_MARKER))
    })();
    let _ = fs::remove_file(&temporary);
    outcome.map_err(|_| {
        "Windows restart state could not be saved. Microsoft setup was not started.".into()
    })
}
fn clear_restart_marker(context: &DiscoveryContext) -> Result<(), String> {
    match fs::remove_file(desktop_install_root(context).join(RESTART_MARKER)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(
            "Windows restart state could not be cleared. Restart Windows and check support again."
                .into(),
        ),
    }
}
fn installer_outcome(code: i32, state: RuntimeState) -> Result<&'static str, String> {
    match code {
        3010|1641=>Ok("Restart Windows to finish Microsoft support setup, then check support again."),
        0=>Ok(if state==RuntimeState::Ready {"This Microsoft support package is installed. Check requirements for the next step."}else{"Microsoft setup finished. Check support before starting Terraria."}),
        1638 if state==RuntimeState::Ready=>Ok("This Microsoft support package is already installed. Check requirements for the next step."),
        1602|1223=>Err("The Microsoft installer or Windows permission prompt was canceled. Your game files were preserved. Run the installer again when ready.".into()),
        _=>Err("Microsoft setup did not finish successfully. Run the official installer again, choose repair if offered, then check support.".into()),
    }
}
fn clear_restart_after_exit(code: i32, state: RuntimeState) -> bool {
    matches!(code, 0 | 1602 | 1223) || (code == 1638 && state == RuntimeState::Ready)
}
struct PreparedPackage {
    executable: PathBuf,
    _guards: Vec<fs::File>,
}

// Shared by interactive setup and the opt-in native verification test. This
// function only downloads, authenticates and extracts; it never installs an OS
// prerequisite or invokes an interactive installer.
fn prepare_package(
    package: Package,
    directory: &Path,
    progress: &mut dyn FnMut(&str),
) -> Result<PreparedPackage, String> {
    progress("Downloading the selected official Microsoft support package");
    let response = reqwest::blocking::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| "The installer download could not be prepared.")?
        .get(package.url)
        .send()
        .and_then(reqwest::blocking::Response::error_for_status)
        .map_err(|_| {
            "Microsoft's installer could not be downloaded. Check your connection and retry."
        })?;
    let installer = directory.join(if matches!(package.kind, PackageKind::Msi) {
        "microsoft-support.msi"
    } else {
        "microsoft-support.exe"
    });
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&installer)
        .map_err(|_| "The private installer file could not be created.")?;
    let count = std::io::copy(&mut response.take(package.bytes + 1), &mut file)
        .map_err(|_| "The installer download stopped. Retry the download.")?;
    file.flush()
        .map_err(|_| "The installer could not be saved.")?;
    drop(file);
    if count != package.bytes {
        return Err("Microsoft's installer had an unexpected size. It was not run.".into());
    }
    progress("Verifying Microsoft's installer");
    let mut guards = vec![lock_file(&installer)?];
    verify_integrity(&installer, package.bytes, package.sha256)?;
    verify_signature(&installer)?;
    let program = if matches!(package.kind, PackageKind::DirectX) {
        progress("Preparing Microsoft's DirectX setup files");
        let extracted = directory.join("directx");
        fs::create_dir(&extracted)
            .map_err(|_| "The DirectX setup directory could not be created.")?;
        let mut extract = Command::new(&installer);
        extract
            .args(["/Q", "/C"])
            .arg(format!("/T:{}", extracted.display()));
        super::runtime_paths::configure_background_command(&mut extract);
        if wait(&mut extract, Duration::from_secs(180))? != 0 {
            return Err(
                "Microsoft's DirectX setup files could not be prepared. Retry the download.".into(),
            );
        }
        for (name, bytes, hash) in DX_HELPERS {
            let path = extracted.join(name);
            guards.push(lock_file(&path)?);
            verify_integrity(&path, *bytes, hash)?;
        }
        let setup = extracted.join("DXSETUP.exe");
        verify_signature(&setup)?;
        setup
    } else {
        installer
    };
    Ok(PreparedPackage {
        executable: program,
        _guards: guards,
    })
}

fn install(expected: &str, progress: &mut dyn FnMut(&str)) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("This support setup is only for native Windows Terraria hosting.".into());
    }
    let context =
        DiscoveryContext::from_system().map_err(|_| "Windows support could not be inspected.")?;
    let _installation_lock = vc2010_runtime::lock_support_setup(&desktop_install_root(&context))?;
    let package = selected_package(
        &inspect_with_context(&context, "terraria.vanilla")?,
        expected,
    )?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "The installer location could not be prepared.")?
        .as_nanos();
    let directory = std::env::temp_dir().join(format!(
        "alphagsm-windows-support-{}-{stamp}",
        std::process::id()
    ));
    fs::create_dir(&directory)
        .map_err(|_| "The private installer directory could not be created.")?;
    let outcome = (|| {
        let prepared = prepare_package(package, &directory, progress)?;
        // Bind user consent to the displayed package even if external setup
        // changed requirements while this download was running.
        selected_package(
            &inspect_with_context(&context, "terraria.vanilla")?,
            expected,
        )?;
        let boot=boot_id().ok_or("The Windows boot state could not be verified. Check support again before running Microsoft setup.")?;
        // Reserve before launch so a crash or unknown completion cannot lose a
        // requested reboot. Known no-reboot exits clear it;3010/1641 retain it.
        reserve_restart_marker(&context, &boot)?;
        progress("Complete Microsoft's installer: review its license and approve the Windows permission prompt. A restart may be requested.");
        let mut interactive = command(INTERACTIVE_SCRIPT, &prepared.executable)?;
        interactive.env(
            "ALPHAGSM_WINDOWS_SUPPORT_KIND",
            if matches!(package.kind, PackageKind::Msi) {
                "msi"
            } else {
                "exe"
            },
        );
        let code = wait(&mut interactive, Duration::from_secs(1800))?;
        let state = match package.kind {
            PackageKind::Executable => vc2010_runtime::inspect_native(),
            PackageKind::DirectX => vc2010_runtime::inspect_directx_native(),
            PackageKind::Msi => xna_state(),
        };
        if clear_restart_after_exit(code, state) {
            clear_restart_marker(&context)?;
        }
        if package.id == DX.id && code == 1 && state == RuntimeState::Ready {
            progress("Microsoft DirectX setup requested or could require a restart. Restart Windows, then check support again.");
            return Ok(());
        }
        progress(installer_outcome(code, state)?);
        drop(prepared);
        Ok(())
    })();
    let _ = fs::remove_dir_all(&directory);
    outcome
}
#[tauri::command]
pub async fn install_windows_terraria_prerequisite(
    job_id: String,
    expected_requirement_id: String,
    app: tauri::AppHandle,
) -> Result<String, String> {
    if !cfg!(windows) {
        return Err("This support setup is only for Windows Terraria hosting.".into());
    }
    if ![VC.id, DX.id, XNA.id].contains(&expected_requirement_id.as_str()) {
        return Err("Choose a supported Microsoft package.".into());
    }
    crate::commands::job_state::start(&job_id, Some("terraria-windows-support".into()))?;
    let accepted = job_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut emit = |line: &str| {
            crate::commands::job_state::line(&job_id, line.into());
            let _ = app.emit(
                crate::commands::jobs::JOB_LINE_EVENT,
                super::runner::RunnerLineEvent {
                    job_id: job_id.clone(),
                    line: line.into(),
                    stream: "stdout".into(),
                    replace: false,
                },
            );
        };
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            install(&expected_requirement_id, &mut emit)
        }))
        .unwrap_or_else(|_| {
            Err(
                "Windows support setup stopped unexpectedly. Recheck support before retrying."
                    .into(),
            )
        });
        let code = match outcome {
            Ok(()) => 0,
            Err(error) => {
                crate::commands::job_state::line(&job_id, error.clone());
                let _ = app.emit(
                    crate::commands::jobs::JOB_LINE_EVENT,
                    super::runner::RunnerLineEvent {
                        job_id: job_id.clone(),
                        line: error,
                        stream: "stderr".into(),
                        replace: false,
                    },
                );
                1
            }
        };
        crate::commands::job_state::finish(&job_id, Some(code));
        let _ = app.emit(
            crate::commands::jobs::JOB_FINISH_EVENT,
            super::runner::RunnerFinishEvent {
                job_id,
                exit_code: Some(code),
                cancelled: false,
            },
        );
    });
    Ok(accepted)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn powershell_support_commands_use_only_the_matching_windows_modules() {
        let executable = std::env::temp_dir()
            .join("owned Windows PowerShell")
            .join("powershell.exe");
        let parent_modules = std::env::var_os("PSModulePath");
        let parent_path = std::env::var_os("PATH");
        let command = powershell_command_at(&executable);
        assert_eq!(command.get_program(), executable.as_os_str());
        let modules = executable.parent().unwrap().join("Modules");
        let environment: Vec<_> = command.get_envs().collect();
        assert_eq!(
            environment,
            vec![(
                std::ffi::OsStr::new("PSModulePath"),
                Some(modules.as_os_str())
            )]
        );
        assert_eq!(std::env::var_os("PSModulePath"), parent_modules);
        assert_eq!(std::env::var_os("PATH"), parent_path);
        assert_eq!(command.get_args().count(), 0);
    }
    #[test]
    #[cfg(windows)]
    #[ignore = "Downloads the three official packages; never installs or opens interactive setup"]
    fn prepares_real_microsoft_support_packages_without_installing() {
        assert_eq!(
            std::env::var("ALPHAGSM_VERIFY_WINDOWS_SUPPORT_DOWNLOADS").as_deref(),
            Ok("1"),
            "Explicit opt-in is required before downloading Microsoft packages"
        );
        let root = std::env::temp_dir().join(format!(
            "alphagsm Microsoft support verification {}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let outcome = (|| -> Result<(), String> {
            for package in [VC, DX, XNA] {
                let directory = root.join(package.id);
                fs::create_dir(&directory).map_err(|error| error.to_string())?;
                let prepared = prepare_package(package, &directory, &mut |_| {})?;
                assert!(prepared.executable.is_file());
                assert!(prepared
                    .executable
                    .canonicalize()
                    .unwrap()
                    .starts_with(root.canonicalize().unwrap()));
                assert_eq!(
                    prepared
                        .executable
                        .extension()
                        .and_then(|value| value.to_str()),
                    Some(if matches!(package.kind, PackageKind::Msi) {
                        "msi"
                    } else {
                        "exe"
                    })
                );
                drop(prepared);
            }
            Ok(())
        })();
        fs::remove_dir_all(root).unwrap();
        outcome.expect("The actual production download/signature/extraction seam must verify all three official packages");
    }
    #[test]
    #[cfg(windows)]
    fn windows_cim_boot_identity_is_stable_and_keeps_restart_pending() {
        let first = boot_id().expect("Windows PowerShell CIM must return the actual boot identity");
        let second = boot_id().expect("Windows boot identity must remain queryable");
        assert_eq!(
            first, second,
            "Rechecking the same boot cannot clear a requested restart"
        );
        assert!(
            !first.is_empty()
                && first.len() <= 32
                && first.bytes().all(|byte| byte.is_ascii_digit())
        );
        let root = std::env::temp_dir().join(format!(
            "alphagsm-cim-boot-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let context = DiscoveryContext {
            current_dir: root.join("working"),
            executable_dir: root.join("app"),
            home_dir: root.join("home"),
            local_app_data: Some(root.join("local")),
            env_system_config: None,
            env_user_config: None,
            path_env: None,
        };
        reserve_restart_marker(&context, &first).unwrap();
        let base = desktop_install_root(&context);
        assert!(pending_with_boot(&base, Some(&second)));
        assert!(pending_with_boot(&base, None));
        clear_restart_marker(&context).unwrap();
        assert!(!pending_with_boot(&base, Some(&second)));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn only_windows_native_terraria_is_affected() {
        for (windows, native, module) in [
            (false, true, "terraria.vanilla"),
            (true, false, "terraria.vanilla"),
            (true, true, "tf2"),
            (true, true, "terraria.tshock"),
        ] {
            let report = report(
                windows,
                native,
                module,
                RuntimeState::Missing,
                RuntimeState::Missing,
                RuntimeState::Missing,
                true,
                false,
            );
            assert!(!report.applicable);
            assert_eq!(report.status, "ready");
            assert!(!report.can_install);
        }
    }
    #[test]
    fn composite_ready_requires_all_packages_and_consent_cannot_switch_packages() {
        let report = report(
            true,
            true,
            "terraria",
            RuntimeState::Ready,
            RuntimeState::Missing,
            RuntimeState::Missing,
            true,
            false,
        );
        assert_eq!(report.status, "missing");
        assert_eq!(selected_package(&report, DX.id).unwrap().id, DX.id);
        assert!(selected_package(&report, VC.id).is_err());
        assert_eq!(report.requirements.len(), 3);
        assert_eq!(
            super::report(
                true,
                true,
                "terraria",
                RuntimeState::Ready,
                RuntimeState::Ready,
                RuntimeState::Ready,
                true,
                false
            )
            .status,
            "ready"
        );
    }
    #[test]
    fn restart_request_cannot_be_hidden_by_ready_dlls_or_recheck() {
        assert!(installer_outcome(3010, RuntimeState::Ready)
            .unwrap()
            .contains("Restart Windows"));
        let report = report(
            true,
            true,
            "terraria",
            RuntimeState::Ready,
            RuntimeState::Ready,
            RuntimeState::Ready,
            true,
            true,
        );
        assert_eq!(report.status, "restart-required");
        assert!(!report.can_install);
        let base =
            std::env::temp_dir().join(format!("alphagsm-reboot-test-{}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        fs::write(base.join(RESTART_MARKER), "639320000000000000").unwrap();
        assert!(pending_with_boot(&base, Some("639320000000000000")));
        assert!(pending_with_boot(&base, None));
        assert!(!pending_with_boot(&base, Some("639320000000000001")));
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn cancellation_and_failure_are_not_successful_installs() {
        assert!(installer_outcome(1223, RuntimeState::Missing)
            .unwrap_err()
            .contains("canceled"));
        assert!(installer_outcome(1603, RuntimeState::Missing).is_err());
        assert!(installer_outcome(1638, RuntimeState::Missing).is_err());
        assert!(installer_outcome(1638, RuntimeState::Ready).is_ok());
    }
    #[test]
    fn corrupted_download_is_rejected_even_when_size_matches() {
        let path =
            std::env::temp_dir().join(format!("alphagsm-vc2010-invalid-{}", std::process::id()));
        fs::write(&path, b"untrusted").unwrap();
        assert!(verify_integrity(&path, VC.bytes, VC.sha256).is_err());
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(VC.bytes)
            .unwrap();
        assert!(verify_integrity(&path, VC.bytes, VC.sha256)
            .unwrap_err()
            .contains("checksum"));
        fs::remove_file(path).unwrap();
    }
}
