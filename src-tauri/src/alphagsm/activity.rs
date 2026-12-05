use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerActivityRecord {
    pub id: String,
    pub actor_name: String,
    pub action: String,
    pub target: String,
    pub summary: String,
    pub result: String,
    pub occurred_at: String,
}

static ACTIVITY_STORE: OnceLock<Mutex<HashMap<String, Vec<LocalServerActivityRecord>>>> =
    OnceLock::new();

fn store() -> &'static Mutex<HashMap<String, Vec<LocalServerActivityRecord>>> {
    ACTIVITY_STORE.get_or_init(|| Mutex::new(seed_activity_store()))
}

fn seed_activity_store() -> HashMap<String, Vec<LocalServerActivityRecord>> {
    HashMap::from([
        (
            "tf2-main".to_string(),
            vec![
                LocalServerActivityRecord {
                    id: "local-activity-1".to_string(),
                    actor_name: "Local Operator".to_string(),
                    action: "backup".to_string(),
                    target: "tf2-main".to_string(),
                    summary: "Ran a manual backup before the evening rotation.".to_string(),
                    result: "success".to_string(),
                    occurred_at: "2026-05-15T18:12:00.000Z".to_string(),
                },
                LocalServerActivityRecord {
                    id: "local-activity-2".to_string(),
                    actor_name: "Local Operator".to_string(),
                    action: "settings.update".to_string(),
                    target: "hostname".to_string(),
                    summary: "Updated the public hostname for the TF2 server.".to_string(),
                    result: "success".to_string(),
                    occurred_at: "2026-05-15T16:45:00.000Z".to_string(),
                },
            ],
        ),
        (
            "remote-cs2-west-01".to_string(),
            vec![LocalServerActivityRecord {
                id: "remote-activity-1".to_string(),
                actor_name: "Sector Alpha Ops".to_string(),
                action: "command.restart".to_string(),
                target: "remote-cs2-west-01".to_string(),
                summary: "Restarted the CS2 west operations shard after a content sync."
                    .to_string(),
                result: "success".to_string(),
                occurred_at: "2026-05-15T19:00:00.000Z".to_string(),
            }],
        ),
    ])
}

pub fn read_local_server_activity(
    server_id: &str,
) -> Result<Vec<LocalServerActivityRecord>, String> {
    let guard = store()
        .lock()
        .map_err(|_| "Local activity store is unavailable.".to_string())?;
    Ok(guard.get(server_id).cloned().unwrap_or_default())
}

pub fn record_local_server_activity(
    server_id: &str,
    actor_name: &str,
    action: &str,
    target: &str,
    summary: &str,
    result: &str,
) -> Result<(), String> {
    let mut guard = store()
        .lock()
        .map_err(|_| "Local activity store is unavailable.".to_string())?;
    let entries = guard.entry(server_id.to_string()).or_default();
    entries.insert(
        0,
        LocalServerActivityRecord {
            id: format!("{}-{}", server_id, entries.len() + 1),
            actor_name: actor_name.to_string(),
            action: action.to_string(),
            target: target.to_string(),
            summary: summary.to_string(),
            result: result.to_string(),
            occurred_at: "2026-05-16T12:00:00.000Z".to_string(),
        },
    );
    entries.truncate(12);
    Ok(())
}
