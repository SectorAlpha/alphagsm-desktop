use serde::Serialize;
use std::collections::VecDeque;
use std::process::{Child, ExitStatus};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// Refusal for jobs that may launch a game server (start, restart).
pub const NOT_CANCELLABLE: &str = "Start and restart can't be cancelled, because stopping them part-way could stop the game server. Wait for them to finish.";
const ALREADY_FINISHED: &str = "This job has already finished.";
const NO_PROCESS: &str = "This job can't be cancelled. Wait for it to finish.";
/// Time a cancelled job gets to clean up (AlphaGSM stops SteamCMD on SIGTERM) before it is killed.
const CANCEL_GRACE: Duration = Duration::from_secs(5);

/// The AlphaGSM CLI process of a running job.
///
/// On Unix the CLI leads its own process group, so cancelling signals the CLI
/// and the helpers it started in that group. Every AlphaGSM process backend
/// (screen, tmux, the managed subprocess supervisor) and Docker run the game
/// server outside that group, in its own session. Start and restart are still
/// refused: Windows kills by process tree, which would include a server the CLI
/// is launching.
pub struct JobProcess {
    child: Mutex<Child>,
    cancellable: bool,
    cancel_requested: AtomicBool,
}

impl JobProcess {
    pub fn new(child: Child, cancellable: bool) -> Arc<Self> {
        Arc::new(Self { child: Mutex::new(child), cancellable, cancel_requested: AtomicBool::new(false) })
    }

    /// Never blocks. Once the child has been reaped its status is cached, so this stays correct.
    pub fn try_wait(&self) -> std::io::Result<Option<ExitStatus>> {
        self.child
            .lock()
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::Other, "Operation state is unavailable."))?
            .try_wait()
    }

    /// True only when cancel was requested while the process was still running.
    pub fn cancel_requested(&self) -> bool {
        self.cancel_requested.load(Ordering::SeqCst)
    }

    fn cancel(self: &Arc<Self>) -> Result<(), String> {
        if !self.cancellable {
            return Err(NOT_CANCELLABLE.into());
        }
        let mut child = self.child.lock().map_err(|_| "Operation state is unavailable.")?;
        // The waiter reaps through this same lock, so the child cannot be reaped (and its
        // process ID reused) between this check and the signal.
        if !matches!(child.try_wait(), Ok(None)) {
            return Err(ALREADY_FINISHED.into());
        }
        if self.cancel_requested.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        terminate(&mut child, false);
        let group = child.id();
        drop(child);
        let process = Arc::clone(self);
        std::thread::spawn(move || {
            std::thread::sleep(CANCEL_GRACE);
            if let Ok(mut child) = process.child.lock() {
                if matches!(child.try_wait(), Ok(None)) {
                    terminate(&mut child, true);
                } else {
                    // The CLI exited, but a helper that ignored SIGTERM may still hold the
                    // server's operation lock (it is the inherited stdin), so kill what is left.
                    kill_leftover_group(group);
                }
            }
        });
        Ok(())
    }
}

/// Unix: SIGTERM (or SIGKILL when `force`) to the CLI's process group.
#[cfg(unix)]
fn terminate(child: &mut Child, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    let Ok(pid) = libc::pid_t::try_from(child.id()) else { return };
    // SAFETY: plain kill(2). The child is unreaped, so `pid` still names its group.
    if unsafe { libc::kill(-pid, signal) } != 0 {
        // Not a group leader (should not happen): signal the CLI alone.
        // SAFETY: as above, for the single process.
        unsafe { libc::kill(pid, signal) };
    }
}

/// Unix: SIGKILL whatever is left of a cancelled CLI's process group after the CLI exited.
/// While any helper remains, the group keeps its ID, so that ID cannot be reused yet;
/// when the group is already empty this fails with ESRCH, which is harmless.
#[cfg(unix)]
fn kill_leftover_group(group: u32) {
    let Ok(group) = libc::pid_t::try_from(group) else { return };
    // SAFETY: plain kill(2) of a process group; failure is ignored.
    unsafe { libc::kill(-group, libc::SIGKILL) };
}

/// Windows: the cancel already ended the whole process tree with `taskkill /T /F`.
#[cfg(not(unix))]
fn kill_leftover_group(_group: u32) {}

/// Windows: end the CLI's process tree. Only jobs that start no game server get here.
#[cfg(not(unix))]
fn terminate(child: &mut Child, _force: bool) {
    let system_root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let mut taskkill = std::process::Command::new(std::path::Path::new(&system_root).join("System32").join("taskkill.exe"));
    taskkill
        .args(["/T", "/F", "/PID", &child.id().to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        taskkill.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    if !taskkill.status().map(|status| status.success()).unwrap_or(false) {
        let _ = child.kill();
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalJobState {
    pub job_id: String,
    pub status: String,
    pub exit_code: Option<i32>,
    pub lines: Vec<String>,
    /// Set while the last line is a progress update from this stream.
    #[serde(skip)]
    redrawing: Option<&'static str>,
}

#[derive(Default)]
struct Operations {
    entries: VecDeque<(Option<String>, LocalJobState)>,
    active: std::collections::HashMap<String, super::update_activity::ActivityGuard>,
    processes: std::collections::HashMap<String, Arc<JobProcess>>,
}

impl Operations {
    fn start(&mut self, job_id: &str, target: Option<String>) -> Result<(), String> {
        if job_id.is_empty() || job_id.len() > 200 || !job_id.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)) {
            return Err("Invalid operation identifier.".into());
        }
        if self.entries.iter().any(|(_, job)| job.job_id == job_id) {
            return Err("An operation is already running for this target.".into());
        }
        if self.entries.iter().any(|(current, job)| target.is_some() && *current == target && job.status == "running") {
            return Err(match target.as_deref().and_then(|value| value.strip_prefix("server:")) {
                Some(server_id) => crate::alphagsm::operation_lock::busy_message(server_id),
                None => "Another operation is already running. Wait for it to finish, then try again.".into(),
            });
        }
        if self.entries.iter().filter(|(_, job)| job.status == "running").count() >= 32 {
            return Err("Too many operations are running. Wait for one to finish.".into());
        }
        let activity = super::update_activity::begin_job()?;
        self.active.insert(job_id.into(), activity);
        self.entries.push_back((target, LocalJobState {
            job_id: job_id.into(), status: "running".into(), exit_code: None, lines: vec![], redrawing: None,
        }));
        while self.entries.len() > 64 {
            if let Some(index) = self.entries.iter().position(|(_, job)| job.status != "running") {
                self.entries.remove(index);
            } else { break; }
        }
        Ok(())
    }

    fn line(&mut self, id: &str, line: String) {
        self.update(id, line, "", false);
    }

    fn update(&mut self, id: &str, line: String, stream: &'static str, replace: bool) {
        if let Some((_, job)) = self.entries.iter_mut().find(|(_, job)| job.job_id == id) {
            let mut bounded = line;
            if bounded.len() > 65536 {
                let mut end = 65536;
                while !bounded.is_char_boundary(end) { end -= 1; }
                bounded.truncate(end);
            }
            if replace && job.redrawing == Some(stream) {
                job.lines.pop();
            }
            job.redrawing = replace.then_some(stream);
            job.lines.push(bounded);
            if job.lines.len() > 1000 { job.lines.remove(0); }
        }
    }

    fn finish(&mut self, id: &str, exit_code: Option<i32>, cancelled: bool) {
        self.active.remove(id);
        self.processes.remove(id);
        if let Some((_, job)) = self.entries.iter_mut().find(|(_, job)| job.job_id == id) {
            job.exit_code = exit_code;
            job.status = if cancelled { "cancelled" } else if exit_code == Some(0) { "completed" } else { "failed" }.into();
        }
    }

    fn attach(&mut self, id: &str, process: Arc<JobProcess>) {
        if self.entries.iter().any(|(_, job)| job.job_id == id && job.status == "running") {
            self.processes.insert(id.into(), process);
        }
    }

    fn process(&self, id: &str) -> Result<Arc<JobProcess>, String> {
        if let Some(process) = self.processes.get(id) {
            return Ok(Arc::clone(process));
        }
        let running = self.entries.iter().any(|(_, job)| job.job_id == id && job.status == "running");
        Err(if running { NO_PROCESS } else { ALREADY_FINISHED }.into())
    }

    fn get(&self, id: &str) -> LocalJobState {
        self.entries.iter().find(|(_, job)| job.job_id == id).map(|(_, job)| job.clone())
            .unwrap_or_else(|| LocalJobState {
                job_id: id.into(), status: "interrupted".into(), exit_code: None,
                lines: vec!["The app reopened without this operation’s result. Check the installation before continuing.".into()],
                redrawing: None,
            })
    }
}

fn operations() -> &'static Mutex<Operations> {
    static STATE: OnceLock<Mutex<Operations>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(Operations::default()))
}
pub fn start(job_id: &str, target: Option<String>) -> Result<(), String> {
    operations().lock().map_err(|_| "Operation state is unavailable.")?.start(job_id, target)
}
pub fn line(job_id: &str, value: String) {
    if let Ok(mut state) = operations().lock() { state.line(job_id, value); }
}
pub fn update(job_id: &str, value: String, stream: &'static str, replace: bool) {
    if let Ok(mut state) = operations().lock() { state.update(job_id, value, stream, replace); }
}
pub fn finish(job_id: &str, exit_code: Option<i32>) {
    finish_job(job_id, exit_code, false);
}
pub fn finish_job(job_id: &str, exit_code: Option<i32>, cancelled: bool) {
    if let Ok(mut state) = operations().lock() { state.finish(job_id, exit_code, cancelled); }
}
/// Records the process of a running job so it can be cancelled.
pub fn attach(job_id: &str, process: Arc<JobProcess>) {
    if let Ok(mut state) = operations().lock() { state.attach(job_id, process); }
}
/// Asks a running job to stop. The job's finish then reports `cancelled`.
pub fn cancel(job_id: &str) -> Result<(), String> {
    // Signal outside the state lock: output threads need it to record lines.
    let process = operations().lock().map_err(|_| "Operation state is unavailable.")?.process(job_id)?;
    process.cancel()
}
#[tauri::command]
pub fn get_local_job_state(job_id: String) -> Result<LocalJobState, String> {
    Ok(operations().lock().map_err(|_| "Operation state is unavailable.")?.get(&job_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reopening_never_invents_a_success() {
        assert_eq!(Operations::default().get("old-operation").status, "interrupted");
    }
    #[test]
    fn progress_updates_replace_each_other_per_stream() {
        let mut state = Operations::default();
        state.start("job-1", None).unwrap();
        state.line("job-1", "Fetching".into());
        state.update("job-1", "5%".into(), "stdout", true);
        state.update("job-1", "99%".into(), "stdout", true);
        state.update("job-1", "warning".into(), "stderr", true);
        state.update("job-1", "100%".into(), "stdout", true);
        state.update("job-1", "Done".into(), "stdout", false);
        assert_eq!(state.get("job-1").lines, vec!["Fetching", "99%", "warning", "100%", "Done"]);
    }
    #[test]
    fn only_one_writer_can_run_per_target_and_outputs_are_retained() {
        let mut state = Operations::default();
        state.start("job-1", Some("local:friday".into())).unwrap();
        assert!(state.start("job-2", Some("local:friday".into())).is_err());
        state.line("job-1", "Downloading".into());
        state.finish("job-1", None, false);
        assert_eq!(state.get("job-1").status, "failed");
        assert_eq!(state.get("job-1").lines, vec!["Downloading"]);
        state.start("job-2", Some("local:friday".into())).unwrap();
    }
    #[test]
    fn a_second_operation_on_a_server_names_it_and_says_what_to_do() {
        let mut state = Operations::default();
        state.start("job-1", Some("server:friday".into())).unwrap();
        assert_eq!(
            state.start("job-2", Some("server:friday".into())).unwrap_err(),
            "Another operation is already running on friday. Wait for it to finish, then try again."
        );
        state.finish("job-1", Some(0), false);
    }
    #[test]
    fn a_second_operation_on_another_target_says_to_wait_without_offering_cancel() {
        let mut state = Operations::default();
        state.start("job-1", Some("local:friday".into())).unwrap();
        assert_eq!(
            state.start("job-2", Some("local:friday".into())).unwrap_err(),
            "Another operation is already running. Wait for it to finish, then try again."
        );
        state.finish("job-1", Some(0), false);
    }
    #[test]
    fn cancelled_is_its_own_status_and_finished_jobs_cannot_be_cancelled() {
        let mut state = Operations::default();
        state.start("job-1", None).unwrap();
        assert_eq!(state.process("job-1").err().as_deref(), Some(NO_PROCESS));
        state.finish("job-1", Some(0), true);
        assert_eq!(state.get("job-1").status, "cancelled");
        assert_eq!(state.process("job-1").err().as_deref(), Some(ALREADY_FINISHED));
    }
    #[cfg(unix)]
    #[test]
    fn start_and_restart_jobs_refuse_cancel_and_keep_running() {
        let child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        let process = JobProcess::new(child, false);
        assert_eq!(process.cancel().unwrap_err(), NOT_CANCELLABLE);
        assert!(!process.cancel_requested());
        assert!(process.try_wait().unwrap().is_none());
        let mut child = process.child.lock().unwrap();
        child.kill().unwrap();
        child.wait().unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn a_process_that_already_exited_is_not_reported_cancelled() {
        let child = std::process::Command::new("true").spawn().unwrap();
        let process = JobProcess::new(child, true);
        while process.try_wait().unwrap().is_none() {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(process.cancel().unwrap_err(), ALREADY_FINISHED);
        assert!(!process.cancel_requested());
    }
}
