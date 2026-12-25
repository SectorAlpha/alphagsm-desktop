use crate::alphagsm::platform_auth::{self, RefreshError, TokenPair, DEFAULT_AUTH_BASE_URL};
use crate::commands::auth::{
    read_remote_auth_session, resolve_auth_base_url, AuthStore, KeyringAuthStore,
    StoredRemoteAuthSession, StoredSessionRead,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::Manager;

const SESSION_EXPIRED: &str =
    "Remote controller session expired. Sign in through Sector Alpha again.";
const SESSION_REQUIRED: &str =
    "Remote controller session required. Sign in through Sector Alpha first.";
const CONTROLLER_UNREACHABLE: &str =
    "Could not reach the controller. Check the connection and try again.";
const AUTH_UNREACHABLE: &str = "Sector Alpha could not renew the session. Try again.";
const CONTROLLER_URL_MISSING: &str = "Remote controller base URL is not configured.";
const CONTROLLER_URL_INSECURE: &str =
    "Controller base URL must use https://, or http:// only for localhost and 127.0.0.1.";
const CONTROLLER_BASE_URL_ENV: &str = "ALPHAGSM_CONTROLLER_BASE_URL";
const CONTROLLER_BASE_URL_FILE: &str = "controller-base-url.txt";
const ALLOWED_METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteHttpResponse {
    pub status: u16,
    pub body: String,
}

struct RemoteHttpContext {
    auth_base_url: String,
    controller_base_url: String,
    tokens: Option<TokenPair>,
}

pub fn resolve_controller_base_url(configured: Option<String>) -> Result<String, String> {
    let from_env = std::env::var(CONTROLLER_BASE_URL_ENV).ok();
    resolve_controller_base_url_from(configured, from_env)
}

fn resolve_controller_base_url_from(
    configured: Option<String>,
    from_env: Option<String>,
) -> Result<String, String> {
    let candidate = nonempty(configured).or_else(|| nonempty(from_env));
    let Some(candidate) = candidate else {
        return Err(CONTROLLER_URL_MISSING.to_string());
    };
    resolve_auth_base_url(Some(candidate))
        .map(|url| url.trim_end_matches('/').to_string())
        .map_err(|_| CONTROLLER_URL_INSECURE.to_string())
}

fn nonempty(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub fn read_controller_base_url_from(dir: &Path) -> Result<String, String> {
    match std::fs::read_to_string(dir.join(CONTROLLER_BASE_URL_FILE)) {
        Ok(contents) => Ok(contents.trim().to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(error.to_string()),
    }
}

pub fn write_controller_base_url_to(dir: &Path, value: &str) -> Result<String, String> {
    let path = dir.join(CONTROLLER_BASE_URL_FILE);
    let trimmed = value.trim();
    if trimmed.is_empty() {
        // Empty save deletes the file and returns "". Do not resolve through the env var.
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        return Ok(String::new());
    }

    let saved = resolve_controller_base_url(Some(trimmed.to_string()))?;
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    std::fs::write(&path, format!("{saved}\n")).map_err(|error| error.to_string())?;
    Ok(saved)
}

fn controller_config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|error| error.to_string())
}

fn saved_controller_base_url(app: &tauri::AppHandle) -> Result<Option<String>, String> {
    let saved = read_controller_base_url_from(&controller_config_dir(app)?)?;
    Ok(nonempty(Some(saved)))
}

#[tauri::command]
pub fn read_controller_base_url(app: tauri::AppHandle) -> Result<String, String> {
    read_controller_base_url_from(&controller_config_dir(&app)?)
}

#[tauri::command]
pub fn write_controller_base_url(
    app: tauri::AppHandle,
    base_url: String,
) -> Result<String, String> {
    let _activity = super::update_activity::begin_job()?;
    write_controller_base_url_to(&controller_config_dir(&app)?, &base_url)
}

#[tauri::command]
pub fn remote_http_request(
    app: tauri::AppHandle,
    method: String,
    path: String,
    body: Option<String>,
) -> Result<RemoteHttpResponse, String> {
    let _activity = super::update_activity::begin_job()?;
    let session = read_remote_auth_session()?.ok_or_else(|| SESSION_REQUIRED.to_string())?;
    let controller_base_url = resolve_controller_base_url(saved_controller_base_url(&app)?)?;
    let auth_base_url = resolve_auth_base_url(Some(DEFAULT_AUTH_BASE_URL.to_string()))?;
    let mut ctx = RemoteHttpContext {
        auth_base_url,
        controller_base_url,
        tokens: Some(TokenPair {
            access_token: session.access_token.clone(),
            refresh_token: session.refresh_token.clone(),
        }),
    };
    let result = perform_request(&mut ctx, &method, &path, body);
    let action = token_persist_action(
        &session.access_token,
        &session.refresh_token,
        ctx.tokens
            .as_ref()
            .map(|tokens| (tokens.access_token.as_str(), tokens.refresh_token.as_str())),
    );
    let replacement = ctx.tokens.as_ref().map(|tokens| StoredRemoteAuthSession {
        access_token: tokens.access_token.clone(),
        refresh_token: tokens.refresh_token.clone(),
        auth_base_url: session.auth_base_url.clone(),
    });
    let persist_result = apply_token_persist(
        &KeyringAuthStore,
        action,
        replacement.as_ref(),
        &session.access_token,
        &session.refresh_token,
    );
    controller_result_after_persist(result, persist_result)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenPersistAction {
    Unchanged,
    Replace,
    Clear,
}

pub fn token_persist_action(
    original_access: &str,
    original_refresh: &str,
    current: Option<(&str, &str)>,
) -> TokenPersistAction {
    match current {
        Some((access, refresh)) if access == original_access && refresh == original_refresh => {
            TokenPersistAction::Unchanged
        }
        Some(_) => TokenPersistAction::Replace,
        None => TokenPersistAction::Clear,
    }
}

pub fn apply_token_persist(
    store: &impl AuthStore,
    action: TokenPersistAction,
    replacement: Option<&StoredRemoteAuthSession>,
    captured_access: &str,
    captured_refresh: &str,
) -> Result<(), String> {
    match action {
        TokenPersistAction::Unchanged => Ok(()),
        TokenPersistAction::Replace => {
            let session = replacement
                .ok_or_else(|| "Refreshed controller tokens were missing.".to_string())?;
            store.write_session(Some(session))
        }
        TokenPersistAction::Clear => {
            // A refresh that fails after a newer sign-in must not delete that login.
            match store.read_session()? {
                StoredSessionRead::Ready(current)
                    if current.access_token == captured_access
                        && current.refresh_token == captured_refresh =>
                {
                    let tokens = store.write_session(None);
                    let name = store.delete_account_name();
                    tokens?;
                    name
                }
                _ => Ok(()),
            }
        }
    }
}

pub fn controller_result_after_persist(
    request_result: Result<RemoteHttpResponse, String>,
    persist_result: Result<(), String>,
) -> Result<RemoteHttpResponse, String> {
    if matches!(request_result.as_ref(), Err(error) if error == SESSION_EXPIRED) {
        return Err(SESSION_EXPIRED.to_string());
    }
    persist_result?;
    request_result
}

fn perform_request(
    ctx: &mut RemoteHttpContext,
    method: &str,
    path: &str,
    body: Option<String>,
) -> Result<RemoteHttpResponse, String> {
    let method = normalize_method(method)?;
    validate_api_path(path)?;
    let Some(tokens) = ctx.tokens.clone() else {
        return Err(SESSION_REQUIRED.to_string());
    };
    let controller_base_url = resolve_controller_base_url(Some(ctx.controller_base_url.clone()))?;
    let response = send_controller(
        &controller_base_url,
        &method,
        path,
        body.as_deref(),
        &tokens,
    )?;
    if response.status != 401 {
        return Ok(response);
    }

    let auth_base_url = ctx.auth_base_url.trim();
    if auth_base_url.is_empty() {
        return Err("Auth base URL is not configured.".to_string());
    }
    let auth_base_url = resolve_auth_base_url(Some(auth_base_url.to_string()))?;
    let refreshed = match platform_auth::refresh(&auth_base_url, &tokens.refresh_token) {
        Ok(refreshed) => refreshed,
        Err(RefreshError::Rejected) => {
            ctx.tokens = None;
            return Err(SESSION_EXPIRED.to_string());
        }
        Err(RefreshError::Unreachable) => return Err(AUTH_UNREACHABLE.to_string()),
        Err(RefreshError::Failed(message)) => return Err(message),
    };
    ctx.tokens = Some(refreshed.clone());
    let retry = send_controller(
        &controller_base_url,
        &method,
        path,
        body.as_deref(),
        &refreshed,
    )?;
    if retry.status == 401 {
        ctx.tokens = None;
        return Err(SESSION_EXPIRED.to_string());
    }
    Ok(retry)
}

fn normalize_method(method: &str) -> Result<String, String> {
    let method = method.trim().to_ascii_uppercase();
    if ALLOWED_METHODS.contains(&method.as_str()) {
        Ok(method)
    } else {
        Err("Controller method must be GET, POST, PUT, PATCH, or DELETE.".to_string())
    }
}

fn validate_api_path(path: &str) -> Result<(), String> {
    let lowered = path.to_ascii_lowercase();
    let unsafe_path = !path.starts_with("/api/")
        || path.contains("..")
        || path.contains("//")
        || path.contains('\\')
        || path.contains("://")
        || lowered.contains("%2e%2e")
        || lowered.contains("%2e.")
        || lowered.contains(".%2e")
        || path
            .bytes()
            .any(|byte| byte.is_ascii_whitespace() || byte.is_ascii_control());
    if unsafe_path {
        return Err(
            "Controller path must start with /api/ and cannot contain '..', '//', or a URL."
                .to_string(),
        );
    }
    Ok(())
}

fn send_controller(
    controller_base_url: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    tokens: &TokenPair,
) -> Result<RemoteHttpResponse, String> {
    let client = http_client()?;
    let url = format!("{controller_base_url}{path}");
    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|_| format!("Controller method is not supported: {method}"))?;
    // Controller calls send Authorization: Bearer. platform_auth::logout sends the raw access token.
    let mut request = client
        .request(method, &url)
        .header("Accept", "application/json")
        .header("Authorization", format!("Bearer {}", tokens.access_token))
        .header("X-Alpha-Platform-Refresh-Token", &tokens.refresh_token);
    if let Some(body) = body {
        request = request
            .header("Content-Type", "application/json")
            .body(body.to_string());
    }
    // reqwest errors quote the request URL, so none of their text is passed on.
    let response = request
        .send()
        .map_err(|_| CONTROLLER_UNREACHABLE.to_string())?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .map_err(|_| CONTROLLER_UNREACHABLE.to_string())?;
    Ok(RemoteHttpResponse { status, body })
}

fn http_client() -> Result<reqwest::blocking::Client, String> {
    // A redirect would resend the bearer token to another host.
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .no_proxy()
        .build()
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::alphagsm::platform_auth::TokenPair;
    use crate::commands::auth::{AuthStore, MemoryAuthStore};
    use std::collections::HashMap;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Mutex, OnceLock};
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};

    struct TestHttpServer {
        base_url: &'static str,
        _join: JoinHandle<()>,
    }

    #[derive(Clone, Debug)]
    struct RecordedRequest {
        method: String,
        path: String,
        headers: Vec<(String, String)>,
        body: String,
    }

    impl RecordedRequest {
        fn header(&self, name: &str) -> Option<String> {
            let name = name.to_ascii_lowercase();
            self.headers
                .iter()
                .find(|(key, _)| key == &name)
                .map(|(_, value)| value.clone())
        }
    }

    impl TestHttpServer {
        fn requests(&self) -> Vec<RecordedRequest> {
            request_log()
                .lock()
                .expect("request log")
                .get(self.base_url)
                .cloned()
                .unwrap_or_default()
        }
    }

    fn request_log() -> &'static Mutex<HashMap<String, Vec<RecordedRequest>>> {
        static LOG: OnceLock<Mutex<HashMap<String, Vec<RecordedRequest>>>> = OnceLock::new();
        LOG.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn http_json(status: u16, body: &str) -> String {
        let reason = match status {
            200 => "OK",
            201 => "Created",
            204 => "No Content",
            401 => "Unauthorized",
            404 => "Not Found",
            409 => "Conflict",
            _ => "Error",
        };
        format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    fn serve_two_responses(responses: Vec<String>) -> TestHttpServer {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind controller test listener");
        let address = listener.local_addr().expect("listener address");
        let base_url: &'static str = Box::leak(format!("http://{address}").into_boxed_str());
        request_log()
            .lock()
            .expect("request log")
            .insert(base_url.to_string(), Vec::new());

        let base_url_key = base_url.to_string();
        let join = thread::spawn(move || {
            for response in responses {
                let Ok(mut stream) = accept_one(&listener) else {
                    return;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                let Ok(request) = read_http_request(&mut stream) else {
                    return;
                };
                request_log()
                    .lock()
                    .expect("request log")
                    .get_mut(&base_url_key)
                    .expect("request log entry")
                    .push(request);
                if stream.write_all(response.as_bytes()).is_err() {
                    return;
                }
                let _ = stream.flush();
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }
        });

        TestHttpServer {
            base_url,
            _join: join,
        }
    }

    fn accept_one(listener: &TcpListener) -> std::io::Result<TcpStream> {
        let deadline = Instant::now() + Duration::from_secs(5);
        listener.set_nonblocking(true)?;
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false)?;
                    return Ok(stream);
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::TimedOut,
                            "timed out waiting for controller client",
                        ));
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                Err(error) => return Err(error),
            }
        }
    }

    fn read_http_request(stream: &mut TcpStream) -> std::io::Result<RecordedRequest> {
        let mut header_bytes = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            let read = stream.read(&mut byte)?;
            if read == 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "client closed before sending a request",
                ));
            }
            header_bytes.push(byte[0]);
            if header_bytes.ends_with(b"\r\n\r\n") {
                break;
            }
            if header_bytes.len() > 65_536 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "controller request headers exceeded 64KiB",
                ));
            }
        }

        let header_text = String::from_utf8_lossy(&header_bytes[..header_bytes.len() - 4]);
        let mut lines = header_text.split("\r\n");
        let request_line = lines.next().unwrap_or("");
        let mut parts = request_line.split_whitespace();
        let method = parts.next().unwrap_or("").to_string();
        let path = parts.next().unwrap_or("").to_string();
        let mut headers = Vec::new();
        let mut content_length = 0usize;
        for line in lines {
            let Some((name, value)) = line.split_once(':') else {
                continue;
            };
            let name = name.trim().to_ascii_lowercase();
            let value = value.trim().to_string();
            if name == "content-length" {
                content_length = value.parse().unwrap_or(0);
            }
            headers.push((name, value));
        }
        if content_length > 1_048_576 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "controller request body exceeded 1MiB",
            ));
        }

        let mut body = vec![0u8; content_length];
        if content_length > 0 {
            stream.read_exact(&mut body)?;
        }

        Ok(RecordedRequest {
            method,
            path,
            headers,
            body: String::from_utf8_lossy(&body).into_owned(),
        })
    }

    fn test_context(auth_base_url: &str, controller_base_url: &str) -> RemoteHttpContext {
        RemoteHttpContext {
            auth_base_url: auth_base_url.to_string(),
            controller_base_url: controller_base_url.to_string(),
            tokens: None,
        }
    }

    fn pair(access_token: &str, refresh_token: &str) -> TokenPair {
        TokenPair {
            access_token: access_token.to_string(),
            refresh_token: refresh_token.to_string(),
        }
    }

    #[test]
    fn controller_401_refreshes_once_then_retries() {
        let auth = serve_two_responses(vec![http_json(
            200,
            r#"{"access_token":"access-new","refresh_token":"refresh-new"}"#,
        )]);
        let controller = serve_two_responses(vec![
            http_json(401, r#"{"detail":"expired"}"#),
            http_json(200, r#"[{"id":"remote-cs2"}]"#),
        ]);
        let mut ctx = test_context(auth.base_url, controller.base_url);
        ctx.tokens = Some(pair("access-old", "refresh-old"));
        let response = perform_request(&mut ctx, "GET", "/api/v1/servers", None).unwrap();
        assert_eq!(response.status, 200);
        assert!(response.body.contains("remote-cs2"));
        assert_eq!(ctx.tokens.unwrap().access_token, "access-new");
        assert_eq!(
            controller.requests()[1].header("authorization").as_deref(),
            Some("Bearer access-new")
        );
    }

    #[test]
    fn second_401_clears_the_session() {
        let auth = serve_two_responses(vec![http_json(
            200,
            r#"{"access_token":"access-new","refresh_token":"refresh-new"}"#,
        )]);
        let controller = serve_two_responses(vec![
            http_json(401, r#"{"detail":"expired"}"#),
            http_json(401, r#"{"detail":"still expired"}"#),
        ]);
        let mut ctx = test_context(auth.base_url, controller.base_url);
        ctx.tokens = Some(pair("access-old", "refresh-old"));
        let error = perform_request(&mut ctx, "GET", "/api/v1/servers", None).unwrap_err();
        assert_eq!(
            error,
            "Remote controller session expired. Sign in through Sector Alpha again."
        );
        assert!(ctx.tokens.is_none());
    }

    #[test]
    fn remote_http_rejects_non_api_paths() {
        let mut ctx = test_context("http://127.0.0.1:9".into(), "http://127.0.0.1:9".into());
        assert!(perform_request(&mut ctx, "GET", "/auth/login", None).is_err());
        assert!(
            perform_request(&mut ctx, "GET", "https://evil.example/api/v1/servers", None).is_err()
        );
    }

    #[test]
    fn retry_sends_bearer_and_platform_refresh_header() {
        let auth = serve_two_responses(vec![http_json(
            200,
            r#"{"access_token":"access-new","refresh_token":"refresh-new"}"#,
        )]);
        let controller = serve_two_responses(vec![
            http_json(401, r#"{"detail":"expired"}"#),
            http_json(200, r#"[{"id":"remote-cs2"}]"#),
        ]);
        let mut ctx = test_context(auth.base_url, controller.base_url);
        ctx.tokens = Some(pair("access-old", "refresh-old"));
        perform_request(&mut ctx, "GET", "/api/v1/servers", None).unwrap();

        let seen = controller.requests();
        assert_eq!(seen[0].method, "GET");
        assert_eq!(seen[0].path, "/api/v1/servers");
        assert_eq!(
            seen[0].header("authorization").as_deref(),
            Some("Bearer access-old")
        );
        assert_eq!(
            seen[0].header("x-alpha-platform-refresh-token").as_deref(),
            Some("refresh-old")
        );
        assert_eq!(
            seen[1].header("authorization").as_deref(),
            Some("Bearer access-new")
        );
        assert_eq!(
            seen[1].header("x-alpha-platform-refresh-token").as_deref(),
            Some("refresh-new")
        );
        let refresh = auth.requests();
        assert_eq!(refresh[0].method, "POST");
        assert_eq!(refresh[0].path, "/auth/refresh-token");
        assert_eq!(
            refresh[0].header("x-refreshtoken").as_deref(),
            Some("refresh-old")
        );
    }

    #[test]
    fn non_401_forwards_status_and_body_without_refresh() {
        let auth = serve_two_responses(vec![]);
        let controller =
            serve_two_responses(vec![http_json(404, r#"{"detail":"missing server"}"#)]);
        let mut ctx = test_context(auth.base_url, controller.base_url);
        ctx.tokens = Some(pair("access-old", "refresh-old"));
        let response = perform_request(&mut ctx, "GET", "/api/v1/servers/missing", None).unwrap();
        assert_eq!(response.status, 404);
        assert_eq!(response.body, r#"{"detail":"missing server"}"#);
        assert_eq!(ctx.tokens.unwrap().access_token, "access-old");
        assert!(auth.requests().is_empty());
    }

    #[test]
    fn refresh_then_conflict_keeps_the_new_pair_and_forwards_detail() {
        let auth = serve_two_responses(vec![http_json(
            200,
            r#"{"access_token":"access-new","refresh_token":"refresh-new"}"#,
        )]);
        let controller = serve_two_responses(vec![
            http_json(401, r#"{"detail":"expired"}"#),
            http_json(409, r#"{"detail":"name taken"}"#),
        ]);
        let mut ctx = test_context(auth.base_url, controller.base_url);
        ctx.tokens = Some(pair("access-old", "refresh-old"));
        let response = perform_request(
            &mut ctx,
            "POST",
            "/api/v1/servers",
            Some(r#"{"name":"cs2"}"#.to_string()),
        )
        .unwrap();
        assert_eq!(response.status, 409);
        assert_eq!(response.body, r#"{"detail":"name taken"}"#);
        let tokens = ctx.tokens.unwrap();
        assert_eq!(tokens.access_token, "access-new");
        assert_eq!(tokens.refresh_token, "refresh-new");
        assert_eq!(controller.requests()[1].body, r#"{"name":"cs2"}"#);
    }

    #[test]
    fn refresh_rejected_maps_to_session_expired() {
        for status in [400, 401] {
            let auth =
                serve_two_responses(vec![http_json(status, r#"{"detail":"Not Authorized"}"#)]);
            let controller = serve_two_responses(vec![http_json(401, r#"{"detail":"expired"}"#)]);
            let mut ctx = test_context(auth.base_url, controller.base_url);
            ctx.tokens = Some(pair("access-old", "refresh-old"));
            let error = perform_request(&mut ctx, "GET", "/api/v1/servers", None).unwrap_err();
            assert_eq!(error, SESSION_EXPIRED, "{status}");
            assert!(ctx.tokens.is_none(), "{status}");
        }
    }

    #[test]
    fn refresh_server_error_keeps_the_old_pair() {
        let auth = serve_two_responses(vec![http_json(502, "<html>bad gateway</html>")]);
        let controller = serve_two_responses(vec![http_json(401, r#"{"detail":"expired"}"#)]);
        let mut ctx = test_context(auth.base_url, controller.base_url);
        ctx.tokens = Some(pair("access-old", "refresh-old"));
        let error = perform_request(&mut ctx, "GET", "/api/v1/servers", None).unwrap_err();
        assert_eq!(error, "Alpha Platform auth request failed (502)");
        assert_eq!(ctx.tokens.unwrap().access_token, "access-old");
    }

    #[test]
    fn unreachable_hosts_are_reported_without_their_urls() {
        let mut ctx = test_context("http://127.0.0.1:9", "http://127.0.0.1:9");
        ctx.tokens = Some(pair("access", "refresh"));
        let error = perform_request(&mut ctx, "GET", "/api/v1/servers", None).unwrap_err();
        assert_eq!(error, CONTROLLER_UNREACHABLE);

        let controller = serve_two_responses(vec![http_json(401, r#"{"detail":"expired"}"#)]);
        let mut ctx = test_context("http://127.0.0.1:9", controller.base_url);
        ctx.tokens = Some(pair("access", "refresh"));
        let error = perform_request(&mut ctx, "GET", "/api/v1/servers", None).unwrap_err();
        assert_eq!(error, AUTH_UNREACHABLE);
        assert!(ctx.tokens.is_some());
    }

    #[test]
    fn remote_http_rejects_traversal_double_slash_and_unsupported_methods() {
        let mut ctx = test_context("http://127.0.0.1:9".into(), "http://127.0.0.1:9".into());
        ctx.tokens = Some(pair("access", "refresh"));
        for path in [
            "/api/../secret",
            "/api//v1/servers",
            "//api/v1/servers",
            "/api/v1/%2e%2e/secret",
        ] {
            let error = perform_request(&mut ctx, "GET", path, None).unwrap_err();
            assert!(error.contains("/api/"), "{path} returned {error}");
        }
        let error = perform_request(&mut ctx, "TRACE", "/api/v1/servers", None).unwrap_err();
        assert!(error.contains("GET"));
    }

    #[test]
    fn missing_session_does_not_call_the_controller() {
        let mut ctx = test_context("http://127.0.0.1:9".into(), "http://127.0.0.1:9".into());
        let error = perform_request(&mut ctx, "GET", "/api/v1/servers", None).unwrap_err();
        assert_eq!(
            error,
            "Remote controller session required. Sign in through Sector Alpha first."
        );
    }

    #[test]
    fn allowed_methods_are_forwarded() {
        let auth = serve_two_responses(vec![]);
        let controller = serve_two_responses(vec![
            http_json(200, "get"),
            http_json(200, "post"),
            http_json(201, "put"),
            http_json(200, "patch"),
            http_json(204, ""),
        ]);
        let mut ctx = test_context(auth.base_url, controller.base_url);
        ctx.tokens = Some(pair("access", "refresh"));
        for (method, status) in [
            ("GET", 200),
            ("post", 200),
            ("PUT", 201),
            ("PATCH", 200),
            ("DELETE", 204),
        ] {
            let response = perform_request(&mut ctx, method, "/api/v1/servers", None).unwrap();
            assert_eq!(response.status, status, "{method}");
        }
        let seen = controller.requests();
        assert_eq!(seen[1].method, "POST");
        assert_eq!(seen[4].method, "DELETE");
    }

    #[test]
    fn controller_url_rejects_insecure_public_hosts_and_strips_a_trailing_slash() {
        let dir = std::env::temp_dir().join(format!("controller-url-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let saved = write_controller_base_url_to(&dir, "https://controller.example/api/").unwrap();
        assert_eq!(saved, "https://controller.example/api");
        assert_eq!(
            read_controller_base_url_from(&dir).unwrap(),
            "https://controller.example/api"
        );
        assert!(write_controller_base_url_to(&dir, "http://controller.example").is_err());
        assert_eq!(
            read_controller_base_url_from(&dir).unwrap(),
            "https://controller.example/api"
        );
        let raw = std::fs::read_to_string(dir.join("controller-base-url.txt")).unwrap();
        assert_eq!(raw, "https://controller.example/api\n");
        assert_eq!(write_controller_base_url_to(&dir, "  ").unwrap(), "");
        assert_eq!(read_controller_base_url_from(&dir).unwrap(), "");
        assert!(!dir.join("controller-base-url.txt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn controller_base_url_prefers_configured_value_and_rejects_public_http() {
        assert_eq!(
            resolve_controller_base_url(Some("https://controller.example/api/".into())).unwrap(),
            "https://controller.example/api"
        );
        assert_eq!(
            resolve_controller_base_url(Some("http://127.0.0.1:8080/".into())).unwrap(),
            "http://127.0.0.1:8080"
        );
        assert!(resolve_controller_base_url(Some("http://controller.example".into())).is_err());
        assert_eq!(
            resolve_controller_base_url_from(
                Some("https://saved.example".into()),
                Some("https://env.example".into())
            )
            .unwrap(),
            "https://saved.example"
        );
        assert_eq!(
            resolve_controller_base_url_from(
                Some("  ".into()),
                Some("http://localhost:8080/".into())
            )
            .unwrap(),
            "http://localhost:8080"
        );
        assert_eq!(
            resolve_controller_base_url_from(None, None).unwrap_err(),
            "Remote controller base URL is not configured."
        );
    }

    #[test]
    fn token_persist_action_matches_the_token_change() {
        assert_eq!(
            token_persist_action("access", "refresh", Some(("access", "refresh"))),
            TokenPersistAction::Unchanged
        );
        assert_eq!(
            token_persist_action("access", "refresh", Some(("access-2", "refresh-2"))),
            TokenPersistAction::Replace
        );
        assert_eq!(
            token_persist_action("access", "refresh", None),
            TokenPersistAction::Clear
        );
    }

    #[test]
    fn clear_deletes_the_account_name_as_well_as_the_tokens() {
        let store = MemoryAuthStore::new();
        store.write_account_name("operator").unwrap();
        store
            .write_session(Some(&StoredRemoteAuthSession {
                access_token: "access".into(),
                refresh_token: "refresh".into(),
                auth_base_url: Some("https://auth.sector-alpha.net".into()),
            }))
            .unwrap();
        apply_token_persist(&store, TokenPersistAction::Clear, None, "access", "refresh").unwrap();
        assert!(store.session_json().is_none());
        assert!(store.account_name().is_none());
    }

    #[test]
    fn clear_leaves_a_newer_login_in_place() {
        let store = MemoryAuthStore::new();
        store.write_account_name("operator").unwrap();
        store
            .write_session(Some(&StoredRemoteAuthSession {
                access_token: "old-access".into(),
                refresh_token: "old-refresh".into(),
                auth_base_url: Some("https://auth.sector-alpha.net".into()),
            }))
            .unwrap();
        store.write_account_name("operator").unwrap();
        store
            .write_session(Some(&StoredRemoteAuthSession {
                access_token: "new-access".into(),
                refresh_token: "new-refresh".into(),
                auth_base_url: Some("https://auth.sector-alpha.net".into()),
            }))
            .unwrap();
        apply_token_persist(
            &store,
            TokenPersistAction::Clear,
            None,
            "old-access",
            "old-refresh",
        )
        .unwrap();
        let session = store.session_json().unwrap();
        assert!(session.contains("new-access"), "{session}");
        assert!(session.contains("new-refresh"), "{session}");
        assert!(!session.contains("old-access"), "{session}");
        assert_eq!(store.account_name().as_deref(), Some("operator"));
    }

    #[test]
    fn expired_session_wins_over_a_failed_token_save() {
        let expired = controller_result_after_persist(
            Err(SESSION_EXPIRED.to_string()),
            Err("keyring write failed".into()),
        )
        .unwrap_err();
        assert_eq!(expired, SESSION_EXPIRED);

        let saved = RemoteHttpResponse {
            status: 200,
            body: "ok".into(),
        };
        let blocked =
            controller_result_after_persist(Ok(saved), Err("keyring write failed".into()))
                .unwrap_err();
        assert_eq!(blocked, "keyring write failed");
    }
}
