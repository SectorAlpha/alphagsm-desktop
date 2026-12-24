use regex::Regex;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

pub const MIRRORED_REMOTE_COMMANDS: &[&str] = &[
    "start", "stop", "restart", "status", "info", "logs", "doctor", "send", "backup", "restore",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SshTargetInput {
    pub id: String,
    pub name: String,
    pub user: String,
    pub host: String,
    pub port: Option<u16>,
    pub identity_file: Option<PathBuf>,
    pub jump: Option<String>,
    pub remote_bin: Option<String>,
    pub remote_data_path: Option<String>,
    pub remote_api_port: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SshTarget {
    pub id: String,
    pub name: String,
    pub user: String,
    pub host: String,
    pub port: u16,
    pub identity_file: Option<PathBuf>,
    pub jump: Option<String>,
    pub remote_bin: String,
    pub remote_data_path: String,
    pub remote_api_port: Option<u16>,
}

pub fn parse_ssh_target(input: SshTargetInput) -> Result<SshTarget, String> {
    validate_id(&input.id)?;
    validate_user(&input.user)?;
    validate_host(&input.host)?;
    let port = input.port.unwrap_or(22);
    if port == 0 {
        return Err("SSH port must be between 1 and 65535.".to_string());
    }
    if let Some(jump) = input.jump.as_deref() {
        validate_jump(jump)?;
    }
    if let Some(identity) = input.identity_file.as_deref() {
        validate_identity(identity)?;
    }
    let remote_bin = match input.remote_bin.as_deref() {
        Some(value) => {
            validate_remote_bin(value)?;
            value.to_string()
        }
        None => "alphagsm".to_string(),
    };
    let remote_data_path = match input.remote_data_path.as_deref() {
        Some(value) => {
            validate_remote_data_path(value)?;
            value.to_string()
        }
        None => ".alphagsm/conf".to_string(),
    };
    if input.remote_api_port == Some(0) {
        return Err("Remote API port must be between 1 and 65535.".to_string());
    }

    Ok(SshTarget {
        id: input.id,
        name: input.name,
        user: input.user,
        host: input.host,
        port,
        identity_file: input.identity_file,
        jump: input.jump,
        remote_bin,
        remote_data_path,
        remote_api_port: input.remote_api_port,
    })
}

/// How long ssh may spend connecting to each hop.
pub const CONNECT_TIMEOUT_SECS: u32 = 10;

/// Limits on every connection, so an unreachable or silent machine cannot hang ssh.
const BOUNDED_OPTIONS: [(&str, u32); 4] = [
    ("ConnectTimeout", CONNECT_TIMEOUT_SECS),
    ("ConnectionAttempts", 1),
    ("ServerAliveInterval", 15),
    ("ServerAliveCountMax", 3),
];

pub fn bounded_option_args() -> impl Iterator<Item = String> {
    BOUNDED_OPTIONS
        .iter()
        .flat_map(|(name, value)| ["-o".to_string(), format!("{name}={value}")])
}

/// The options shared by every builder, including the trust and timeout settings.
pub fn ssh_base_args(target: &SshTarget, known_hosts: &Path) -> Result<Vec<String>, String> {
    // -F at the null device ignores the user's SSH config, including ProxyCommand.
    // The session flag is not chosen here: exec inserts -T, forward inserts -N, and console adds -tt.
    // Public fields can bypass parse_ssh_target.
    validate_host(&target.host)?;
    if let Some(jump) = target.jump.as_deref() {
        validate_jump(jump)?;
    }
    let null_device = null_device();
    let mut args = Vec::with_capacity(26);
    // OpenSSH runs a second ssh for -J and passes it only -l, -p and -F: never -o or -i.
    // With a jump, -F names a generated file holding the same trust settings, so the
    // jump hop is also checked against the pinned known_hosts and never prompts.
    match target.jump.as_deref() {
        Some(_) => {
            let config = write_jump_config(known_hosts, target.identity_file.as_deref())?;
            push_pair(&mut args, "-F", &config.display().to_string());
        }
        None => push_pair(&mut args, "-F", null_device),
    }
    push_pair(&mut args, "-o", "BatchMode=yes");
    push_pair(&mut args, "-o", "StrictHostKeyChecking=yes");
    push_pair(&mut args, "-o", "UpdateHostKeys=no");
    // An unquoted value is a whitespace-separated file list. Spaces must stay one path.
    let known_hosts_value = quote_openssh_config_value(&known_hosts.display().to_string())?;
    push_pair(
        &mut args,
        "-o",
        &format!("UserKnownHostsFile={known_hosts_value}"),
    );
    push_pair(
        &mut args,
        "-o",
        &format!("GlobalKnownHostsFile={null_device}"),
    );
    args.extend(bounded_option_args());
    push_pair(&mut args, "-p", &target.port.to_string());
    if let Some(jump) = target.jump.as_deref() {
        push_pair(&mut args, "-J", jump);
    }
    if let Some(identity) = target.identity_file.as_deref() {
        let display = identity.display().to_string();
        if display.starts_with('-') {
            return Err("SSH identity file must not start with a hyphen.".to_string());
        }
        push_pair(&mut args, "-i", &display);
        push_pair(&mut args, "-o", "IdentitiesOnly=yes");
    }
    Ok(args)
}

pub fn ssh_exec_args(
    target: &SshTarget,
    known_hosts: &Path,
    remote_argv: &[String],
) -> Result<Vec<String>, String> {
    let destination = ssh_destination(target)?;
    let mut args = ssh_base_args(target, known_hosts)?;
    insert_session_mode(&mut args, "-T");
    args.push(destination);
    args.push("--".to_string());
    // OpenSSH joins arguments after the destination and the remote login shell runs that string.
    args.push(quote_remote_command(remote_argv.iter().map(String::as_str)));
    Ok(args)
}

pub fn ssh_console_args(
    target: &SshTarget,
    known_hosts: &Path,
    server_id: &str,
) -> Result<Vec<String>, String> {
    let destination = ssh_destination(target)?;
    let mut args = ssh_base_args(target, known_hosts)?;
    // Same slot as -T and -N: after the null config, before BatchMode. -tt asks ssh for a remote PTY.
    insert_session_mode(&mut args, "-tt");
    args.push(destination);
    args.push("--".to_string());
    args.push(quote_remote_command([
        target.remote_bin.as_str(),
        server_id,
        "connect",
    ]));
    Ok(args)
}

/// The OpenSSH client config used for both hops of a jump connection.
fn jump_config_text(known_hosts: &Path, identity: Option<&Path>) -> Result<String, String> {
    let known_hosts_value = quote_openssh_config_value(&known_hosts.display().to_string())?;
    let mut text = String::from(
        "# Written by AlphaGSM Desktop for SSH jump connections. Rewritten before each use.\n\
         Host *\n  BatchMode yes\n  StrictHostKeyChecking yes\n  UpdateHostKeys no\n",
    );
    text.push_str(&format!("  UserKnownHostsFile {known_hosts_value}\n"));
    text.push_str(&format!("  GlobalKnownHostsFile {}\n", null_device()));
    for (name, value) in BOUNDED_OPTIONS {
        text.push_str(&format!("  {name} {value}\n"));
    }
    if let Some(identity) = identity {
        let display = identity.display().to_string();
        if display.contains('"') || display.chars().any(char::is_control) {
            return Err("SSH identity file must not contain quotes or control characters.".to_string());
        }
        text.push_str(&format!("  IdentityFile \"{display}\"\n  IdentitiesOnly yes\n"));
    }
    Ok(text)
}

/// Write the jump config beside the pinned known_hosts, named by its contents.
fn write_jump_config(known_hosts: &Path, identity: Option<&Path>) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha256};
    use std::io::Write;

    let text = jump_config_text(known_hosts, identity)?;
    let digest = Sha256::digest(text.as_bytes());
    let name: String = digest[..8].iter().map(|byte| format!("{byte:02x}")).collect();
    let dir = known_hosts
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .ok_or_else(|| "SSH known hosts file has no folder.".to_string())?;
    let path = dir.join(format!("ssh-jump-{name}.conf"));
    if std::fs::symlink_metadata(&path).map(|meta| meta.is_file()).unwrap_or(false)
        && std::fs::read_to_string(&path).ok().as_deref() == Some(text.as_str())
    {
        return Ok(path);
    }
    let temporary = dir.join(format!(".ssh-jump-{name}.{}.tmp", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options
        .open(&temporary)
        .and_then(|mut file| file.write_all(text.as_bytes()).and_then(|()| file.sync_all()))
        .and_then(|()| std::fs::rename(&temporary, &path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written.map_err(|_| "Could not write the SSH jump settings.".to_string())?;
    Ok(path)
}

fn quote_openssh_config_value(value: &str) -> Result<String, String> {
    if value.chars().any(char::is_control) {
        return Err("SSH known hosts path must not contain control characters.".to_string());
    }
    if value.contains('"') {
        return Err("SSH known hosts path must not contain a double quote.".to_string());
    }
    Ok(format!("\"{value}\""))
}

// Single-quote each element so a metacharacter stays inside the allowlisted argument.
fn quote_remote_command<'a>(argv: impl IntoIterator<Item = &'a str>) -> String {
    argv.into_iter()
        .map(shell_single_quote)
        .collect::<Vec<_>>()
        .join(" ")
}

fn shell_single_quote(value: &str) -> String {
    let mut quoted = String::with_capacity(value.len() + 2);
    quoted.push('\'');
    for ch in value.chars() {
        if ch == '\'' {
            quoted.push_str("'\\''");
        } else {
            quoted.push(ch);
        }
    }
    quoted.push('\'');
    quoted
}

pub fn ssh_forward_args(
    target: &SshTarget,
    known_hosts: &Path,
    local_port: u16,
) -> Result<Vec<String>, String> {
    let destination = ssh_destination(target)?;
    let remote_api_port = target
        .remote_api_port
        .ok_or_else(|| "The node has no remote API port.".to_string())?;
    let mut args = ssh_base_args(target, known_hosts)?;
    insert_session_mode(&mut args, "-N");
    push_pair(&mut args, "-o", "ExitOnForwardFailure=yes");
    args.push("-L".to_string());
    args.push(format!(
        "127.0.0.1:{local_port}:127.0.0.1:{remote_api_port}"
    ));
    args.push(destination);
    Ok(args)
}

fn null_device() -> &'static str {
    if cfg!(windows) {
        "NUL"
    } else {
        "/dev/null"
    }
}

fn push_pair(args: &mut Vec<String>, flag: &str, value: &str) {
    args.push(flag.to_string());
    args.push(value.to_string());
}

fn insert_session_mode(args: &mut Vec<String>, flag: &str) {
    let insert_at = args
        .windows(2)
        .position(|pair| pair[0] == "-F")
        .map(|index| index + 2)
        .unwrap_or(0);
    args.insert(insert_at, flag.to_string());
}

fn ssh_destination(target: &SshTarget) -> Result<String, String> {
    let destination = format!("{}@{}", target.user, target.host);
    if destination.starts_with('-') {
        Err("SSH destination must not start with a hyphen.".to_string())
    } else {
        Ok(destination)
    }
}

fn is_exact_match(pattern: &Regex, value: &str) -> bool {
    match pattern.find(value) {
        Some(found) => found.start() == 0 && found.end() == value.len(),
        None => false,
    }
}

fn user_host_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"^[A-Za-z0-9._-]+$").expect("user and host pattern"))
}

fn jump_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+(?::[0-9]{1,5})?$").expect("jump pattern")
    })
}

fn remote_bin_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"^[A-Za-z0-9._/@:-]+$").expect("remote bin pattern"))
}

fn remote_data_path_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"^[A-Za-z0-9._/-]+$").expect("remote data path pattern"))
}

fn node_id_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| Regex::new(r"^[a-z0-9][a-z0-9-]{0,40}$").expect("node id pattern"))
}

fn validate_id(value: &str) -> Result<(), String> {
    if is_exact_match(node_id_pattern(), value) {
        Ok(())
    } else {
        Err("SSH node id must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens, with at most 41 characters.".to_string())
    }
}

fn validate_user(value: &str) -> Result<(), String> {
    if value.starts_with('-') {
        return Err("SSH user must not start with a hyphen.".to_string());
    }
    if is_exact_match(user_host_pattern(), value) {
        Ok(())
    } else {
        Err(
            "SSH user may only contain letters, digits, dots, underscores, and hyphens."
                .to_string(),
        )
    }
}

fn validate_host(value: &str) -> Result<(), String> {
    if value.starts_with('-') {
        return Err("SSH host must not start with a hyphen.".to_string());
    }
    if is_exact_match(user_host_pattern(), value) {
        Ok(())
    } else {
        Err(
            "SSH host may only contain letters, digits, dots, underscores, and hyphens."
                .to_string(),
        )
    }
}

fn validate_jump(jump: &str) -> Result<(), String> {
    if jump.starts_with('-')
        || jump.contains("..")
        || jump.contains(' ')
        || jump.contains(',')
        || !is_exact_match(jump_pattern(), jump)
    {
        Err("SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'.".to_string())
    } else {
        Ok(())
    }
}

fn validate_identity(path: &Path) -> Result<(), String> {
    let has_parent = path
        .components()
        .any(|component| matches!(component, Component::ParentDir));
    if path.is_absolute() && !has_parent {
        Ok(())
    } else {
        Err(
            "SSH identity file must be an absolute path without a parent-directory component."
                .to_string(),
        )
    }
}

fn validate_remote_bin(value: &str) -> Result<(), String> {
    if !value.chars().any(char::is_whitespace) && is_exact_match(remote_bin_pattern(), value) {
        Ok(())
    } else {
        Err("Remote AlphaGSM binary must be one token of letters, digits, and . _ / @ : - without whitespace.".to_string())
    }
}

fn remote_data_path_has_root(value: &str) -> bool {
    // Remote data paths are POSIX. A leading slash is absolute even when the
    // desktop host is Windows, where Path::is_absolute() would miss it.
    value.starts_with('/') || Path::new(value).has_root()
}

fn validate_remote_data_path(value: &str) -> Result<(), String> {
    let path = Path::new(value);
    let has_parent = path
        .components()
        .any(|component| matches!(component, Component::ParentDir));
    if !value.is_empty()
        && !remote_data_path_has_root(value)
        && !has_parent
        && is_exact_match(remote_data_path_pattern(), value)
    {
        Ok(())
    } else {
        Err("Remote data path must be a non-empty relative path of letters, digits, dots, underscores, slashes, and hyphens without a parent-directory component.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::alphagsm::actions::MirroredServerCommand;
    use std::path::{Path, PathBuf};

    #[test]
    fn every_ssh_arg_builder_includes_connect_timeout_and_server_alive() {
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let known_hosts = Path::new("/tmp/known_hosts");
        let builders = [
            ("base", ssh_base_args(&target, known_hosts)),
            (
                "exec",
                ssh_exec_args(&target, known_hosts, &["status".into()]),
            ),
            ("console", ssh_console_args(&target, known_hosts, "cs2")),
            ("forward", ssh_forward_args(&target, known_hosts, 43111)),
        ];
        for (name, args) in builders {
            let args = args.unwrap();
            for value in [
                "BatchMode=yes",
                "StrictHostKeyChecking=yes",
                "ConnectTimeout=10",
                "ConnectionAttempts=1",
                "ServerAliveInterval=15",
                "ServerAliveCountMax=3",
            ] {
                assert!(
                    args.windows(2).any(|pair| pair == ["-o", value]),
                    "{name}: {value}"
                );
            }
            // ssh keeps the first value of an option, so each must appear once
            // and before the destination.
            let destination = args.iter().position(|arg| arg == "operator@games.example");
            let timeout = args.iter().position(|arg| arg == "ConnectTimeout=10");
            assert!(destination.is_none() || timeout < destination, "{name}");
        }
    }

    #[test]
    fn the_jump_hop_is_bounded_by_the_generated_config() {
        // ssh passes the -J hop none of the -o options, only -F.
        let text = jump_config_text(Path::new("/tmp/known_hosts"), None).unwrap();
        for line in [
            "  ConnectTimeout 10\n",
            "  ConnectionAttempts 1\n",
            "  ServerAliveInterval 15\n",
            "  ServerAliveCountMax 3\n",
        ] {
            assert!(text.contains(line), "{line}");
        }
    }

    fn sample_input() -> SshTargetInput {
        SshTargetInput {
            id: "games-1".into(),
            name: "Games".into(),
            user: "operator".into(),
            host: "games.example".into(),
            port: Some(22),
            identity_file: None,
            jump: None,
            remote_bin: Some("alphagsm".into()),
            remote_data_path: Some(".alphagsm/conf".into()),
            remote_api_port: None,
        }
    }

    fn sample_target() -> SshTarget {
        parse_ssh_target(sample_input()).expect("sample target")
    }

    #[test]
    fn console_args_force_a_remote_pty_and_run_connect() {
        let target = sample_target();
        let args = ssh_console_args(&target, Path::new("/tmp/known_hosts"), "cs2").unwrap();
        assert!(args.iter().any(|arg| arg == "-tt"));
        assert!(!args.iter().any(|arg| arg == "-T"));
        assert_eq!(
            args.last().map(String::as_str),
            Some("'alphagsm' 'cs2' 'connect'")
        );
        assert_eq!(args[args.len() - 2], "--");
    }

    #[test]
    fn console_args_put_remote_tty_in_the_session_slot() {
        let args =
            ssh_console_args(&sample_target(), Path::new("/tmp/known_hosts"), "cs2").unwrap();
        assert_eq!(
            args,
            [
                "-F",
                "/dev/null",
                "-tt",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=yes",
                "-o",
                "UpdateHostKeys=no",
                "-o",
                "UserKnownHostsFile=\"/tmp/known_hosts\"",
                "-o",
                "GlobalKnownHostsFile=/dev/null",
                "-o",
                "ConnectTimeout=10",
                "-o",
                "ConnectionAttempts=1",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-p",
                "22",
                "operator@games.example",
                "--",
                "'alphagsm' 'cs2' 'connect'",
            ]
        );
        assert!(!args.iter().any(|arg| arg == "-T" || arg == "-N"));

        let mut input = sample_input();
        input.jump = Some("bastion@jump.example:2222".into());
        input.identity_file = Some(PathBuf::from("/home/operator/.ssh/id_ed25519"));
        input.remote_bin = Some("/usr/local/bin/alphagsm".into());
        let target = parse_ssh_target(input).unwrap();
        let known_hosts = jump_test_known_hosts("console");
        let args = ssh_console_args(&target, &known_hosts, "cs2").unwrap();
        assert_eq!(args[0], "-F");
        assert!(args[1].contains("ssh-jump-"), "{}", args[1]);
        assert_eq!(&args[2..4], ["-tt", "-o"]);
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-J", "bastion@jump.example:2222"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-i", "/home/operator/.ssh/id_ed25519"]));
        assert_eq!(
            &args[args.len() - 2..],
            ["--", "'/usr/local/bin/alphagsm' 'cs2' 'connect'"]
        );
        assert!(!args.iter().any(|arg| arg == "-T" || arg == "-N"));
    }

    #[test]
    fn console_args_refuse_a_destination_or_jump_that_openssh_would_parse_as_an_option() {
        let mut target = sample_target();
        target.user = "-Fevil".into();
        let error = ssh_console_args(&target, Path::new("/tmp/known_hosts"), "cs2").unwrap_err();
        assert_eq!(error, "SSH destination must not start with a hyphen.");
        assert!(!error.contains("-Fevil"));
        assert!(!error.contains('\n'));

        target.user = "operator".into();
        target.jump = Some("-evil@example".into());
        let jump_error =
            ssh_console_args(&target, Path::new("/tmp/known_hosts"), "cs2").unwrap_err();
        assert_eq!(jump_error, "SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'.");
        assert!(!jump_error.contains("-J"));
        assert!(!jump_error.contains('\n'));
    }

    #[test]
    fn exec_args_are_batch_mode_and_do_not_use_the_user_ssh_config() {
        let target = sample_target();
        let args = ssh_exec_args(
            &target,
            Path::new("/tmp/known_hosts"),
            &["alphagsm".into(), "cs2".into(), "status".into()],
        )
        .unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-F", "/dev/null"]));
        assert!(args.windows(2).any(|pair| pair == ["-o", "BatchMode=yes"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-o", "StrictHostKeyChecking=yes"]));
        assert_eq!(args[args.len() - 3], "operator@games.example");
        assert_eq!(&args[args.len() - 2..], ["--", "'alphagsm' 'cs2' 'status'"]);
    }

    #[test]
    fn rejects_shell_metacharacters_in_the_server_destination() {
        let mut input = sample_input();
        input.host = "games.example;touch /tmp/pwn".into();
        assert!(parse_ssh_target(input).is_err());
    }

    #[test]
    fn forward_binds_loopback_and_refuses_to_start_without_an_api_port() {
        let mut target = sample_target();
        target.remote_api_port = None;
        assert!(ssh_forward_args(&target, Path::new("/tmp/known_hosts"), 43111).is_err());
        target.remote_api_port = Some(8787);
        let args = ssh_forward_args(&target, Path::new("/tmp/known_hosts"), 43111).unwrap();
        assert!(args
            .iter()
            .any(|arg| arg == "127.0.0.1:43111:127.0.0.1:8787"));
        assert!(args.iter().all(|arg| !arg.contains("0.0.0.0")));
        assert!(args.iter().any(|arg| arg == "-N"));
    }

    #[test]
    fn base_args_omit_the_session_mode_flag() {
        let args = ssh_base_args(&sample_target(), Path::new("/tmp/known_hosts")).unwrap();
        assert_eq!(
            args,
            [
                "-F",
                "/dev/null",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=yes",
                "-o",
                "UpdateHostKeys=no",
                "-o",
                "UserKnownHostsFile=\"/tmp/known_hosts\"",
                "-o",
                "GlobalKnownHostsFile=/dev/null",
                "-o",
                "ConnectTimeout=10",
                "-o",
                "ConnectionAttempts=1",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-p",
                "22",
            ]
        );
    }

    #[test]
    fn exec_inserts_tty_disable_after_the_null_config_and_before_batch_mode() {
        let args = ssh_exec_args(
            &sample_target(),
            Path::new("/tmp/known_hosts"),
            &["alphagsm".into(), "cs2".into(), "status".into()],
        )
        .unwrap();
        assert_eq!(
            args,
            [
                "-F",
                "/dev/null",
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=yes",
                "-o",
                "UpdateHostKeys=no",
                "-o",
                "UserKnownHostsFile=\"/tmp/known_hosts\"",
                "-o",
                "GlobalKnownHostsFile=/dev/null",
                "-o",
                "ConnectTimeout=10",
                "-o",
                "ConnectionAttempts=1",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-p",
                "22",
                "operator@games.example",
                "--",
                "'alphagsm' 'cs2' 'status'",
            ]
        );
        assert!(!args.iter().any(|arg| arg == "-N" || arg == "-tt"));
        assert!(args
            .iter()
            .all(|arg| !arg.contains("PreferredAuthentications") && !arg.contains("password")));
    }

    #[test]
    fn forward_inserts_no_command_mode_in_the_same_slot_and_never_tty_disable() {
        let mut target = sample_target();
        target.remote_api_port = Some(8787);
        let args = ssh_forward_args(&target, Path::new("/tmp/known_hosts"), 43111).unwrap();
        assert_eq!(
            args,
            [
                "-F",
                "/dev/null",
                "-N",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=yes",
                "-o",
                "UpdateHostKeys=no",
                "-o",
                "UserKnownHostsFile=\"/tmp/known_hosts\"",
                "-o",
                "GlobalKnownHostsFile=/dev/null",
                "-o",
                "ConnectTimeout=10",
                "-o",
                "ConnectionAttempts=1",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-p",
                "22",
                "-o",
                "ExitOnForwardFailure=yes",
                "-L",
                "127.0.0.1:43111:127.0.0.1:8787",
                "operator@games.example",
            ]
        );
        assert!(!args
            .iter()
            .any(|arg| arg == "-T" || arg == "-tt" || arg == "--"));
        assert!(args.iter().any(|arg| arg == "ExitOnForwardFailure=yes"));
        assert!(
            !ssh_base_args(&sample_target(), Path::new("/tmp/known_hosts"))
                .unwrap()
                .iter()
                .any(|arg| arg.contains("ExitOnForwardFailure"))
        );
        let error =
            ssh_forward_args(&sample_target(), Path::new("/tmp/known_hosts"), 43111).unwrap_err();
        assert_eq!(error, "The node has no remote API port.");
        assert!(!error.contains('\n'));
    }

    #[test]
    fn jump_and_identity_are_flags_after_the_port_and_are_not_taken_from_ssh_config() {
        let mut input = sample_input();
        input.jump = Some("bastion@jump.example:2222".into());
        input.identity_file = Some(PathBuf::from("/home/operator/.ssh/id_ed25519"));
        let target = parse_ssh_target(input).unwrap();
        let args = ssh_base_args(&target, &jump_test_known_hosts("flags")).unwrap();
        assert_eq!(
            &args[args.len() - 8..],
            [
                "-p",
                "22",
                "-J",
                "bastion@jump.example:2222",
                "-i",
                "/home/operator/.ssh/id_ed25519",
                "-o",
                "IdentitiesOnly=yes",
            ]
        );
        assert!(!args.iter().any(|arg| arg == "-T" || arg == "-N"));
    }

    fn jump_test_known_hosts(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "alphagsm-ssh-jump-{name}-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("known_hosts")
    }

    #[test]
    fn jump_hop_gets_the_pinned_trust_settings_through_its_config_file() {
        // OpenSSH hands the jump's ssh only -l, -p and -F, so -o and -i never reach it.
        let mut input = sample_input();
        input.jump = Some("bastion@jump.example:2222".into());
        input.identity_file = Some(PathBuf::from("/home/operator/.ssh/id_ed25519"));
        let target = parse_ssh_target(input).unwrap();
        let known_hosts = jump_test_known_hosts("config");
        let args = ssh_base_args(&target, &known_hosts).unwrap();
        assert_eq!(args[0], "-F");
        let config = std::fs::read_to_string(&args[1]).unwrap();
        let known_hosts_line = format!("  UserKnownHostsFile \"{}\"", known_hosts.display());
        let global_line = format!("  GlobalKnownHostsFile {}", null_device());
        let expected: [&str; 8] = [
            "Host *",
            "  BatchMode yes",
            "  StrictHostKeyChecking yes",
            "  UpdateHostKeys no",
            known_hosts_line.as_str(),
            global_line.as_str(),
            "  IdentityFile \"/home/operator/.ssh/id_ed25519\"",
            "  IdentitiesOnly yes",
        ];
        for line in expected {
            assert!(config.lines().any(|candidate| candidate == line), "{line}\n{config}");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&args[1]).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "config must be private: {mode:o}");
        }
        // The same settings reuse the same file.
        assert_eq!(ssh_base_args(&target, &known_hosts).unwrap()[1], args[1]);
    }

    #[test]
    fn direct_connections_still_ignore_every_ssh_config() {
        let args = ssh_base_args(&sample_target(), Path::new("/tmp/known_hosts")).unwrap();
        assert_eq!(&args[..2], ["-F", null_device()]);
    }

    #[test]
    fn jump_config_refuses_values_that_would_add_config_lines() {
        let mut target = sample_target();
        target.jump = Some("bastion@jump.example".into());
        target.identity_file = Some(PathBuf::from("/home/operator/key\n  ProxyCommand evil"));
        let error = ssh_base_args(&target, &jump_test_known_hosts("inject")).unwrap_err();
        assert!(error.contains("control characters"), "{error}");
        target.identity_file = None;
        let error = ssh_base_args(&target, Path::new("/tmp/known\nhosts")).unwrap_err();
        assert!(error.contains("control characters"), "{error}");
    }

    #[test]
    fn quotes_remote_argv_as_one_command_after_the_double_dash() {
        let args = ssh_exec_args(
            &sample_target(),
            Path::new("/tmp/known_hosts"),
            &["alphagsm".into(), "cs2;id".into(), "status".into()],
        )
        .unwrap();
        assert_eq!(
            &args[args.len() - 2..],
            ["--", "'alphagsm' 'cs2;id' 'status'"]
        );
        assert_eq!(args.iter().filter(|arg| arg.contains(';')).count(), 1);
    }

    #[test]
    fn quotes_a_known_hosts_path_that_contains_a_space() {
        let path = Path::new("/tmp/Application Support/known_hosts");
        let args = ssh_exec_args(
            &sample_target(),
            path,
            &["alphagsm".into(), "cs2".into(), "status".into()],
        )
        .unwrap();
        let quoted = args
            .iter()
            .find(|arg| arg.starts_with("UserKnownHostsFile="))
            .expect("known hosts option");
        assert_eq!(
            quoted,
            "UserKnownHostsFile=\"/tmp/Application Support/known_hosts\""
        );
        assert_eq!(
            args.iter()
                .filter(|arg| arg.contains("known_hosts"))
                .count(),
            1
        );
        assert!(!args.iter().any(|arg| {
            arg == "Support/known_hosts"
                || arg == "/tmp/Application"
                || arg == "UserKnownHostsFile=/tmp/Application"
        }));
        assert!(args
            .iter()
            .any(|arg| arg == "GlobalKnownHostsFile=/dev/null"));

        let rejected = ssh_base_args(
            &sample_target(),
            Path::new("/tmp/quote\"dir/known_hosts"),
        );
        assert_eq!(
            rejected.unwrap_err(),
            "SSH known hosts path must not contain a double quote."
        );
    }

    #[test]
    fn option_like_host_jump_and_identity_never_become_argv() {
        let mut host = sample_target();
        host.host = "-evil".into();
        let host_error = ssh_base_args(&host, Path::new("/tmp/known_hosts")).unwrap_err();
        assert_eq!(host_error, "SSH host must not start with a hyphen.");

        let mut parsed = sample_input();
        parsed.host = "-evil".into();
        assert_eq!(
            parse_ssh_target(parsed).unwrap_err(),
            "SSH host must not start with a hyphen."
        );

        let mut jump = sample_target();
        jump.jump = Some("bob@games.example,other".into());
        let jump_error = ssh_base_args(&jump, Path::new("/tmp/known_hosts")).unwrap_err();
        assert!(jump_error.contains("jump"), "{jump_error}");
        assert!(jump_error.contains("spaces") || jump_error.contains("commas"), "{jump_error}");

        let mut identity = sample_target();
        identity.identity_file = Some(PathBuf::from("-evil"));
        let identity_error = ssh_base_args(&identity, Path::new("/tmp/known_hosts")).unwrap_err();
        assert_eq!(
            identity_error,
            "SSH identity file must not start with a hyphen."
        );
    }

    #[test]
    fn name_is_not_copied_into_the_argv() {
        let mut input = sample_input();
        input.name = "Games; rm -rf /".into();
        let target = parse_ssh_target(input).unwrap();
        assert_eq!(target.name, "Games; rm -rf /");
        let args = ssh_exec_args(&target, Path::new("/tmp/known_hosts"), &[]).unwrap();
        assert!(args.iter().all(|arg| !arg.contains("rm -rf")));
    }

    #[test]
    fn accepts_an_ipv4_host_and_builds_user_at_host() {
        let mut input = sample_input();
        input.host = "192.168.1.20".into();
        let target = parse_ssh_target(input).unwrap();
        let args =
            ssh_exec_args(&target, Path::new("/tmp/known_hosts"), &["status".into()]).unwrap();
        let separator = args.iter().position(|arg| arg == "--").unwrap();
        assert_eq!(args[separator - 1], "operator@192.168.1.20");
    }

    #[test]
    fn rejects_at_sign_inside_user_or_host() {
        let mut user_input = sample_input();
        user_input.user = "op@erator".into();
        let user_error = parse_ssh_target(user_input).unwrap_err();
        assert!(!user_error.contains('\n'));
        assert!(user_error.ends_with('.'));

        let mut host_input = sample_input();
        host_input.host = "games.example@evil".into();
        assert!(parse_ssh_target(host_input).is_err());
    }

    #[test]
    fn applies_port_binary_and_data_path_defaults() {
        let mut input = sample_input();
        input.port = None;
        input.remote_bin = None;
        input.remote_data_path = None;
        let target = parse_ssh_target(input).unwrap();
        assert_eq!(target.port, 22);
        assert_eq!(target.remote_bin, "alphagsm");
        assert_eq!(target.remote_data_path, ".alphagsm/conf");
        assert_eq!(target.remote_api_port, None);
    }

    #[test]
    fn rejects_port_zero_and_accepts_the_top_of_the_range() {
        let mut input = sample_input();
        input.port = Some(0);
        let error = parse_ssh_target(input).unwrap_err();
        assert_eq!(error, "SSH port must be between 1 and 65535.");

        let mut input = sample_input();
        input.port = Some(65535);
        assert_eq!(parse_ssh_target(input).unwrap().port, 65535);
    }

    #[test]
    fn rejects_jump_hosts_with_parent_segments_spaces_or_commas() {
        for jump in [
            "op..erator@jump.example",
            "operator@jump..example",
            "operator@jump.example 22",
            "operator@jump.example,evil",
            "operator@jump.example:999999",
            "",
        ] {
            let mut input = sample_input();
            input.jump = Some(jump.into());
            let error = parse_ssh_target(input).unwrap_err();
            assert!(!error.contains('\n'), "{jump}: {error}");
        }

        for jump in ["operator@jump.example", "operator@jump.example:2222"] {
            let mut input = sample_input();
            input.jump = Some(jump.into());
            assert_eq!(parse_ssh_target(input).unwrap().jump.as_deref(), Some(jump));
        }
    }

    #[test]
    fn rejects_relative_or_parent_identity_paths() {
        for path in ["id_ed25519", "keys/id_ed25519", "/tmp/../id_ed25519"] {
            let mut input = sample_input();
            input.identity_file = Some(PathBuf::from(path));
            let error = parse_ssh_target(input).unwrap_err();
            assert!(!error.contains('\n'), "{path}: {error}");
        }
    }

    #[test]
    fn rejects_remote_bin_whitespace_and_unsafe_data_paths() {
        let mut input = sample_input();
        input.remote_bin = Some("alpha gsm".into());
        assert!(parse_ssh_target(input).is_err());

        for path in ["", "/alphagsm/conf", ".alphagsm/../conf", "conf/../../etc"] {
            let mut input = sample_input();
            input.remote_data_path = Some(path.into());
            let error = parse_ssh_target(input).unwrap_err();
            assert!(!error.contains('\n'), "{path}: {error}");
        }

        let mut input = sample_input();
        input.remote_bin = Some("/usr/local/bin/alphagsm".into());
        input.remote_data_path = Some(".alphagsm/conf/cs2".into());
        let target = parse_ssh_target(input).unwrap();
        assert_eq!(target.remote_bin, "/usr/local/bin/alphagsm");
        assert_eq!(target.remote_data_path, ".alphagsm/conf/cs2");
    }

    #[test]
    fn rejects_api_port_zero_and_a_bad_node_id() {
        let mut input = sample_input();
        input.remote_api_port = Some(0);
        assert!(parse_ssh_target(input).is_err());

        for id in ["", "Games", "-games", "games_1", &"a".repeat(42)] {
            let mut input = sample_input();
            input.id = id.into();
            assert!(parse_ssh_target(input).is_err(), "{id}");
        }

        let mut input = sample_input();
        input.id = "a".repeat(41);
        assert!(parse_ssh_target(input).is_ok());
    }

    #[test]
    fn rejects_a_user_that_openssh_would_parse_as_an_option() {
        let mut input = sample_input();
        input.user = "-Fevil".into();
        let error = parse_ssh_target(input).unwrap_err();
        assert_eq!(error, "SSH user must not start with a hyphen.");
        assert!(!error.contains('\n'));

        let mut input = sample_input();
        input.jump = Some("-Jattacker@jump.example".into());
        let jump_error = parse_ssh_target(input).unwrap_err();
        assert!(!jump_error.contains('\n'));
        assert!(jump_error.ends_with('.'));

        let mut target = sample_target();
        target.user = "-Fevil".into();
        target.remote_api_port = Some(8787);
        let exec_error = ssh_exec_args(
            &target,
            Path::new("/tmp/known_hosts"),
            &["alphagsm".into(), "cs2".into(), "status".into()],
        )
        .unwrap_err();
        assert_eq!(exec_error, "SSH destination must not start with a hyphen.");
        assert!(!exec_error.contains("-Fevil"));
        let forward_error =
            ssh_forward_args(&target, Path::new("/tmp/known_hosts"), 43111).unwrap_err();
        assert_eq!(
            forward_error,
            "SSH destination must not start with a hyphen."
        );
        assert!(!forward_error.contains("-Fevil"));

        target.user = "operator".into();
        target.jump = Some("-Fevil".into());
        assert!(ssh_exec_args(&target, Path::new("/tmp/known_hosts"), &[]).is_err());
        assert!(ssh_forward_args(&target, Path::new("/tmp/known_hosts"), 43111).is_err());
    }

    #[test]
    fn base_args_refuse_a_jump_that_openssh_would_parse_as_an_option() {
        let mut target = sample_target();
        target.jump = Some("-evil@example".into());
        let error = ssh_base_args(&target, Path::new("/tmp/known_hosts")).unwrap_err();
        assert_eq!(error, "SSH jump host must be user@host or user@host:port and must not start with a hyphen or contain spaces, commas, or '..'.");
        assert!(!error.contains("-J"));
        assert!(!error.contains('\n'));
    }

    #[test]
    fn rejects_posix_absolute_remote_data_path_without_the_host_absolute_check() {
        let path = "/alphagsm/conf";
        assert!(path.starts_with('/'));
        let mut input = sample_input();
        input.remote_data_path = Some(path.into());
        let error = parse_ssh_target(input).unwrap_err();
        assert!(!error.contains('\n'));
        assert!(error.ends_with('.'));

        let mut input = sample_input();
        input.remote_data_path = Some(".alphagsm/conf".into());
        assert_eq!(
            parse_ssh_target(input).unwrap().remote_data_path,
            ".alphagsm/conf"
        );
    }

    #[test]
    fn mirrored_remote_commands_match_mirrored_server_command_names() {
        assert_eq!(
            MIRRORED_REMOTE_COMMANDS,
            [
                MirroredServerCommand::Start.as_str(),
                MirroredServerCommand::Stop.as_str(),
                MirroredServerCommand::Restart.as_str(),
                MirroredServerCommand::Status.as_str(),
                MirroredServerCommand::Info.as_str(),
                MirroredServerCommand::Logs.as_str(),
                MirroredServerCommand::Doctor.as_str(),
                MirroredServerCommand::Send.as_str(),
                MirroredServerCommand::Backup.as_str(),
                MirroredServerCommand::Restore.as_str(),
            ]
        );
        assert!(!MIRRORED_REMOTE_COMMANDS.contains(&"message"));
        assert!(!MIRRORED_REMOTE_COMMANDS.contains(&"dump"));
    }
}
