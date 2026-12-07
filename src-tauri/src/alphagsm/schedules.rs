use crate::alphagsm::activity::record_local_server_activity;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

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

static SCHEDULE_STORE: OnceLock<Mutex<HashMap<String, Vec<LocalServerScheduleRecord>>>> =
    OnceLock::new();

fn store() -> &'static Mutex<HashMap<String, Vec<LocalServerScheduleRecord>>> {
    SCHEDULE_STORE.get_or_init(|| Mutex::new(seed_schedule_store()))
}

fn seed_schedule_store() -> HashMap<String, Vec<LocalServerScheduleRecord>> {
    HashMap::from([
        (
            "tf2-main".to_string(),
            vec![LocalServerScheduleRecord {
                id: "local-schedule-1".to_string(),
                name: "Nightly Backup".to_string(),
                action: "backup".to_string(),
                cadence: "Every day at 03:00".to_string(),
                enabled: true,
                actor_name: "Local Operator".to_string(),
                next_run_at: Some("2026-05-17T03:00:00.000Z".to_string()),
                last_run_at: Some("2026-05-16T03:00:00.000Z".to_string()),
                command: None,
            }],
        ),
        (
            "remote-cs2-west-01".to_string(),
            vec![LocalServerScheduleRecord {
                id: "remote-schedule-1".to_string(),
                name: "Weekly Restart".to_string(),
                action: "restart".to_string(),
                cadence: "Every Sunday at 09:00 UTC".to_string(),
                enabled: true,
                actor_name: "Sector Alpha Ops".to_string(),
                next_run_at: Some("2026-05-17T09:00:00.000Z".to_string()),
                last_run_at: Some("2026-05-10T09:00:00.000Z".to_string()),
                command: None,
            }],
        ),
    ])
}

pub fn read_local_server_schedules(
    server_id: &str,
) -> Result<Vec<LocalServerScheduleRecord>, String> {
    let guard = store()
        .lock()
        .map_err(|_| "Local schedule store is unavailable.".to_string())?;
    Ok(guard.get(server_id).cloned().unwrap_or_default())
}

pub fn create_local_server_schedule(
    server_id: &str,
    name: &str,
    action: &str,
    cadence: &str,
    command: Option<&str>,
) -> Result<LocalServerScheduleRecord, String> {
    if name.trim().is_empty() {
        return Err("Schedule name is required.".to_string());
    }
    if cadence.trim().is_empty() {
        return Err("Schedule cadence is required.".to_string());
    }
    if action == "command" && command.unwrap_or_default().trim().is_empty() {
        return Err("Command schedules require a command preview.".to_string());
    }

    let mut guard = store()
        .lock()
        .map_err(|_| "Local schedule store is unavailable.".to_string())?;
    let entries = guard.entry(server_id.to_string()).or_default();
    let next_record = LocalServerScheduleRecord {
        id: format!("{}-schedule-{}", server_id, entries.len() + 1),
        name: name.trim().to_string(),
        action: action.to_string(),
        cadence: cadence.trim().to_string(),
        enabled: true,
        actor_name: "Local Operator".to_string(),
        next_run_at: Some("2026-05-17T12:00:00.000Z".to_string()),
        last_run_at: None,
        command: command
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty()),
    };
    entries.insert(0, next_record.clone());

    record_local_server_activity(
        server_id,
        "Local Operator",
        "schedule.create",
        &next_record.name,
        &format!("Created the {} schedule.", next_record.name),
        "success",
    )?;

    Ok(next_record)
}

pub fn set_local_server_schedule_enabled(
    server_id: &str,
    schedule_id: &str,
    enabled: bool,
) -> Result<LocalServerScheduleRecord, String> {
    let mut guard = store()
        .lock()
        .map_err(|_| "Local schedule store is unavailable.".to_string())?;
    let entries = guard.entry(server_id.to_string()).or_default();
    let target = entries
        .iter_mut()
        .find(|entry| entry.id == schedule_id)
        .ok_or_else(|| "Schedule was not found.".to_string())?;
    target.enabled = enabled;
    let updated = target.clone();
    let summary = if enabled {
        format!("Enabled the {} schedule.", updated.name)
    } else {
        format!("Disabled the {} schedule.", updated.name)
    };

    record_local_server_activity(
        server_id,
        "Local Operator",
        "schedule.toggle",
        &updated.name,
        &summary,
        "success",
    )?;

    Ok(updated)
}

pub fn delete_local_server_schedule(
    server_id: &str,
    schedule_id: &str,
) -> Result<LocalServerScheduleMutationResult, String> {
    let mut guard = store()
        .lock()
        .map_err(|_| "Local schedule store is unavailable.".to_string())?;
    let entries = guard.entry(server_id.to_string()).or_default();
    let index = entries
        .iter()
        .position(|entry| entry.id == schedule_id)
        .ok_or_else(|| "Schedule was not found.".to_string())?;
    let removed = entries.remove(index);

    record_local_server_activity(
        server_id,
        "Local Operator",
        "schedule.delete",
        &removed.name,
        &format!("Deleted the {} schedule.", removed.name),
        "success",
    )?;

    Ok(LocalServerScheduleMutationResult {
        schedule_id: removed.id,
        message: format!("Deleted schedule {}.", removed.name),
    })
}
