use super::console::resolve_alphagsm_executable;
use super::discovery::DiscoveryContext;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const CONSOLE_OUTPUT_EVENT: &str = "alphagsm-console-output";
pub const CONSOLE_EXIT_EVENT: &str = "alphagsm-console-exit";

const DEFAULT_CONSOLE_COLS: u16 = 120;
const DEFAULT_CONSOLE_ROWS: u16 = 36;
/// Output that arrives before the view calls `console_ready` is held up to this size.
/// Past it the oldest bytes are dropped: the tail holds the reason a console ended.
const EARLY_OUTPUT_LIMIT: usize = 64 * 1024;
/// Finished sessions whose view never became ready are kept only this many at a time.
const UNCLAIMED_SESSION_LIMIT: usize = 8;
/// After the PTY closes, the connector is given this long to report its own exit code
/// before it is killed.
const EXIT_REAP_ATTEMPTS: u32 = 40;
const EXIT_REAP_INTERVAL: Duration = Duration::from_millis(25);
const EARLY_OUTPUT_TRUNCATED_NOTE: &str =
    "[alphagsm-desktop] Earlier console output was dropped; showing the latest 64 KiB.\n";

/// Sends one console event to the frontend. Tauri's `AppHandle::emit` in the app,
/// a channel in tests.
pub type ConsoleEmitter = Arc<dyn Fn(&str, Value) + Send + Sync>;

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
    deliveries: Mutex<ConsoleDeliveries>,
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

/// Output and exit for sessions whose view has not called `console_ready` yet, plus
/// finished sessions still holding their exit for a view that may yet become ready.
#[derive(Default)]
struct ConsoleDeliveries {
    by_session: HashMap<String, Arc<Mutex<ConsoleDelivery>>>,
    unclaimed: VecDeque<String>,
}

#[derive(Default)]
struct ConsoleDelivery {
    ready: bool,
    pending: VecDeque<u8>,
    truncated: bool,
    exit: Option<Option<i32>>,
}

impl ConsoleDelivery {
    /// Holds early output, keeping only the latest `EARLY_OUTPUT_LIMIT` bytes.
    fn buffer(&mut self, bytes: &[u8]) {
        self.pending.extend(bytes.iter().copied());
        let excess = self.pending.len().saturating_sub(EARLY_OUTPUT_LIMIT);
        if excess > 0 {
            self.pending.drain(..excess);
            self.truncated = true;
        }
    }

    fn take_pending_chunk(&mut self) -> Option<String> {
        if self.pending.is_empty() {
            return None;
        }
        let bytes: Vec<u8> = self.pending.drain(..).collect();
        let mut chunk = String::new();
        if std::mem::take(&mut self.truncated) {
            chunk.push_str(EARLY_OUTPUT_TRUNCATED_NOTE);
        }
        chunk.push_str(&String::from_utf8_lossy(&bytes));
        Some(chunk)
    }
}

impl Default for ConsoleSessionManager {
    fn default() -> Self {
        Self {
            inner: Arc::new(ConsoleSessionStore {
                next_id: AtomicU64::new(1),
                sessions: Mutex::new(HashMap::new()),
                deliveries: Mutex::new(ConsoleDeliveries::default()),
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

    fn deliveries(&self) -> Result<std::sync::MutexGuard<'_, ConsoleDeliveries>, String> {
        self.inner
            .deliveries
            .lock()
            .map_err(|_| "Console session store is poisoned.".to_string())
    }

    fn register_delivery(&self, session_id: &str) -> Result<Arc<Mutex<ConsoleDelivery>>, String> {
        let delivery = Arc::new(Mutex::new(ConsoleDelivery::default()));
        self.deliveries()?
            .by_session
            .insert(session_id.to_string(), Arc::clone(&delivery));
        Ok(delivery)
    }

    fn forget_delivery(&self, session_id: &str) {
        if let Ok(mut deliveries) = self.deliveries() {
            deliveries.by_session.remove(session_id);
            deliveries.unclaimed.retain(|id| id != session_id);
        }
    }

    /// Emits the exit now if the view is ready, else holds it for `console_ready`.
    /// Only a few finished-but-unclaimed sessions are kept, so a view that never
    /// becomes ready cannot make this grow without bound.
    fn record_exit(&self, emit: &ConsoleEmitter, session_id: &str, exit_code: Option<i32>) {
        let Ok(mut deliveries) = self.deliveries() else {
            return;
        };
        let Some(delivery) = deliveries.by_session.get(session_id).cloned() else {
            return;
        };
        let Ok(mut delivery) = delivery.lock() else {
            deliveries.by_session.remove(session_id);
            return;
        };
        if delivery.ready {
            emit_exit_event(emit, session_id, exit_code);
            drop(delivery);
            deliveries.by_session.remove(session_id);
            return;
        }
        delivery.exit = Some(exit_code);
        drop(delivery);
        deliveries.unclaimed.push_back(session_id.to_string());
        while deliveries.unclaimed.len() > UNCLAIMED_SESSION_LIMIT {
            if let Some(oldest) = deliveries.unclaimed.pop_front() {
                deliveries.by_session.remove(&oldest);
            }
        }
    }
}

fn emit_output_event(emit: &ConsoleEmitter, session_id: &str, chunk: String) {
    if let Ok(payload) = serde_json::to_value(ConsoleOutputEvent {
        session_id: session_id.to_string(),
        chunk,
    }) {
        emit(CONSOLE_OUTPUT_EVENT, payload);
    }
}

fn emit_exit_event(emit: &ConsoleEmitter, session_id: &str, exit_code: Option<i32>) {
    if let Ok(payload) = serde_json::to_value(ConsoleExitEvent {
        session_id: session_id.to_string(),
        exit_code,
    }) {
        emit(CONSOLE_EXIT_EVENT, payload);
    }
}

fn app_emitter(app: &AppHandle) -> ConsoleEmitter {
    let app = app.clone();
    Arc::new(move |event: &str, payload: Value| {
        let _ = app.emit(event, payload);
    })
}

pub fn start_console_session(
    server_id: &str,
    app: &AppHandle,
    sessions: &ConsoleSessionManager,
) -> Result<ConsoleLaunchResult, String> {
    let context = DiscoveryContext::from_system().map_err(|error| error.to_string())?;
    start_console_session_with(server_id, &context, sessions, app_emitter(app))
}

/// Starts the connector. Its output and exit are held until the view calls
/// `console_ready`, so a console that ends at once still shows why.
fn start_console_session_with(
    server_id: &str,
    context: &DiscoveryContext,
    sessions: &ConsoleSessionManager,
    emit: ConsoleEmitter,
) -> Result<ConsoleLaunchResult, String> {
    let activity = crate::commands::update_activity::begin_console()?;
    let spawned = spawn_console_process_with_context(server_id, context)?;
    let session_id = sessions.allocate_session_id();
    let delivery = sessions.register_delivery(&session_id)?;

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
        emit,
        sessions.clone(),
        session_id.clone(),
        delivery,
        spawned.reader,
    );

    Ok(ConsoleLaunchResult {
        launched: true,
        terminal: "desktop-client-console".to_string(),
        command_preview: spawned.command_preview,
        session_id,
    })
}

/// Called once the view's listeners are registered: sends the held output, then the
/// held exit if the connector already ended. A finished session still holding its exit
/// emits it here; unknown, closed or already-delivered sessions are a no-op.
pub fn console_ready(
    app: &AppHandle,
    sessions: &ConsoleSessionManager,
    session_id: &str,
) -> Result<(), String> {
    console_ready_with(&app_emitter(app), sessions, session_id)
}

fn console_ready_with(
    emit: &ConsoleEmitter,
    sessions: &ConsoleSessionManager,
    session_id: &str,
) -> Result<(), String> {
    let mut deliveries = sessions.deliveries()?;
    let Some(delivery) = deliveries.by_session.get(session_id).cloned() else {
        return Ok(());
    };
    let mut delivery = delivery
        .lock()
        .map_err(|_| "Console session store is poisoned.".to_string())?;
    delivery.ready = true;
    if let Some(chunk) = delivery.take_pending_chunk() {
        emit_output_event(emit, session_id, chunk);
    }
    if let Some(exit_code) = delivery.exit.take() {
        emit_exit_event(emit, session_id, exit_code);
        drop(delivery);
        deliveries.by_session.remove(session_id);
        deliveries.unclaimed.retain(|id| id != session_id);
    }
    Ok(())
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
    if let Some(path) = super::windows_docker::docker_child_path(context) {
        command.env("PATH", path);
    }
    let paths = super::discovery::resolve_config_paths(context);
    if paths
        .alphagsm_root
        .is_some_and(|root| root.join(".desktop-runtime.json").is_file())
    {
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
    close_console_session_with(&app_emitter(app), sessions, session_id)
}

fn close_console_session_with(
    emit: &ConsoleEmitter,
    sessions: &ConsoleSessionManager,
    session_id: &str,
) -> Result<(), String> {
    let held = sessions.deliveries()?.by_session.contains_key(session_id);
    sessions.forget_delivery(session_id);

    let Some(mut handle) = sessions.remove(session_id)? else {
        // Already ended: dropping any held output is all that is left to do.
        return if held {
            Ok(())
        } else {
            Err(format!("Console session not found: {session_id}"))
        };
    };

    let _ = handle.writer.flush();
    let _ = handle.child.kill();
    let _ = handle.child.wait();

    emit_exit_event(emit, session_id, None);

    Ok(())
}

fn spawn_reader_thread(
    emit: ConsoleEmitter,
    sessions: ConsoleSessionManager,
    session_id: String,
    delivery: Arc<Mutex<ConsoleDelivery>>,
    mut reader: Box<dyn Read + Send>,
) {
    std::thread::spawn(move || {
        let mut buffer = [0_u8; 4096];

        loop {
            match reader.read(&mut buffer) {
                Ok(0) => {
                    finish_session(&emit, &sessions, &session_id);
                    break;
                }
                Ok(read) => deliver_output(&emit, &delivery, &session_id, &buffer[..read]),
                Err(error) => {
                    let message = format!("\n[alphagsm-desktop] console stream error: {error}\n");
                    deliver_output(&emit, &delivery, &session_id, message.as_bytes());
                    finish_session(&emit, &sessions, &session_id);
                    break;
                }
            }
        }
    });
}

fn deliver_output(
    emit: &ConsoleEmitter,
    delivery: &Mutex<ConsoleDelivery>,
    session_id: &str,
    bytes: &[u8],
) {
    let Ok(mut delivery) = delivery.lock() else {
        return;
    };
    if delivery.ready {
        emit_output_event(
            emit,
            session_id,
            String::from_utf8_lossy(bytes).into_owned(),
        );
    } else {
        delivery.buffer(bytes);
    }
}

fn finish_session(emit: &ConsoleEmitter, sessions: &ConsoleSessionManager, session_id: &str) {
    // A closed session already reported its exit.
    let Ok(Some(mut handle)) = sessions.remove(session_id) else {
        return;
    };
    // Keep the native activity guard until the connector has really exited.
    let exit_code = reap_exit_code(&mut handle.child);
    sessions.record_exit(emit, session_id, exit_code);
}

/// The connector's own exit code when it has ended or ends shortly after its PTY
/// closes; `None` only when it had to be killed.
fn reap_exit_code(child: &mut Box<dyn portable_pty::Child + Send>) -> Option<i32> {
    for _ in 0..EXIT_REAP_ATTEMPTS {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status.exit_code() as i32),
            Ok(None) => std::thread::sleep(EXIT_REAP_INTERVAL),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

#[cfg(test)]
mod tests {
    use super::{
        close_console_session_with, console_ready_with, spawn_console_process_with_context,
        start_console_session_with, ConsoleDelivery, ConsoleEmitter, ConsoleSessionManager,
        CONSOLE_EXIT_EVENT, CONSOLE_OUTPUT_EVENT, EARLY_OUTPUT_LIMIT, UNCLAIMED_SESSION_LIMIT,
    };
    use crate::alphagsm::discovery::DiscoveryContext;
    use serde_json::Value;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::mpsc::{channel, Receiver};
    use std::sync::Arc;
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

    fn channel_emitter() -> (ConsoleEmitter, Receiver<(String, Value)>) {
        let (tx, rx) = channel();
        let tx = std::sync::Mutex::new(tx);
        let emit: ConsoleEmitter = Arc::new(move |event: &str, payload: Value| {
            let _ = tx.lock().unwrap().send((event.to_string(), payload));
        });
        (emit, rx)
    }

    /// Collects events until the session's exit event, returning output and exit code.
    fn collect_until_exit(rx: &Receiver<(String, Value)>, session_id: &str) -> (String, Value) {
        let mut output = String::new();
        loop {
            let (event, payload) = rx
                .recv_timeout(Duration::from_secs(10))
                .expect("timed out waiting for console events");
            assert_eq!(payload["sessionId"], session_id);
            if event == CONSOLE_EXIT_EVENT {
                return (output, payload["exitCode"].clone());
            }
            assert_eq!(event, CONSOLE_OUTPUT_EVENT);
            output.push_str(payload["chunk"].as_str().unwrap());
        }
    }

    #[cfg(unix)]
    fn fake_root(name: &str, script: &str) -> (PathBuf, DiscoveryContext) {
        let root =
            std::env::temp_dir().join(format!("alphagsm-console-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("failed to create temp test root");
        write_fake_alphagsm(&root, script);
        let context = make_test_context(&root.join("bin"), &root);
        (root, context)
    }

    #[cfg(unix)]
    #[test]
    fn early_exit_is_delivered_after_ready() {
        let (root, context) = fake_root(
            "early-exit",
            "#!/usr/bin/env bash\nprintf 'There is no screen to be resumed matching AlphaGSM#%s.\\n' \"$1\"\nexit 1\n",
        );
        let sessions = ConsoleSessionManager::default();
        let (emit, rx) = channel_emitter();

        let launch = start_console_session_with("mc-local", &context, &sessions, emit.clone())
            .expect("expected fake AlphaGSM console command to spawn");

        // The connector ends long before the view is ready; nothing may be lost.
        thread::sleep(Duration::from_millis(1500));
        assert!(
            rx.try_recv().is_err(),
            "console events must wait until the view is ready"
        );

        console_ready_with(&emit, &sessions, &launch.session_id).expect("ready should succeed");
        let (output, exit_code) = collect_until_exit(&rx, &launch.session_id);
        assert!(output.contains("There is no screen to be resumed matching AlphaGSM#mc-local."));
        assert_eq!(exit_code, 1);

        // A second ready, or one for a session that never existed, is harmless.
        console_ready_with(&emit, &sessions, &launch.session_id).expect("repeat ready is Ok");
        console_ready_with(&emit, &sessions, "console-session-missing").expect("unknown is Ok");
        assert!(rx.try_recv().is_err());

        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn real_exit_code_reported() {
        let (root, context) = fake_root(
            "exit-code",
            "#!/usr/bin/env bash\nsleep 0.3\nprintf 'Error running command\\nScreen Failed with return value: 3\\n'\nexit 3\n",
        );
        let sessions = ConsoleSessionManager::default();
        let (emit, rx) = channel_emitter();

        let launch = start_console_session_with("mc-local", &context, &sessions, emit.clone())
            .expect("expected fake AlphaGSM console command to spawn");
        console_ready_with(&emit, &sessions, &launch.session_id).expect("ready should succeed");

        let (output, exit_code) = collect_until_exit(&rx, &launch.session_id);
        assert!(output.contains("Screen Failed with return value: 3"));
        assert_eq!(exit_code, 3, "the connector's own exit code, not a kill");

        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn closing_an_unready_session_kills_it_and_drops_held_output() {
        let (root, context) = fake_root(
            "close-unready",
            "#!/usr/bin/env bash\nprintf 'attached\\n'\nsleep 30\n",
        );
        let sessions = ConsoleSessionManager::default();
        let (emit, rx) = channel_emitter();

        let launch = start_console_session_with("mc-local", &context, &sessions, emit.clone())
            .expect("expected fake AlphaGSM console command to spawn");
        thread::sleep(Duration::from_millis(300));

        close_console_session_with(&emit, &sessions, &launch.session_id).expect("close succeeds");
        let (output, exit_code) = collect_until_exit(&rx, &launch.session_id);
        assert_eq!(output, "", "held output is dropped with the closed view");
        assert_eq!(exit_code, Value::Null);
        assert!(sessions.deliveries().unwrap().by_session.is_empty());

        thread::sleep(Duration::from_millis(300));
        console_ready_with(&emit, &sessions, &launch.session_id).expect("ready after close is Ok");
        assert!(
            rx.try_recv().is_err(),
            "a closed session emits nothing more"
        );

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn early_output_keeps_the_latest_64_kib() {
        let mut delivery = ConsoleDelivery::default();
        delivery.buffer(&vec![b'a'; EARLY_OUTPUT_LIMIT]);
        delivery.buffer(b"There is no screen to be resumed");
        assert_eq!(delivery.pending.len(), EARLY_OUTPUT_LIMIT);

        let chunk = delivery.take_pending_chunk().expect("held output");
        assert!(chunk.starts_with("[alphagsm-desktop] Earlier console output was dropped"));
        assert!(chunk.ends_with("There is no screen to be resumed"));
        assert!(delivery.take_pending_chunk().is_none());
    }

    #[test]
    fn finished_sessions_that_never_become_ready_are_bounded() {
        let sessions = ConsoleSessionManager::default();
        let (emit, rx) = channel_emitter();
        for index in 0..(UNCLAIMED_SESSION_LIMIT + 4) {
            let session_id = format!("console-session-{index}");
            let delivery = sessions.register_delivery(&session_id).unwrap();
            delivery.lock().unwrap().buffer(b"output");
            sessions.record_exit(&emit, &session_id, Some(1));
        }
        assert!(rx.try_recv().is_err());
        let held = sessions.deliveries().unwrap().by_session.len();
        assert_eq!(held, UNCLAIMED_SESSION_LIMIT);

        // The newest is still delivered when its view becomes ready.
        let newest = format!("console-session-{}", UNCLAIMED_SESSION_LIMIT + 3);
        console_ready_with(&emit, &sessions, &newest).unwrap();
        let (output, exit_code) = collect_until_exit(&rx, &newest);
        assert_eq!(output, "output");
        assert_eq!(exit_code, 1);
        // The oldest was dropped; its ready is a harmless no-op.
        console_ready_with(&emit, &sessions, "console-session-0").unwrap();
        assert!(rx.try_recv().is_err());
    }
}
