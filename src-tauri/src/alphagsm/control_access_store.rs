//! Keyring layout for delegated access profiles, behind a small seam so it is testable without a real keyring.
use super::control_access::{validate_profile, ProfileStore, StoredProfile, UNAVAILABLE};

pub const LEGACY_ACCOUNT: &str = "delegated-profiles-v1";
pub const INDEX_ACCOUNT: &str = "delegated-profiles-v2-index";
pub const PROFILE_ACCOUNT_PREFIX: &str = "delegated-profile-v2-";
/// Windows Credential Manager (CRED_MAX_CREDENTIAL_BLOB_SIZE) stores at most 2560 bytes of UTF-16 per entry.
pub const WINDOWS_ENTRY_LIMIT_UTF16_BYTES: usize = 2560;
pub const TOO_LARGE: &str = "This access profile is too large for the Windows credential store.";

/// One secret-store service with named accounts. `get` returns `None` for a missing entry and
/// `delete` treats a missing entry as success. Errors must never contain the stored value.
pub trait SecretSlots {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
    /// Largest value one entry may hold, in UTF-16 bytes, when the platform store has a small limit.
    fn max_entry_utf16_bytes(&self) -> Option<usize> { None }
}

const MAX_PROFILES: usize = 64;
fn slot_account(slot: usize) -> String { format!("{PROFILE_ACCOUNT_PREFIX}{slot}") }

/// v2 layout: each profile lives in its own entry `delegated-profile-v2-<slot>` (slot 0..64) and a small
/// index entry lists the occupied slots in display order. A slot number rather than the profile id keeps the
/// index under the Windows per-entry limit even with 64 profiles. Writes are ordered so a crash never leaves
/// the index pointing at a missing entry: a profile entry is written into a slot the index does not list before
/// the index lists it, and a slot is dropped from the index before its entry is deleted. Unlisted (orphaned)
/// slots are ignored and later overwritten.
pub struct SlotProfileStore<S: SecretSlots> { pub slots: S }
impl<S: SecretSlots> SlotProfileStore<S> {
    fn read_index(&self) -> Result<Option<Vec<usize>>, String> {
        let Some(raw) = self.slots.get(INDEX_ACCOUNT)? else { return Ok(None) };
        if raw.len() > 4096 { return Err(UNAVAILABLE.into()); }
        let slots: Vec<usize> = serde_json::from_str(&raw).map_err(|_| UNAVAILABLE)?;
        let mut seen = [false; MAX_PROFILES];
        for &slot in &slots {
            if slot >= MAX_PROFILES || seen[slot] { return Err(UNAVAILABLE.into()); }
            seen[slot] = true;
        }
        Ok(Some(slots))
    }
    fn read_slot(&self, slot: usize) -> Result<Option<StoredProfile>, String> {
        let Some(raw) = self.slots.get(&slot_account(slot))? else { return Ok(None) };
        if raw.len() > 65_536 { return Err(UNAVAILABLE.into()); }
        let profile: StoredProfile = serde_json::from_str(&raw).map_err(|_| UNAVAILABLE)?;
        validate_profile(&profile.profile).map_err(|_| UNAVAILABLE)?;
        Ok(Some(profile))
    }
    fn write_index(&self, slots: &[usize]) -> Result<(), String> {
        if slots.is_empty() { return self.slots.delete(INDEX_ACCOUNT); }
        self.slots.set(INDEX_ACCOUNT, &serde_json::to_string(slots).map_err(|_| UNAVAILABLE)?)
    }
    /// Serializes one profile entry, refusing it with a fixed, secret-free message when the platform cannot hold it.
    fn serialize(&self, profile: &StoredProfile) -> Result<String, String> {
        let raw = serde_json::to_string(profile).map_err(|_| UNAVAILABLE)?;
        if self.slots.max_entry_utf16_bytes().is_some_and(|limit| raw.encode_utf16().count() * 2 > limit) { return Err(TOO_LARGE.into()); }
        Ok(raw)
    }
    /// Moves a v1 single-entry store into v2 entries. The v1 entry is deleted only after the index is written,
    /// so an interrupted migration is simply redone on the next read.
    fn migrate_legacy(&self) -> Result<Vec<(usize, StoredProfile)>, String> {
        let Some(raw) = self.slots.get(LEGACY_ACCOUNT)? else { return Ok(Vec::new()) };
        if raw.len() > 1_048_576 { return Err(UNAVAILABLE.into()); }
        let profiles: Vec<StoredProfile> = serde_json::from_str(&raw).map_err(|_| UNAVAILABLE)?;
        if profiles.len() > MAX_PROFILES { return Err(UNAVAILABLE.into()); }
        for entry in &profiles { validate_profile(&entry.profile)?; }
        let serialized = profiles.iter().map(|profile| self.serialize(profile)).collect::<Result<Vec<_>, _>>()?;
        for (slot, raw) in serialized.iter().enumerate() { self.slots.set(&slot_account(slot), raw)?; }
        self.write_index(&(0..profiles.len()).collect::<Vec<_>>())?;
        self.slots.delete(LEGACY_ACCOUNT)?;
        Ok(profiles.into_iter().enumerate().collect())
    }
    /// Returns the index (possibly listing slots whose entry is missing) and the profiles that were found.
    fn load(&self) -> Result<(Vec<usize>, Vec<(usize, StoredProfile)>), String> {
        let Some(index) = self.read_index()? else {
            let loaded = self.migrate_legacy()?;
            return Ok((loaded.iter().map(|(slot, _)| *slot).collect(), loaded));
        };
        // A migration interrupted after its index was written leaves the v1 entry behind; finish removing it.
        if self.slots.get(LEGACY_ACCOUNT)?.is_some() { self.slots.delete(LEGACY_ACCOUNT)?; }
        let mut loaded = Vec::with_capacity(index.len());
        for &slot in &index {
            if let Some(profile) = self.read_slot(slot)? { loaded.push((slot, profile)); }
        }
        Ok((index, loaded))
    }
}
impl<S: SecretSlots> ProfileStore for SlotProfileStore<S> {
    fn read(&self) -> Result<Vec<StoredProfile>, String> {
        Ok(self.load()?.1.into_iter().map(|(_, profile)| profile).collect())
    }
    fn write(&self, profiles: &[StoredProfile]) -> Result<(), String> {
        if profiles.len() > MAX_PROFILES { return Err(UNAVAILABLE.into()); }
        let (old_index, current) = self.load()?;
        // Serialize (and size-check) everything before touching the store so a rejected profile writes nothing.
        let serialized = profiles.iter().map(|profile| self.serialize(profile)).collect::<Result<Vec<_>, _>>()?;
        let mut taken = [false; MAX_PROFILES];
        let mut assigned: Vec<Option<usize>> = profiles.iter().map(|profile| {
            current.iter().find(|(_, existing)| existing.id == profile.id).map(|(slot, _)| *slot)
        }).collect();
        for slot in assigned.iter().flatten() { taken[*slot] = true; }
        // Prefer slots the index does not list at all; fall back to listed slots whose entry has gone missing.
        let mut free = (0..MAX_PROFILES).filter(|slot| !old_index.contains(slot))
            .chain(old_index.iter().copied()).filter(|slot| !taken[*slot]).collect::<Vec<_>>().into_iter();
        for (position, profile) in profiles.iter().enumerate() {
            match assigned[position] {
                Some(slot) => {
                    let unchanged = current.iter().any(|(existing_slot, existing)| *existing_slot == slot
                        && serde_json::to_string(existing).ok().as_deref() == Some(serialized[position].as_str()));
                    if !unchanged { self.slots.set(&slot_account(slot), &serialized[position])?; }
                }
                None => {
                    let slot = free.next().ok_or(UNAVAILABLE)?;
                    debug_assert!(!taken[slot], "slot {slot} for {} is already in use", profile.id);
                    taken[slot] = true;
                    self.slots.set(&slot_account(slot), &serialized[position])?;
                    assigned[position] = Some(slot);
                }
            }
        }
        let new_index: Vec<usize> = assigned.into_iter().flatten().collect();
        self.write_index(&new_index)?;
        for slot in old_index.iter().filter(|slot| !new_index.contains(slot)) { self.slots.delete(&slot_account(*slot))?; }
        Ok(())
    }
}

#[cfg(test)]
#[path = "control_access_store_tests.rs"]
mod tests;
