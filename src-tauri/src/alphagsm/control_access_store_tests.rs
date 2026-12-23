use super::*;
use crate::alphagsm::control_access::{import_with, list_with, remove_with};
use std::cell::RefCell;
use std::collections::BTreeMap;

/// In-memory keyring that enforces a Windows-sized entry limit like keyring 2.3.3 does, and can
/// fail one chosen operation to simulate a crash between two keyring writes.
#[derive(Default)]
struct MemorySlots { entries: RefCell<BTreeMap<String, String>>, limit: Option<usize>, fail_set: RefCell<Option<String>>, fail_delete: RefCell<Option<String>> }
impl SecretSlots for MemorySlots {
    fn get(&self, account: &str) -> Result<Option<String>, String> { Ok(self.entries.borrow().get(account).cloned()) }
    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        if self.fail_set.borrow().as_deref() == Some(account) { return Err("crash".into()); }
        if self.limit.is_some_and(|limit| value.encode_utf16().count() * 2 > limit) {
            return Err(format!("Attribute 'password' is longer than platform limit: {value}"));
        }
        self.entries.borrow_mut().insert(account.into(), value.into()); Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        if self.fail_delete.borrow().as_deref() == Some(account) { return Err("crash".into()); }
        self.entries.borrow_mut().remove(account); Ok(())
    }
    fn max_entry_utf16_bytes(&self) -> Option<usize> { self.limit }
}
fn windows_store() -> SlotProfileStore<MemorySlots> {
    SlotProfileStore { slots: MemorySlots { limit: Some(WINDOWS_ENTRY_LIMIT_UTF16_BYTES), ..Default::default() } }
}
fn profile_json(n: usize, credential: &str) -> String {
    format!(r#"{{"protocolVersion":1,"socketPath":"/run/alphagsm/control-{n}.sock","clientId":"operator-{n}","credential":"{credential}","nodeId":"node-{n}"}}"#)
}
fn import(store: &SlotProfileStore<MemorySlots>, n: usize) -> Result<String, String> {
    import_with(store, &format!("Community server {n}"), &profile_json(n, &format!("typical-delegated-credential-{n:04}-0123456789abcdef"))).map(|meta| meta.id)
}
fn names(store: &SlotProfileStore<MemorySlots>) -> Vec<String> { list_with(store).unwrap().into_iter().map(|meta| meta.name).collect() }

#[test]
fn sixty_four_typical_profiles_fit_a_windows_sized_credential_store() {
    let store = windows_store();
    for n in 0..64 { import(&store, n).unwrap_or_else(|error| panic!("import {n} failed: {error}")); }
    assert_eq!(list_with(&store).unwrap().len(), 64);
    assert_eq!(names(&store)[0], "Community server 0");
    assert_eq!(names(&store)[63], "Community server 63");
    assert_eq!(import(&store, 64).unwrap_err(), "Remove an access profile before adding another.");
    // Every entry, including the index, stays within the Windows limit.
    for value in store.slots.entries.borrow().values() { assert!(value.encode_utf16().count() * 2 <= WINDOWS_ENTRY_LIMIT_UTF16_BYTES); }
}

#[test]
fn oversized_profile_reports_a_clear_error_without_the_credential_and_saves_nothing() {
    let store = windows_store();
    import(&store, 0).unwrap();
    let credential = format!("oversized-secret-{}", "x".repeat(2000));
    let error = import_with(&store, "Big", &profile_json(1, &credential)).unwrap_err();
    assert_eq!(error, TOO_LARGE);
    assert!(!error.contains("oversized-secret"));
    assert_eq!(names(&store), vec!["Community server 0"]);
    assert!(store.slots.entries.borrow().values().all(|value| !value.contains("oversized-secret")));
}

#[test]
fn stores_without_a_small_limit_accept_long_credentials() {
    let store = SlotProfileStore { slots: MemorySlots::default() };
    let credential = format!("long-secret-{}", "y".repeat(4000));
    import_with(&store, "Long", &profile_json(1, &credential)).unwrap();
    assert_eq!(store.read().unwrap()[0].profile.credential, credential);
}

#[test]
fn legacy_single_entry_migrates_to_per_profile_entries_and_is_deleted() {
    let legacy = SlotProfileStore { slots: MemorySlots::default() };
    let old = vec![
        StoredProfile { id: "access-1-0".into(), name: "Old A".into(), profile: serde_json::from_str(&profile_json(1, "legacy-credential-aaaa")).unwrap() },
        StoredProfile { id: "access-2-1".into(), name: "Old B".into(), profile: serde_json::from_str(&profile_json(2, "legacy-credential-bbbb")).unwrap() },
    ];
    legacy.slots.entries.borrow_mut().insert(LEGACY_ACCOUNT.into(), serde_json::to_string(&old).unwrap());
    let ids: Vec<String> = list_with(&legacy).unwrap().into_iter().map(|meta| meta.id).collect();
    assert_eq!(ids, vec!["access-1-0", "access-2-1"]);
    let entries = legacy.slots.entries.borrow().clone();
    assert!(!entries.contains_key(LEGACY_ACCOUNT));
    assert!(entries.contains_key(INDEX_ACCOUNT));
    assert_eq!(entries.len(), 3);
    assert_eq!(legacy.read().unwrap()[1].profile.credential, "legacy-credential-bbbb");
    remove_with(&legacy, "access-1-0").unwrap();
    assert_eq!(names(&legacy), vec!["Old B"]);
}

#[test]
fn interrupted_migration_keeps_the_legacy_entry_until_the_index_is_written() {
    let store = SlotProfileStore { slots: MemorySlots::default() };
    let old = vec![StoredProfile { id: "access-1-0".into(), name: "Old A".into(), profile: serde_json::from_str(&profile_json(1, "legacy-credential-aaaa")).unwrap() }];
    store.slots.entries.borrow_mut().insert(LEGACY_ACCOUNT.into(), serde_json::to_string(&old).unwrap());
    *store.slots.fail_set.borrow_mut() = Some(INDEX_ACCOUNT.into());
    assert!(store.read().is_err());
    assert!(store.slots.entries.borrow().contains_key(LEGACY_ACCOUNT));
    *store.slots.fail_set.borrow_mut() = None;
    assert_eq!(names(&store), vec!["Old A"]);
    assert!(!store.slots.entries.borrow().contains_key(LEGACY_ACCOUNT));
}

#[test]
fn a_crash_between_keyring_writes_never_leaves_the_index_pointing_at_missing_profiles() {
    let store = windows_store();
    import(&store, 0).unwrap();
    // Crash after the profile entry is written but before the index lists it: the import is not visible.
    *store.slots.fail_set.borrow_mut() = Some(INDEX_ACCOUNT.into());
    assert!(import(&store, 1).is_err());
    *store.slots.fail_set.borrow_mut() = None;
    assert_eq!(names(&store), vec!["Community server 0"]);
    // The orphaned slot is reused rather than leaked.
    import(&store, 2).unwrap();
    assert_eq!(names(&store), vec!["Community server 0", "Community server 2"]);
    assert_eq!(store.slots.entries.borrow().len(), 3);
    // Crash after the index drops a profile but before its entry is deleted: the removal is still visible.
    let first = list_with(&store).unwrap()[0].id.clone();
    *store.slots.fail_delete.borrow_mut() = Some(format!("{PROFILE_ACCOUNT_PREFIX}0"));
    assert!(remove_with(&store, &first).is_err());
    *store.slots.fail_delete.borrow_mut() = None;
    assert_eq!(names(&store), vec!["Community server 2"]);
}

#[test]
fn index_entries_whose_profile_is_missing_are_skipped() {
    let store = windows_store();
    import(&store, 0).unwrap();
    import(&store, 1).unwrap();
    store.slots.entries.borrow_mut().remove(&format!("{PROFILE_ACCOUNT_PREFIX}0"));
    assert_eq!(names(&store), vec!["Community server 1"]);
    import(&store, 2).unwrap();
    assert_eq!(names(&store), vec!["Community server 1", "Community server 2"]);
}

#[test]
fn malformed_index_or_profile_entries_fail_closed() {
    for (account, value) in [(INDEX_ACCOUNT.to_string(), "not json".to_string()), (INDEX_ACCOUNT.to_string(), "[64]".to_string()), (INDEX_ACCOUNT.to_string(), "[0,0]".to_string()), (format!("{PROFILE_ACCOUNT_PREFIX}0"), "{}".to_string())] {
        let store = windows_store();
        import(&store, 0).unwrap();
        store.slots.entries.borrow_mut().insert(account, value);
        assert_eq!(store.read().err().as_deref(), Some(UNAVAILABLE)); // StoredProfile has no Debug: it holds the credential
    }
}
