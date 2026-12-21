//! Own the whole helper tree before its first instruction can create descendants.
//! Win32 contracts: https://learn.microsoft.com/windows/win32/procthread/job-objects
//! https://learn.microsoft.com/windows/win32/procthread/process-creation-flags
//! https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-resumethread
use std::ffi::c_void;
use std::io;
use std::mem::size_of;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::process::{Child, Command};
use std::ptr;
use std::thread::JoinHandle;

type Handle = *mut c_void;
const CREATE_SUSPENDED: u32 = 0x0000_0004;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
const TH32CS_SNAPTHREAD: u32 = 0x0000_0004;
const THREAD_SUSPEND_RESUME: u32 = 0x0000_0002;
const THREAD_QUERY_LIMITED_INFORMATION: u32 = 0x0000_0800;
const ERROR_NO_MORE_FILES: i32 = 18;

#[repr(C)]
#[derive(Default)]
struct BasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}
#[repr(C)]
#[derive(Default)]
struct IoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}
#[repr(C)]
#[derive(Default)]
struct ExtendedLimitInformation {
    basic_limit_information: BasicLimitInformation,
    io_info: IoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}
#[repr(C)]
#[derive(Default)]
struct ThreadEntry {
    size: u32,
    usage: u32,
    thread_id: u32,
    owner_process_id: u32,
    base_priority: i32,
    delta_priority: i32,
    flags: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> Handle;
    fn SetInformationJobObject(job: Handle, class: i32, information: *const c_void, length: u32) -> i32;
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> Handle;
    fn Thread32First(snapshot: Handle, entry: *mut ThreadEntry) -> i32;
    fn Thread32Next(snapshot: Handle, entry: *mut ThreadEntry) -> i32;
    fn OpenThread(access: u32, inherit: i32, thread_id: u32) -> Handle;
    fn GetProcessIdOfThread(thread: Handle) -> u32;
    fn ResumeThread(thread: Handle) -> u32;
    fn CancelSynchronousIo(thread: Handle) -> i32;
}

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
        let mut information = ExtendedLimitInformation::default();
        // Deliberately omit both BREAKAWAY flags: descendants must remain owned.
        information.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: repr(C) structures match the documented Win32 layout and size.
        if unsafe { SetInformationJobObject(handle.as_raw_handle(), JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            &information as *const _ as *const c_void, size_of::<ExtendedLimitInformation>() as u32) } == 0 {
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
    if raw == -1isize as Handle { return Err(io::Error::last_os_error()); }
    // SAFETY: a valid snapshot transfers one owned handle, closed on every path.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut entry = ThreadEntry { size: size_of::<ThreadEntry>() as u32, ..Default::default() };
    if unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) } == 0 { return Err(io::Error::last_os_error()); }
    let mut thread_id = None;
    loop {
        // Toolhelp can reduce dwSize. The process-id field ends at byte 16.
        if entry.size < 16 { return Err(io::Error::other("Incomplete control thread snapshot.")); }
        if entry.owner_process_id == process_id && thread_id.replace(entry.thread_id).is_some() {
            return Err(io::Error::other("The control primary thread is ambiguous."));
        }
        entry.size = size_of::<ThreadEntry>() as u32;
        if unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) } == 0 {
            let failure = io::Error::last_os_error();
            if failure.raw_os_error() != Some(ERROR_NO_MORE_FILES) { return Err(failure); }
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
