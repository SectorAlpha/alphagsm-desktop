//! Inspect the x86 VC++2010 SP1 runtime without loading foreign-architecture DLLs.
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub const MIN_VERSION: [u16; 4] = [10, 0, 40219, 325];
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeState {
    Ready,
    Missing,
    Unverified,
}

pub fn lock_support_setup(base: &Path) -> Result<std::fs::File, String> {
    std::fs::create_dir_all(base)
        .map_err(|_| "The Windows support setup location could not be prepared.")?;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(base.join(".terraria-windows-support.lock"))
        .map_err(|_| "The Windows support setup lock could not be opened.")?;
    file.try_lock().map_err(|_| "Windows support setup is already running in another window. Finish it, then check support again.")?;
    // Persistent inode: dropping the handle/crashing releases ownership. Never
    // delete a lock file while another desktop instance may be using it.
    Ok(file)
}

pub fn restart_pending(stored_boot: &str, current_boot: Option<&str>) -> bool {
    let valid = |value: &str| {
        !value.is_empty() && value.len() <= 32 && value.bytes().all(|byte| byte.is_ascii_digit())
    };
    let stored_boot = stored_boot.trim();
    !valid(stored_boot)
        || current_boot
            .filter(|value| valid(value))
            .is_none_or(|current| current == stored_boot)
}

pub fn inspect_directory(
    directory: &Path,
    version: impl Fn(&Path) -> Option<[u16; 4]>,
) -> RuntimeState {
    inspect_files(
        directory,
        &[("msvcr100.dll", MIN_VERSION), ("msvcp100.dll", MIN_VERSION)],
        version,
    )
}

pub fn inspect_directx_directory(
    directory: &Path,
    version: impl Fn(&Path) -> Option<[u16; 4]>,
) -> RuntimeState {
    inspect_files(
        directory,
        &[
            ("d3dx9_41.dll", [9, 26, 952, 2844]),
            ("X3DAudio1_7.dll", [9, 28, 1886, 0]),
        ],
        version,
    )
}

fn inspect_files(
    directory: &Path,
    required: &[(&str, [u16; 4])],
    version: impl Fn(&Path) -> Option<[u16; 4]>,
) -> RuntimeState {
    let files: Vec<_> = required
        .iter()
        .map(|(name, minimum)| (directory.join(name), minimum))
        .collect();
    for (file, _) in &files {
        match file.try_exists() {
            Ok(false) => return RuntimeState::Missing,
            Err(_) => return RuntimeState::Unverified,
            _ => {}
        }
    }
    for (file, minimum) in &files {
        let Some(version) = version(file) else {
            return RuntimeState::Unverified;
        };
        if pe_machine(file) != Some(0x14c) || version[..2] != minimum[..2] || version < **minimum {
            return RuntimeState::Unverified;
        }
    }
    RuntimeState::Ready
}

fn pe_machine(path: &Path) -> Option<u16> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut header = [0u8; 64];
    file.read_exact(&mut header).ok()?;
    if &header[..2] != b"MZ" {
        return None;
    }
    let offset = u32::from_le_bytes(header[60..64].try_into().ok()?) as u64;
    if offset > 1024 * 1024 {
        return None;
    }
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut coff = [0u8; 6];
    file.read_exact(&mut coff).ok()?;
    (&coff[..4] == b"PE\0\0").then(|| u16::from_le_bytes([coff[4], coff[5]]))
}

#[cfg(windows)]
pub fn inspect_native() -> RuntimeState {
    native_directory()
        .map(|directory| inspect_directory(&directory, file_version))
        .unwrap_or(RuntimeState::Unverified)
}

#[cfg(windows)]
fn native_directory() -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemWindowsDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }
    let mut buffer = vec![0u16; 32768];
    let size =
        unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if size == 0 || size >= buffer.len() {
        return None;
    }
    let directory =
        std::path::PathBuf::from(std::ffi::OsString::from_wide(&buffer[..size])).join("SysWOW64");
    Some(directory)
}

#[cfg(not(windows))]
pub fn inspect_native() -> RuntimeState {
    RuntimeState::Unverified
}

#[cfg(windows)]
pub fn inspect_directx_native() -> RuntimeState {
    native_directory()
        .map(|directory| inspect_directx_directory(&directory, file_version))
        .unwrap_or(RuntimeState::Unverified)
}
#[cfg(not(windows))]
pub fn inspect_directx_native() -> RuntimeState {
    RuntimeState::Unverified
}

#[cfg(windows)]
fn file_version(path: &Path) -> Option<[u16; 4]> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "version")]
    extern "system" {
        fn GetFileVersionInfoSizeW(path: *const u16, handle: *mut u32) -> u32;
        fn GetFileVersionInfoW(
            path: *const u16,
            handle: u32,
            size: u32,
            data: *mut std::ffi::c_void,
        ) -> i32;
        fn VerQueryValueW(
            data: *const std::ffi::c_void,
            sub_block: *const u16,
            value: *mut *mut std::ffi::c_void,
            size: *mut u32,
        ) -> i32;
    }
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut ignored = 0;
    let size = unsafe { GetFileVersionInfoSizeW(path.as_ptr(), &mut ignored) };
    if size == 0 || size > 65536 {
        return None;
    }
    let mut bytes = vec![0u8; size as usize];
    if unsafe { GetFileVersionInfoW(path.as_ptr(), 0, size, bytes.as_mut_ptr().cast()) } == 0 {
        return None;
    }
    let mut value = std::ptr::null_mut();
    let mut length = 0;
    if unsafe {
        VerQueryValueW(
            bytes.as_ptr().cast(),
            [92u16, 0].as_ptr(),
            &mut value,
            &mut length,
        )
    } == 0
        || value.is_null()
        || length < 52
    {
        return None;
    }
    let values = value.cast::<u32>();
    if unsafe { values.read_unaligned() } != 0xfeef04bd {
        return None;
    }
    let ms = unsafe { values.add(2).read_unaligned() };
    let ls = unsafe { values.add(3).read_unaligned() };
    Some([(ms >> 16) as u16, ms as u16, (ls >> 16) as u16, ls as u16])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn fixture() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "alphagsm-vc2010-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        root
    }
    fn dll(path: &Path, machine: u16) {
        let mut data = vec![0; 128];
        data[..2].copy_from_slice(b"MZ");
        data[60..64].copy_from_slice(&64u32.to_le_bytes());
        data[64..68].copy_from_slice(b"PE\0\0");
        data[68..70].copy_from_slice(&machine.to_le_bytes());
        fs::write(path, data).unwrap();
    }
    #[test]
    fn requires_both_x86_dlls_at_the_exact_runtime_generation_and_security_baseline() {
        let root = fixture();
        assert_eq!(
            inspect_directory(&root, |_| Some(MIN_VERSION)),
            RuntimeState::Missing
        );
        dll(&root.join("msvcr100.dll"), 0x14c);
        assert_eq!(
            inspect_directory(&root, |_| Some(MIN_VERSION)),
            RuntimeState::Missing
        );
        dll(&root.join("msvcp100.dll"), 0x14c);
        assert_eq!(
            inspect_directory(&root, |_| Some(MIN_VERSION)),
            RuntimeState::Ready
        );
        for version in [
            [10, 0, 40219, 1],
            [10, 0, 30319, 1],
            [14, 0, 40219, 325],
            [9, 0, 40219, 325],
        ] {
            assert_eq!(
                inspect_directory(&root, |_| Some(version)),
                RuntimeState::Unverified
            );
        }
        assert_eq!(
            inspect_directory(&root, |_| Some([10, 0, 40219, 473])),
            RuntimeState::Ready
        );
        assert_eq!(inspect_directory(&root, |_| None), RuntimeState::Unverified);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn x64_or_malformed_dll_never_satisfies_the_x86_game() {
        let root = fixture();
        for machine in [0x8664, 0xaa64] {
            dll(&root.join("msvcr100.dll"), machine);
            dll(&root.join("msvcp100.dll"), 0x14c);
            assert_eq!(
                inspect_directory(&root, |_| Some(MIN_VERSION)),
                RuntimeState::Unverified
            );
        }
        fs::write(root.join("msvcr100.dll"), "not a DLL").unwrap();
        assert_eq!(
            inspect_directory(&root, |_| Some(MIN_VERSION)),
            RuntimeState::Unverified
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn pending_restart_only_clears_after_a_different_verified_boot() {
        assert!(restart_pending(
            "639320000000000000",
            Some("639320000000000000")
        ));
        assert!(restart_pending("639320000000000000", None));
        assert!(restart_pending(
            "invalid marker",
            Some("639320000000000001")
        ));
        assert!(restart_pending("639320000000000000", Some("")));
        assert!(!restart_pending(
            "639320000000000000",
            Some("639320000000000001")
        ));
    }
    #[test]
    fn support_installations_exclude_other_app_instances_and_release_after_exit() {
        let root = fixture();
        let first = lock_support_setup(&root).unwrap();
        assert!(lock_support_setup(&root).is_err());
        drop(first);
        let next = lock_support_setup(&root).unwrap();
        drop(next);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn directx_requires_both_named_x86_libraries_and_their_legacy_versions() {
        let root = fixture();
        assert_eq!(
            inspect_directx_directory(&root, |_| Some([9, 26, 952, 2844])),
            RuntimeState::Missing
        );
        dll(&root.join("d3dx9_41.dll"), 0x14c);
        dll(&root.join("X3DAudio1_7.dll"), 0x14c);
        let versions = |path: &Path| {
            if path.file_name().unwrap() == "d3dx9_41.dll" {
                Some([9, 26, 952, 2844])
            } else {
                Some([9, 28, 1886, 0])
            }
        };
        assert_eq!(
            inspect_directx_directory(&root, versions),
            RuntimeState::Ready
        );
        assert_eq!(
            inspect_directx_directory(&root, |_| Some([12, 0, 0, 0])),
            RuntimeState::Unverified
        );
        dll(&root.join("X3DAudio1_7.dll"), 0x8664);
        assert_eq!(
            inspect_directx_directory(&root, versions),
            RuntimeState::Unverified
        );
        fs::remove_dir_all(root).unwrap();
    }
}
