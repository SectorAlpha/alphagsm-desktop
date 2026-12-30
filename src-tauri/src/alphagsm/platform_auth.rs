use serde::Deserialize;
use std::time::Duration;

pub const DEFAULT_AUTH_BASE_URL: &str = "https://auth.sector-alpha.net";

const EMPTY_TOKEN_PAIR: &str =
    "Alpha Platform did not return a usable access and refresh token pair.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenPair {
    pub access_token: String,
    pub refresh_token: String,
}

#[derive(Deserialize)]
struct CsrfBody {
    csrf_token: Option<String>,
}

#[derive(Deserialize)]
struct RawTokenPair {
    access_token: Option<String>,
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct ErrorBody {
    detail: Option<serde_json::Value>,
}

pub fn login(base_url: &str, username: &str, password: &str) -> Result<TokenPair, String> {
    let base_url = trim_trailing_slashes(base_url);
    let client = http_client()?;
    let login_url = format!("{base_url}/auth/login");

    let csrf_response = client
        .get(&login_url)
        .header("Accept", "application/json")
        .send()
        .map_err(|error| error.to_string())?;
    let csrf_body = read_auth_body(csrf_response)?;
    let csrf_token = parse_csrf_token(&csrf_body)?;

    let form_body = format!(
        "username={}&password={}",
        urlencoding::encode(username),
        urlencoding::encode(password)
    );
    let token_response = client
        .post(&login_url)
        .header("Accept", "application/json")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("X-CSRFToken", csrf_token)
        .body(form_body)
        .send()
        .map_err(|error| error.to_string())?;
    let token_body = read_auth_body(token_response)?;
    parse_token_pair(&token_body)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefreshError {
    /// The auth server refused the refresh token (400 or 401).
    Rejected,
    Unreachable,
    Failed(String),
}

pub fn refresh(base_url: &str, refresh_token: &str) -> Result<TokenPair, RefreshError> {
    let base_url = trim_trailing_slashes(base_url);
    let client = http_client().map_err(RefreshError::Failed)?;
    let response = client
        .post(format!("{base_url}/auth/refresh-token"))
        .header("Accept", "application/json")
        .header("X-REFRESHToken", refresh_token)
        .send()
        .map_err(|_| RefreshError::Unreachable)?;
    if matches!(response.status().as_u16(), 400 | 401) {
        return Err(RefreshError::Rejected);
    }
    let body = read_auth_body(response).map_err(RefreshError::Failed)?;
    parse_token_pair(&body).map_err(RefreshError::Failed)
}

pub fn logout(base_url: &str, access_token: &str, refresh_token: &str) -> Result<(), String> {
    let base_url = trim_trailing_slashes(base_url);
    let client = http_client()?;
    let response = client
        .post(format!("{base_url}/auth/logout"))
        .header("Accept", "application/json")
        .header("Authorization", access_token)
        .header("X-REFRESHToken", refresh_token)
        .send()
        .map_err(|error| error.to_string())?;
    read_auth_body(response)?;
    Ok(())
}

fn trim_trailing_slashes(base_url: &str) -> &str {
    base_url.trim_end_matches('/')
}

fn http_client() -> Result<reqwest::blocking::Client, String> {
    // A redirect would resend the password form to another host.
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .no_proxy()
        .build()
        .map_err(|error| error.to_string())
}

fn read_auth_body(response: reqwest::blocking::Response) -> Result<String, String> {
    let status = response.status();
    let body = response.text().map_err(|error| error.to_string())?;
    if !status.is_success() {
        return Err(auth_error_message(status.as_u16(), &body));
    }
    Ok(body)
}

fn auth_error_message(status: u16, body: &str) -> String {
    if let Ok(payload) = serde_json::from_str::<ErrorBody>(body) {
        if let Some(detail) = payload
            .detail
            .as_ref()
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|detail| !detail.is_empty())
        {
            return detail.to_string();
        }
    }
    format!("Alpha Platform auth request failed ({status})")
}

fn parse_csrf_token(body: &str) -> Result<String, String> {
    let parsed: CsrfBody = serde_json::from_str(body)
        .map_err(|_| "Alpha Platform did not return a CSRF token.".to_string())?;
    let csrf_token = parsed.csrf_token.unwrap_or_default().trim().to_string();
    if csrf_token.is_empty() {
        return Err("Alpha Platform did not return a CSRF token.".to_string());
    }
    Ok(csrf_token)
}

fn parse_token_pair(body: &str) -> Result<TokenPair, String> {
    let parsed: RawTokenPair = serde_json::from_str(body)
        .map_err(|_| "Alpha Platform auth response was not valid JSON.".to_string())?;
    let access_token = parsed.access_token.unwrap_or_default().trim().to_string();
    let refresh_token = parsed.refresh_token.unwrap_or_default().trim().to_string();
    if access_token.is_empty() || refresh_token.is_empty() {
        return Err(EMPTY_TOKEN_PAIR.to_string());
    }
    Ok(TokenPair {
        access_token,
        refresh_token,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Mutex, OnceLock};
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};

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

    fn request_log() -> &'static Mutex<HashMap<String, Vec<RecordedRequest>>> {
        static LOG: OnceLock<Mutex<HashMap<String, Vec<RecordedRequest>>>> = OnceLock::new();
        LOG.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn proxy_env_lock() -> &'static Mutex<()> {
        static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
    }

    struct ProxyEnvGuard {
        saved: Vec<(&'static str, Option<String>)>,
    }

    impl ProxyEnvGuard {
        fn force_dead_proxy() -> Self {
            const KEYS: &[&str] = &[
                "HTTP_PROXY",
                "http_proxy",
                "ALL_PROXY",
                "all_proxy",
                "HTTPS_PROXY",
                "https_proxy",
            ];
            let saved = KEYS
                .iter()
                .map(|key| (*key, std::env::var(key).ok()))
                .collect();
            for key in KEYS {
                std::env::set_var(key, "http://127.0.0.1:9");
            }
            Self { saved }
        }
    }

    impl Drop for ProxyEnvGuard {
        fn drop(&mut self) {
            for (key, value) in &self.saved {
                match value {
                    Some(value) => std::env::set_var(key, value),
                    None => std::env::remove_var(key),
                }
            }
        }
    }

    fn recorded_requests(base_url: &str) -> Vec<RecordedRequest> {
        request_log()
            .lock()
            .expect("request log")
            .get(base_url)
            .cloned()
            .unwrap_or_default()
    }

    fn http_json(status: u16, body: &str) -> String {
        let reason = match status {
            200 => "OK",
            401 => "Unauthorized",
            400 => "Bad Request",
            409 => "Conflict",
            500 => "Internal Server Error",
            502 => "Bad Gateway",
            _ => "Error",
        };
        format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    struct TestAuthServer {
        base_url: String,
        join: Option<JoinHandle<()>>,
    }

    impl Drop for TestAuthServer {
        fn drop(&mut self) {
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
            if let Ok(mut log) = request_log().lock() {
                log.remove(&self.base_url);
            }
        }
    }

    fn serve_two_responses(responses: Vec<String>) -> (String, TestAuthServer) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind auth test listener");
        let address = listener.local_addr().expect("listener address");
        let base_url = format!("http://{address}");
        request_log()
            .lock()
            .expect("request log")
            .insert(base_url.clone(), Vec::new());

        let base_url_key = base_url.clone();
        let join = thread::spawn(move || {
            for response in responses {
                let mut stream = accept_one(&listener).expect("accept auth client");
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .expect("read timeout");
                stream
                    .set_write_timeout(Some(Duration::from_secs(5)))
                    .expect("write timeout");
                let request = read_http_request(&mut stream).expect("read auth request");
                request_log()
                    .lock()
                    .expect("request log")
                    .get_mut(&base_url_key)
                    .expect("request log entry")
                    .push(request);
                stream
                    .write_all(response.as_bytes())
                    .expect("write auth response");
                stream.flush().expect("flush auth response");
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }
        });

        let server = TestAuthServer {
            base_url: base_url.clone(),
            join: Some(join),
        };
        (base_url, server)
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
                            "timed out waiting for auth client",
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
                    "auth request headers exceeded 64KiB",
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

    #[test]
    fn login_posts_csrf_and_form_to_auth_login() {
        let (base_url, _server) = serve_two_responses(vec![
            http_json(
                200,
                r#"{"csrf_token":"csrf-123","message":"Login form rendered"}"#,
            ),
            http_json(
                200,
                r#"{"access_token":"access-1","refresh_token":"refresh-1"}"#,
            ),
        ]);
        let tokens = login(&base_url, "operator", "secret").unwrap();
        assert_eq!(tokens.access_token, "access-1");
        assert_eq!(tokens.refresh_token, "refresh-1");
        let seen = recorded_requests(&base_url);
        assert_eq!(seen[0].method, "GET");
        assert_eq!(seen[0].path, "/auth/login");
        assert_eq!(seen[1].method, "POST");
        assert_eq!(seen[1].path, "/auth/login");
        assert!(seen[1].body.contains("username=operator"));
        assert!(seen[1].body.contains("password=secret"));
        assert_eq!(seen[1].header("x-csrftoken").as_deref(), Some("csrf-123"));
    }

    #[test]
    fn refresh_sends_refresh_header() {
        let (base_url, _server) = serve_two_responses(vec![http_json(
            200,
            r#"{"access_token":"access-new","refresh_token":"refresh-new"}"#,
        )]);
        let tokens = refresh(&format!("{base_url}/"), "refresh-old").unwrap();
        assert_eq!(tokens.access_token, "access-new");
        assert_eq!(tokens.refresh_token, "refresh-new");
        let seen = recorded_requests(&base_url);
        assert_eq!(seen[0].method, "POST");
        assert_eq!(seen[0].path, "/auth/refresh-token");
        assert_eq!(
            seen[0].header("x-refreshtoken").as_deref(),
            Some("refresh-old")
        );
    }

    #[test]
    fn login_surfaces_unverified_detail() {
        let (base_url, _server) = serve_two_responses(vec![
            http_json(200, r#"{"csrf_token":"csrf-123"}"#),
            http_json(401, r#"{"detail":"Not Verified"}"#),
        ]);
        let error = login(&base_url, "operator", "secret").unwrap_err();
        assert_eq!(error, "Not Verified");
    }

    #[test]
    fn logout_posts_raw_access_token_and_refresh_header() {
        let (base_url, _server) =
            serve_two_responses(vec![http_json(200, r#"{"message":"Logged out"}"#)]);
        logout(&format!("{base_url}/"), "access-1", "refresh-1").unwrap();
        let seen = recorded_requests(&base_url);
        assert_eq!(seen[0].method, "POST");
        assert_eq!(seen[0].path, "/auth/logout");
        assert_eq!(seen[0].header("authorization").as_deref(), Some("access-1"));
        assert_eq!(
            seen[0].header("x-refreshtoken").as_deref(),
            Some("refresh-1")
        );
    }

    #[test]
    fn logout_returns_error_on_non_success() {
        let (base_url, _server) =
            serve_two_responses(vec![http_json(401, r#"{"detail":"Not Authorized"}"#)]);
        let error = logout(&base_url, "access-1", "refresh-1").unwrap_err();
        assert_eq!(error, "Not Authorized");
    }

    #[test]
    fn login_trims_trailing_slash_and_encodes_form_body() {
        let (base_url, _server) = serve_two_responses(vec![
            http_json(200, r#"{"csrf_token":"csrf-123"}"#),
            http_json(
                200,
                r#"{"access_token":"access-1","refresh_token":"refresh-1"}"#,
            ),
        ]);
        login(&format!("{base_url}/"), "op erator", "p@ss&word").unwrap();
        let seen = recorded_requests(&base_url);
        assert_eq!(seen[0].path, "/auth/login");
        assert_eq!(seen[1].path, "/auth/login");
        assert!(seen[1].body.contains("username=op%20erator"));
        assert!(seen[1].body.contains("password=p%40ss%26word"));
    }

    #[test]
    fn login_rejects_empty_token_pair_and_status_without_detail() {
        let (empty_base, _empty_join) = serve_two_responses(vec![
            http_json(200, r#"{"csrf_token":"csrf-123"}"#),
            http_json(200, r#"{"access_token":" ","refresh_token":""}"#),
        ]);
        let empty_error = login(&empty_base, "operator", "secret").unwrap_err();
        assert_eq!(
            empty_error,
            "Alpha Platform did not return a usable access and refresh token pair."
        );

        let (status_base, _status_join) =
            serve_two_responses(vec![http_json(502, "upstream unavailable")]);
        let status_error = refresh(&status_base, "refresh-old").unwrap_err();
        assert_eq!(
            status_error,
            RefreshError::Failed("Alpha Platform auth request failed (502)".to_string())
        );
    }

    #[test]
    fn default_auth_base_url_is_sector_alpha() {
        assert_eq!(DEFAULT_AUTH_BASE_URL, "https://auth.sector-alpha.net");
    }

    #[test]
    fn login_ignores_a_dead_http_proxy() {
        let _proxy = proxy_env_lock().lock().expect("proxy env lock");
        let _guard = ProxyEnvGuard::force_dead_proxy();
        let (base_url, _server) = serve_two_responses(vec![
            http_json(200, r#"{"csrf_token":"csrf-123"}"#),
            http_json(
                200,
                r#"{"access_token":"access-1","refresh_token":"refresh-1"}"#,
            ),
        ]);
        let tokens = login(&base_url, "operator", "secret").expect("login reaches 127.0.0.1");
        assert_eq!(tokens.access_token, "access-1");
        let seen = recorded_requests(&base_url);
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0].path, "/auth/login");
    }
}
