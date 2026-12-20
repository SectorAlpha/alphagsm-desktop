//! Native entry point for a separately versioned, source-based AlphaGSM pack.
//! No shell, PATH lookup, Python installation, or developer tools are required.
use std::{
    env,
    path::PathBuf,
    process::{Command, ExitCode},
};
fn run() -> Result<i32, Box<dyn std::error::Error>> {
    let executable = env::current_exe()?;
    let parent = executable.parent().ok_or("Invalid runtime layout")?;
    let root = if parent.file_name().is_some_and(|name| name == "bin") {
        parent.parent().ok_or("Invalid runtime layout")?
    } else {
        parent
    };
    let entry = match executable.file_stem().and_then(|name| name.to_str()) {
        Some("alphagsm-internal") => root.join("alphagsm-internal.py"),
        Some("alphagsm-downloads") => root.join("alphagsm-downloads.py"),
        _ => root.join("alphagsm"),
    };
    let python: PathBuf = if cfg!(windows) {
        root.join("python/python.exe")
    } else {
        root.join("python/bin/python3")
    };
    let mut command = Command::new(python);
    command
        .arg("-I")
        .arg("-B")
        .arg(entry)
        .args(env::args_os().skip(1));
    command.env_remove("PYTHONHOME").env_remove("PYTHONPATH");
    // -B covers this interpreter; the environment also covers worker launches.
    command.env("PYTHONDONTWRITEBYTECODE", "1");
    let private_bin = if cfg!(windows) {
        root.join("python")
    } else {
        root.join("python/bin")
    };
    let mut paths = vec![private_bin];
    if let Some(existing) = env::var_os("PATH") {
        paths.extend(env::split_paths(&existing));
    }
    command.env("PATH", env::join_paths(paths)?);
    // A pack's immutable files live under BASE/runtimes/VERSION. Configuration
    // is deliberately outside this tree and survives every activation.
    if env::var_os("ALPHAGSM_CONFIG_LOCATION").is_none() {
        let base = root
            .parent()
            .filter(|path| path.file_name().is_some_and(|name| name == "runtimes"))
            .and_then(|path| path.parent());
        command.env(
            "ALPHAGSM_CONFIG_LOCATION",
            base.unwrap_or(root).join("alphagsm.conf"),
        );
    }
    Ok(command.status()?.code().unwrap_or(1))
}
fn main() -> ExitCode {
    match run() {
        Ok(code) => ExitCode::from(code.clamp(0, 255) as u8),
        Err(error) => {
            eprintln!("AlphaGSM runtime could not start: {error}");
            ExitCode::FAILURE
        }
    }
}
