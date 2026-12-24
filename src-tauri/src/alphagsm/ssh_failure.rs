//! Turns an ssh exit status and its stderr into one specific, actionable failure.
//!
//! OpenSSH reports its own failures with exit status 255. Statuses 127 and 2 come
//! from the remote shell and `ls`. Any other status belongs to AlphaGSM, so its
//! output is left for the caller to show.

use super::ssh_target::SshTarget;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum SshFailure {
    HostKeyUnknown { host: String },
    HostKeyChanged { host: String },
    JumpHostKey { jump: String },
    AuthRejected { user: String, host: String },
    DnsFailed { host: String },
    Refused { host: String, port: u16 },
    Unreachable { host: String },
    TimedOut { host: String },
    ConnectionLost { host: String },
    ClientMissing,
    RemoteCommandMissing { what: String, host: String },
    RemotePathMissing { path: String },
}

impl SshFailure {
    pub fn user_message(&self) -> String {
        match self {
            Self::HostKeyUnknown { host } => format!(
                "{host}'s host key isn't trusted yet. Review its fingerprint to trust it."
            ),
            Self::HostKeyChanged { host } => format!(
                "{host}'s host key has changed since you trusted it. This can mean the server was rebuilt — or that someone is intercepting the connection. Don't continue unless you expected this."
            ),
            Self::JumpHostKey { jump } => format!(
                "The jump host {jump}'s host key isn't trusted yet. Add {jump} as a machine and review its fingerprint first."
            ),
            Self::AuthRejected { user, host } => format!(
                "{host} rejected the SSH key for {user}. Check the key or user in this machine's connection settings."
            ),
            Self::DnsFailed { host } => format!("Can't find {host}. Check the address."),
            Self::Refused { host, port } => {
                format!("{host} refused the connection on port {port}. Is SSH running there?")
            }
            Self::Unreachable { host } => {
                format!("{host} can't be reached from this computer (network unreachable).")
            }
            Self::TimedOut { host } => format!(
                "{host} didn't respond in time. It may be offline or blocked by a firewall."
            ),
            Self::ConnectionLost { host } => format!("The connection to {host} was lost."),
            Self::ClientMissing => {
                "OpenSSH client was not found. Install the ssh client and try the node again."
                    .to_string()
            }
            Self::RemoteCommandMissing { what, host } => format!(
                "{what} wasn't found on {host}. Set the full path in this machine's connection settings."
            ),
            Self::RemotePathMissing { path } => {
                format!("The AlphaGSM data folder {path} doesn't exist on the remote machine.")
            }
        }
    }
}

/// `exit` is `None` when ssh was killed by a signal. `None` is returned when the
/// output is not a recognised SSH or remote-setup failure.
pub fn classify_ssh_failure(
    exit: Option<i32>,
    stderr: &str,
    target: &SshTarget,
    timed_out: bool,
) -> Option<SshFailure> {
    if timed_out {
        return Some(SshFailure::TimedOut {
            host: target.host.clone(),
        });
    }
    match exit {
        Some(255) | None => transport_failure(stderr, target),
        Some(127) => missing_command(stderr, target),
        Some(2) => missing_data_path(stderr, target),
        Some(_) => None,
    }
}

fn transport_failure(stderr: &str, target: &SshTarget) -> Option<SshFailure> {
    if stderr.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        let named = stderr.lines().find_map(|line| {
            line.strip_prefix("Host key for ")?
                .split_once(" has changed")
                .map(|(name, _)| name)
        });
        let host = named
            .and_then(|name| jump_host_named(name, target))
            .unwrap_or_else(|| target.host.clone());
        return Some(SshFailure::HostKeyChanged { host });
    }
    if stderr.contains("Host key verification failed") {
        let named = stderr.lines().find_map(|line| {
            line.split_once(" host key is known for ")?
                .1
                .split_once(" and you have requested")
                .map(|(name, _)| name)
        });
        return Some(match named.and_then(|name| jump_host_named(name, target)) {
            Some(jump) => SshFailure::JumpHostKey { jump },
            None => SshFailure::HostKeyUnknown {
                host: target.host.clone(),
            },
        });
    }
    // A specific line wins over the generic "Connection closed" that follows it.
    stderr
        .lines()
        .find_map(|line| connection_failure(line, target))
        .or_else(|| {
            stderr
                .lines()
                .any(is_lost_connection)
                .then(|| SshFailure::ConnectionLost {
                    host: target.host.clone(),
                })
        })
}

/// The jump host's name, when `name` (`host` or `[host]:port`) is the jump hop
/// and not the target itself.
fn jump_host_named(name: &str, target: &SshTarget) -> Option<String> {
    let (_, address) = target.jump.as_deref()?.split_once('@')?;
    let (jump_host, jump_port) = match address.rsplit_once(':') {
        Some((host, port)) => (host, port.parse::<u16>().ok()?),
        None => (address, 22),
    };
    let (host, port) = name
        .strip_prefix('[')
        .and_then(|rest| rest.split_once("]:"))
        .and_then(|(host, port)| Some((host, port.parse::<u16>().ok()?)))
        .unwrap_or((name, 22));
    let is = |other: &str, other_port: u16| host.eq_ignore_ascii_case(other) && port == other_port;
    (is(jump_host, jump_port) && !is(&target.host, target.port)).then(|| jump_host.to_string())
}

/// One OpenSSH diagnostic line. Lines through a jump name the hop that failed,
/// so the host and port come from the line when it has them.
fn connection_failure(line: &str, target: &SshTarget) -> Option<SshFailure> {
    if let Some((who, _)) = line.split_once(": Permission denied (") {
        let (user, host) = who.split_once('@')?;
        return Some(SshFailure::AuthRejected {
            user: user.to_string(),
            host: host.to_string(),
        });
    }
    if line.contains("Too many authentication failures") {
        return Some(SshFailure::AuthRejected {
            user: target.user.clone(),
            host: target.host.clone(),
        });
    }
    if let Some(rest) = line.strip_prefix("ssh: Could not resolve hostname ") {
        let (host, _) = rest.rsplit_once(": ")?;
        return Some(SshFailure::DnsFailed {
            host: host.to_string(),
        });
    }
    if let Some(rest) = line.strip_prefix("ssh: connect to host ") {
        let (host, rest) = rest.split_once(" port ")?;
        let (port, reason) = rest.split_once(": ")?;
        return reason_failure(reason, host, port.parse().ok()?);
    }
    // The jump was reached but it could not open the onward connection.
    if let Some((_, reason)) = line.split_once("open failed: connect failed: ") {
        return reason_failure(reason, &target.host, target.port);
    }
    line.contains("timed out during banner exchange")
        .then(|| SshFailure::TimedOut {
            host: target.host.clone(),
        })
}

fn reason_failure(reason: &str, host: &str, port: u16) -> Option<SshFailure> {
    let host = host.to_string();
    match reason.trim().trim_end_matches('.') {
        "Connection refused" => Some(SshFailure::Refused { host, port }),
        "Network is unreachable"
        | "No route to host"
        | "Host is unreachable"
        | "Network is down" => Some(SshFailure::Unreachable { host }),
        "Connection timed out" | "Operation timed out" => Some(SshFailure::TimedOut { host }),
        "Name or service not known" => Some(SshFailure::DnsFailed { host }),
        _ => None,
    }
}

fn is_lost_connection(line: &str) -> bool {
    [
        "client_loop: ",
        "packet_write_wait: ",
        "kex_exchange_identification: ",
        "ssh_dispatch_run_fatal: ",
        "Connection closed by ",
        "Connection reset by ",
        "Read from remote host ",
        "Timeout, server ",
    ]
    .iter()
    .any(|prefix| line.starts_with(prefix))
        || (line.starts_with("Connection to ") && line.contains(" closed by remote host"))
}

/// The remote shell's "not found" line, for bash, dash, zsh and `env`.
fn missing_command(stderr: &str, target: &SshTarget) -> Option<SshFailure> {
    stderr.lines().find_map(|line| {
        let what = [
            ": No such file or directory",
            ": command not found",
            ": not found",
        ]
        .iter()
        .find_map(|suffix| line.strip_suffix(suffix))
        .map(|rest| rest.rsplit(": ").next().unwrap_or(rest))
        .or_else(|| {
            line.split_once(": command not found: ")
                .or_else(|| line.split_once(": no such file or directory: "))
                .map(|(_, what)| what)
        })?
        .trim_matches(|c| matches!(c, '\'' | '"' | '‘' | '’'));
        (!what.is_empty()).then(|| SshFailure::RemoteCommandMissing {
            what: what.to_string(),
            host: target.host.clone(),
        })
    })
}

fn missing_data_path(stderr: &str, target: &SshTarget) -> Option<SshFailure> {
    let path = target.remote_data_path.as_str();
    stderr
        .lines()
        .any(|line| {
            line.starts_with("ls: ")
                && line.contains(path)
                && line.ends_with(": No such file or directory")
        })
        .then(|| SshFailure::RemotePathMissing {
            path: path.to_string(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::alphagsm::ssh_target::{parse_ssh_target, SshTargetInput};

    macro_rules! fixture {
        ($name:literal) => {
            include_str!(concat!("../../tests/fixtures/ssh/", $name, ".err"))
        };
    }

    fn target_for(host: &str, port: u16, jump: Option<&str>) -> SshTarget {
        parse_ssh_target(SshTargetInput {
            id: "games-1".into(),
            name: "Games".into(),
            user: "deploy".into(),
            host: host.into(),
            port: Some(port),
            identity_file: None,
            jump: jump.map(str::to_string),
            remote_bin: None,
            remote_data_path: None,
            remote_api_port: None,
        })
        .expect("test target")
    }

    fn target() -> SshTarget {
        target_for("server.example.com", 22, None)
    }

    fn host() -> String {
        "server.example.com".to_string()
    }

    fn classify(exit: i32, stderr: &str) -> Option<SshFailure> {
        classify_ssh_failure(Some(exit), stderr, &target(), false)
    }

    #[test]
    fn changed_host_key() {
        assert_eq!(
            classify(255, fixture!("wrong-hostkey")),
            Some(SshFailure::HostKeyChanged { host: host() })
        );
    }

    #[test]
    fn unknown_host_key() {
        assert_eq!(
            classify(255, fixture!("unknown-host")),
            Some(SshFailure::HostKeyUnknown { host: host() })
        );
    }

    #[test]
    fn rejected_key() {
        assert_eq!(
            classify(255, fixture!("bad-user")),
            Some(SshFailure::AuthRejected {
                user: "nosuchuser".into(),
                host: host()
            })
        );
    }

    #[test]
    fn unresolved_name() {
        assert_eq!(
            classify(255, fixture!("dns-fail")),
            Some(SshFailure::DnsFailed {
                host: "server.nonexistent.invalid".into()
            })
        );
    }

    #[test]
    fn unreachable_and_refused() {
        assert_eq!(
            classify(255, fixture!("closed-port")),
            Some(SshFailure::Unreachable { host: host() })
        );
        assert_eq!(
            classify(255, fixture!("refused")),
            Some(SshFailure::Refused {
                host: "127.0.0.1".into(),
                port: 1
            })
        );
        // A missing identity file warning does not hide the real failure.
        assert_eq!(
            classify(255, fixture!("noid")),
            Some(SshFailure::Refused {
                host: "127.0.0.1".into(),
                port: 1
            })
        );
    }

    #[test]
    fn timed_out() {
        assert_eq!(
            classify_ssh_failure(None, "", &target(), true),
            Some(SshFailure::TimedOut { host: host() })
        );
        assert_eq!(
            classify(255, fixture!("blackhole-ct")),
            Some(SshFailure::TimedOut {
                host: "192.0.2.10".into()
            })
        );
        assert_eq!(
            classify(255, "Connection timed out during banner exchange\r\n"),
            Some(SshFailure::TimedOut { host: host() })
        );
    }

    #[test]
    fn failures_through_a_jump_name_the_failing_hop() {
        let through = |jump: &str, stderr: &str| {
            let target = target_for("server.example.com", 22, Some(jump));
            classify_ssh_failure(Some(255), stderr, &target, false)
        };
        assert_eq!(
            through("deploy@127.0.0.1:1", fixture!("jump-refused")),
            Some(SshFailure::Refused {
                host: "127.0.0.1".into(),
                port: 1
            })
        );
        assert_eq!(
            through("deploy@nosuch-jump.invalid", fixture!("jump-dns")),
            Some(SshFailure::DnsFailed {
                host: "nosuch-jump.invalid".into()
            })
        );
        assert_eq!(
            through(
                "deploy@jump.example.com:2222",
                "No ED25519 host key is known for [jump.example.com]:2222 and you have requested strict checking.\r\nHost key verification failed.\r\n",
            ),
            Some(SshFailure::JumpHostKey {
                jump: "jump.example.com".into()
            })
        );
        assert_eq!(
            through("deploy@jump.example.com", fixture!("unknown-host")),
            Some(SshFailure::HostKeyUnknown { host: host() })
        );
        assert_eq!(
            through(
                "deploy@jump.example.com",
                &fixture!("wrong-hostkey").replace("server.example.com", "jump.example.com"),
            ),
            Some(SshFailure::HostKeyChanged {
                host: "jump.example.com".into()
            })
        );
        assert_eq!(
            through(
                "deploy@jump.example.com",
                "channel 0: open failed: connect failed: Connection refused\nstdio forwarding failed\nConnection closed by UNKNOWN port 65535\n",
            ),
            Some(SshFailure::Refused {
                host: host(),
                port: 22
            })
        );
    }

    #[test]
    fn lost_connection() {
        for stderr in [
            "client_loop: send disconnect: Broken pipe\r\n",
            "Connection to server.example.com closed by remote host.\n",
            "Timeout, server server.example.com not responding.\n",
        ] {
            assert_eq!(
                classify(255, stderr),
                Some(SshFailure::ConnectionLost { host: host() }),
                "{stderr}"
            );
        }
    }

    #[test]
    fn missing_remote_command() {
        let missing = |what: &str| {
            Some(SshFailure::RemoteCommandMissing {
                what: what.into(),
                host: host(),
            })
        };
        assert_eq!(
            classify(127, fixture!("missing-bin")),
            missing("/home/deploy/.local/bin/nosuch-alphagsm")
        );
        assert_eq!(
            classify(127, "bash: line 1: alphagsm: command not found\n"),
            missing("alphagsm")
        );
        assert_eq!(
            classify(127, "sh: 1: alphagsm: not found\n"),
            missing("alphagsm")
        );
        assert_eq!(
            classify(
                127,
                "/usr/bin/env: \u{2018}python3\u{2019}: No such file or directory\n"
            ),
            missing("python3")
        );
    }

    #[test]
    fn missing_data_folder() {
        assert_eq!(
            classify(
                2,
                "ls: cannot access '.alphagsm/conf': No such file or directory\n"
            ),
            Some(SshFailure::RemotePathMissing {
                path: ".alphagsm/conf".into()
            })
        );
        assert_eq!(
            classify(
                2,
                "ls: cannot access 'elsewhere': No such file or directory\n"
            ),
            None
        );
    }

    #[test]
    fn alphagsm_output_is_not_an_ssh_failure() {
        assert_eq!(classify(1, fixture!("unknown-server")), None);
        assert_eq!(classify(1, "Host key verification failed.\n"), None);
        assert_eq!(classify(0, fixture!("unknown-host")), None);
        assert_eq!(classify(255, "Connection refused\n"), None);
        assert_eq!(classify(255, "host key verification failed\n"), None);
        assert_eq!(classify(255, ""), None);
    }

    #[test]
    fn messages_name_the_machine_and_the_next_step() {
        let h = || "box.example.com".to_string();
        let cases = [
            (SshFailure::HostKeyUnknown { host: h() }, "box.example.com's host key isn't trusted yet. Review its fingerprint to trust it."),
            (SshFailure::HostKeyChanged { host: h() }, "box.example.com's host key has changed since you trusted it. This can mean the server was rebuilt — or that someone is intercepting the connection. Don't continue unless you expected this."),
            (SshFailure::AuthRejected { user: "deploy".into(), host: h() }, "box.example.com rejected the SSH key for deploy. Check the key or user in this machine's connection settings."),
            (SshFailure::DnsFailed { host: h() }, "Can't find box.example.com. Check the address."),
            (SshFailure::Refused { host: h(), port: 2222 }, "box.example.com refused the connection on port 2222. Is SSH running there?"),
            (SshFailure::Unreachable { host: h() }, "box.example.com can't be reached from this computer (network unreachable)."),
            (SshFailure::TimedOut { host: h() }, "box.example.com didn't respond in time. It may be offline or blocked by a firewall."),
            (SshFailure::ConnectionLost { host: h() }, "The connection to box.example.com was lost."),
            (SshFailure::RemoteCommandMissing { what: "alphagsm".into(), host: h() }, "alphagsm wasn't found on box.example.com. Set the full path in this machine's connection settings."),
            (SshFailure::RemotePathMissing { path: "srv/conf".into() }, "The AlphaGSM data folder srv/conf doesn't exist on the remote machine."),
        ];
        for (failure, message) in cases {
            assert_eq!(failure.user_message(), message);
        }
    }

    #[test]
    fn serializes_with_a_kebab_case_kind() {
        assert_eq!(
            serde_json::to_value(SshFailure::HostKeyUnknown { host: host() }).unwrap(),
            serde_json::json!({"kind": "host-key-unknown", "host": "server.example.com"})
        );
        assert_eq!(
            serde_json::to_value(SshFailure::ClientMissing).unwrap(),
            serde_json::json!({"kind": "client-missing"})
        );
    }
}
