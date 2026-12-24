use serde::Serialize;
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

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
}

impl Operations {
    fn start(&mut self, job_id: &str, target: Option<String>) -> Result<(), String> {
        if job_id.is_empty() || job_id.len() > 200 || !job_id.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)) {
            return Err("Invalid operation identifier.".into());
        }
        if self.entries.iter().any(|(current, job)| job.job_id == job_id ||
            (target.is_some() && *current == target && job.status == "running")) {
            return Err("An operation is already running for this target.".into());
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

    fn finish(&mut self, id: &str, exit_code: Option<i32>) {
        self.active.remove(id);
        if let Some((_, job)) = self.entries.iter_mut().find(|(_, job)| job.job_id == id) {
            job.exit_code = exit_code;
            job.status = if exit_code == Some(0) { "completed" } else { "failed" }.into();
        }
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
    if let Ok(mut state) = operations().lock() { state.finish(job_id, exit_code); }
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
        state.finish("job-1", None);
        assert_eq!(state.get("job-1").status, "failed");
        assert_eq!(state.get("job-1").lines, vec!["Downloading"]);
        state.start("job-2", Some("local:friday".into())).unwrap();
    }
}
