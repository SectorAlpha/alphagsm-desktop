//! One noninteractive JSON request. The deadline covers stdin and both output pipes.
use super::control_access::UNAVAILABLE;
use std::io::{self, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

#[cfg(windows)]
#[path = "control_windows_job.rs"]
mod windows_job;

const OUTPUT_LIMIT: usize = 1_048_576;
pub fn capture(command: &mut Command, input: &[u8], timeout: Duration) -> Result<Vec<u8>, String> {
    capture_inner(command, input, timeout).map_err(|_| UNAVAILABLE.into())
}

#[derive(Debug, PartialEq, Eq)]
enum CaptureFailure { Request, Cleanup }

fn capture_inner(command: &mut Command, input: &[u8], timeout: Duration) -> Result<Vec<u8>, CaptureFailure> {
    if input.len() > 65_536 { return Err(CaptureFailure::Request); }
    let deadline = Instant::now() + timeout;
    super::runtime_paths::configure_background_command(command);
    #[cfg(unix)] {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    let (mut child, job) = windows_job::spawn(command).map_err(|_| CaptureFailure::Request)?;
    #[cfg(not(windows))]
    let mut child = command.spawn().map_err(|_| CaptureFailure::Request)?;
    let (sender, receiver) = std::sync::mpsc::channel();
    let stopped = Arc::new(AtomicBool::new(false));
    let mut workers = Vec::with_capacity(3);
    let mut stdin = child.stdin.take().expect("piped control input");
    let input = input.to_vec();
    let writer = sender.clone();
    let stop_writer = stopped.clone();
    workers.push(std::thread::spawn(move || {
        let result = write_request(&mut stdin, &input, &stop_writer).map(|_| Vec::new());
        drop(stdin); // EOF is required even when the helper reads the entire input.
        let _ = writer.send((2usize, result));
    }));
    let pipes: Vec<Box<dyn Read + Send>> = vec![Box::new(child.stdout.take().expect("piped control output")), Box::new(child.stderr.take().expect("piped control errors"))];
    for (index, pipe) in pipes.into_iter().enumerate() {
        let sender = sender.clone();
        let stop_reader = stopped.clone();
        workers.push(std::thread::spawn(move || {
            let result = read_bounded(pipe, &stop_reader);
            let _ = sender.send((index, result));
        }));
    }
    drop(sender);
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
                #[cfg(windows)]
                drop(job); // Also remove descendants which already closed their pipes.
                if !finish_workers(workers, &stopped) { return Err(CaptureFailure::Cleanup); }
                return Ok(streams[0].take().unwrap());
            }
        }
        if Instant::now() >= deadline { break; }
        std::thread::sleep(Duration::from_millis(10));
    }
    #[cfg(windows)]
    drop(job); // Job ownership survives direct-child exit; closing it kills the full tree.
    terminate(&mut child);
    if !finish_workers(workers, &stopped) { return Err(CaptureFailure::Cleanup); }
    Err(CaptureFailure::Request)
}

fn read_bounded(mut pipe: Box<dyn Read + Send>, stopped: &AtomicBool) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 8192];
    while bytes.len() <= OUTPUT_LIMIT {
        if stopped.load(Ordering::Acquire) { return Err(io::ErrorKind::Interrupted.into()); }
        let capacity = buffer.len().min(OUTPUT_LIMIT + 1 - bytes.len());
        match pipe.read(&mut buffer[..capacity]) {
            Ok(0) => break,
            Ok(count) => bytes.extend_from_slice(&buffer[..count]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(bytes)
}

fn write_request(writer: &mut impl Write, mut bytes: &[u8], stopped: &AtomicBool) -> io::Result<()> {
    while !bytes.is_empty() {
        if stopped.load(Ordering::Acquire) { return Err(io::ErrorKind::Interrupted.into()); }
        match writer.write(bytes) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(count) => bytes = &bytes[count..],
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn finish_workers(workers: Vec<JoinHandle<()>>, stopped: &AtomicBool) -> bool {
    stopped.store(true, Ordering::Release);
    let deadline = Instant::now() + Duration::from_secs(1);
    while workers.iter().any(|worker| !worker.is_finished()) {
        #[cfg(windows)]
        for worker in &workers {
            if !worker.is_finished() { windows_job::cancel_io(worker); }
        }
        if Instant::now() >= deadline { return false; }
        std::thread::sleep(Duration::from_millis(5));
    }
    // Join only after the threads have finished: cleanup has its own fixed bound.
    workers.into_iter().fold(true, |ok, worker| worker.join().is_ok() && ok)
}
fn terminate(child: &mut Child) {
    #[cfg(unix)] unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
    let _ = child.kill(); let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(windows)]
    fn windows_parent_exit_does_not_leave_pipe_holding_descendant_or_io_workers() {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use std::ffi::c_void;
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
            fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
            fn TerminateProcess(handle: *mut c_void, exit_code: u32) -> i32;
        }
        struct FixtureChild(OwnedHandle);
        impl Drop for FixtureChild {
            fn drop(&mut self) { unsafe { TerminateProcess(self.0.as_raw_handle(), 1); } }
        }
        fn parent_exited(pid: u32) -> bool {
            let raw = unsafe { OpenProcess(0x0010_0000, 0, pid) }; // SYNCHRONIZE
            if raw.is_null() {
                assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(87));
                return true;
            }
            let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
            unsafe { WaitForSingleObject(handle.as_raw_handle(), 0) == 0 }
        }
        fn read_pid(path: &std::path::Path, deadline: Instant) -> u32 {
            loop {
                if let Some(pid) = std::fs::read_to_string(path).ok().and_then(|value| value.trim().parse().ok()) { return pid; }
                assert!(Instant::now() < deadline, "fixture process id was not published");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("alphagsm-control-job-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("child.ps1"), "[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'child-ready'), $PID.ToString())\n[Console]::Out.Write('held stdout')\n[Console]::Error.Write('held stderr')\nStart-Sleep -Seconds 60\n").unwrap();
        std::fs::write(root.join("parent.ps1"), r#"
$null = [Console]::In.ReadToEnd()
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'parent-pid'), $PID.ToString())
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = (Get-Process -Id $PID).Path
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + (Join-Path $PSScriptRoot 'child.ps1') + '"'
$child = [System.Diagnostics.Process]::Start($start)
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'child-pid'), $child.Id.ToString())
$deadline = [DateTime]::UtcNow.AddSeconds(8)
while (!(Test-Path (Join-Path $PSScriptRoot 'child-ready'))) {
    if ([DateTime]::UtcNow -gt $deadline) { exit 2 }
    Start-Sleep -Milliseconds 20
}
exit 0
"#).unwrap();
        let path = root.join("parent.ps1");
        let (sender, receiver) = std::sync::mpsc::channel();
        let capture_thread = std::thread::spawn(move || {
            let mut command = Command::new("powershell.exe");
            command.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]).arg(path);
            let _ = sender.send(capture_inner(&mut command, b"{}\n", Duration::from_secs(20)));
        });
        let ready_deadline = Instant::now() + Duration::from_secs(12);
        while !(root.join("child-ready").exists() && root.join("child-pid").exists() && root.join("parent-pid").exists()) {
            assert!(Instant::now() < ready_deadline, "PowerShell fixture did not start its descendant");
            assert!(matches!(receiver.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)), "capture returned before the pipe-holding fixture started");
            std::thread::sleep(Duration::from_millis(20));
        }
        let child_pid = read_pid(&root.join("child-pid"), ready_deadline);
        let raw = unsafe { OpenProcess(0x0010_0001, 0, child_pid) }; // SYNCHRONIZE | PROCESS_TERMINATE
        assert!(!raw.is_null());
        let descendant = FixtureChild(unsafe { OwnedHandle::from_raw_handle(raw) });
        let parent_pid = read_pid(&root.join("parent-pid"), ready_deadline);
        while !parent_exited(parent_pid) {
            assert!(Instant::now() < ready_deadline, "fixture parent did not exit before capture timed out");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(unsafe { WaitForSingleObject(descendant.0.as_raw_handle(), 0) }, 258, "descendant must still hold inherited pipes after parent exit");
        assert!(matches!(receiver.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)), "inherited pipes must keep capture pending after its direct child exits");
        // Request failure (rather than incomplete cleanup) proves every owned I/O worker joined.
        assert_eq!(receiver.recv_timeout(Duration::from_secs(25)).unwrap(), Err(CaptureFailure::Request));
        assert_eq!(unsafe { WaitForSingleObject(descendant.0.as_raw_handle(), 2000) }, 0, "owned job must terminate the descendant even after its parent exits");
        capture_thread.join().unwrap();
        drop(descendant);
        let _ = std::fs::remove_dir_all(root);
    }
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
