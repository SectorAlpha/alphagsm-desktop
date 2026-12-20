//! CI-only launcher. Tauri's proxy suppresses native-driver stdout, so preserve
//! the official proxy while asking the verified Microsoft binary for a log.
use std::{env, fs, path::PathBuf, process::{Command, ExitCode}};

fn run() -> Result<i32, String> {
    let binary = PathBuf::from(env::var_os("ALPHAGSM_EDGE_DRIVER_BINARY")
        .ok_or("The verified Microsoft Edge driver path is missing.")?);
    let log = PathBuf::from(env::var_os("ALPHAGSM_EDGE_DRIVER_LOG")
        .ok_or("The native Edge driver diagnostic path is missing.")?);
    if !binary.is_file() || fs::canonicalize(&binary).ok() == env::current_exe().ok().and_then(|path| fs::canonicalize(path).ok()) {
        return Err("The Microsoft Edge driver path is invalid or points at its logger.".into());
    }
    if let Some(parent) = log.parent() { fs::create_dir_all(parent).map_err(|error| error.to_string())?; }
    let status = Command::new(binary)
        .args(env::args_os().skip(1))
        .arg("--verbose")
        .arg(format!("--log-path={}", log.display()))
        .status().map_err(|error| format!("The Microsoft Edge driver could not start: {error}"))?;
    Ok(status.code().unwrap_or(1))
}

fn main() -> ExitCode {
    match run() {
        Ok(code) => ExitCode::from(code.clamp(0, 255) as u8),
        Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
    }
}
