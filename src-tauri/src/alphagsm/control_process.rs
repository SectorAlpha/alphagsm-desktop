//! One noninteractive JSON request. The deadline covers stdin and both output pipes.
use super::control_access::UNAVAILABLE;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const OUTPUT_LIMIT: usize = 1_048_576;
pub fn capture(command: &mut Command, input: &[u8], timeout: Duration) -> Result<Vec<u8>, String> {
    if input.len() > 65_536 { return Err(UNAVAILABLE.into()); }
    super::runtime_paths::configure_background_command(command);
    #[cfg(unix)] {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|_| UNAVAILABLE)?;
    let (sender, receiver) = std::sync::mpsc::channel();
    let mut stdin = child.stdin.take().expect("piped control input");
    let input = input.to_vec();
    let writer = sender.clone();
    std::thread::spawn(move || {
        let result = stdin.write_all(&input).map(|_| Vec::new());
        drop(stdin); // EOF is required even when the helper reads the entire input.
        let _ = writer.send((2usize, result));
    });
    let pipes: Vec<Box<dyn Read + Send>> = vec![Box::new(child.stdout.take().expect("piped control output")), Box::new(child.stderr.take().expect("piped control errors"))];
    for (index, pipe) in pipes.into_iter().enumerate() {
        let sender = sender.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let result = pipe.take(OUTPUT_LIMIT as u64 + 1).read_to_end(&mut bytes).map(|_| bytes);
            let _ = sender.send((index, result));
        });
    }
    drop(sender);
    let deadline = Instant::now() + timeout;
    let mut streams: [Option<Vec<u8>>; 3] = [None, None, None];
    let mut status = None;
    loop {
        match receiver.try_recv() {
            Ok((index, Ok(bytes))) if bytes.len() <= OUTPUT_LIMIT => streams[index] = Some(bytes),
            Ok(_) => break,
            Err(_) => {},
        }
        if status.is_none() {
            match child.try_wait() { Ok(result) => status = result, Err(_) => break }
        }
        if let Some(status) = status {
            if streams.iter().all(Option::is_some) {
                // CLI may exit nonzero for a structured denial; parse the envelope upstream.
                let _ = status;
                return Ok(streams[0].take().unwrap());
            }
        }
        if Instant::now() >= deadline { break; }
        std::thread::sleep(Duration::from_millis(10));
    }
    terminate(&mut child);
    Err(UNAVAILABLE.into())
}
fn terminate(child: &mut Child) {
    #[cfg(unix)] unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
    #[cfg(windows)] {
        let mut cleanup = Command::new("taskkill");
        super::runtime_paths::configure_background_command(&mut cleanup);
        if let Ok(mut process) = cleanup.args(["/F", "/T", "/PID", &child.id().to_string()])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
            let deadline = Instant::now() + Duration::from_millis(250);
            while matches!(process.try_wait(), Ok(None)) && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(10)); }
            let _ = process.kill(); let _ = process.wait();
        }
    }
    let _ = child.kill(); let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(windows)]
    fn windows_stdin_is_delivered_with_eof_and_errors_are_not_returned() {
        let mut command = Command::new("powershell.exe");
        command.args(["-NoProfile", "-NonInteractive", "-Command",
            "[Console]::Out.Write([Console]::In.ReadToEnd()); [Console]::Error.Write('private error')"]);
        assert_eq!(capture(&mut command, b"{\"ok\":true}\n", Duration::from_secs(15)).unwrap(), b"{\"ok\":true}\n");
    }
    #[test]
    #[cfg(windows)]
    fn windows_hung_child_is_deadline_bounded() {
        let mut command = Command::new("powershell.exe");
        command.args(["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 60"]);
        let start = Instant::now();
        assert_eq!(capture(&mut command, b"{}\n", Duration::from_millis(250)).unwrap_err(), UNAVAILABLE);
        assert!(start.elapsed() < Duration::from_secs(5));
    }
    #[test]
    #[cfg(unix)]
    fn stdin_is_delivered_then_closed_and_stderr_is_never_returned() {
        let mut command = Command::new("sh");
        command.args(["-c", "cat; printf secret >&2"]);
        assert_eq!(capture(&mut command, b"{\"ok\":true}\n", Duration::from_secs(2)).unwrap(), b"{\"ok\":true}\n");
    }
    #[test]
    #[cfg(unix)]
    fn nonreading_stdin_and_pipe_holding_descendants_are_deadline_bounded() {
        for script in ["sleep 60", "sleep 60 & exit 0"] {
            let mut command = Command::new("sh"); command.args(["-c", script]);
            let start = Instant::now();
            assert_eq!(capture(&mut command, &vec![b'x'; 65_536], Duration::from_millis(100)).unwrap_err(), UNAVAILABLE);
            assert!(start.elapsed() < Duration::from_secs(2));
        }
    }
    #[test]
    #[cfg(unix)]
    fn excessive_output_is_rejected_without_returning_a_partial_body() {
        let mut command = Command::new("sh"); command.args(["-c", "head -c 1048577 /dev/zero"]);
        assert_eq!(capture(&mut command, b"{}\n", Duration::from_secs(2)).unwrap_err(), UNAVAILABLE);
    }
}
