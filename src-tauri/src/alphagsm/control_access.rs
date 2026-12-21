//! Delegated control is deliberately separate from the unrestricted local/SSH adapters.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};

const INVALID_PROFILE: &str = "The access profile is invalid or uses an unsupported version.";
pub const UNAVAILABLE: &str = "Server access is unavailable.";
pub const DENIED: &str = "Server access was denied or revoked.";
pub const UNSUPPORTED: &str = "This AlphaGSM installation does not support delegated access.";
pub const ACTIONS: &[&str] = &["status", "logs", "start", "stop", "restart"];

// Never derive Debug for a secret-bearing type or return it from a Tauri command.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlProfile {
    pub protocol_version: u32,
    pub socket_path: String,
    pub client_id: String,
    pub credential: String,
    pub node_id: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct StoredProfile { pub id: String, pub name: String, pub profile: ControlProfile }
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMetadata {
    pub id: String, pub name: String, pub client_id: String,
    pub socket_path: String, pub node_id: Option<String>,
}
impl StoredProfile {
    fn metadata(&self) -> ProfileMetadata {
        ProfileMetadata { id: self.id.clone(), name: self.name.clone(), client_id: self.profile.client_id.clone(), socket_path: self.profile.socket_path.clone(), node_id: self.profile.node_id.clone() }
    }
}
pub trait ProfileStore {
    fn read(&self) -> Result<Vec<StoredProfile>, String>;
    fn write(&self, profiles: &[StoredProfile]) -> Result<(), String>;
}
pub trait ControlTransport {
    fn execute(&self, profile: &ControlProfile, input: &[u8]) -> Result<Vec<u8>, String>;
}
pub fn list_with(store: &impl ProfileStore) -> Result<Vec<ProfileMetadata>, String> {
    Ok(store.read()?.iter().map(StoredProfile::metadata).collect())
}
pub fn import_with(store: &impl ProfileStore, name: &str, raw: &str) -> Result<ProfileMetadata, String> {
    if raw.len() > 16_384 || !safe_text(name.trim(), 80) { return Err(INVALID_PROFILE.into()); }
    let profile: ControlProfile = serde_json::from_str(raw).map_err(|_| INVALID_PROFILE)?;
    validate_profile(&profile)?;
    if name.contains(&profile.credential) { return Err(INVALID_PROFILE.into()); }
    let mut profiles = store.read()?;
    if profiles.len() >= 64 { return Err("Remove an access profile before adding another.".into()); }
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| UNAVAILABLE)?.as_nanos();
    let stored = StoredProfile { id: format!("access-{stamp}-{}", NEXT.fetch_add(1, Ordering::Relaxed)), name: name.trim().into(), profile };
    let metadata = stored.metadata(); profiles.push(stored); store.write(&profiles)?; Ok(metadata)
}
pub fn remove_with(store: &impl ProfileStore, id: &str) -> Result<(), String> {
    let mut profiles = store.read()?;
    profiles.retain(|profile| profile.id != id); store.write(&profiles)
}
pub fn validate_profile(profile: &ControlProfile) -> Result<(), String> {
    if profile.protocol_version != 1 || !profile.socket_path.starts_with('/')
        || !safe_text(&profile.socket_path, 512) || !safe_text(&profile.client_id, 128)
        || !safe_text(&profile.credential, 4096) || profile.credential.len() < 16
        || profile.socket_path.contains(&profile.credential) || profile.client_id.contains(&profile.credential)
        || profile.node_id.as_ref().is_some_and(|id| id.contains(&profile.credential))
        || profile.node_id.as_ref().is_some_and(|id| !safe_id(id)) {
        return Err(INVALID_PROFILE.into());
    }
    Ok(())
}
fn safe_text(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}
fn safe_id(value: &str) -> bool {
    safe_text(value, 128) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b)) && value != "." && value != ".."
}
fn id_param(params: &Value, key: &str) -> bool {
    params.get(key).and_then(Value::as_str).is_some_and(safe_id)
}
fn string_list(value: &Value, predicate: impl Fn(&str) -> bool) -> bool {
    value.as_array().is_some_and(|items| !items.is_empty() && items.len() <= 128 && items.iter().all(|item| item.as_str().is_some_and(&predicate)))
}
fn validate_request(operation: &str, params: &Value) -> Result<(), String> {
    let allowed: &[&str] = match operation {
        "capabilities" | "access.list" => &[],
        "server.status" | "server.start" | "server.stop" | "server.restart" => &["resourceId", "grantId"],
        "server.logs" => &["resourceId", "grantId", "lines"],
        "job.get" => &["jobId"], "grant.revoke" => &["grantId"],
        "grant.issue" => &["recipient", "resources", "actions", "expiresAt", "parentId", "canDelegate", "depth"],
        _ => return Err(UNSUPPORTED.into()),
    };
    let object = params.as_object().ok_or(UNAVAILABLE)?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) { return Err(UNAVAILABLE.into()); }
    let valid = match operation {
        "capabilities" | "access.list" => true,
        "job.get" => id_param(params, "jobId"),
        "grant.revoke" => id_param(params, "grantId"),
        "grant.issue" => id_param(params, "recipient") && id_param(params, "parentId")
            && string_list(&params["resources"], safe_id)
            && string_list(&params["actions"], |value| ACTIONS.contains(&value))
            && params["expiresAt"].as_f64().is_some_and(|value| value.is_finite() && value > 0.0)
            && params.get("canDelegate").is_none_or(Value::is_boolean)
            && params.get("depth").is_none_or(|value| value.as_u64().is_some_and(|n| (1..=4).contains(&n)))
            && (params["canDelegate"] != true || params["depth"].as_u64().is_some_and(|depth| depth > 1)),
        _ => id_param(params, "resourceId") && id_param(params, "grantId")
            && params.get("lines").is_none_or(|value| value.as_u64().is_some_and(|n| (1..=200).contains(&n))),
    };
    if valid { Ok(()) } else { Err(UNAVAILABLE.into()) }
}
pub fn request_with(store: &impl ProfileStore, transport: &impl ControlTransport, profile_id: &str, operation: &str, params: Value) -> Result<Value, String> {
    validate_request(operation, &params)?;
    let profiles = store.read()?;
    let profile = &profiles.iter().find(|entry| entry.id == profile_id).ok_or("The access profile is unavailable.")?.profile;
    validate_profile(profile)?;
    let mut input = serde_json::to_vec(&json!({"protocolVersion":1,"operation":operation,"params":params,"clientId":profile.client_id,"credential":profile.credential})).map_err(|_| UNAVAILABLE)?;
    input.push(b'\n');
    let output = transport.execute(profile, &input).map_err(|error| public_error(&error))?;
    let envelope: Value = serde_json::from_slice(&output).map_err(|_| UNAVAILABLE)?;
    if envelope["ok"] != true {
        return Err(match envelope["error"]["code"].as_str().unwrap_or("").to_ascii_lowercase().as_str() {
            "denied" | "revoked" | "expired" | "unauthorized" | "forbidden" | "invalid_credential" | "access_denied" | "grant_revoked" | "grant_expired" => DENIED,
            "unsupported" | "unsupported_operation" | "unsupported_version" => UNSUPPORTED,
            _ => UNAVAILABLE,
        }.into());
    }
    let result = sanitize_result(operation, &envelope["result"])?;
    Ok(redact(result, &profile.credential))
}
pub fn public_error(error: &str) -> String {
    match error { DENIED => DENIED, UNSUPPORTED => UNSUPPORTED,
        "The access profile is unavailable." => "The access profile is unavailable.",
        "The SSH machine is unavailable or its host key is not trusted." => "The SSH machine is unavailable or its host key is not trusted.",
        _ => UNAVAILABLE }.into()
}
fn fields(value: &Value, names: &[&str]) -> Result<Value, String> {
    let object = value.as_object().ok_or(UNAVAILABLE)?;
    let mut safe = serde_json::Map::new();
    for name in names {
        if let Some(value) = object.get(*name) {
            // Every accepted leaf is a scalar or a flat list of scalar values.
            if value.is_object() || value.as_array().is_some_and(|items| items.len() > 512 || items.iter().any(|item| item.is_object() || item.is_array())) { return Err(UNAVAILABLE.into()); }
            safe.insert((*name).into(), value.clone());
        }
    }
    Ok(Value::Object(safe))
}
fn sanitize_result(operation: &str, value: &Value) -> Result<Value, String> {
    if !valid_result(operation, value) { return Err(UNAVAILABLE.into()); }
    match operation {
        "access.list" => {
            let resources = value["resources"].as_array().ok_or(UNAVAILABLE)?;
            let grants = value["grants"].as_array().ok_or(UNAVAILABLE)?;
            if resources.len() > 512 || grants.len() > 512 { return Err(UNAVAILABLE.into()); }
            Ok(json!({"resources": resources.iter().map(|row| fields(row, &["id","name","kind","containerId","incarnation","actions","grants"])).collect::<Result<Vec<_>,_>>()?,
                "grants": grants.iter().map(safe_grant).collect::<Result<Vec<_>,_>>()?,
                "issuedGrants": value.get("issuedGrants").and_then(Value::as_array).map(|rows| rows.iter().map(safe_grant).collect::<Result<Vec<_>,_>>()).transpose()?.unwrap_or_default()}))
        }
        "capabilities" => fields(value, &["protocolVersion","operations","delegation","owner"]),
        "grant.issue" => safe_grant(value), "grant.revoke" => fields(value, &["revoked","grantId"]),
        "server.status" => fields(value, &["containerId","running"]),
        "server.logs" => fields(value, &["text"]),
        _ => fields(value, &["id","resourceId","actor","grantId","action","status","createdAt","error"]),
    }
}
fn scalar_ids(value: &Value) -> bool {
    value.as_array().is_some_and(|values| values.len() <= 512 && values.iter().all(|value| value.as_str().is_some_and(safe_id)))
}
fn action_list(value: &Value) -> bool {
    value.as_array().is_some_and(|values| values.len() <= ACTIONS.len() && values.iter().all(|value| value.as_str().is_some_and(|action| ACTIONS.contains(&action))))
}
fn numeric_time(value: &Value) -> bool { value.as_f64().is_some_and(|time| time.is_finite() && time > 0.0) }
fn optional_string(value: &Value) -> bool { value.is_null() || value.as_str().is_some_and(|text| text.len() <= 4096) }
fn valid_grant(value: &Value) -> bool {
    ["id", "issuer", "recipient"].iter().all(|key| id_param(value, key))
        && (value["parentId"].is_null() || id_param(value, "parentId"))
        && scalar_ids(&value["resources"]) && action_list(&value["actions"])
        && numeric_time(&value["expiresAt"]) && value["canDelegate"].is_boolean()
        && value["depth"].as_u64().is_some_and(|depth| (1..=4).contains(&depth))
        && value.get("revoked").is_none_or(Value::is_boolean)
        && value.get("active").is_none_or(Value::is_boolean)
}
fn valid_result(operation: &str, value: &Value) -> bool {
    match operation {
        "access.list" => value["resources"].as_array().is_some_and(|rows| rows.len() <= 512 && rows.iter().all(|row|
            id_param(row, "id") && row["name"].as_str().is_some_and(|name| safe_text(name, 256))
                && row["kind"].as_str().is_some_and(|kind| safe_text(kind, 64))
                && action_list(&row["actions"]) && scalar_ids(&row["grants"])
                && optional_string(&row["containerId"]) && (row["incarnation"].is_null() || row["incarnation"].as_u64().is_some())))
            && value["grants"].as_array().is_some_and(|rows| rows.len() <= 512 && rows.iter().all(valid_grant))
            && value.get("issuedGrants").is_none_or(|rows| rows.as_array().is_some_and(|rows| rows.len() <= 512 && rows.iter().all(valid_grant))),
        "capabilities" => value["protocolVersion"] == 1 && action_list(&value["operations"])
            && value["delegation"].is_boolean() && value["owner"].is_boolean(),
        "grant.issue" => valid_grant(value),
        "grant.revoke" => value["revoked"].is_boolean(),
        "server.status" => value["running"].is_boolean() && (value["containerId"].is_null()
            || value["containerId"].as_str().is_some_and(|id| id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))),
        "server.logs" => value["text"].as_str().is_some_and(|text| text.len() <= 1_048_576),
        _ => ["id", "resourceId", "actor", "grantId"].iter().all(|key| id_param(value, key))
            && value["action"].as_str().is_some_and(|action| ACTIONS.contains(&action))
            && value["status"].as_str().is_some_and(|status| ["queued", "running", "completed", "failed"].contains(&status))
            && numeric_time(&value["createdAt"]) && optional_string(&value["error"]),
    }
}
fn safe_grant(value: &Value) -> Result<Value, String> {
    fields(value, &["id","issuer","recipient","parentId","resources","actions","expiresAt","canDelegate","depth","revoked","active"])
}
fn redact(value: Value, credential: &str) -> Value {
    match value {
        Value::String(text) => Value::String(text.replace(credential, "[redacted]")),
        Value::Array(values) => Value::Array(values.into_iter().map(|value| redact(value, credential)).collect()),
        Value::Object(values) => Value::Object(values.into_iter().map(|(key,value)| (key,redact(value,credential))).collect()),
        other => other,
    }
}
#[cfg(test)]
#[path = "control_access_tests.rs"]
mod tests;
