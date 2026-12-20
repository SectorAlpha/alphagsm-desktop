//! One native gate covers both operation startup and application replacement.
use std::sync::{Arc, Mutex};

#[derive(Default)]
pub struct ActivityGate(Mutex<ActivityState>);
#[derive(Default)]
struct ActivityState {
    jobs: usize,
    consoles: usize,
    installing: bool,
}
#[derive(Clone, Copy)]
pub enum ActivityKind {
    Job,
    Console,
}
pub struct ActivityGuard {
    gate: Arc<ActivityGate>,
    kind: ActivityKind,
}
pub struct InstallGuard {
    gate: Arc<ActivityGate>,
}
impl ActivityGate {
    pub fn begin(self: &Arc<Self>, kind: ActivityKind) -> Result<ActivityGuard, String> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| "Desktop activity state is unavailable.")?;
        if state.installing {
            return Err("The desktop update is being installed. Try again after restart.".into());
        }
        match kind {
            ActivityKind::Job => state.jobs += 1,
            ActivityKind::Console => state.consoles += 1,
        }
        Ok(ActivityGuard {
            gate: Arc::clone(self),
            kind,
        })
    }
    pub fn install(self: &Arc<Self>) -> Result<InstallGuard, String> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| "Desktop activity state is unavailable.")?;
        if let Some(reason) = state.busy_reason() {
            return Err(reason);
        }
        state.installing = true;
        Ok(InstallGuard {
            gate: Arc::clone(self),
        })
    }
    pub fn busy_reason(&self) -> Result<Option<String>, String> {
        Ok(self
            .0
            .lock()
            .map_err(|_| "Desktop activity state is unavailable.")?
            .busy_reason())
    }
}
impl ActivityState {
    fn busy_reason(&self) -> Option<String> {
        if self.installing {
            Some("A desktop update is being installed.".into())
        } else if self.jobs > 0 {
            Some("Wait for active desktop jobs to finish before restarting to update.".into())
        } else if self.consoles > 0 {
            Some("Close active local and SSH console sessions before restarting to update.".into())
        } else {
            None
        }
    }
}
impl Drop for ActivityGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.gate.0.lock() {
            match self.kind {
                ActivityKind::Job => state.jobs -= 1,
                ActivityKind::Console => state.consoles -= 1,
            }
        }
    }
}
impl Drop for InstallGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.gate.0.lock() {
            state.installing = false;
        }
    }
}
pub fn gate() -> &'static Arc<ActivityGate> {
    static GATE: std::sync::OnceLock<Arc<ActivityGate>> = std::sync::OnceLock::new();
    GATE.get_or_init(|| Arc::new(ActivityGate::default()))
}
pub fn begin_job() -> Result<ActivityGuard, String> {
    gate().begin(ActivityKind::Job)
}
pub fn begin_console() -> Result<ActivityGuard, String> {
    gate().begin(ActivityKind::Console)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn active_jobs_and_consoles_defer_replacement_until_they_end() {
        let gate = Arc::new(ActivityGate::default());
        let job = gate.begin(ActivityKind::Job).unwrap();
        let console = gate.begin(ActivityKind::Console).unwrap();
        assert!(gate.install().is_err());
        assert!(gate.busy_reason().unwrap().unwrap().contains("jobs"));
        drop(job);
        assert!(gate.install().is_err());
        assert!(gate.busy_reason().unwrap().unwrap().contains("console"));
        drop(console);
        assert_eq!(gate.busy_reason().unwrap(), None);
        assert!(gate.install().is_ok());
    }
    #[test]
    fn installation_atomically_blocks_new_work_and_releases_after_failure() {
        let gate = Arc::new(ActivityGate::default());
        let install = gate.install().unwrap();
        assert!(gate.install().is_err());
        assert!(gate.begin(ActivityKind::Job).is_err());
        assert!(gate.begin(ActivityKind::Console).is_err());
        drop(install);
        assert!(gate.begin(ActivityKind::Job).is_ok());
    }
    #[test]
    fn startup_and_installation_cannot_both_win_a_race() {
        for _ in 0..100 {
            let gate = Arc::new(ActivityGate::default());
            let barrier = Arc::new(std::sync::Barrier::new(2));
            std::thread::scope(|s| {
                let worker = s.spawn(|| {
                    let activity = gate.begin(ActivityKind::Job);
                    barrier.wait();
                    if activity.is_ok() {
                        assert!(gate.install().is_err());
                    }
                    barrier.wait();
                });
                let install = gate.install();
                barrier.wait();
                if install.is_ok() {
                    assert!(gate.begin(ActivityKind::Job).is_err());
                }
                barrier.wait();
                worker.join().unwrap();
            });
        }
    }
}
