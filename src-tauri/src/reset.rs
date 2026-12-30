//! Master Reset: restores SquadIA Desktop to a fresh-install state.
//!
//! The reset is two-phase so no open database or webview file is deleted while
//! the current process is still using it:
//! 1. The UI invokes the `master_reset` Tauri command, which validates the
//!    typed confirmation, stops the Paperclip server, writes a pending marker
//!    and restarts the app.
//! 2. The new process applies the pending reset during `.setup()` *before* the
//!    window is created (webview storage is not open yet) and before the
//!    Paperclip server/PostgreSQL start again. The normal bootstrap then runs
//!    the first-boot seed, recreating the database, company, agents and skills.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Exact phrase the user must type to confirm the destructive reset.
pub const RESET_CONFIRMATION: &str = "RESETAR TUDO";

/// Marker file written before restart and consumed by the next process.
pub const PENDING_MARKER_FILE: &str = "master-reset.pending.json";

const EMBEDDED_POSTGRES_PORT: u16 = 54329;
const SERVER_PORT_FILE: &str = "paperclip-server-port";

/// Files written by SquadIA at the root of `SQUADIA_DATA_DIR`.
const ROOT_FILES_TO_REMOVE: &[&str] = &[
    "squadia-integrations.json",
    "agency-activity.json",
    "squadia-context.json",
    "squadia-audit.log",
    "squadia-leads.json",
    "squadia-instagram-schedules.json",
    "squadia-reports.json",
    ".squadia-seeded-v1",
    ".squadia-bundle-sync.json",
    ".squadia-bundle-manifest.json",
];

/// Directories written by SquadIA at the root of `SQUADIA_DATA_DIR`.
const ROOT_DIRS_TO_REMOVE: &[&str] = &["squadia-bundle"];

/// WebKitGTK / WebView2 local storage, caches and cookies under the app data
/// directory. Removed before the window is created in the new process.
const WEBVIEW_DIRS_TO_REMOVE: &[&str] = &[
    "localstorage",
    "CacheStorage",
    "WebKitCache",
    "databases",
    "serviceworkers",
    "cookies",
    "mediakeys",
    "storage",
    "EBWebView",
];

const WEBVIEW_FILES_TO_REMOVE: &[&str] = &["hsts-storage.sqlite", "hsts-storage.sqlite-shm", "hsts-storage.sqlite-wal"];

/// Entries kept inside `paperclip/instances/<instance>`:
/// - `.env`: generated instance secrets (agent JWT / tool signing) reused on boot
/// - `runtime`: downloaded runner binaries (large cache, re-downloadable)
const INSTANCE_ENTRIES_TO_KEEP: &[&str] = &[".env", "runtime"];

/// Inside `creative-engine/`, downloaded managed components (Blender, FFmpeg,
/// HyperFrames, ReaVideo) live under `components/`. They are only removed when
/// the user explicitly opts in.
const CREATIVE_COMPONENTS_DIR: &str = "components";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingReset {
    pub requested_at_unix_ms: u128,
    pub remove_components: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResetReport {
    pub removed_entries: usize,
    pub freed_bytes: u64,
    pub remove_components: bool,
    pub warnings: Vec<String>,
}

pub fn pending_marker_path(data_dir: &Path) -> PathBuf {
    data_dir.join(PENDING_MARKER_FILE)
}

pub fn is_valid_confirmation(confirmation: &str) -> bool {
    confirmation.trim() == RESET_CONFIRMATION
}

/// Validates the typed confirmation and persists the reset request. The actual
/// deletion happens in the next process (see `apply_pending_master_reset`).
pub fn write_pending_request(
    data_dir: &Path,
    confirmation: &str,
    remove_components: bool,
) -> Result<PendingReset, String> {
    if !is_valid_confirmation(confirmation) {
        return Err(format!(
            "Frase de confirmação inválida. Digite exatamente: {RESET_CONFIRMATION}"
        ));
    }
    fs::create_dir_all(data_dir)
        .map_err(|e| format!("Falha ao preparar {}: {e}", data_dir.display()))?;
    let request = PendingReset {
        requested_at_unix_ms: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0),
        remove_components,
    };
    let payload = serde_json::to_vec_pretty(&request)
        .map_err(|e| format!("Falha ao serializar pedido de reset: {e}"))?;
    let marker = pending_marker_path(data_dir);
    let tmp = data_dir.join(format!("{PENDING_MARKER_FILE}.tmp"));
    {
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&tmp)
            .map_err(|e| format!("Falha ao gravar {}: {e}", tmp.display()))?;
        file.write_all(&payload)
            .map_err(|e| format!("Falha ao gravar {}: {e}", tmp.display()))?;
        file.sync_all()
            .map_err(|e| format!("Falha ao sincronizar {}: {e}", tmp.display()))?;
    }
    fs::rename(&tmp, &marker)
        .map_err(|e| format!("Falha ao registrar pedido de reset: {e}"))?;
    Ok(request)
}

pub fn read_pending_request(data_dir: &Path) -> Option<PendingReset> {
    let raw = fs::read_to_string(pending_marker_path(data_dir)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn path_exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

fn path_size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return meta.len();
    }
    let mut total = meta.len();
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            total = total.saturating_add(path_size(&entry.path()));
        }
    }
    total
}

fn remove_path_once(path: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() && !meta.file_type().is_symlink() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

/// Runtime context asset bundles are written with read-only directories
/// (`dr-xr-xr-x`), which makes `remove_dir_all` fail with `Permission denied`
/// on Unix. Make the tree writable before retrying the deletion.
#[cfg(unix)]
fn make_tree_writable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let Ok(meta) = fs::symlink_metadata(path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    let mode = meta.permissions().mode();
    if meta.is_dir() {
        if mode & 0o700 != 0o700 {
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode | 0o700));
        }
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                make_tree_writable(&entry.path());
            }
        }
    } else if mode & 0o600 != 0o600 {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode | 0o600));
    }
}

#[cfg(windows)]
fn make_tree_writable(path: &Path) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.is_dir() {
        if meta.permissions().readonly() {
            let mut perms = meta.permissions();
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                make_tree_writable(&entry.path());
            }
        }
    } else if meta.permissions().readonly() {
        let mut perms = meta.permissions();
        perms.set_readonly(false);
        let _ = fs::set_permissions(path, perms);
    }
}

#[cfg(not(any(unix, windows)))]
fn make_tree_writable(_path: &Path) {}

fn remove_with_retries(path: &Path) -> Result<(), String> {
    if !path_exists(path) {
        return Ok(());
    }
    let mut last_error = None;
    for attempt in 0..5 {
        match remove_path_once(path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => {
                if e.kind() == std::io::ErrorKind::PermissionDenied {
                    make_tree_writable(path);
                }
                last_error = Some(e);
                thread::sleep(Duration::from_millis(150 * (attempt + 1) as u64));
            }
        }
    }
    let detail = last_error
        .map(|e| e.to_string())
        .unwrap_or_else(|| "erro desconhecido".to_string());
    Err(format!("Não foi possível remover {}: {detail}", path.display()))
}

fn port_is_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn wait_for_port_closed(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if !port_is_open(port) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(150));
    }
}

fn read_paperclip_port(data_dir: &Path) -> Option<u16> {
    fs::read_to_string(data_dir.join(SERVER_PORT_FILE))
        .ok()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .filter(|port| *port > 0)
}

fn collect_children(dir: &Path, keep: &[&str], remove_components: Option<bool>) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if keep.contains(&name.as_ref()) {
            continue;
        }
        if name == CREATIVE_COMPONENTS_DIR {
            if let Some(remove) = remove_components {
                if !remove {
                    continue;
                }
            }
        }
        out.push(entry.path());
    }
    out
}

fn collect_targets(data_dir: &Path, remove_components: bool) -> Vec<PathBuf> {
    let mut targets: Vec<PathBuf> = Vec::new();

    for name in ROOT_FILES_TO_REMOVE.iter().chain(ROOT_DIRS_TO_REMOVE.iter()) {
        targets.push(data_dir.join(name));
    }
    for name in WEBVIEW_DIRS_TO_REMOVE.iter().chain(WEBVIEW_FILES_TO_REMOVE.iter()) {
        targets.push(data_dir.join(name));
    }

    let paperclip_root = data_dir.join("paperclip");
    if let Ok(instances) = fs::read_dir(&paperclip_root.join("instances")) {
        for entry in instances.flatten() {
            if entry.path().is_dir() {
                targets.extend(collect_children(&entry.path(), INSTANCE_ENTRIES_TO_KEEP, None));
            }
        }
    } else {
        // Fallback for the default instance even when the parent listing fails.
        targets.extend(collect_children(
            &paperclip_root.join("instances").join("squadia"),
            INSTANCE_ENTRIES_TO_KEEP,
            None,
        ));
    }

    let creative_root = data_dir.join("creative-engine");
    targets.extend(collect_children(
        &creative_root,
        &[],
        Some(remove_components),
    ));

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            let home = PathBuf::from(home);
            for base in ["Library/WebKit", "Library/Caches", "Library/HTTPStorages"] {
                targets.push(home.join(base).join("com.squadia.desktop"));
            }
        }
    }

    targets
}

fn apply_pending_master_reset_inner(
    data_dir: &Path,
    remove_components: bool,
    wait_for_ports: bool,
) -> Result<ResetReport, String> {
    if wait_for_ports {
        // The previous process is restarting. Wait for PostgreSQL and the
        // Paperclip HTTP server ports to be released so their files are not
        // deleted while a process still holds them open.
        let _ = wait_for_port_closed(EMBEDDED_POSTGRES_PORT, Duration::from_secs(15));
        if let Some(port) = read_paperclip_port(data_dir) {
            let _ = wait_for_port_closed(port, Duration::from_secs(10));
        }
    }

    let mut removed_entries = 0usize;
    let mut freed_bytes = 0u64;
    let mut warnings = Vec::new();
    let mut critical_errors = Vec::new();

    for target in collect_targets(data_dir, remove_components) {
        if !path_exists(&target) {
            continue;
        }
        let size = path_size(&target);
        match remove_with_retries(&target) {
            Ok(()) => {
                removed_entries += 1;
                freed_bytes = freed_bytes.saturating_add(size);
            }
            Err(e) => critical_errors.push(e),
        }
    }

    if !critical_errors.is_empty() {
        // Keep the pending marker so the next start retries the cleanup.
        return Err(critical_errors.join("; "));
    }

    // Remove the marker only after every allowlisted target was handled.
    if let Err(e) = remove_with_retries(&pending_marker_path(data_dir)) {
        warnings.push(e);
    }

    Ok(ResetReport {
        removed_entries,
        freed_bytes,
        remove_components,
        warnings,
    })
}

fn apply_pending_with_options(
    data_dir: &Path,
    wait_for_ports: bool,
) -> Result<Option<ResetReport>, String> {
    let Some(request) = read_pending_request(data_dir) else {
        return Ok(None);
    };
    let report =
        apply_pending_master_reset_inner(data_dir, request.remove_components, wait_for_ports)?;
    Ok(Some(report))
}

/// Applies a pending master reset, if one exists. Returns `Ok(None)` when no
/// pending request is present (normal boot). Safe to call before the window is
/// created: it only touches the allowlisted data/cache paths.
pub fn apply_pending_master_reset(data_dir: &Path) -> Result<Option<ResetReport>, String> {
    apply_pending_with_options(data_dir, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "squadia-reset-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_file(path: &Path, content: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn seed_fake_data_dir(dir: &Path) {
        // SquadIA root files
        write_file(&dir.join("squadia-integrations.json"), b"{\"integrations\":[]}");
        write_file(&dir.join("agency-activity.json"), b"[]");
        write_file(&dir.join("squadia-context.json"), b"{}");
        write_file(&dir.join("squadia-audit.log"), b"log");
        write_file(&dir.join("squadia-leads.json"), b"[]");
        write_file(&dir.join("squadia-instagram-schedules.json"), b"[]");
        write_file(&dir.join("squadia-reports.json"), b"[]");
        write_file(&dir.join(".squadia-seeded-v1"), b"squadia-id");
        write_file(&dir.join(".squadia-bundle-sync.json"), b"{}");
        write_file(&dir.join(".squadia-bundle-manifest.json"), b"{}");
        write_file(&dir.join("squadia-bundle/context/foo.md"), b"context");
        // Kept root files
        write_file(&dir.join("paperclip-server-port"), b"40939");
        write_file(&dir.join("master.key"), b"key");
        // Webview data
        write_file(&dir.join("localstorage/leveldb/000001.log"), b"ls");
        write_file(&dir.join("CacheStorage/cache.bin"), b"cache");
        write_file(&dir.join("WebKitCache/blob.bin"), b"webkit");
        write_file(&dir.join("databases/file.db"), b"db");
        write_file(&dir.join("serviceworkers/sw.js"), b"sw");
        write_file(&dir.join("cookies/cookie.sqlite"), b"cookie");
        write_file(&dir.join("storage/blob.bin"), b"storage");
        write_file(&dir.join("hsts-storage.sqlite"), b"hsts");
        // Paperclip instance: db/data removed, runtime/.env kept
        write_file(&dir.join("paperclip/instances/squadia/db/pgdata/base"), b"pg");
        write_file(&dir.join("paperclip/instances/squadia/data/storage/asset.bin"), b"asset");
        write_file(&dir.join("paperclip/instances/squadia/data/backups/b.sql"), b"backup");
        write_file(&dir.join("paperclip/instances/squadia/companies/c.json"), b"company");
        write_file(&dir.join("paperclip/instances/squadia/secrets/s.json"), b"secret");
        write_file(&dir.join("paperclip/instances/squadia/runtime/paperclip-runner/bin"), b"runner");
        write_file(&dir.join("paperclip/instances/squadia/.env"), b"PAPERCLIP_AGENT_JWT_SECRET=test");
        // Creative engine
        write_file(&dir.join("creative-engine/artifacts/a.png"), b"artifact");
        write_file(&dir.join("creative-engine/assets/a.glb"), b"glb");
        write_file(&dir.join("creative-engine/jobs/job.json"), b"job");
        write_file(&dir.join("creative-engine/tmp/t.bin"), b"tmp");
        write_file(&dir.join("creative-engine/demo-threejs/big.bin"), b"demo");
        write_file(&dir.join("creative-engine/components/blender/blender"), b"blender");
        write_file(&dir.join("creative-engine/components/ffmpeg/ffmpeg"), b"ffmpeg");
    }

    #[test]
    fn confirmation_must_match_exact_phrase() {
        let dir = temp_dir("confirm");
        assert!(write_pending_request(&dir, "resetar", false).is_err());
        assert!(write_pending_request(&dir, "resetar tudo", false).is_err());
        assert!(write_pending_request(&dir, "", false).is_err());
        assert!(read_pending_request(&dir).is_none());

        let request = write_pending_request(&dir, "  RESETAR TUDO  ", false).unwrap();
        assert!(!request.remove_components);
        let stored = read_pending_request(&dir).unwrap();
        assert_eq!(stored.remove_components, false);
    }

    #[test]
    fn missing_marker_is_a_noop() {
        let dir = temp_dir("noop");
        seed_fake_data_dir(&dir);
        let result = apply_pending_with_options(&dir, false).unwrap();
        assert!(result.is_none());
        assert!(dir.join("squadia-integrations.json").exists());
        assert!(dir.join("paperclip/instances/squadia/db/pgdata/base").exists());
    }

    #[test]
    fn reset_wipes_user_data_and_keeps_runtime_and_components() {
        let dir = temp_dir("wipe");
        seed_fake_data_dir(&dir);
        write_pending_request(&dir, RESET_CONFIRMATION, false).unwrap();

        let report = apply_pending_with_options(&dir, false)
            .unwrap()
            .expect("pending reset should run");
        assert!(!report.remove_components);
        assert!(report.removed_entries > 0);
        assert!(report.freed_bytes > 0);
        assert!(report.warnings.is_empty());
        assert!(!pending_marker_path(&dir).exists());

        // Removed: DB, data, company files, artifacts, uploads, jobs, webview caches.
        for gone in [
            "squadia-integrations.json",
            "agency-activity.json",
            "squadia-context.json",
            "squadia-audit.log",
            "squadia-leads.json",
            "squadia-instagram-schedules.json",
            "squadia-reports.json",
            ".squadia-seeded-v1",
            ".squadia-bundle-sync.json",
            ".squadia-bundle-manifest.json",
            "squadia-bundle",
            "localstorage",
            "CacheStorage",
            "WebKitCache",
            "databases",
            "serviceworkers",
            "cookies",
            "storage",
            "hsts-storage.sqlite",
            "paperclip/instances/squadia/db",
            "paperclip/instances/squadia/data",
            "paperclip/instances/squadia/companies",
            "paperclip/instances/squadia/secrets",
            "creative-engine/artifacts",
            "creative-engine/assets",
            "creative-engine/jobs",
            "creative-engine/tmp",
            "creative-engine/demo-threejs",
        ] {
            assert!(!dir.join(gone).exists(), "{gone} should have been removed");
        }

        // Kept: port, master key, instance .env, runner runtime, components.
        for kept in [
            "paperclip-server-port",
            "master.key",
            "paperclip/instances/squadia/.env",
            "paperclip/instances/squadia/runtime/paperclip-runner/bin",
            "creative-engine/components/blender/blender",
            "creative-engine/components/ffmpeg/ffmpeg",
        ] {
            assert!(dir.join(kept).exists(), "{kept} should have been kept");
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reset_can_remove_components_when_requested() {
        let dir = temp_dir("components");
        seed_fake_data_dir(&dir);
        write_pending_request(&dir, RESET_CONFIRMATION, true).unwrap();

        let report = apply_pending_with_options(&dir, false)
            .unwrap()
            .expect("pending reset should run");
        assert!(report.remove_components);
        assert!(!dir.join("creative-engine/components").exists());
        assert!(!dir.join("creative-engine/artifacts").exists());
        assert!(dir.join("paperclip/instances/squadia/runtime/paperclip-runner/bin").exists());
        assert!(dir.join("paperclip/instances/squadia/.env").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn reset_removes_read_only_asset_bundles() {
        use std::os::unix::fs::PermissionsExt;

        let dir = temp_dir("readonly");
        let bundle_dir = dir.join("paperclip/instances/squadia/runtime-context-assets/bundles/abc123");
        write_file(&bundle_dir.join("SKILL.md"), b"skill");
        fs::set_permissions(bundle_dir.join("SKILL.md"), fs::Permissions::from_mode(0o444)).unwrap();
        fs::set_permissions(&bundle_dir, fs::Permissions::from_mode(0o555)).unwrap();
        let parent = dir.join("paperclip/instances/squadia/runtime-context-assets/bundles");
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o555)).unwrap();
        write_pending_request(&dir, RESET_CONFIRMATION, false).unwrap();

        let report = apply_pending_with_options(&dir, false)
            .unwrap()
            .expect("pending reset should run");
        assert!(report.removed_entries > 0);
        assert!(!dir.join("paperclip/instances/squadia/runtime-context-assets").exists());
        assert!(!pending_marker_path(&dir).exists());

        // Restore write permissions on the temporary root so cleanup succeeds.
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }
}
