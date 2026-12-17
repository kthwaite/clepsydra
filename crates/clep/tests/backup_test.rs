use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use clep_api::vault::cas::ContentStore;
use clep_api::vault::init::init_vault;
use tempfile::TempDir;

fn setup_vault_fixture() -> (TempDir, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let cwd = temp.path().join("cwd");
    let vault = temp.path().join("vault");
    let cas = temp.path().join("cas");
    fs::create_dir_all(&cwd).unwrap();
    init_vault(&vault).unwrap();

    fs::write(
        cwd.join("config.toml"),
        format!("[vault]\nroot = {:?}\n", vault.display().to_string()),
    )
    .unwrap();
    fs::write(
        vault.join(".clepsydra/config.toml"),
        format!(
            "[vault]\n\n[archive]\ncas_path = {:?}\n",
            cas.display().to_string()
        ),
    )
    .unwrap();

    fs::create_dir_all(vault.join("notes")).unwrap();
    fs::create_dir_all(vault.join("_attachments")).unwrap();
    fs::create_dir_all(vault.join("bases")).unwrap();
    fs::create_dir_all(vault.join(".clepsydra/rubbish/item-1")).unwrap();

    fs::write(vault.join("notes/one.md"), "# One\nFirst page\n").unwrap();
    fs::write(vault.join("notes/two.md"), "# Two\nSecond page\n").unwrap();
    fs::write(vault.join("_attachments/photo.bin"), [7_u8; 64]).unwrap();
    fs::write(
        vault.join("bases/reading.base.toml"),
        "name = \"Reading\"\n",
    )
    .unwrap();
    fs::write(
        vault.join(".clepsydra/rubbish/item-1/manifest.json"),
        "{}\n",
    )
    .unwrap();
    fs::write(
        vault.join(".clepsydra/rubbish/item-1/page.md"),
        "# Deleted\n",
    )
    .unwrap();

    let store = ContentStore::open(&cas).unwrap();
    store.store(b"archived blob payload", "text/plain").unwrap();

    let destination = temp.path().join("backups");
    (temp, cwd, destination)
}

fn run_clep(cwd: &Path, args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_clep"))
        .args(args)
        .current_dir(cwd)
        .env("HOME", cwd)
        .env_remove("XDG_CONFIG_HOME")
        .env_remove("CLEPSYDRA__VAULT__ROOT")
        .output()
        .unwrap()
}

#[test]
fn backup_prints_archive_path_to_stdout_and_summary_to_stderr() {
    let (_temp, cwd, destination) = setup_vault_fixture();

    let output = run_clep(
        &cwd,
        &["backup", "--destination", destination.to_str().unwrap()],
    );

    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(
        output.status.success(),
        "clep backup failed:\nstdout:\n{stdout}\nstderr:\n{stderr}"
    );

    let stdout_lines: Vec<&str> = stdout.lines().collect();
    assert_eq!(
        stdout_lines.len(),
        1,
        "stdout must contain only the archive path for scripts, got:\n{stdout}"
    );
    let archive_path = PathBuf::from(stdout_lines[0]);
    assert!(
        archive_path.is_file(),
        "stdout path does not exist: {}",
        archive_path.display()
    );
    assert_eq!(
        archive_path.extension().and_then(|e| e.to_str()),
        Some("tar")
    );

    assert!(
        !stderr.contains('\x1b'),
        "non-TTY stderr must not contain ANSI escapes:\n{stderr}"
    );
    assert!(stderr.contains("  size:"), "missing size row:\n{stderr}");
    assert!(
        stderr.contains("  pages:       2 ("),
        "missing pages row:\n{stderr}"
    );
    assert!(
        stderr.contains("  attachments: 1 (64 B)"),
        "missing attachments row:\n{stderr}"
    );
    assert!(
        stderr.contains("  cas:         1 blob (21 B)"),
        "missing cas row:\n{stderr}"
    );
    assert!(
        stderr.contains("  bases:       1\n"),
        "missing bases row:\n{stderr}"
    );
    assert!(
        stderr.contains("  rubbish:     1 item\n"),
        "missing rubbish row:\n{stderr}"
    );
    assert!(
        stderr.contains("  feeds:       none\n"),
        "missing feeds row:\n{stderr}"
    );
    assert!(stderr.contains("  files:"), "missing files row:\n{stderr}");
    assert!(
        stderr.contains("  duration:"),
        "missing duration row:\n{stderr}"
    );
}

#[test]
fn backup_json_prints_structured_report_to_stdout_and_nothing_to_stderr() {
    let (_temp, cwd, destination) = setup_vault_fixture();

    let output = run_clep(
        &cwd,
        &[
            "backup",
            "--destination",
            destination.to_str().unwrap(),
            "--json",
        ],
    );

    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(
        output.status.success(),
        "clep backup --json failed:\nstdout:\n{stdout}\nstderr:\n{stderr}"
    );
    assert!(
        stderr.is_empty(),
        "expected empty stderr in --json mode, got:\n{stderr}"
    );

    let parsed: serde_json::Value = serde_json::from_str(&stdout)
        .unwrap_or_else(|e| panic!("invalid JSON stdout ({e}):\n{stdout}"));
    let archive_path = PathBuf::from(parsed["path"].as_str().unwrap());
    assert!(archive_path.is_file());
    assert_eq!(
        parsed["archive_bytes"].as_u64(),
        Some(fs::metadata(&archive_path).unwrap().len())
    );
    assert_eq!(parsed["pages"].as_u64(), Some(2));
    assert_eq!(parsed["attachments"].as_u64(), Some(1));
    assert_eq!(parsed["attachments_bytes"].as_u64(), Some(64));
    assert_eq!(parsed["cas_blobs"].as_u64(), Some(1));
    assert_eq!(parsed["cas_bytes"].as_u64(), Some(21));
    assert_eq!(parsed["bases"].as_u64(), Some(1));
    assert_eq!(parsed["rubbish_items"].as_u64(), Some(1));
    assert_eq!(parsed["feeds_included"].as_bool(), Some(false));
    assert!(parsed["feeds_bytes"].is_null());
    assert!(parsed["total_files"].as_u64().unwrap() >= 8);
    assert!(parsed["created_at"].as_str().unwrap().ends_with('Z'));
    assert!(parsed["duration_ms"].is_u64());
}

#[test]
fn backup_reports_included_feeds_database_in_human_and_json_output() {
    let (_temp, cwd, destination) = setup_vault_fixture();
    let vault = cwd.parent().unwrap().join("vault");
    drop(
        clep_api::feeds::store::FeedStoreHandle::open(&vault.join(".clepsydra/feeds.db")).unwrap(),
    );

    let human = run_clep(
        &cwd,
        &[
            "backup",
            "--destination",
            destination.join("human").to_str().unwrap(),
        ],
    );
    let human_stderr = String::from_utf8(human.stderr).unwrap();
    assert!(human.status.success(), "stderr:\n{human_stderr}");
    assert!(
        human_stderr.contains("  feeds:       ") && !human_stderr.contains("  feeds:       none"),
        "expected feed size instead of none:\n{human_stderr}"
    );

    let json = run_clep(
        &cwd,
        &[
            "backup",
            "--destination",
            destination.join("json").to_str().unwrap(),
            "--json",
        ],
    );
    let json_stdout = String::from_utf8(json.stdout).unwrap();
    let json_stderr = String::from_utf8(json.stderr).unwrap();
    assert!(json.status.success(), "stderr:\n{json_stderr}");
    assert!(json_stderr.is_empty());
    let parsed: serde_json::Value = serde_json::from_str(&json_stdout).unwrap();
    assert_eq!(parsed["feeds_included"].as_bool(), Some(true));
    assert!(parsed["feeds_bytes"].as_u64().unwrap() > 0);
}
