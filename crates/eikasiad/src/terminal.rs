//! Interactive web terminals backed by a PTY and a WebSocket.
//!
//! Each connection owns one shell process attached to a fresh pseudoterminal.
//! The browser sends JSON control frames (keyboard input and window size) and
//! receives raw PTY bytes as binary frames; a final JSON frame reports the
//! shell's exit status. Only the owner web cookie may open a terminal (see the
//! `/web/terminal` route in `http.rs`), matching the owner-only `shell.run`.

use std::ffi::{CStr, CString};
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio::io::unix::AsyncFd;
use tokio::io::{AsyncRead, AsyncWrite, Interest};
use tokio::sync::mpsc;
use tokio::time::{sleep_until, timeout, Instant};
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

const DEFAULT_COLS: u16 = 120;
const DEFAULT_ROWS: u16 = 32;
const MAX_INPUT_MESSAGE: usize = 1024 * 1024;
const INPUT_CHUNK: usize = 16 * 1024;
const OUTPUT_CHUNK: usize = 32 * 1024;
const EXIT_DRAIN_GRACE: Duration = Duration::from_millis(300);
static PTSNAME_LOCK: Mutex<()> = Mutex::new(());

/// Parameters for one interactive shell. `cols`/`rows` are the initial PTY
/// window size; the browser follows up with resize messages after fitting.
#[derive(Debug, Clone)]
pub(crate) struct TerminalSpec {
    pub cwd: PathBuf,
    pub cols: u16,
    pub rows: u16,
    /// Explicit shell for tests; production uses `$SHELL` / the platform
    /// fallback chosen by [`shell_path`].
    pub(crate) shell: Option<PathBuf>,
}

impl TerminalSpec {
    pub(crate) fn new(cwd: PathBuf, cols: Option<u16>, rows: Option<u16>) -> Self {
        Self {
            cwd,
            cols: cols.unwrap_or(DEFAULT_COLS).clamp(1, 1000),
            rows: rows.unwrap_or(DEFAULT_ROWS).clamp(1, 500),
            shell: None,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClientMessage {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
}

struct SpawnedPty {
    master: OwnedFd,
    child: tokio::process::Child,
    pid: libc::pid_t,
    shell: PathBuf,
}

/// Serve one already-upgraded WebSocket as an interactive shell in `spec.cwd`.
pub(crate) async fn serve_websocket<S>(stream: S, spec: TerminalSpec) -> Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_INPUT_MESSAGE + 64 * 1024))
        .max_frame_size(Some(MAX_INPUT_MESSAGE + 64 * 1024));
    let ws = WebSocketStream::from_raw_socket(stream, Role::Server, Some(config)).await;
    let (mut sink, mut stream) = ws.split();

    let pty = match spawn_pty(&spec) {
        Ok(pty) => pty,
        Err(err) => {
            let notice = json!({ "type": "error", "message": format!("{err:#}") }).to_string();
            let _ = sink.send(Message::text(notice)).await;
            let _ = timeout(Duration::from_millis(200), sink.close()).await;
            return Err(err);
        }
    };

    let SpawnedPty {
        master,
        mut child,
        pid,
        shell,
    } = pty;
    let master = match unsafe {
        // SAFETY: `master` is an owned PTY descriptor that lives inside the
        // `AsyncFd` until it is dropped; nothing else closes or replaces it.
        AsyncFd::register(master)
    } {
        Ok(master) => Arc::new(master),
        Err(err) => {
            if pid > 1 {
                unsafe {
                    libc::kill(-pid, libc::SIGKILL);
                }
            }
            let _ = timeout(Duration::from_secs(2), child.wait()).await;
            let notice = json!({ "type": "error", "message": format!("{err}") }).to_string();
            let _ = sink.send(Message::text(notice)).await;
            let _ = timeout(Duration::from_millis(200), sink.close()).await;
            return Err(err.into());
        }
    };

    let (exit_tx, mut exit_rx) = mpsc::channel::<Option<i32>>(1);
    let mut waiter = tokio::spawn(async move {
        let code = match child.wait().await {
            Ok(status) => status.code(),
            Err(_) => None,
        };
        let _ = exit_tx.send(code).await;
        code
    });

    // Cancellation (an aborted connection task) must still reap the shell
    // group and release the PTY; the explicit cleanup below disarms this once
    // the shell has exited normally or was already terminated cleanly.
    let mut guard = TerminalGuard {
        master: Arc::clone(&master),
        pid,
    };

    let ready = json!({
        "type": "ready",
        "shell": shell.to_string_lossy(),
        "cwd": spec.cwd.to_string_lossy(),
        "cols": spec.cols,
        "rows": spec.rows,
    });
    if let Err(err) = sink.send(Message::text(ready.to_string())).await {
        if shutdown_shell(&master, pid, &mut waiter).await {
            guard.pid = 0;
        }
        return Err(err.into());
    }

    let (output_tx, mut output_rx) = mpsc::channel::<Vec<u8>>(64);
    let reader = {
        let master = Arc::clone(&master);
        tokio::spawn(async move { pty_reader(master, output_tx).await })
    };

    let (input_tx, mut input_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let writer = {
        let master = Arc::clone(&master);
        tokio::spawn(async move {
            while let Some(bytes) = input_rx.recv().await {
                if pty_write_all(&master, &bytes).await.is_err() {
                    break;
                }
            }
        })
    };

    let mut exit_received: Option<Option<i32>> = None;
    let mut output_closed = false;
    let mut drain_deadline: Option<Instant> = None;

    loop {
        if exit_received.is_some() && output_closed {
            let code = exit_received.flatten();
            let notice = json!({ "type": "exit", "code": code }).to_string();
            let _ = timeout(Duration::from_millis(200), sink.send(Message::text(notice))).await;
            let _ = timeout(Duration::from_millis(200), sink.close()).await;
            break;
        }

        tokio::select! {
            chunk = output_rx.recv(), if !output_closed => {
                match chunk {
                    Some(bytes) => {
                        if timeout(Duration::from_secs(30), sink.send(Message::binary(bytes)))
                            .await
                            .map(|sent| sent.is_err())
                            .unwrap_or(true)
                        {
                            break;
                        }
                    }
                    None => output_closed = true,
                }
            }
            code = exit_rx.recv(), if exit_received.is_none() => {
                exit_received = Some(code.flatten());
                drain_deadline = Some(Instant::now() + EXIT_DRAIN_GRACE);
            }
            _ = async {
                match drain_deadline {
                    Some(deadline) => sleep_until(deadline).await,
                    None => std::future::pending().await,
                }
            }, if !output_closed => {
                output_closed = true;
            }
            frame = stream.next() => {
                match frame {
                    Some(Ok(Message::Text(text))) => {
                        match serde_json::from_str::<ClientMessage>(text.as_str()) {
                            Ok(ClientMessage::Input { data }) => {
                                if data.len() > MAX_INPUT_MESSAGE {
                                    let notice = json!({
                                        "type": "error",
                                        "message": "input message is too large",
                                    }).to_string();
                                    let _ = timeout(
                                        Duration::from_millis(200),
                                        sink.send(Message::text(notice)),
                                    ).await;
                                } else {
                                    for chunk in data.as_bytes().chunks(INPUT_CHUNK) {
                                        if input_tx.send(chunk.to_vec()).is_err() {
                                            break;
                                        }
                                    }
                                }
                            }
                            Ok(ClientMessage::Resize { cols, rows }) => {
                                resize_pty(&master, cols, rows);
                            }
                            Err(_) => {
                                let notice = json!({
                                    "type": "error",
                                    "message": "invalid terminal message",
                                }).to_string();
                                let _ = timeout(
                                    Duration::from_millis(200),
                                    sink.send(Message::text(notice)),
                                ).await;
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if timeout(Duration::from_millis(200), sink.send(Message::Pong(payload)))
                            .await
                            .map(|sent| sent.is_err())
                            .unwrap_or(true)
                        {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                    Some(Ok(Message::Binary(_))) => {}
                    Some(Ok(Message::Close(_))) => {
                        let _ = timeout(Duration::from_millis(200), sink.close()).await;
                        break;
                    }
                    Some(Err(_)) | None => break,
                }
            }
        }
    }

    reader.abort();
    writer.abort();
    drop(input_tx);
    let _ = reader.await;
    let _ = writer.await;

    let finished = if exit_received.is_none() {
        // The browser went away (or the socket failed) while the shell was
        // still running: hang up the session's process groups, then force it
        // if it does not exit promptly.
        shutdown_shell(&master, pid, &mut waiter).await
    } else {
        timeout(Duration::from_millis(200), &mut waiter)
            .await
            .is_ok()
    };
    if finished {
        guard.pid = 0;
    }
    drop(master);
    Ok(())
}

/// Hang up the shell's process groups, escalating to `SIGKILL` if it does not
/// exit promptly. Returns whether the child was reaped before returning.
async fn shutdown_shell(
    master: &AsyncFd<OwnedFd>,
    pid: libc::pid_t,
    waiter: &mut tokio::task::JoinHandle<Option<i32>>,
) -> bool {
    signal_pty_groups(master, pid, libc::SIGHUP);
    if timeout(Duration::from_millis(250), &mut *waiter)
        .await
        .is_ok()
    {
        return true;
    }
    signal_pty_groups(master, pid, libc::SIGKILL);
    timeout(Duration::from_secs(2), &mut *waiter).await.is_ok()
}

/// Last-resort cleanup if the connection future is dropped before the shell
/// exits (for example an aborted connection task on daemon shutdown).
struct TerminalGuard {
    master: Arc<AsyncFd<OwnedFd>>,
    pid: libc::pid_t,
}

impl Drop for TerminalGuard {
    fn drop(&mut self) {
        if self.pid > 1 {
            signal_pty_groups(&self.master, self.pid, libc::SIGKILL);
        }
    }
}

fn shell_path() -> PathBuf {
    if let Some(shell) = std::env::var_os("SHELL") {
        let path = PathBuf::from(shell);
        if path.is_file() {
            return path;
        }
    }
    for candidate in ["/bin/bash", "/bin/zsh", "/bin/sh"] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return path;
        }
    }
    PathBuf::from("/bin/sh")
}

fn spawn_pty(spec: &TerminalSpec) -> Result<SpawnedPty> {
    let master_raw = unsafe { libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC) };
    if master_raw < 0 {
        return Err(io::Error::last_os_error()).context("open pseudoterminal");
    }
    // Own the descriptor immediately so every error path closes it.
    let master = unsafe { OwnedFd::from_raw_fd(master_raw) };
    let master_fd = master.as_raw_fd();
    if unsafe { libc::grantpt(master_fd) } != 0 {
        return Err(io::Error::last_os_error()).context("grant pseudoterminal");
    }
    if unsafe { libc::unlockpt(master_fd) } != 0 {
        return Err(io::Error::last_os_error()).context("unlock pseudoterminal");
    }
    // `ptsname` returns a shared static buffer and is unavailable as
    // `ptsname_r` on macOS; copy the name while holding the lock.
    let slave_name = {
        let _lock = PTSNAME_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let name = unsafe { libc::ptsname(master_fd) };
        if name.is_null() {
            return Err(io::Error::last_os_error()).context("resolve pseudoterminal name");
        }
        let bytes = unsafe { CStr::from_ptr(name) }.to_bytes().to_vec();
        CString::new(bytes).context("pseudoterminal name contains a NUL byte")?
    };
    let slave_raw = unsafe {
        libc::open(
            slave_name.as_ptr(),
            libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC,
        )
    };
    if slave_raw < 0 {
        return Err(io::Error::last_os_error()).context("open pseudoterminal slave");
    }
    let slave = unsafe { OwnedFd::from_raw_fd(slave_raw) };

    set_winsize(master.as_raw_fd(), spec.cols, spec.rows)?;
    let flags = unsafe { libc::fcntl(master_fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(master_fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error()).context("make pseudoterminal nonblocking");
    }

    let shell = spec.shell.clone().unwrap_or_else(shell_path);
    let mut command = tokio::process::Command::new(&shell);
    command
        .current_dir(&spec.cwd)
        .env("PWD", &spec.cwd)
        .env("TERM", "xterm-256color")
        .env("COLORTERM", "truecolor")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let slave_fd = slave.as_raw_fd();
    unsafe {
        // SAFETY: the closure only calls async-signal-safe libc functions
        // (`setsid`, `ioctl`, `dup2`) and only touches the inherited slave fd.
        command.pre_exec(move || {
            if libc::setsid() < 0 {
                return Err(io::Error::last_os_error());
            }
            if libc::ioctl(slave_fd, ioctl_request(libc::TIOCSCTTY), 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            for target in [0i32, 1, 2] {
                if libc::dup2(slave_fd, target) < 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let child = command
        .spawn()
        .with_context(|| format!("spawn shell {}", shell.display()))?;
    let pid = child
        .id()
        .map(|id| id as libc::pid_t)
        .context("spawned shell has no pid")?;
    drop(slave);
    Ok(SpawnedPty {
        master,
        child,
        pid,
        shell,
    })
}

/// Convert an ioctl request constant to the type the target's `libc::ioctl`
/// expects. Linux declares `TIOCSCTTY` as `c_ulong` (matching `ioctl`'s
/// parameter), while macOS declares it as `c_uint`; letting the call's
/// expected type drive the conversion keeps both targets warning-free.
fn ioctl_request<T: Into<U>, U>(request: T) -> U {
    request.into()
}

fn set_winsize(fd: RawFd, cols: u16, rows: u16) -> io::Result<()> {
    let size = libc::winsize {
        ws_col: cols,
        ws_row: rows,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    if unsafe { libc::ioctl(fd, ioctl_request(libc::TIOCSWINSZ), &size) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn resize_pty(master: &AsyncFd<OwnedFd>, cols: u16, rows: u16) {
    let _ = set_winsize(master.as_raw_fd(), cols.clamp(1, 1000), rows.clamp(1, 500));
}

fn signal_pty_groups(master: &AsyncFd<OwnedFd>, pid: libc::pid_t, signal: libc::c_int) {
    let foreground = unsafe { libc::tcgetpgrp(master.as_raw_fd()) };
    if foreground > 1 && foreground != pid {
        unsafe {
            libc::kill(-foreground, signal);
        }
    }
    if pid > 1 {
        unsafe {
            libc::kill(-pid, signal);
        }
    }
}

async fn pty_reader(master: Arc<AsyncFd<OwnedFd>>, output: mpsc::Sender<Vec<u8>>) {
    loop {
        let mut buffer = vec![0u8; OUTPUT_CHUNK];
        let result = master
            .async_io(Interest::READABLE, |fd| {
                let read =
                    unsafe { libc::read(fd.as_raw_fd(), buffer.as_mut_ptr().cast(), buffer.len()) };
                if read < 0 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(read as usize)
                }
            })
            .await;
        match result {
            Ok(0) => break,
            Ok(read) => {
                buffer.truncate(read);
                if output.send(buffer).await.is_err() {
                    break;
                }
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            // Linux raises EIO on the master once every slave fd is closed.
            Err(err) if err.raw_os_error() == Some(libc::EIO) => break,
            Err(_) => break,
        }
    }
}

async fn pty_write_all(master: &AsyncFd<OwnedFd>, data: &[u8]) -> io::Result<()> {
    let mut offset = 0usize;
    while offset < data.len() {
        let written = master
            .async_io(Interest::WRITABLE, |fd| {
                let rest = &data[offset..];
                let written =
                    unsafe { libc::write(fd.as_raw_fd(), rest.as_ptr().cast(), rest.len()) };
                if written < 0 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(written as usize)
                }
            })
            .await?;
        if written == 0 {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "pseudoterminal accepted no bytes",
            ));
        }
        offset += written;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn spawn_pty_starts_in_the_session_directory() {
        let dir = std::env::temp_dir().join(format!(
            "eikasia-terminal-cwd-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mut spec = TerminalSpec::new(dir.clone(), Some(80), Some(24));
        spec.shell = Some(PathBuf::from("/bin/sh"));
        let pty = spawn_pty(&spec).expect("spawn pty");
        let pid = pty.pid;
        #[cfg(target_os = "linux")]
        {
            let actual = std::fs::read_link(format!("/proc/{pid}/cwd")).expect("proc cwd");
            assert_eq!(actual, dir.canonicalize().expect("canonical cwd"));
        }
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
        let mut child = pty.child;
        let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        drop(pty.master);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
