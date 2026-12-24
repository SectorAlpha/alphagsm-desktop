use super::console::resolve_alphagsm_executable;
use super::discovery::DiscoveryContext;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

pub const CONSOLE_OUTPUT_EVENT: &str = "alphagsm-console-output";
pub const CONSOLE_EXIT_EVENT: &str = "alphagsm-console-exit";

const DEFAULT_CONSOLE_COLS: u16 = 120;
const DEFAULT_CONSOLE_ROWS: u16 = 36;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleLaunchResult {
    pub launched: bool,
    pub terminal: String,
    pub command_preview: String,
    pub session_id: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleOutputEvent {
    pub session_id: String,
    pub chunk: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleExitEvent {
    pub session_id: String,
    pub exit_code: Option<i32>,
}

#[derive(Clone)]
pub struct ConsoleSessionManager {
    inner: Arc<ConsoleSessionStore>,
}

struct ConsoleSessionStore {
    next_id: AtomicU64,
    sessions: Mutex<HashMap<String, ConsoleSessionHandle>>,
}

struct ConsoleSessionHandle {
    _activity: crate::commands::update_activity::ActivityGuard,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send>,
}

struct SpawnedConsoleProcess {
    command_preview: String,
    reader: Box<dyn Read + Send>,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send>,
}

impl Default for ConsoleSessionManager {
    fn default() -> Self {
        Self {
            inner: Arc::new(ConsoleSessionStore {
                next_id: AtomicU64::new(1),
                sessions: Mutex::new(HashMap::new()),
            }),
        }
    }
}

impl ConsoleSessionManager {
    fn allocate_session_id(&self) -> String {
        let next = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        format!("console-session-{next}")
    }

    fn insert(&self, session_id: String, handle: ConsoleSessionHandle) -> Result<(), String> {
        self.inner
            .sessions
            .lock()
            .map_err(|_| "Console session store is poisoned.".to_string())?
            .insert(session_id, handle);
        Ok(())
    }

    fn remove(&self, session_id: &str) -> Result<Option<ConsoleSessionHandle>, String> {
        Ok(self
            .inner
            .sessions
            .lock()
            .map_err(|_| "Console session store is poisoned.".to_string())?
            .remove(session_id))
    }

    fn with_handle_mut<T, F>(&self, session_id: &str, callback: F) -> Result<T, String>
    where
        F: FnOnce(&mut ConsoleSessionHandle) -> Result<T, String>,
    {
        let mut sessions = self
            .inner
            .sessions
            .lock()
            .map_err(|_| "Console session store is poisoned.".to_string())?;
        let handle = sessions
            .get_mut(session_id)
            .ok_or_else(|| format!("Console session not found: {session_id}"))?;
        callback(handle)
    }
}

pub fn start_console_session(
    server_id: &str,
    app: &AppHandle,
    sessions: &ConsoleSessionManager,
) -> Result<ConsoleLaunchResult, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    let activity = crate::commands::update_activity::begin_console()?;
    let spawned = spawn_console_process_with_context(server_id, &context)?;
    let session_id = sessions.allocate_session_id();

    sessions.insert(
        session_id.clone(),
        ConsoleSessionHandle {
            _activity: activity,
            master: spawned.master,
            writer: spawned.writer,
            child: spawned.child,
        },
    )?;

    spawn_reader_thread(
        app.clone(),
        sessions.clone(),
        session_id.clone(),
        spawned.reader,
    );

    Ok(ConsoleLaunchResult {
        launched: true,
        terminal: "desktop-client-console".to_string(),
        command_preview: spawned.command_preview,
        session_id,
    })
}

fn spawn_console_process_with_context(
    server_id: &str,
    context: &DiscoveryContext,
) -> Result<SpawnedConsoleProcess, String> {
    let alphagsm_executable = resolve_alphagsm_executable(context).ok_or_else(|| {
        "AlphaGSM executable could not be resolved for console connection.".to_string()
    })?;
    let command_preview = format!("{} {} connect", alphagsm_executable.display(), server_id);

    let pty = native_pty_system()
        .openpty(PtySize {
            cols: DEFAULT_CONSOLE_COLS,
            rows: DEFAULT_CONSOLE_ROWS,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| error.to_string())?;

    let mut command = CommandBuilder::new(alphagsm_executable.to_string_lossy().into_owned());
    if let Some(path) = super::windows_docker::docker_child_path(context) { command.env("PATH", path); }
    let paths = super::discovery::resolve_config_paths(context);
    if paths.alphagsm_root.is_some_and(|root| root.join(".desktop-runtime.json").is_file()) {
        if let Some(config) = paths.system_config_path {
            command.env("ALPHAGSM_CONFIG_LOCATION", config);
        }
        command.env("ALPHAGSM_USERCONFIG_LOCATION", paths.user_config_path);
        command.env_remove("ALPHAGSM_VERSION");
        command.env_remove("PYTHONHOME");
        command.env_remove("PYTHONPATH");
        command.env("PYTHONNOUSERSITE", "1");
    }
    command.env("PYTHONUNBUFFERED", "1");
    command.env("PYTHONIOENCODING", "utf-8");
    command.arg(server_id);
    command.arg("connect");

    let child = pty
        .slave
        .spawn_command(command)
        .map_err(|error| error.to_string())?;
    drop(pty.slave);

    let reader = pty
        .master
        .try_clone_reader()
        .map_err(|error| error.to_string())?;
    let writer = pty
        .master
        .take_writer()
        .map_err(|error| error.to_string())?;

    Ok(SpawnedConsoleProcess {
        command_preview,
        reader,
        master: pty.master,
        writer,
        child,
    })
}

pub fn send_console_session_input(
    sessions: &ConsoleSessionManager,
    session_id: &str,
    input: &str,
) -> Result<(), String> {
    let mut payload = input.to_string();
    if !payload.ends_with('\r') && !payload.ends_with('\n') {
        payload.push('\r');
    }

    sessions.with_handle_mut(session_id, |handle| {
        handle
            .writer
            .write_all(payload.as_bytes())
            .map_err(|error| error.to_string())?;
        handle.writer.flush().map_err(|error| error.to_string())
    })
}

pub fn resize_console_session(
    sessions: &ConsoleSessionManager,
    session_id: &str,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let cols = cols.max(1);
    let rows = rows.max(1);

    sessions.with_handle_mut(session_id, |handle| {
        handle
            .master
            .resize(PtySize {
                cols,
                rows,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| error.to_string())
    })
}

pub fn close_console_session(
    app: &AppHandle,
    sessions: &ConsoleSessionManager,
    session_id: &str,
) -> Result<(), String> {
    let mut handle = sessions
        .remove(session_id)?
        .ok_or_else(|| format!("Console session not found: {session_id}"))?;

    let _ = handle.writer.flush();
    let _ = handle.child.kill();
    let _ = handle.child.wait();

    let _ = app.emit(
        CONSOLE_EXIT_EVENT,
        ConsoleExitEvent {
            session_id: session_id.to_string(),
            exit_code: None,
        },
    );

    Ok(())
}

fn spawn_reader_thread(
    app: AppHandle,
    sessions: ConsoleSessionManager,
    session_id: String,
    mut reader: Box<dyn Read + Send>,
) {
    std::thread::spawn(move || {
        let mut buffer = [0_u8; 4096];

        loop {
            match reader.read(&mut buffer) {
                Ok(0) => {
                    emit_exit(&app, &sessions, &session_id, None);
                    break;
                }
                Ok(read) => {
                    let chunk = String::from_utf8_lossy(&buffer[..read]).into_owned();
                    let _ = app.emit(
                        CONSOLE_OUTPUT_EVENT,
                        ConsoleOutputEvent {
                            session_id: session_id.clone(),
                            chunk,
                        },
                    );
                }
                Err(error) => {
                    let _ = app.emit(
                        CONSOLE_OUTPUT_EVENT,
                        ConsoleOutputEvent {
                            session_id: session_id.clone(),
                            chunk: format!("\n[alphagsm-desktop] console stream error: {error}\n"),
                        },
                    );
                    emit_exit(&app, &sessions, &session_id, None);
                    break;
                }
            }
        }
    });
}

fn emit_exit(
    app: &AppHandle,
    sessions: &ConsoleSessionManager,
    session_id: &str,
    exit_code: Option<i32>,
) {
    match sessions.remove(session_id) {
        Ok(Some(mut handle)) => {
            // Keep the native activity guard until the connector has really exited.
            let _ = handle.child.kill();
            let _ = handle.child.wait();
            let _ = app.emit(
                CONSOLE_EXIT_EVENT,
                ConsoleExitEvent {
                    session_id: session_id.to_string(),
                    exit_code,
                },
            );
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::spawn_console_process_with_context;
    use crate::alphagsm::discovery::DiscoveryContext;
    use std::fs;
    use std::path::PathBuf;
    use std::thread;
    use std::time::Duration;

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    fn make_test_context(bin_dir: &PathBuf, root: &PathBuf) -> DiscoveryContext {
        DiscoveryContext {
            current_dir: root.clone(),
            executable_dir: root.clone(),
            home_dir: root.clone(),
            local_app_data: None,
            env_system_config: None,
            env_user_config: None,
            path_env: Some(bin_dir.display().to_string()),
        }
    }

    #[cfg(unix)]
    fn write_fake_alphagsm(root: &PathBuf, script: &str) {
        let bin_dir = root.join("bin");
        fs::create_dir_all(&bin_dir).expect("failed to create fake AlphaGSM bin directory");
        let command_path = bin_dir.join("alphagsm");
        fs::write(&command_path, script).expect("failed to write fake alphagsm command");
        let mut permissions = fs::metadata(&command_path)
            .expect("failed to stat fake alphagsm command")
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&command_path, permissions)
            .expect("failed to mark fake alphagsm command executable");
    }

    #[cfg(unix)]
    #[test]
    fn spawns_console_session_against_resolved_alphagsm_executable() {
        let root = std::env::temp_dir().join(format!(
            "alphagsm-console-session-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("failed to create temp test root");
        let bin_dir = root.join("bin");
        write_fake_alphagsm(
            &root,
            "#!/usr/bin/env bash\nprintf 'connected:%s\\n' \"$1\"\nwhile IFS= read -r line; do\n  printf 'input:%s\\n' \"$line\"\n  if [ \"$line\" = \"exit\" ]; then\n    break\n  fi\ndone\n",
        );
        let context = make_test_context(&bin_dir, &root);

        let mut process = spawn_console_process_with_context("mc-local", &context)
            .expect("expected fake AlphaGSM console command to spawn");

        process
            .writer
            .write_all(b"status\nexit\n")
            .expect("failed to write console input");
        process
            .writer
            .flush()
            .expect("failed to flush console input");

        thread::sleep(Duration::from_millis(100));

        let mut output = String::new();
        let mut buffer = [0_u8; 2048];
        loop {
            match process.reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => output.push_str(&String::from_utf8_lossy(&buffer[..read])),
                Err(error) => panic!("failed to read fake console output: {error}"),
            }
        }

        let _ = process.child.wait();

        assert!(process.command_preview.contains("mc-local connect"));
        assert!(output.contains("connected:mc-local"));
        assert!(output.contains("input:status"));
        assert!(output.contains("input:exit"));

        let _ = fs::remove_dir_all(root);
    }
}
