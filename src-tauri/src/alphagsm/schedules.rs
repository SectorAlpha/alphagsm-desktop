use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerScheduleRecord {
    pub id: String,
    pub name: String,
    pub action: String,
    pub cadence: String,
    pub enabled: bool,
    pub actor_name: String,
    pub next_run_at: Option<String>,
    pub last_run_at: Option<String>,
    pub command: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerScheduleMutationResult {
    pub schedule_id: String,
    pub message: String,
}

/// There is no durable local executor yet. Never report a scheduled operation
/// as enabled merely because a record exists for this application process.
const UNSUPPORTED: &str = "Local schedules are not supported yet. Run operations on demand.";

pub fn read_local_server_schedules(
    _server_id: &str,
) -> Result<Vec<LocalServerScheduleRecord>, String> {
    Ok(vec![])
}
pub fn create_local_server_schedule(
    _server_id: &str,
    _name: &str,
    _action: &str,
    _cadence: &str,
    _command: Option<&str>,
) -> Result<LocalServerScheduleRecord, String> {
    Err(UNSUPPORTED.into())
}
pub fn set_local_server_schedule_enabled(
    _server_id: &str,
    _schedule_id: &str,
    _enabled: bool,
) -> Result<LocalServerScheduleRecord, String> {
    Err(UNSUPPORTED.into())
}
pub fn delete_local_server_schedule(
    _server_id: &str,
    _schedule_id: &str,
) -> Result<LocalServerScheduleMutationResult, String> {
    Err(UNSUPPORTED.into())
}

#[cfg(test)]
mod unsupported_tests {
    use super::*;
    #[test]
    fn local_schedules_never_advertise_execution_or_accept_creation() {
        assert!(read_local_server_schedules("tf2-main").unwrap().is_empty());
        assert!(read_local_server_schedules("remote-cs2-west-01")
            .unwrap()
            .is_empty());
        assert!(
            create_local_server_schedule("tf2-main", "Nightly", "backup", "daily", None)
                .unwrap_err()
                .contains("not supported")
        );
        assert!(set_local_server_schedule_enabled("tf2-main", "local-schedule-1", true).is_err());
    }
}
