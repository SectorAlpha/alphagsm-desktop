use super::*;
use std::cell::RefCell;

#[derive(Default)]
struct MemoryStore(RefCell<Vec<StoredProfile>>);
impl ProfileStore for MemoryStore {
    fn read(&self) -> Result<Vec<StoredProfile>, String> { Ok(self.0.borrow().clone()) }
    fn write(&self, profiles: &[StoredProfile]) -> Result<(), String> {
        *self.0.borrow_mut() = profiles.to_vec(); Ok(())
    }
}
struct FakeTransport { calls: RefCell<Vec<Vec<u8>>>, response: Vec<u8> }
impl ControlTransport for FakeTransport {
    fn execute(&self, _: &ControlProfile, input: &[u8]) -> Result<Vec<u8>, String> {
        self.calls.borrow_mut().push(input.to_vec()); Ok(self.response.clone())
    }
}
fn imported(store: &MemoryStore) -> ProfileMetadata {
    import_with(store, "Community server", r#"{"protocolVersion":1,"socketPath":"/run/alphagsm/control.sock","clientId":"operator","credential":"private-profile-secret"}"#).unwrap()
}
fn transport(response: Value) -> FakeTransport {
    FakeTransport { calls: RefCell::new(Vec::new()), response: serde_json::to_vec(&response).unwrap() }
}
#[test]
fn profile_import_returns_metadata_and_never_the_credential() {
    let store = MemoryStore::default();
    let profile = imported(&store);
    assert!(!serde_json::to_string(&profile).unwrap().contains("private-profile-secret"));
    assert!(!serde_json::to_string(&list_with(&store).unwrap()).unwrap().contains("credential"));
    assert_eq!(store.read().unwrap()[0].profile.credential, "private-profile-secret");
    remove_with(&store, &profile.id).unwrap();
    assert!(list_with(&store).unwrap().is_empty());
}
#[test]
fn malformed_or_unsupported_imports_fail_without_echoing_input_or_saving() {
    let store = MemoryStore::default();
    for raw in ["private-profile-secret", r#"{"protocolVersion":2,"socketPath":"/run/control.sock","clientId":"operator","credential":"private-profile-secret"}"#, r#"{"protocolVersion":1,"socketPath":"relative","clientId":"operator","credential":"private-profile-secret"}"#] {
        let error = import_with(&store, "Server", raw).unwrap_err();
        assert!(!error.contains("private-profile-secret"));
    }
    assert!(store.read().unwrap().is_empty());
}
#[test]
fn delegated_request_inserts_keyring_credential_only_into_stdin() {
    let store = MemoryStore::default(); let profile = imported(&store);
    let bridge = transport(serde_json::json!({"ok":true,"result":{"containerId":null,"running":false,"credential":"untrusted"}}));
    let result = request_with(&store, &bridge, &profile.id, "server.status", serde_json::json!({"resourceId":"server-one","grantId":"grant-one"})).unwrap();
    assert_eq!(result, serde_json::json!({"containerId":null,"running":false}));
    let calls = bridge.calls.borrow();
    let request: Value = serde_json::from_slice(&calls[0]).unwrap();
    assert_eq!(request["credential"], "private-profile-secret");
    assert_eq!(request["protocolVersion"], 1);
    assert_eq!(request["clientId"], "operator");
    assert!(calls[0].ends_with(b"\n"));
}
#[test]
fn denial_and_unsupported_operations_never_fall_back_to_owner_or_ssh_admin() {
    let store = MemoryStore::default(); let profile = imported(&store);
    let bridge = transport(serde_json::json!({"ok":false,"error":{"code":"denied","message":"private-profile-secret"}}));
    assert_eq!(request_with(&store, &bridge, &profile.id, "access.list", serde_json::json!({})).unwrap_err(), "Server access was denied or revoked.");
    assert_eq!(bridge.calls.borrow().len(), 1);
    assert!(request_with(&store, &bridge, &profile.id, "resource.adopt", serde_json::json!({"containerId":"admin"})).is_err());
    assert_eq!(bridge.calls.borrow().len(), 1);
}
#[test]
fn requests_reject_extra_parameters_and_unbounded_logs_before_transport() {
    let store = MemoryStore::default(); let profile = imported(&store);
    let bridge = transport(serde_json::json!({"ok":true,"result":{}}));
    for params in [serde_json::json!({"resourceId":"server","grantId":"grant","credential":"override"}), serde_json::json!({"resourceId":"server","grantId":"grant","lines":201})] {
        assert!(request_with(&store, &bridge, &profile.id, "server.logs", params).is_err());
    }
    assert!(bridge.calls.borrow().is_empty());
}
#[test]
fn malformed_success_responses_fail_closed_without_returning_partial_inventory() {
    let store = MemoryStore::default(); let profile = imported(&store);
    let bridge = transport(serde_json::json!({"ok":true,"result":{"resources":[{"id":"server","name":"Server","kind":"managed"}],"grants":[]}}));
    assert_eq!(request_with(&store, &bridge, &profile.id, "access.list", serde_json::json!({})).unwrap_err(), UNAVAILABLE);
}
#[test]
fn native_response_preserves_incarnation_and_issued_grants_but_removes_runtime_profiles() {
    let store = MemoryStore::default(); let profile = imported(&store);
    let bridge = transport(serde_json::json!({"ok":true,"result":{"resources":[{"id":"server","name":"Server","kind":"managed","containerId":null,"incarnation":2,"actions":["status"],"grants":["parent"],"profile":{"secret":"private"}}],"grants":[],"issuedGrants":[{"id":"child","issuer":"operator","recipient":"friend","parentId":"parent","resources":["server"],"actions":["status"],"expiresAt":4102444800u64,"canDelegate":false,"depth":1,"revoked":false,"active":false}]}}));
    let result = request_with(&store, &bridge, &profile.id, "access.list", serde_json::json!({})).unwrap();
    assert_eq!(result["resources"][0]["incarnation"], 2);
    assert_eq!(result["issuedGrants"][0]["id"], "child");
    assert_eq!(result["issuedGrants"][0]["active"], false);
    assert!(!result.to_string().contains("private"));
}
#[test]
fn response_whitelist_and_redaction_apply_to_access_and_logs() {
    let store = MemoryStore::default(); let profile = imported(&store);
    let bridge = transport(serde_json::json!({"ok":true,"result":{"resources":[{"id":"server","name":"Server","kind":"container","actions":["logs"],"grants":[],"credential":"private-profile-secret","privatePath":"hidden"}],"grants":[],"unknown":"hidden"}}));
    let result = request_with(&store, &bridge, &profile.id, "access.list", serde_json::json!({})).unwrap();
    let text = result.to_string();
    assert!(!text.contains("credential")); assert!(!text.contains("hidden"));
    let bridge = transport(serde_json::json!({"ok":true,"result":{"text":"message private-profile-secret"}}));
    let result = request_with(&store, &bridge, &profile.id, "server.logs", serde_json::json!({"resourceId":"server","grantId":"grant","lines":50})).unwrap();
    assert_eq!(result["text"], "message [redacted]");
}
#[test]
fn sharing_accepts_only_supported_actions_and_requires_parent_for_delegation() {
    let store = MemoryStore::default(); let profile = imported(&store);
    let bridge = transport(serde_json::json!({"ok":true,"result":{"id":"child","resources":["server"],"actions":["status"],"recipient":"other","issuer":"operator","expiresAt":1,"canDelegate":false,"depth":1,"parentId":"grant"}}));
    for params in [serde_json::json!({"recipient":"other","resources":["server"],"actions":["exec"],"expiresAt":1,"parentId":"grant"}), serde_json::json!({"recipient":"other","resources":["server"],"actions":["status"],"expiresAt":1})] {
        assert!(request_with(&store, &bridge, &profile.id, "grant.issue", params).is_err());
    }
    assert!(bridge.calls.borrow().is_empty());
    request_with(&store, &bridge, &profile.id, "grant.issue", serde_json::json!({"recipient":"other","resources":["server"],"actions":["status"],"expiresAt":1,"parentId":"grant"})).unwrap();
    assert_eq!(bridge.calls.borrow().len(), 1);
}
