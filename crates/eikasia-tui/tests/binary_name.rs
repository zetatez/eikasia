//! The client binary is `eka`; the old `e` compatibility alias is not installed.

use std::process::Command;

#[test]
fn the_client_binary_is_named_eka() {
    let exe = env!("CARGO_BIN_EXE_eka");

    let version = Command::new(exe)
        .arg("--version")
        .output()
        .expect("run eka --version");
    assert!(
        version.status.success(),
        "eka --version failed: {version:?}"
    );
    let stdout = String::from_utf8_lossy(&version.stdout);
    assert!(
        stdout.starts_with("eka "),
        "unexpected version line: {stdout:?}"
    );

    let help = Command::new(exe)
        .arg("--help")
        .output()
        .expect("run eka --help");
    assert!(help.status.success(), "eka --help failed: {help:?}");
    let text = String::from_utf8_lossy(&help.stdout);
    assert!(
        text.contains("eka [OPTIONS] [COMMAND]"),
        "help does not name eka: {text}"
    );
}
