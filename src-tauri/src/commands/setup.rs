use crate::alphagsm::install::install_local_alphagsm_with_progress;
use crate::alphagsm::runner::{RunnerFinishEvent, RunnerLineEvent};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

pub static SETUP_LOCK: Mutex<()> = Mutex::new(());

#[tauri::command]
pub async fn setup_local_alphagsm_streaming(job_id: String, app: tauri::AppHandle) -> Result<String, String> {
    let resources = app.path().resource_dir().map_err(|error| error.to_string())?;
    super::job_state::start(&job_id, Some("computer-setup".into()))?;
    let accepted = job_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = SETUP_LOCK.try_lock().map_err(|_| "Computer setup is already running.".to_string())?;
            install_local_alphagsm_with_progress(&resources, &mut |line| {
                super::job_state::line(&job_id, line.into());
                let _ = app.emit(super::jobs::JOB_LINE_EVENT, RunnerLineEvent {
                    job_id: job_id.clone(), line: line.into(), stream: "stdout".into(), replace: false,
                });
            })
        })).unwrap_or_else(|_| Err("Computer setup stopped unexpectedly. Check setup and retry.".to_string()));
        let code = match outcome {
            Ok(result) if result.success => 0,
            Ok(_) => 1,
            Err(error) => {
                super::job_state::line(&job_id, error.clone());
                let _ = app.emit(super::jobs::JOB_LINE_EVENT, RunnerLineEvent {
                    job_id: job_id.clone(), line: error, stream: "stderr".into(), replace: false,
                });
                1
            }
        };
        super::job_state::finish(&job_id, Some(code));
        let _ = app.emit(super::jobs::JOB_FINISH_EVENT, RunnerFinishEvent { job_id, exit_code: Some(code), cancelled: false });
    });
    Ok(accepted)
}
