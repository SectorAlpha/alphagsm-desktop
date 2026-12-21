//! Own the whole helper tree before its first instruction can create descendants.
//! Win32 contracts: https://learn.microsoft.com/windows/win32/procthread/job-objects
//! https://learn.microsoft.com/windows/win32/procthread/process-creation-flags
//! https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-resumethread
//! ABI declarations and constants use Microsoft's generated windows-sys bindings:
//! https://github.com/microsoft/windows-rs
use std::ffi::c_void;
use std::io;
use std::mem::{offset_of, size_of};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::process::{Child, Command};
use std::ptr;
use std::thread::JoinHandle;
use windows_sys::Win32::Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, THREADENTRY32, TH32CS_SNAPTHREAD,
};
use windows_sys::Win32::System::IO::CancelSynchronousIo;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetProcessIdOfThread, OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    THREAD_QUERY_LIMITED_INFORMATION, THREAD_SUSPEND_RESUME,
};

// The handle is neither named nor inheritable. Dropping its only owner kills every
// associated process, even when the original parent process has already exited.
pub(super) struct OwnedJob { handle: OwnedHandle }
impl OwnedJob {
    fn create() -> io::Result<Self> {
        // SAFETY: null attributes/name request an unnamed, noninheritable job.
        let raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if raw.is_null() { return Err(io::Error::last_os_error()); }
        // SAFETY: a successful CreateJobObjectW transfers one owned kernel handle.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut information = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        // Deliberately omit both BREAKAWAY flags: descendants must remain owned.
        information.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the generated binding supplies the Win32 ABI layout and size.
        if unsafe { SetInformationJobObject(handle.as_raw_handle(), JobObjectExtendedLimitInformation,
            &information as *const _ as *const c_void, size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { handle })
    }
}

pub(super) fn spawn(command: &mut Command) -> io::Result<(Child, OwnedJob)> {
    let job = OwnedJob::create()?;
    // Assignment after an ordinary spawn races a fast child creating descendants.
    // Keep the primary thread suspended until job ownership has been established.
    command.creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW);
    let mut child = command.spawn()?;
    // SAFETY: both borrowed handles remain open for the duration of the call.
    if unsafe { AssignProcessToJobObject(job.handle.as_raw_handle(), child.as_raw_handle()) } == 0 {
        let failure = io::Error::last_os_error();
        // Fail closed while the process is still suspended; never run unowned.
        let _ = child.kill(); let _ = child.wait();
        return Err(failure);
    }
    if let Err(failure) = resume_primary_thread(child.id()) {
        drop(job);
        let _ = child.kill(); let _ = child.wait();
        return Err(failure);
    }
    Ok((child, job))
}

fn resume_primary_thread(process_id: u32) -> io::Result<()> {
    // std::process::Child retains the process handle, but not PROCESS_INFORMATION's
    // primary-thread handle. A never-resumed process must have exactly one thread.
    // https://learn.microsoft.com/windows/win32/api/tlhelp32/nf-tlhelp32-thread32first
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if raw == INVALID_HANDLE_VALUE { return Err(io::Error::last_os_error()); }
    // SAFETY: a valid snapshot transfers one owned handle, closed on every path.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut entry = THREADENTRY32 { dwSize: size_of::<THREADENTRY32>() as u32, ..Default::default() };
    if unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) } == 0 { return Err(io::Error::last_os_error()); }
    let mut thread_id = None;
    loop {
        // Toolhelp can reduce dwSize; only inspect fields present in this snapshot.
        if (entry.dwSize as usize) < offset_of!(THREADENTRY32, th32OwnerProcessID) + size_of::<u32>() {
            return Err(io::Error::other("Incomplete control thread snapshot."));
        }
        if entry.th32OwnerProcessID == process_id && thread_id.replace(entry.th32ThreadID).is_some() {
            return Err(io::Error::other("The control primary thread is ambiguous."));
        }
        entry.dwSize = size_of::<THREADENTRY32>() as u32;
        if unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) } == 0 {
            let failure = io::Error::last_os_error();
            if failure.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) { return Err(failure); }
            break;
        }
    }
    let thread_id = thread_id.ok_or_else(|| io::Error::other("The control primary thread is unavailable."))?;
    let raw = unsafe { OpenThread(THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION, 0, thread_id) };
    if raw.is_null() { return Err(io::Error::last_os_error()); }
    // SAFETY: OpenThread returned a new owned handle; recheck its process identity.
    let thread = unsafe { OwnedHandle::from_raw_handle(raw) };
    if unsafe { GetProcessIdOfThread(thread.as_raw_handle()) } != process_id {
        return Err(io::Error::other("The control primary thread identity changed."));
    }
    // Exactly one suspension belongs to CREATE_SUSPENDED. Unexpected state fails
    // closed instead of resuming other threads or leaving a helper suspended.
    if unsafe { ResumeThread(thread.as_raw_handle()) } != 1 {
        return Err(io::Error::other("The control primary thread could not be resumed."));
    }
    Ok(())
}

pub(super) fn cancel_io(worker: &JoinHandle<()>) {
    // SAFETY: the JoinHandle owns this thread handle while we borrow it. No I/O
    // pending is normal; repeat during bounded cleanup to cover cancellation races.
    // https://learn.microsoft.com/windows/win32/api/ioapiset/nf-ioapiset-cancelsynchronousio
    unsafe { CancelSynchronousIo(worker.as_raw_handle()); }
}
