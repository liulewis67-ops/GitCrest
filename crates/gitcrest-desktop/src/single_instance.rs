#[cfg(unix)]
use std::{io::Read, path::PathBuf};
use std::{
    io::Write,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

use serde_json::{Value, json};

const MAX_IPC_PAYLOAD_BYTES: usize = 64 * 1024;
const FORWARD_RETRY_ATTEMPTS: usize = 40;
const FORWARD_RETRY_DELAY: Duration = Duration::from_millis(25);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecondInstancePayload {
    pub args: Vec<String>,
    pub cwd: String,
}

impl SecondInstancePayload {
    pub fn current(args: Vec<String>) -> Self {
        let cwd = std::env::current_dir()
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_default();
        Self { args, cwd }
    }

    pub fn to_json_line(&self) -> Vec<u8> {
        let mut line = json!({
            "args": self.args,
            "cwd": self.cwd,
        })
        .to_string();
        line.push('\n');
        line.into_bytes()
    }

    pub fn from_json_bytes(bytes: &[u8]) -> Option<Self> {
        let text = std::str::from_utf8(bytes).ok()?;
        let first_line = text.lines().next()?.trim();
        if first_line.is_empty() {
            return None;
        }
        let val: Value = serde_json::from_str(first_line).ok()?;
        let args = val
            .get("args")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let cwd = val
            .get("cwd")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        Some(Self { args, cwd })
    }

    /// Resolve the first positional repository path argument against `cwd` if relative.
    pub fn resolve_repo_path(&self) -> Option<String> {
        resolve_cli_repo_arg(&self.args, &self.cwd)
    }
}

/// Extract and normalize the first positional repository path from CLI arguments.
pub fn resolve_cli_repo_arg(args: &[String], cwd: &str) -> Option<String> {
    let raw = args
        .iter()
        .map(|s| s.trim())
        .find(|arg| !arg.is_empty() && !arg.starts_with('-'))?;
    let candidate = Path::new(raw);
    if candidate.is_absolute() || cwd.trim().is_empty() {
        Some(raw.to_owned())
    } else {
        Some(
            Path::new(cwd)
                .join(candidate)
                .to_string_lossy()
                .into_owned(),
        )
    }
}

/// Compute a stable 64-bit FNV-1a hex key scoped to the app ID and target database path.
/// Same profile/DB => identical lock key; isolated `--db` / test profiles => separate lock key.
pub fn instance_key_for_db(app_id: &str, db_path: &Path) -> String {
    let normalized = db_path
        .canonicalize()
        .unwrap_or_else(|_| db_path.to_path_buf())
        .to_string_lossy()
        .into_owned();
    #[cfg(windows)]
    let normalized = normalized.replace('/', "\\").to_ascii_lowercase();

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in app_id
        .as_bytes()
        .iter()
        .chain(b"::".iter())
        .chain(normalized.as_bytes().iter())
    {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

pub enum SingleInstanceOutcome {
    /// This process is the primary instance and owns the OS lock until the guard is dropped.
    Primary(SingleInstanceGuard),
    /// Another instance is already running; our launch payload was forwarded to it.
    ForwardedToExisting,
}

pub struct SingleInstanceGuard {
    stop_flag: Arc<AtomicBool>,
    wake_target: WakeTarget,
    listener_thread: Option<JoinHandle<()>>,
    _os_lock: OsLockHandle,
}

impl SingleInstanceGuard {
    /// Attempt to become the single primary desktop instance for `db_path`.
    /// If another instance is already running, forwards `payload` to it and returns
    /// `SingleInstanceOutcome::ForwardedToExisting`.
    pub fn acquire<F>(
        app_id: &str,
        db_path: &Path,
        payload: &SecondInstancePayload,
        on_second_instance: F,
    ) -> SingleInstanceOutcome
    where
        F: Fn(SecondInstancePayload) + Send + 'static,
    {
        let key = instance_key_for_db(app_id, db_path);
        acquire_platform(&key, db_path, payload, Box::new(on_second_instance))
    }
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Release);
        self.wake_target.wake();
        if let Some(handle) = self.listener_thread.take() {
            let _ = handle.join();
        }
        self.wake_target.cleanup();
    }
}

// =============================================================================
// Windows: Named Kernel Mutex + Named Pipe IPC + AllowSetForegroundWindow
// =============================================================================

#[cfg(windows)]
struct OsLockHandle {
    mutex_handle: isize,
}

#[cfg(windows)]
impl Drop for OsLockHandle {
    fn drop(&mut self) {
        if self.mutex_handle != 0 {
            unsafe {
                win32::ReleaseMutex(self.mutex_handle);
                win32::CloseHandle(self.mutex_handle);
            }
            self.mutex_handle = 0;
        }
    }
}

#[cfg(windows)]
struct WakeTarget {
    pipe_path: String,
}

#[cfg(windows)]
impl WakeTarget {
    fn wake(&self) {
        let _ = std::fs::OpenOptions::new()
            .write(true)
            .open(&self.pipe_path);
    }

    fn cleanup(&self) {}
}

#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;

    pub const ERROR_ALREADY_EXISTS: u32 = 183;
    pub const ERROR_PIPE_CONNECTED: u32 = 535;
    pub const INVALID_HANDLE_VALUE: isize = -1;
    pub const PIPE_ACCESS_INBOUND: u32 = 0x0000_0001;
    pub const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
    pub const PIPE_READMODE_BYTE: u32 = 0x0000_0000;
    pub const PIPE_WAIT: u32 = 0x0000_0000;
    pub const PIPE_UNLIMITED_INSTANCES: u32 = 255;
    pub const ASFW_ANY: u32 = 0xFFFF_FFFF;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        pub fn CreateMutexW(
            lp_mutex_attributes: *mut c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> isize;
        pub fn ReleaseMutex(h_mutex: isize) -> i32;
        pub fn CloseHandle(h_object: isize) -> i32;
        pub fn GetLastError() -> u32;
        pub fn CreateNamedPipeW(
            lp_name: *const u16,
            dw_open_mode: u32,
            dw_pipe_mode: u32,
            n_max_instances: u32,
            n_out_buffer_size: u32,
            n_in_buffer_size: u32,
            n_default_time_out: u32,
            lp_security_attributes: *mut c_void,
        ) -> isize;
        pub fn ConnectNamedPipe(h_named_pipe: isize, lp_overlapped: *mut c_void) -> i32;
        pub fn DisconnectNamedPipe(h_named_pipe: isize) -> i32;
        pub fn ReadFile(
            h_file: isize,
            lp_buffer: *mut u8,
            n_number_of_bytes_to_read: u32,
            lp_number_of_bytes_read: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn AllowSetForegroundWindow(dw_process_id: u32) -> i32;
    }

    pub fn to_wide(s: &str) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }
}

#[cfg(windows)]
fn forward_to_pipe(pipe_path: &str, payload: &SecondInstancePayload) -> bool {
    let bytes = payload.to_json_line();
    for _ in 0..FORWARD_RETRY_ATTEMPTS {
        match std::fs::OpenOptions::new().write(true).open(pipe_path) {
            Ok(mut pipe) => {
                let ok = pipe.write_all(&bytes).and_then(|()| pipe.flush()).is_ok();
                if ok {
                    return true;
                }
            }
            Err(_) => {
                thread::sleep(FORWARD_RETRY_DELAY);
            }
        }
    }
    false
}

#[cfg(windows)]
fn acquire_platform(
    key: &str,
    _db_path: &Path,
    payload: &SecondInstancePayload,
    on_second_instance: Box<dyn Fn(SecondInstancePayload) + Send + 'static>,
) -> SingleInstanceOutcome {
    let mutex_name = format!("Local\\GitCrest.SingleInstance.{key}");
    let pipe_path = format!("\\\\.\\pipe\\GitCrest.SingleInstance.{key}");
    let wide_mutex = win32::to_wide(&mutex_name);

    let mutex_handle = unsafe { win32::CreateMutexW(std::ptr::null_mut(), 1, wide_mutex.as_ptr()) };
    if mutex_handle == 0 {
        log::warn!(
            "Failed to create Windows single-instance mutex ({}); continuing without lock",
            std::io::Error::last_os_error()
        );
        return SingleInstanceOutcome::Primary(SingleInstanceGuard {
            stop_flag: Arc::new(AtomicBool::new(false)),
            wake_target: WakeTarget { pipe_path },
            listener_thread: None,
            _os_lock: OsLockHandle { mutex_handle: 0 },
        });
    }

    let last_err = unsafe { win32::GetLastError() };
    if last_err == win32::ERROR_ALREADY_EXISTS {
        unsafe {
            win32::CloseHandle(mutex_handle);
            // Allow the running primary instance to bring its window to the foreground.
            win32::AllowSetForegroundWindow(win32::ASFW_ANY);
        }
        let forwarded = forward_to_pipe(&pipe_path, payload);
        if !forwarded {
            log::warn!(
                "Another GitCrest instance holds mutex {mutex_name}, but IPC pipe forwarding timed out"
            );
        }
        return SingleInstanceOutcome::ForwardedToExisting;
    }

    let stop_flag = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop_flag);
    let thread_pipe_path = pipe_path.clone();

    let listener_thread = thread::Builder::new()
        .name("gitcrest-single-instance".to_owned())
        .spawn(move || {
            let wide_pipe = win32::to_wide(&thread_pipe_path);
            while !thread_stop.load(Ordering::Acquire) {
                let pipe = unsafe {
                    win32::CreateNamedPipeW(
                        wide_pipe.as_ptr(),
                        win32::PIPE_ACCESS_INBOUND,
                        win32::PIPE_TYPE_BYTE | win32::PIPE_READMODE_BYTE | win32::PIPE_WAIT,
                        win32::PIPE_UNLIMITED_INSTANCES,
                        4096,
                        4096,
                        0,
                        std::ptr::null_mut(),
                    )
                };
                if pipe == win32::INVALID_HANDLE_VALUE {
                    log::warn!(
                        "Single-instance CreateNamedPipeW failed: {}",
                        std::io::Error::last_os_error()
                    );
                    break;
                }

                let connected = unsafe {
                    let ok = win32::ConnectNamedPipe(pipe, std::ptr::null_mut());
                    ok != 0 || win32::GetLastError() == win32::ERROR_PIPE_CONNECTED
                };

                if thread_stop.load(Ordering::Acquire) {
                    unsafe {
                        win32::DisconnectNamedPipe(pipe);
                        win32::CloseHandle(pipe);
                    }
                    break;
                }

                if connected {
                    let mut buf = Vec::with_capacity(512);
                    let mut chunk = [0u8; 1024];
                    loop {
                        let mut bytes_read: u32 = 0;
                        let ok = unsafe {
                            win32::ReadFile(
                                pipe,
                                chunk.as_mut_ptr(),
                                chunk.len() as u32,
                                &mut bytes_read,
                                std::ptr::null_mut(),
                            )
                        };
                        if ok == 0 || bytes_read == 0 {
                            break;
                        }
                        let remaining = MAX_IPC_PAYLOAD_BYTES.saturating_sub(buf.len());
                        if remaining == 0 {
                            break;
                        }
                        let take = remaining.min(bytes_read as usize);
                        buf.extend_from_slice(&chunk[..take]);
                        if buf.contains(&b'\n') {
                            break;
                        }
                    }

                    unsafe {
                        win32::DisconnectNamedPipe(pipe);
                        win32::CloseHandle(pipe);
                    }

                    if !buf.is_empty()
                        && let Some(msg) = SecondInstancePayload::from_json_bytes(&buf)
                    {
                        on_second_instance(msg);
                    }
                } else {
                    unsafe {
                        win32::CloseHandle(pipe);
                    }
                }
            }
        })
        .ok();

    SingleInstanceOutcome::Primary(SingleInstanceGuard {
        stop_flag,
        wake_target: WakeTarget { pipe_path },
        listener_thread,
        _os_lock: OsLockHandle { mutex_handle },
    })
}

// =============================================================================
// macOS / Linux: flock(LOCK_EX | LOCK_NB) + Unix Domain Socket IPC
// =============================================================================

#[cfg(unix)]
struct OsLockHandle {
    _file: Option<std::fs::File>,
}

#[cfg(unix)]
struct WakeTarget {
    sock_path: PathBuf,
}

#[cfg(unix)]
impl WakeTarget {
    fn wake(&self) {
        let _ = std::os::unix::net::UnixStream::connect(&self.sock_path);
    }

    fn cleanup(&self) {
        let _ = std::fs::remove_file(&self.sock_path);
    }
}

#[cfg(unix)]
mod unix_lock {
    pub const LOCK_EX: i32 = 2;
    pub const LOCK_NB: i32 = 4;

    unsafe extern "C" {
        pub fn flock(fd: i32, operation: i32) -> i32;
    }
}

#[cfg(unix)]
fn unix_ipc_paths(key: &str, db_path: &Path) -> (PathBuf, PathBuf) {
    let base_dir = db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .unwrap_or_else(std::env::temp_dir);
    let _ = std::fs::create_dir_all(&base_dir);
    let lock_path = base_dir.join(format!(".gitcrest-instance-{key}.lock"));
    let mut sock_path = base_dir.join(format!(".gitcrest-instance-{key}.sock"));
    // Keep Unix socket path safely under macOS/Linux sun_path limits (104/108 bytes).
    if sock_path.to_string_lossy().len() > 92 {
        sock_path = std::env::temp_dir().join(format!("gitcrest-{key}.sock"));
    }
    (lock_path, sock_path)
}

#[cfg(unix)]
fn forward_to_unix_socket(sock_path: &Path, payload: &SecondInstancePayload) -> bool {
    let bytes = payload.to_json_line();
    for _ in 0..FORWARD_RETRY_ATTEMPTS {
        match std::os::unix::net::UnixStream::connect(sock_path) {
            Ok(mut stream) => {
                let ok = stream
                    .write_all(&bytes)
                    .and_then(|()| stream.flush())
                    .is_ok();
                if ok {
                    return true;
                }
            }
            Err(_) => {
                thread::sleep(FORWARD_RETRY_DELAY);
            }
        }
    }
    false
}

#[cfg(unix)]
fn acquire_platform(
    key: &str,
    db_path: &Path,
    payload: &SecondInstancePayload,
    on_second_instance: Box<dyn Fn(SecondInstancePayload) + Send + 'static>,
) -> SingleInstanceOutcome {
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixListener;

    let (lock_path, sock_path) = unix_ipc_paths(key, db_path);
    let lock_file = match std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&lock_path)
    {
        Ok(file) => file,
        Err(err) => {
            log::warn!(
                "Failed to open single-instance lock file {}: {err}; continuing without lock",
                lock_path.display()
            );
            return SingleInstanceOutcome::Primary(SingleInstanceGuard {
                stop_flag: Arc::new(AtomicBool::new(false)),
                wake_target: WakeTarget { sock_path },
                listener_thread: None,
                _os_lock: OsLockHandle { _file: None },
            });
        }
    };

    let rc = unsafe {
        unix_lock::flock(
            lock_file.as_raw_fd(),
            unix_lock::LOCK_EX | unix_lock::LOCK_NB,
        )
    };
    if rc != 0 {
        let err = std::io::Error::last_os_error();
        if err.kind() == std::io::ErrorKind::WouldBlock {
            let forwarded = forward_to_unix_socket(&sock_path, payload);
            if !forwarded {
                log::warn!(
                    "Another GitCrest instance holds {}, but Unix socket forwarding timed out",
                    lock_path.display()
                );
            }
            return SingleInstanceOutcome::ForwardedToExisting;
        }
        log::warn!(
            "flock failed on {}: {err}; continuing without lock",
            lock_path.display()
        );
        return SingleInstanceOutcome::Primary(SingleInstanceGuard {
            stop_flag: Arc::new(AtomicBool::new(false)),
            wake_target: WakeTarget { sock_path },
            listener_thread: None,
            _os_lock: OsLockHandle {
                _file: Some(lock_file),
            },
        });
    }

    // We hold the exclusive lock, so any pre-existing socket file is stale from an earlier crash.
    let _ = std::fs::remove_file(&sock_path);
    let listener = match UnixListener::bind(&sock_path) {
        Ok(listener) => listener,
        Err(err) => {
            log::warn!(
                "Failed to bind single-instance socket {}: {err}",
                sock_path.display()
            );
            return SingleInstanceOutcome::Primary(SingleInstanceGuard {
                stop_flag: Arc::new(AtomicBool::new(false)),
                wake_target: WakeTarget { sock_path },
                listener_thread: None,
                _os_lock: OsLockHandle {
                    _file: Some(lock_file),
                },
            });
        }
    };

    let stop_flag = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop_flag);
    let listener_thread = thread::Builder::new()
        .name("gitcrest-single-instance".to_owned())
        .spawn(move || {
            for incoming in listener.incoming() {
                if thread_stop.load(Ordering::Acquire) {
                    break;
                }
                let Ok(stream) = incoming else { continue };
                let mut buf = Vec::with_capacity(512);
                let _ = stream
                    .take(MAX_IPC_PAYLOAD_BYTES as u64)
                    .read_to_end(&mut buf);
                if !buf.is_empty()
                    && let Some(msg) = SecondInstancePayload::from_json_bytes(&buf)
                {
                    on_second_instance(msg);
                }
            }
        })
        .ok();

    SingleInstanceOutcome::Primary(SingleInstanceGuard {
        stop_flag,
        wake_target: WakeTarget { sock_path },
        listener_thread,
        _os_lock: OsLockHandle {
            _file: Some(lock_file),
        },
    })
}

#[cfg(test)]
mod tests {
    use std::{
        path::PathBuf,
        sync::mpsc,
        time::{Duration, SystemTime, UNIX_EPOCH},
    };

    use super::{
        SecondInstancePayload, SingleInstanceGuard, SingleInstanceOutcome, instance_key_for_db,
        resolve_cli_repo_arg,
    };

    #[test]
    fn resolves_relative_and_absolute_cli_repo_args() {
        assert_eq!(
            resolve_cli_repo_arg(&["--verbose".into(), "repo-a".into()], "/workspace/root"),
            Some(
                PathBuf::from("/workspace/root")
                    .join("repo-a")
                    .to_string_lossy()
                    .into_owned()
            )
        );
        assert_eq!(
            resolve_cli_repo_arg(&["--flag-only".into()], "/workspace"),
            None
        );
        let abs = std::env::temp_dir().to_string_lossy().into_owned();
        assert_eq!(
            resolve_cli_repo_arg(std::slice::from_ref(&abs), "/ignored"),
            Some(abs)
        );
    }

    #[test]
    fn instance_key_is_stable_and_db_scoped() {
        let a1 = instance_key_for_db(
            "com.lewis.gitcrest",
            Path::new("C:/tmp/profile-a/gitcrest.sqlite"),
        );
        let a2 = instance_key_for_db(
            "com.lewis.gitcrest",
            Path::new("C:/tmp/profile-a/gitcrest.sqlite"),
        );
        let b1 = instance_key_for_db(
            "com.lewis.gitcrest",
            Path::new("C:/tmp/profile-b/gitcrest.sqlite"),
        );
        assert_eq!(a1, a2);
        assert_ne!(a1, b1);
    }

    #[test]
    fn second_instance_detects_primary_forwards_payload_and_releases_on_drop() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "gitcrest-single-instance-test-{}-{nonce}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        let db_path = dir.join("gitcrest.sqlite");

        let (tx, rx) = mpsc::channel::<SecondInstancePayload>();
        let first_payload = SecondInstancePayload {
            args: vec![],
            cwd: dir.to_string_lossy().into_owned(),
        };
        let primary = match SingleInstanceGuard::acquire(
            "com.lewis.gitcrest.test",
            &db_path,
            &first_payload,
            move |msg| {
                let _ = tx.send(msg);
            },
        ) {
            SingleInstanceOutcome::Primary(guard) => guard,
            SingleInstanceOutcome::ForwardedToExisting => {
                panic!("first instance must become primary")
            }
        };

        let second_payload = SecondInstancePayload {
            args: vec!["sub-repo".into()],
            cwd: dir.to_string_lossy().into_owned(),
        };
        let second = SingleInstanceGuard::acquire(
            "com.lewis.gitcrest.test",
            &db_path,
            &second_payload,
            |_| {},
        );
        assert!(
            matches!(second, SingleInstanceOutcome::ForwardedToExisting),
            "second instance must forward to running primary"
        );

        let received = rx
            .recv_timeout(Duration::from_secs(3))
            .expect("primary must receive forwarded second-instance payload");
        assert_eq!(received, second_payload);
        assert_eq!(
            received.resolve_repo_path(),
            Some(dir.join("sub-repo").to_string_lossy().into_owned())
        );

        drop(primary);

        let third = SingleInstanceGuard::acquire(
            "com.lewis.gitcrest.test",
            &db_path,
            &first_payload,
            |_| {},
        );
        assert!(
            matches!(third, SingleInstanceOutcome::Primary(_)),
            "lock must be re-acquirable after primary drops"
        );
        drop(third);
        let _ = std::fs::remove_dir_all(&dir);
    }

    use std::path::Path;
}
