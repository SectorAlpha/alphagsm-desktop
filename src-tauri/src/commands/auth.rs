use crate::alphagsm::platform_auth::{self, TokenPair, DEFAULT_AUTH_BASE_URL};
use keyring::Entry;
use serde::{Deserialize, Serialize};

const REMOTE_AUTH_SERVICE: &str = "net.sector-alpha.alphagsm-desktop.remote-auth";
const REMOTE_AUTH_ACCOUNT: &str = "desktop-session";
const REMOTE_AUTH_ACCOUNT_NAME: &str = "desktop-account-name";
const INSECURE_AUTH_BASE_URL: &str =
    "Auth base URL must use https://, or http:// only for localhost and 127.0.0.1.";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredRemoteAuthSession {
    pub access_token: String,
    pub refresh_token: String,
    #[serde(default)]
    pub auth_base_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAuthStatus {
    pub authenticated: bool,
    pub account_name: Option<String>,
    pub auth_base_url: String,
}

fn remote_auth_entry() -> Result<Entry, String> {
    Entry::new(REMOTE_AUTH_SERVICE, REMOTE_AUTH_ACCOUNT).map_err(|error| error.to_string())
}

fn account_name_entry() -> Result<Entry, String> {
    Entry::new(REMOTE_AUTH_SERVICE, REMOTE_AUTH_ACCOUNT_NAME).map_err(|error| error.to_string())
}

pub fn resolve_auth_base_url(auth_base_url: Option<String>) -> Result<String, String> {
    let candidate = auth_base_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_AUTH_BASE_URL);
    if !auth_base_url_is_allowed(candidate) {
        return Err(INSECURE_AUTH_BASE_URL.to_string());
    }
    Ok(candidate.to_string())
}

fn auth_base_url_is_allowed(value: &str) -> bool {
    let Some((scheme, rest)) = value.split_once("://") else {
        return false;
    };
    if scheme.is_empty() || !scheme.bytes().all(|byte| byte.is_ascii_alphabetic()) {
        return false;
    }
    let Some(host) = authority_host(rest) else {
        return false;
    };
    if scheme.eq_ignore_ascii_case("https") {
        return true;
    }
    scheme.eq_ignore_ascii_case("http")
        && (host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1")
}

fn authority_host(rest: &str) -> Option<&str> {
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return None;
    }

    if let Some(host) = authority.strip_prefix('[') {
        let (host, after) = host.split_once(']')?;
        if host.is_empty() || !port_suffix_is_valid(after) {
            return None;
        }
        return Some(host);
    }

    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    if host.is_empty() || !host.bytes().all(is_hostname_byte) {
        return None;
    }
    if let Some(port) = port {
        if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
    }
    Some(host)
}

fn port_suffix_is_valid(after_host: &str) -> bool {
    if after_host.is_empty() {
        return true;
    }
    let Some(port) = after_host.strip_prefix(':') else {
        return false;
    };
    !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_hostname_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-'
}

fn desktop_auth_status(
    session: Option<&StoredRemoteAuthSession>,
    account_name: Option<String>,
    auth_base_url: String,
) -> DesktopAuthStatus {
    let authenticated = session.is_some();
    DesktopAuthStatus {
        authenticated,
        account_name: if authenticated { account_name } else { None },
        auth_base_url,
    }
}

fn normalized_account_name(name: &str) -> Option<String> {
    let name = name.trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

pub enum StoredSessionRead {
    Empty,
    Ready(StoredRemoteAuthSession),
    Corrupt,
}

pub trait AuthStore {
    fn read_session(&self) -> Result<StoredSessionRead, String>;
    fn write_session(&self, session: Option<&StoredRemoteAuthSession>) -> Result<(), String>;
    fn read_account_name(&self) -> Result<Option<String>, String>;
    fn write_account_name(&self, username: &str) -> Result<(), String>;
    fn delete_account_name(&self) -> Result<(), String>;
}

pub struct KeyringAuthStore;

impl AuthStore for KeyringAuthStore {
    fn read_session(&self) -> Result<StoredSessionRead, String> {
        let entry = remote_auth_entry()?;
        match entry.get_password() {
            Ok(contents) => match serde_json::from_str::<StoredRemoteAuthSession>(&contents) {
                Ok(session) => Ok(StoredSessionRead::Ready(session)),
                Err(_) => Ok(StoredSessionRead::Corrupt),
            },
            Err(error) if matches!(error, keyring::Error::NoEntry) => Ok(StoredSessionRead::Empty),
            Err(error) => Err(error.to_string()),
        }
    }

    fn write_session(&self, session: Option<&StoredRemoteAuthSession>) -> Result<(), String> {
        let entry = remote_auth_entry()?;
        match session {
            Some(session) => {
                let contents = serde_json::to_string(session).map_err(|error| error.to_string())?;
                entry
                    .set_password(&contents)
                    .map_err(|error| error.to_string())
            }
            None => match entry.delete_password() {
                Ok(()) => Ok(()),
                Err(error) if matches!(error, keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(error.to_string()),
            },
        }
    }

    fn read_account_name(&self) -> Result<Option<String>, String> {
        let entry = account_name_entry()?;
        match entry.get_password() {
            Ok(name) => Ok(normalized_account_name(&name)),
            Err(error) if matches!(error, keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn write_account_name(&self, username: &str) -> Result<(), String> {
        account_name_entry()?
            .set_password(username)
            .map_err(|error| error.to_string())
    }

    fn delete_account_name(&self) -> Result<(), String> {
        let entry = account_name_entry()?;
        match entry.delete_password() {
            Ok(()) => Ok(()),
            Err(error) if matches!(error, keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
}

pub fn login_with_store(
    store: &impl AuthStore,
    username: &str,
    tokens: &TokenPair,
    auth_base_url: &str,
) -> Result<DesktopAuthStatus, String> {
    let username = username.trim();
    if username.is_empty() {
        return Err("Username is required.".to_string());
    }

    let session = StoredRemoteAuthSession {
        access_token: tokens.access_token.clone(),
        refresh_token: tokens.refresh_token.clone(),
        auth_base_url: Some(auth_base_url.to_string()),
    };
    store.write_session(Some(&session))?;
    store.write_account_name(username)?;
    Ok(desktop_auth_status(
        Some(&session),
        Some(username.to_string()),
        auth_base_url.to_string(),
    ))
}

pub fn logout_with_store(
    store: &impl AuthStore,
    auth_base_url: Option<String>,
    remote_logout: impl FnOnce(&str, &str, &str) -> Result<(), String>,
) -> Result<(), String> {
    let resolved_url = resolve_auth_base_url(auth_base_url);
    let session = store.read_session();
    let token_clear = store.write_session(None);
    let account_clear = store.delete_account_name();
    token_clear?;
    account_clear?;

    let base_url = resolved_url?;
    if let StoredSessionRead::Ready(session) = session? {
        // Remote logout is best-effort. Clearing the store above is authoritative.
        let _ = remote_logout(&base_url, &session.access_token, &session.refresh_token);
    }
    Ok(())
}

pub fn status_with_store(store: &impl AuthStore) -> Result<DesktopAuthStatus, String> {
    match store.read_session()? {
        StoredSessionRead::Ready(session) => {
            let account_name = store.read_account_name()?;
            let auth_base_url = session
                .auth_base_url
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .unwrap_or(DEFAULT_AUTH_BASE_URL)
                .to_string();
            Ok(desktop_auth_status(
                Some(&session),
                account_name,
                auth_base_url,
            ))
        }
        StoredSessionRead::Empty | StoredSessionRead::Corrupt => Ok(desktop_auth_status(
            None,
            None,
            DEFAULT_AUTH_BASE_URL.to_string(),
        )),
    }
}

#[tauri::command]
pub fn read_remote_auth_session() -> Result<Option<StoredRemoteAuthSession>, String> {
    match KeyringAuthStore.read_session()? {
        StoredSessionRead::Empty => Ok(None),
        StoredSessionRead::Ready(session) => Ok(Some(session)),
        StoredSessionRead::Corrupt => Err("Remote auth session payload was not valid JSON.".into()),
    }
}

#[tauri::command]
pub fn write_remote_auth_session(session: Option<StoredRemoteAuthSession>) -> Result<(), String> {
    let _activity = super::update_activity::begin_job()?;
    KeyringAuthStore.write_session(session.as_ref())
}

#[tauri::command]
pub fn login_sector_alpha(
    username: String,
    password: String,
    auth_base_url: Option<String>,
) -> Result<DesktopAuthStatus, String> {
    let _activity = super::update_activity::begin_job()?;
    let username = username.trim();
    if username.is_empty() {
        return Err("Username is required.".to_string());
    }
    if password.is_empty() {
        return Err("Password is required.".to_string());
    }
    let auth_base_url = resolve_auth_base_url(auth_base_url)?;
    let tokens = platform_auth::login(&auth_base_url, username, &password)?;
    login_with_store(&KeyringAuthStore, username, &tokens, &auth_base_url)
}

#[tauri::command]
pub fn logout_sector_alpha(auth_base_url: Option<String>) -> Result<(), String> {
    let _activity = super::update_activity::begin_job()?;
    logout_with_store(
        &KeyringAuthStore,
        auth_base_url,
        |base_url, access, refresh| platform_auth::logout(base_url, access, refresh),
    )
}

#[tauri::command]
pub fn read_sector_alpha_status() -> Result<DesktopAuthStatus, String> {
    status_with_store(&KeyringAuthStore)
}

#[cfg(test)]
#[derive(Default)]
struct MemoryAuthState {
    session_json: Option<String>,
    account_name: Option<String>,
    fail_next_account_write: bool,
    delete_account_name_pending: bool,
    deleted_account_name_before_write: bool,
}

#[cfg(test)]
pub(crate) struct MemoryAuthStore {
    inner: std::sync::Mutex<MemoryAuthState>,
}

#[cfg(test)]
impl MemoryAuthStore {
    pub(crate) fn new() -> Self {
        Self {
            inner: std::sync::Mutex::new(MemoryAuthState::default()),
        }
    }

    pub(crate) fn fail_next_account_write(&self) {
        self.inner
            .lock()
            .expect("auth store lock")
            .fail_next_account_write = true;
    }

    pub(crate) fn insert_corrupt_session(&self) {
        self.inner.lock().expect("auth store lock").session_json = Some("not-json".to_string());
    }

    pub(crate) fn insert_legacy_session_without_url(&self) {
        self.inner.lock().expect("auth store lock").session_json =
            Some(r#"{"accessToken":"access-1","refreshToken":"refresh-1"}"#.to_string());
    }

    pub(crate) fn account_name(&self) -> Option<String> {
        self.inner
            .lock()
            .expect("auth store lock")
            .account_name
            .clone()
    }

    pub(crate) fn session_json(&self) -> Option<String> {
        self.inner
            .lock()
            .expect("auth store lock")
            .session_json
            .clone()
    }

    pub(crate) fn deleted_account_name_before_write(&self) -> bool {
        self.inner
            .lock()
            .expect("auth store lock")
            .deleted_account_name_before_write
    }
}

#[cfg(test)]
impl AuthStore for MemoryAuthStore {
    fn read_session(&self) -> Result<StoredSessionRead, String> {
        let session_json = self
            .inner
            .lock()
            .expect("auth store lock")
            .session_json
            .clone();
        match session_json {
            None => Ok(StoredSessionRead::Empty),
            Some(json) => match serde_json::from_str::<StoredRemoteAuthSession>(&json) {
                Ok(session) => Ok(StoredSessionRead::Ready(session)),
                Err(_) => Ok(StoredSessionRead::Corrupt),
            },
        }
    }

    fn write_session(&self, session: Option<&StoredRemoteAuthSession>) -> Result<(), String> {
        let session_json = match session {
            Some(session) => {
                Some(serde_json::to_string(session).map_err(|error| error.to_string())?)
            }
            None => None,
        };
        self.inner.lock().expect("auth store lock").session_json = session_json;
        Ok(())
    }

    fn read_account_name(&self) -> Result<Option<String>, String> {
        let account_name = self
            .inner
            .lock()
            .expect("auth store lock")
            .account_name
            .clone();
        Ok(account_name.as_deref().and_then(normalized_account_name))
    }

    fn write_account_name(&self, username: &str) -> Result<(), String> {
        let mut inner = self.inner.lock().expect("auth store lock");
        if inner.delete_account_name_pending {
            inner.deleted_account_name_before_write = true;
        }
        if inner.fail_next_account_write {
            inner.fail_next_account_write = false;
            return Err("account name write failed".into());
        }
        inner.account_name = Some(username.to_string());
        Ok(())
    }

    fn delete_account_name(&self) -> Result<(), String> {
        let mut inner = self.inner.lock().expect("auth store lock");
        inner.account_name = None;
        inner.delete_account_name_pending = true;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_base_url_defaults_to_sector_alpha_and_rejects_plain_http() {
        assert_eq!(
            resolve_auth_base_url(None).unwrap(),
            "https://auth.sector-alpha.net"
        );
        assert!(resolve_auth_base_url(Some("http://evil.example".into())).is_err());
        assert_eq!(
            resolve_auth_base_url(Some("http://127.0.0.1:58081".into())).unwrap(),
            "http://127.0.0.1:58081"
        );
    }

    #[test]
    fn auth_base_url_allows_localhost_https_and_falls_back_when_blank() {
        assert_eq!(
            resolve_auth_base_url(Some("  ".into())).unwrap(),
            "https://auth.sector-alpha.net"
        );
        assert_eq!(
            resolve_auth_base_url(Some("http://localhost:58081".into())).unwrap(),
            "http://localhost:58081"
        );
        assert_eq!(
            resolve_auth_base_url(Some("https://auth.example/path".into())).unwrap(),
            "https://auth.example/path"
        );
        assert!(resolve_auth_base_url(Some("http://localhost.evil".into())).is_err());
        assert!(resolve_auth_base_url(Some("http://127.0.0.1.evil".into())).is_err());
        assert!(resolve_auth_base_url(Some("https://".into())).is_err());
    }

    #[test]
    fn status_is_authenticated_only_when_a_token_pair_is_stored() {
        let signed_out = desktop_auth_status(
            None,
            Some("operator".into()),
            "https://auth.sector-alpha.net".into(),
        );
        assert!(!signed_out.authenticated);
        assert_eq!(signed_out.account_name, None);
        assert_eq!(signed_out.auth_base_url, "https://auth.sector-alpha.net");

        let session = StoredRemoteAuthSession {
            access_token: "access".into(),
            refresh_token: "refresh".into(),
            auth_base_url: None,
        };
        let signed_in = desktop_auth_status(
            Some(&session),
            Some("operator".into()),
            "http://127.0.0.1:58081".into(),
        );
        assert!(signed_in.authenticated);
        assert_eq!(signed_in.account_name.as_deref(), Some("operator"));
        assert_eq!(signed_in.auth_base_url, "http://127.0.0.1:58081");
    }

    fn tokens() -> TokenPair {
        TokenPair {
            access_token: "access-1".into(),
            refresh_token: "refresh-1".into(),
        }
    }

    #[test]
    fn old_session_json_parses_without_an_auth_base_url() {
        let session: StoredRemoteAuthSession =
            serde_json::from_str(r#"{"accessToken":"access-1","refreshToken":"refresh-1"}"#)
                .unwrap();
        assert_eq!(session.auth_base_url, None);
    }

    #[test]
    fn login_replaces_the_account_name_without_deleting_it_first() {
        let store = MemoryAuthStore::new();
        store
            .write_account_name("previous")
            .expect("seed account name");
        let status =
            login_with_store(&store, "operator", &tokens(), "http://127.0.0.1:58081").unwrap();
        assert_eq!(status.account_name.as_deref(), Some("operator"));
        assert_eq!(status.auth_base_url, "http://127.0.0.1:58081");
        let stored: StoredRemoteAuthSession =
            serde_json::from_str(&store.session_json().expect("session json")).unwrap();
        assert_eq!(
            stored.auth_base_url.as_deref(),
            Some("http://127.0.0.1:58081")
        );
        assert_eq!(store.account_name().as_deref(), Some("operator"));
        assert!(!store.deleted_account_name_before_write());
    }

    #[test]
    fn a_failed_account_name_write_leaves_the_previous_name() {
        let store = MemoryAuthStore::new();
        store.write_account_name("previous").unwrap();
        store.fail_next_account_write();
        let error = login_with_store(
            &store,
            "operator",
            &tokens(),
            "https://auth.sector-alpha.net",
        )
        .unwrap_err();
        assert!(error.contains("account name"), "{error}");
        assert_eq!(store.account_name().as_deref(), Some("previous"));
        assert!(store.session_json().is_some());
    }

    #[test]
    fn logout_clears_the_store_when_the_auth_url_is_rejected() {
        let store = MemoryAuthStore::new();
        login_with_store(
            &store,
            "operator",
            &tokens(),
            "https://auth.sector-alpha.net",
        )
        .unwrap();
        let mut remote_calls = 0;
        let error = logout_with_store(&store, Some("http://evil.example".into()), |_, _, _| {
            remote_calls += 1;
            Ok(())
        })
        .unwrap_err();
        assert!(error.contains("https://"), "{error}");
        assert_eq!(remote_calls, 0);
        assert!(store.session_json().is_none());
        assert!(store.account_name().is_none());
    }

    #[test]
    fn logout_clears_a_corrupt_payload_and_returns_ok() {
        let store = MemoryAuthStore::new();
        store.insert_corrupt_session();
        store.write_account_name("operator").unwrap();
        logout_with_store(&store, None, |_, _, _| {
            panic!("remote logout must not run for a corrupt payload");
        })
        .unwrap();
        assert!(store.session_json().is_none());
        assert!(store.account_name().is_none());
    }

    #[test]
    fn status_reports_the_stored_auth_base_url_or_the_default() {
        let store = MemoryAuthStore::new();
        let signed_out = status_with_store(&store).unwrap();
        assert!(!signed_out.authenticated);
        assert_eq!(signed_out.auth_base_url, "https://auth.sector-alpha.net");

        login_with_store(&store, "operator", &tokens(), "http://127.0.0.1:58081").unwrap();
        let signed_in = status_with_store(&store).unwrap();
        assert!(signed_in.authenticated);
        assert_eq!(signed_in.account_name.as_deref(), Some("operator"));
        assert_eq!(signed_in.auth_base_url, "http://127.0.0.1:58081");

        let legacy = MemoryAuthStore::new();
        legacy.insert_legacy_session_without_url();
        legacy.write_account_name("operator").unwrap();
        let status = status_with_store(&legacy).unwrap();
        assert_eq!(status.auth_base_url, "https://auth.sector-alpha.net");
    }
}
