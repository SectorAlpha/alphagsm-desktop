use super::ssh_target::{parse_ssh_target, SshTarget, SshTargetInput};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const NODES_FILE: &str = "ssh-nodes.json";

/// Host key types that can be trusted, most preferred first.
pub const HOST_KEY_TYPES: [&str; 5] = [
    "ssh-ed25519",
    "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521",
    "ssh-rsa",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostKeyState {
    Unknown,
    Trusted { fingerprint: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct StoredSshNode {
    id: String,
    name: String,
    user: String,
    host: String,
    port: u16,
    #[serde(default)]
    identity_file: Option<PathBuf>,
    #[serde(default)]
    jump: Option<String>,
    remote_bin: String,
    remote_data_path: String,
    #[serde(default)]
    remote_api_port: Option<u16>,
}

impl StoredSshNode {
    fn from_target(target: &SshTarget) -> Self {
        Self {
            id: target.id.clone(),
            name: target.name.clone(),
            user: target.user.clone(),
            host: target.host.clone(),
            port: target.port,
            identity_file: target.identity_file.clone(),
            jump: target.jump.clone(),
            remote_bin: target.remote_bin.clone(),
            remote_data_path: target.remote_data_path.clone(),
            remote_api_port: target.remote_api_port,
        }
    }

    fn into_input(self) -> SshTargetInput {
        SshTargetInput {
            id: self.id,
            name: self.name,
            user: self.user,
            host: self.host,
            port: Some(self.port),
            identity_file: self.identity_file,
            jump: self.jump,
            remote_bin: Some(self.remote_bin),
            remote_data_path: Some(self.remote_data_path),
            remote_api_port: self.remote_api_port,
        }
    }
}

pub fn load_nodes(dir: &Path) -> Result<Vec<SshTarget>, String> {
    let path = dir.join(NODES_FILE);
    let contents = match fs::read_to_string(&path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let stored: Vec<StoredSshNode> =
        serde_json::from_str(&contents).map_err(|error| error.to_string())?;
    stored
        .into_iter()
        .map(|node| parse_ssh_target(node.into_input()))
        .collect()
}

pub fn save_nodes(dir: &Path, nodes: &[SshTarget]) -> Result<(), String> {
    let mut stored = Vec::with_capacity(nodes.len());
    for node in nodes {
        let parsed = reparse_target(node)?;
        stored.push(StoredSshNode::from_target(&parsed));
    }
    let body = serde_json::to_string_pretty(&stored).map_err(|error| error.to_string())?;
    // Same directory as the destination so rename stays on one filesystem.
    let temp_path = dir.join(temp_nodes_name());
    if let Err(error) = fs::write(&temp_path, format!("{body}\n")) {
        let _ = fs::remove_file(&temp_path);
        return Err(error.to_string());
    }
    if let Err(error) = fs::rename(&temp_path, dir.join(NODES_FILE)) {
        let _ = fs::remove_file(&temp_path);
        return Err(error.to_string());
    }
    Ok(())
}

fn host_key_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

pub fn remember_host_key(
    known_hosts: &Path,
    host: &str,
    port: u16,
    key_line: &str,
) -> Result<(), String> {
    let line = one_key_line(key_line)?;
    validate_literal_host(host)?;
    parse_key_line(line, host, port)?;
    let _guard = host_key_lock()
        .lock()
        .map_err(|_| "SSH host key store is poisoned.".to_string())?;
    let current = match fs::read(known_hosts) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error.to_string()),
    };
    let contents = std::str::from_utf8(&current).map_err(|error| error.to_string())?;
    if let Some(existing) = find_host_line(contents, host, port) {
        if parse_key_line(existing, host, port).is_ok() {
            return Err(already_trusted(host));
        }
        // A marker match that does not parse stays untrusted and is not rewritten.
        return Err(format!(
            "Host key for {host} is malformed. Refusing to replace it."
        ));
    }
    let mut bytes = current;
    if !bytes.is_empty() && !bytes.ends_with(b"\n") {
        bytes.push(b'\n');
    }
    bytes.extend_from_slice(line.as_bytes());
    bytes.push(b'\n');
    publish_private_file(known_hosts, &bytes)
}

/// The fingerprint of the key trusted for this host, as `ssh-keygen -l` prints it.
pub fn trusted_host_key_fingerprint(known_hosts: &Path, host: &str, port: u16) -> Option<String> {
    let contents = fs::read_to_string(known_hosts).ok()?;
    let raw_key = parse_key_line(find_host_line(&contents, host, port)?, host, port).ok()?;
    Some(openssh_fingerprint(&raw_key))
}

/// The type of the key trusted for this host.
pub fn trusted_host_key_type(known_hosts: &Path, host: &str, port: u16) -> Option<&'static str> {
    let contents = fs::read_to_string(known_hosts).ok()?;
    let line = find_host_line(&contents, host, port)?;
    parse_key_line(line, host, port).ok()?;
    let key_type = line
        .strip_prefix(&host_marker(host, port))?
        .split(' ')
        .next()?;
    HOST_KEY_TYPES
        .into_iter()
        .find(|supported| *supported == key_type)
}

pub fn host_key_line_fingerprint(key_line: &str, host: &str, port: u16) -> Result<String, String> {
    let raw_key = parse_key_line(one_key_line(key_line)?, host, port)?;
    Ok(openssh_fingerprint(&raw_key))
}

/// Replaces the trusted key for one host. Refuses unless the trusted key is still
/// the one whose fingerprint the user was shown.
pub fn replace_host_key(
    known_hosts: &Path,
    host: &str,
    port: u16,
    expected_old_fingerprint: &str,
    key_line: &str,
) -> Result<(), String> {
    let line = one_key_line(key_line)?;
    validate_literal_host(host)?;
    parse_key_line(line, host, port)?;
    let _guard = host_key_lock()
        .lock()
        .map_err(|_| "SSH host key store is poisoned.".to_string())?;
    if trusted_host_key_fingerprint(known_hosts, host, port).as_deref()
        != Some(expected_old_fingerprint)
    {
        return Err(trusted_key_moved(host));
    }
    let contents = fs::read_to_string(known_hosts).map_err(|error| error.to_string())?;
    let marker = host_marker(host, port);
    let mut bytes = Vec::new();
    for kept in contents.lines().filter(|kept| !kept.starts_with(&marker)) {
        bytes.extend_from_slice(kept.as_bytes());
        bytes.push(b'\n');
    }
    bytes.extend_from_slice(line.as_bytes());
    bytes.push(b'\n');
    publish_private_file(known_hosts, &bytes)
}

pub fn trusted_key_moved(host: &str) -> String {
    format!(
        "The trusted host key for {host} has changed since you reviewed it. Nothing was replaced."
    )
}

pub fn host_key_state(known_hosts: &Path, host: &str, port: u16) -> HostKeyState {
    let Ok(contents) = fs::read_to_string(known_hosts) else {
        return HostKeyState::Unknown;
    };
    let Some(line) = find_host_line(&contents, host, port) else {
        return HostKeyState::Unknown;
    };
    match parse_key_line(line, host, port) {
        Ok(raw_key) => HostKeyState::Trusted {
            fingerprint: fingerprint_of(&raw_key),
        },
        Err(_) => HostKeyState::Unknown,
    }
}

fn reparse_target(target: &SshTarget) -> Result<SshTarget, String> {
    parse_ssh_target(SshTargetInput {
        id: target.id.clone(),
        name: target.name.clone(),
        user: target.user.clone(),
        host: target.host.clone(),
        port: Some(target.port),
        identity_file: target.identity_file.clone(),
        jump: target.jump.clone(),
        remote_bin: Some(target.remote_bin.clone()),
        remote_data_path: Some(target.remote_data_path.clone()),
        remote_api_port: target.remote_api_port,
    })
}

fn temp_nodes_name() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!(".{NODES_FILE}.{}.{seq}.tmp", std::process::id())
}

fn already_trusted(host: &str) -> String {
    format!("Host key for {host} is already trusted. Refusing to replace it.")
}

fn one_key_line(key_line: &str) -> Result<&str, String> {
    let mut line = key_line;
    if let Some(stripped) = line.strip_suffix('\n') {
        line = stripped;
    }
    if let Some(stripped) = line.strip_suffix('\r') {
        line = stripped;
    }
    if line.is_empty()
        || line
            .chars()
            .any(|character| character == '\n' || character == '\r' || character.is_control())
    {
        return Err("SSH host key line must be a single line.".to_string());
    }
    Ok(line)
}

fn validate_literal_host(host: &str) -> Result<(), String> {
    // A pattern such as '*' in known_hosts would pin every host. Write a literal name only.
    if !host.is_empty()
        && host.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
    {
        Ok(())
    } else {
        Err("SSH host key must name a literal host without wildcards or separators.".to_string())
    }
}

fn host_marker(host: &str, port: u16) -> String {
    if port == 22 {
        format!("{host} ")
    } else {
        format!("[{host}]:{port} ")
    }
}

fn parse_key_line(line: &str, host: &str, port: u16) -> Result<Vec<u8>, String> {
    let marker = host_marker(host, port);
    let Some(rest) = line.strip_prefix(&marker) else {
        return Err(
            "SSH host key line must start with the host marker, then a key type and one base64 blob."
                .to_string(),
        );
    };
    let mut parts = rest.split(' ');
    let key_type = parts.next().unwrap_or("");
    let blob = parts.next().unwrap_or("");
    if parts.next().is_some() || blob.is_empty() || !HOST_KEY_TYPES.contains(&key_type) {
        return Err(
            "SSH host key line must be an ed25519, ecdsa or rsa key type followed by one base64 blob."
                .to_string(),
        );
    }
    decode_base64(blob)
}

fn find_host_line<'a>(contents: &'a str, host: &str, port: u16) -> Option<&'a str> {
    let marker = host_marker(host, port);
    contents.lines().find(|line| line.starts_with(&marker))
}

fn publish_private_file(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let file_name = dest
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "SSH host key path has no file name.".to_string())?;
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!(".{file_name}.{}.{seq}.tmp", std::process::id());
    let temp_path = match dest.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(temp_name),
        _ => PathBuf::from(temp_name),
    };
    if let Err(error) = fs::write(&temp_path, bytes) {
        let _ = fs::remove_file(&temp_path);
        return Err(error.to_string());
    }
    // Mode is set on the temp inode. Rename must not be followed by chmod of dest.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(error) = fs::set_permissions(&temp_path, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(&temp_path);
            return Err(error.to_string());
        }
    }
    if let Err(error) = fs::rename(&temp_path, dest) {
        let _ = fs::remove_file(&temp_path);
        return Err(error.to_string());
    }
    Ok(())
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let bytes = input.as_bytes();
    if bytes.is_empty() {
        return Err("SSH host key blob must be one base64 value.".to_string());
    }
    let padding = bytes.iter().rev().take_while(|byte| **byte == b'=').count();
    if padding > 2 || bytes[..bytes.len() - padding].contains(&b'=') {
        return Err("SSH host key blob must be one base64 value.".to_string());
    }
    let unpadded_len = bytes.len() - padding;
    if unpadded_len % 4 == 1 {
        return Err("SSH host key blob must be one base64 value.".to_string());
    }
    let mut encoded = bytes[..unpadded_len].to_vec();
    while encoded.len() % 4 != 0 {
        encoded.push(b'=');
    }
    let mut decoded = Vec::with_capacity(encoded.len() / 4 * 3);
    for chunk in encoded.chunks(4) {
        let mut values = [0u8; 4];
        let mut chunk_padding = 0u8;
        for (index, byte) in chunk.iter().copied().enumerate() {
            if byte == b'=' {
                if index < 2 {
                    return Err("SSH host key blob must be one base64 value.".to_string());
                }
                chunk_padding += 1;
                continue;
            }
            if chunk_padding > 0 {
                return Err("SSH host key blob must be one base64 value.".to_string());
            }
            values[index] = base64_digit(byte)
                .ok_or_else(|| "SSH host key blob must be one base64 value.".to_string())?;
        }
        let packed = (u32::from(values[0]) << 18)
            | (u32::from(values[1]) << 12)
            | (u32::from(values[2]) << 6)
            | u32::from(values[3]);
        decoded.push((packed >> 16) as u8);
        if chunk_padding < 2 {
            decoded.push((packed >> 8) as u8);
        }
        if chunk_padding < 1 {
            decoded.push(packed as u8);
        }
    }
    if decoded.is_empty() {
        return Err("SSH host key blob must be one base64 value.".to_string());
    }
    Ok(decoded)
}

fn base64_digit(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn fingerprint_of(raw_key: &[u8]) -> String {
    // Lowercase hex of the decoded key bytes. This is not `ssh-keygen -l`.
    format!("SHA256:{:x}", Sha256::digest(raw_key))
}

fn openssh_fingerprint(raw_key: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let digest = Sha256::digest(raw_key);
    let mut encoded = String::from("SHA256:");
    for chunk in digest.chunks(3) {
        let packed = chunk
            .iter()
            .enumerate()
            .fold(0u32, |packed, (index, byte)| {
                packed | u32::from(*byte) << (16 - 8 * index)
            });
        // One character per started group of six bits; no padding.
        for index in 0..=chunk.len() {
            encoded.push(ALPHABET[(packed >> (18 - 6 * index) & 63) as usize] as char);
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::super::ssh_target::{parse_ssh_target, SshTarget, SshTargetInput};
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "alphagsm-desktop-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("failed to create temp dir");
        path
    }

    fn trusted_fingerprint(path: &std::path::Path, host: &str, port: u16) -> String {
        match host_key_state(path, host, port) {
            HostKeyState::Trusted { fingerprint } => fingerprint,
            HostKeyState::Unknown => panic!("expected {host}:{port} to be trusted"),
        }
    }

    #[test]
    fn trust_records_an_unknown_key_and_refuses_a_replacement() {
        let dir = temp_dir("ssh-trust");
        let known_hosts = dir.join("ssh-known-hosts");
        remember_host_key(
            &known_hosts,
            "games.example",
            22,
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap();
        assert!(matches!(
            host_key_state(&known_hosts, "games.example", 22),
            HostKeyState::Trusted { .. }
        ));
        let error = remember_host_key(
            &known_hosts,
            "games.example",
            22,
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther",
        )
        .unwrap_err();
        assert!(error.contains("already trusted"));
        let stored = std::fs::read_to_string(&known_hosts).unwrap();
        assert!(stored.contains("IFakeKey"));
        assert!(!stored.contains("IOther"));
    }

    #[test]
    fn fingerprint_is_sha256_hex_of_the_raw_key_bytes() {
        let dir = temp_dir("ssh-fingerprint");
        let known_hosts = dir.join("ssh-known-hosts");
        assert!(matches!(
            host_key_state(&known_hosts, "games.example", 22),
            HostKeyState::Unknown
        ));
        remember_host_key(
            &known_hosts,
            "games.example",
            22,
            "games.example ssh-ed25519 aGVsbG8=\n",
        )
        .unwrap();
        assert_eq!(
            trusted_fingerprint(&known_hosts, "games.example", 22),
            "SHA256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        remember_host_key(
            &known_hosts,
            "other.example",
            22,
            "other.example ssh-rsa aGVsbG8",
        )
        .unwrap();
        assert_eq!(
            trusted_fingerprint(&known_hosts, "other.example", 22),
            "SHA256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        remember_host_key(
            &known_hosts,
            "plus.example",
            22,
            "plus.example ssh-ed25519 +/+/",
        )
        .unwrap();
        assert_eq!(
            trusted_fingerprint(&known_hosts, "plus.example", 22),
            "SHA256:337672c9cc7a511cf6fe0529536304247a5abc8584da9f2f1853c1cc74a61003"
        );
        remember_host_key(
            &known_hosts,
            "pin.example",
            22,
            "pin.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap();
        assert_eq!(
            trusted_fingerprint(&known_hosts, "pin.example", 22),
            "SHA256:cdc5be2bc5b6206422d22899b065fda618bd896aced3932a7634bcdc107beef6"
        );

        let stored = fs::read(&known_hosts).unwrap();
        let error = remember_host_key(
            &known_hosts,
            "games.example",
            22,
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther",
        )
        .unwrap_err();
        assert_eq!(
            error,
            "Host key for games.example is already trusted. Refusing to replace it."
        );
        assert!(!error.contains('\n'));
        assert_eq!(fs::read(&known_hosts).unwrap(), stored);
        assert!(std::str::from_utf8(&stored)
            .unwrap()
            .starts_with("games.example ssh-ed25519 aGVsbG8=\n"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&known_hosts).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn pins_a_nonstandard_port_without_touching_port_22() {
        let dir = temp_dir("ssh-port");
        let known_hosts = dir.join("ssh-known-hosts");
        remember_host_key(
            &known_hosts,
            "games.example",
            2222,
            "[games.example]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap();
        assert!(matches!(
            host_key_state(&known_hosts, "games.example", 2222),
            HostKeyState::Trusted { .. }
        ));
        assert!(matches!(
            host_key_state(&known_hosts, "games.example", 22),
            HostKeyState::Unknown
        ));
        assert!(matches!(
            host_key_state(&known_hosts, "games.example", 22222),
            HostKeyState::Unknown
        ));

        let bracket_error = remember_host_key(
            &known_hosts,
            "games.example",
            22,
            "[games.example]:22 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap_err();
        assert!(!bracket_error.contains("already trusted"));
        assert!(!bracket_error.contains('\n'));

        remember_host_key(
            &known_hosts,
            "192.168.1.20",
            22,
            "192.168.1.20 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap();
        remember_host_key(
            &known_hosts,
            "games.example",
            22,
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap();
        let before = fs::read_to_string(&known_hosts).unwrap();
        let error = remember_host_key(
            &known_hosts,
            "games.example",
            2222,
            "[games.example]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther",
        )
        .unwrap_err();
        assert_eq!(
            error,
            "Host key for games.example is already trusted. Refusing to replace it."
        );
        assert_eq!(fs::read_to_string(&known_hosts).unwrap(), before);
        assert!(before
            .lines()
            .next()
            .unwrap()
            .starts_with("[games.example]:2222 "));
        assert!(before
            .lines()
            .any(|line| line.starts_with("games.example ")));
        assert!(before.lines().any(|line| line.starts_with("192.168.1.20 ")));
        assert!(!before.contains("[games.example]:22 "));
        assert!(!before.contains("IOther"));
    }

    #[test]
    fn rejects_lines_that_are_not_one_literal_host_key() {
        let dir = temp_dir("ssh-reject");
        let known_hosts = dir.join("ssh-known-hosts");
        let samples = [
            (
                "*",
                22,
                "* ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
            ),
            (
                "games.example",
                22,
                "evil.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
            ),
            (
                "games.example",
                22,
                "games.example ssh-dss AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
            ),
            (
                "games.example",
                22,
                "games.example ssh-ed25519-cert-v01@openssh.com AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
            ),
            (
                "games.example",
                22,
                "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey comment",
            ),
            ("games.example", 22, "games.example ssh-ed25519 not!valid"),
            (
                "games.example",
                22,
                "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey\nssh-rsa AAAAC3NzaC1lZDI1NTE5AAAAIOther",
            ),
            (
                "games.example,evil",
                22,
                "games.example,evil ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
            ),
        ];
        for (host, port, line) in samples {
            let error = remember_host_key(&known_hosts, host, port, line).unwrap_err();
            assert!(!error.contains('\n'), "{line}: {error}");
            assert!(!known_hosts.exists(), "{line}");
        }

        fs::write(&known_hosts, "games.example not-a-key\n").unwrap();
        let before = fs::read(&known_hosts).unwrap();
        let error = remember_host_key(
            &known_hosts,
            "games.example",
            22,
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap_err();
        assert_eq!(
            error,
            "Host key for games.example is malformed. Refusing to replace it."
        );
        assert_eq!(fs::read(&known_hosts).unwrap(), before);
        assert!(matches!(
            host_key_state(&known_hosts, "games.example", 22),
            HostKeyState::Unknown
        ));
    }

    #[test]
    fn overlapping_trust_calls_leave_one_line() {
        let dir = temp_dir("ssh-trust-lock");
        let known_hosts = dir.join("ssh-known-hosts");
        let first = "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey";
        let second = "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther";
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let mut handles = Vec::new();
        for line in [first, second] {
            let barrier = barrier.clone();
            let path = known_hosts.clone();
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                remember_host_key(&path, "games.example", 22, line)
            }));
        }
        let results: Vec<_> = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        let stored = fs::read_to_string(&known_hosts).unwrap();
        assert_eq!(stored.lines().filter(|line| !line.is_empty()).count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_malformed_host_line_is_not_replaced() {
        let dir = temp_dir("ssh-trust-malformed");
        let known_hosts = dir.join("ssh-known-hosts");
        fs::write(&known_hosts, "games.example not-a-key\n").unwrap();
        let before = fs::read(&known_hosts).unwrap();
        let error = remember_host_key(
            &known_hosts,
            "games.example",
            22,
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey",
        )
        .unwrap_err();
        assert_eq!(
            error,
            "Host key for games.example is malformed. Refusing to replace it."
        );
        assert_eq!(fs::read(&known_hosts).unwrap(), before);
        assert!(matches!(
            host_key_state(&known_hosts, "games.example", 22),
            HostKeyState::Unknown
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn known_hosts_is_published_at_mode_0600_and_a_failed_publish_keeps_the_old_bytes() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("ssh-trust-publish");
        let known_hosts = dir.join("ssh-known-hosts");
        fs::write(
            &known_hosts,
            "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey\n",
        )
        .unwrap();
        let before = fs::read(&known_hosts).unwrap();
        let missing_parent = dir.join("missing").join("ssh-known-hosts");
        let error = publish_private_file(&missing_parent, b"next\n").unwrap_err();
        assert!(!error.is_empty());
        assert_eq!(fs::read(&known_hosts).unwrap(), before);
        assert!(!missing_parent.exists());

        remember_host_key(
            &known_hosts,
            "other.example",
            22,
            "other.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther",
        )
        .unwrap();
        let mode = fs::metadata(&known_hosts).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let stored = fs::read_to_string(&known_hosts).unwrap();
        assert!(stored.contains("IFakeKey"));
        assert!(stored.contains("IOther"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_is_empty_when_the_file_is_absent_and_round_trips_pretty_json() {
        let dir = temp_dir("ssh-nodes-round-trip");
        assert_eq!(load_nodes(&dir).unwrap(), Vec::<SshTarget>::new());

        let node = parse_ssh_target(SshTargetInput {
            id: "games-1".into(),
            name: "Games".into(),
            user: "operator".into(),
            host: "games.example".into(),
            port: None,
            identity_file: None,
            jump: None,
            remote_bin: None,
            remote_data_path: None,
            remote_api_port: None,
        })
        .unwrap();
        let mut bad = node.clone();
        bad.id = "Bad".into();
        assert!(save_nodes(&dir, &[bad]).is_err());
        assert!(!dir.join("ssh-nodes.json").exists());

        save_nodes(&dir, &[node.clone()]).unwrap();
        let raw = fs::read_to_string(dir.join("ssh-nodes.json")).unwrap();
        assert_eq!(
            raw,
            "[\n  {\n    \"id\": \"games-1\",\n    \"name\": \"Games\",\n    \"user\": \"operator\",\n    \"host\": \"games.example\",\n    \"port\": 22,\n    \"identityFile\": null,\n    \"jump\": null,\n    \"remoteBin\": \"alphagsm\",\n    \"remoteDataPath\": \".alphagsm/conf\",\n    \"remoteApiPort\": null\n  }\n]\n"
        );
        assert_eq!(load_nodes(&dir).unwrap(), vec![node.clone()]);
        let names = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(names, vec!["ssh-nodes.json".to_string()]);

        let mut invalid = node.clone();
        invalid.host = "bad host".into();
        let before = fs::read(dir.join("ssh-nodes.json")).unwrap();
        assert!(save_nodes(&dir, &[invalid]).is_err());
        assert_eq!(fs::read(dir.join("ssh-nodes.json")).unwrap(), before);

        let rich = parse_ssh_target(SshTargetInput {
            id: "games-2".into(),
            name: "Games Two".into(),
            user: "operator".into(),
            host: "192.168.1.20".into(),
            port: Some(2222),
            identity_file: Some(std::env::temp_dir().join("id_ed25519")),
            jump: Some("bastion@jump.example:2222".into()),
            remote_bin: Some("/usr/local/bin/alphagsm".into()),
            remote_data_path: Some(".alphagsm/conf/cs2".into()),
            remote_api_port: Some(8787),
        })
        .unwrap();
        save_nodes(&dir, &[node.clone(), rich.clone()]).unwrap();
        assert_eq!(load_nodes(&dir).unwrap(), vec![node, rich]);
    }

    #[test]
    fn load_fails_every_record_when_one_record_is_invalid() {
        let dir = temp_dir("ssh-nodes-invalid");
        fs::write(
            dir.join("ssh-nodes.json"),
            r#"[
  {
    "id": "games-1",
    "name": "Games",
    "user": "operator",
    "host": "games.example",
    "port": 22,
    "identityFile": null,
    "jump": null,
    "remoteBin": "alphagsm",
    "remoteDataPath": ".alphagsm/conf",
    "remoteApiPort": null
  },
  {
    "id": "games-2",
    "name": "Games",
    "user": "operator",
    "host": "other.example",
    "port": 22,
    "identityFile": "/tmp/../id_ed25519",
    "jump": null,
    "remoteBin": "alphagsm",
    "remoteDataPath": ".alphagsm/conf",
    "remoteApiPort": null
  }
]"#,
        )
        .unwrap();
        let error = load_nodes(&dir).unwrap_err();
        assert!(error.contains("parent-directory"), "{error}");
        assert!(!error.contains('\n'));

        let empty_dir = temp_dir("ssh-nodes-empty-file");
        fs::write(empty_dir.join("ssh-nodes.json"), "").unwrap();
        assert!(load_nodes(&empty_dir).is_err());
    }

    const OLD_LINE: &str = "games.example ssh-ed25519 aGVsbG8=";
    const NEW_LINE: &str = "games.example ssh-ed25519 d29ybGQ=";

    #[test]
    fn displayed_fingerprints_use_the_openssh_form() {
        // SHA256("hello"), base64 without padding, as `ssh-keygen -l` prints it.
        assert_eq!(
            host_key_line_fingerprint(OLD_LINE, "games.example", 22).unwrap(),
            "SHA256:LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ"
        );
    }

    #[test]
    fn replace_refuses_when_old_fingerprint_differs() {
        let dir = temp_dir("ssh-replace");
        let known_hosts = dir.join("ssh-known-hosts");
        remember_host_key(&known_hosts, "games.example", 22, OLD_LINE).unwrap();
        remember_host_key(
            &known_hosts,
            "other.example",
            22,
            "other.example ssh-ed25519 aGVsbG8=",
        )
        .unwrap();
        let before = fs::read_to_string(&known_hosts).unwrap();
        let wrong = host_key_line_fingerprint(NEW_LINE, "games.example", 22).unwrap();

        let error =
            replace_host_key(&known_hosts, "games.example", 22, &wrong, NEW_LINE).unwrap_err();

        assert!(error.contains("changed since"), "{error}");
        assert_eq!(fs::read_to_string(&known_hosts).unwrap(), before);

        let old = trusted_host_key_fingerprint(&known_hosts, "games.example", 22).unwrap();
        replace_host_key(&known_hosts, "games.example", 22, &old, NEW_LINE).unwrap();
        let stored = fs::read_to_string(&known_hosts).unwrap();
        assert!(stored.contains(NEW_LINE));
        assert!(!stored.contains(OLD_LINE));
        assert!(stored.contains("other.example ssh-ed25519 aGVsbG8="));
    }

    #[test]
    fn replace_refuses_a_host_that_was_never_trusted() {
        let dir = temp_dir("ssh-replace-unknown");
        let known_hosts = dir.join("ssh-known-hosts");
        assert!(replace_host_key(&known_hosts, "games.example", 22, "SHA256:x", NEW_LINE).is_err());
        assert!(!known_hosts.exists());
    }

    #[test]
    fn stores_ed25519_ecdsa_and_rsa_keys_and_reports_the_trusted_type() {
        let dir = temp_dir("ssh-key-types");
        let known_hosts = dir.join("ssh-known-hosts");
        assert_eq!(trusted_host_key_type(&known_hosts, "a.example", 22), None);
        for (index, key_type) in HOST_KEY_TYPES.iter().enumerate() {
            let host = format!("h{index}.example");
            let line = format!("{host} {key_type} aGVsbG8=");
            remember_host_key(&known_hosts, &host, 22, &line).unwrap();
            assert_eq!(
                trusted_host_key_type(&known_hosts, &host, 22),
                Some(*key_type)
            );
        }
        // A signature algorithm is not a known_hosts key type.
        assert!(remember_host_key(
            &known_hosts,
            "sig.example",
            22,
            "sig.example rsa-sha2-512 aGVsbG8="
        )
        .is_err());
    }
}
