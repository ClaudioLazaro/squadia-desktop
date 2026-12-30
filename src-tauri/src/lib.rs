mod paperclip;
mod reset;
mod seed;

use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, RunEvent, Url, WindowEvent};

use crate::paperclip::PaperclipServer;

struct ServerState(Mutex<Option<PaperclipServer>>);

const MASTER_KEY_FILE: &str = "master.key";

fn emit_status(app: &AppHandle, message: &str) {
    let _ = app.emit_to("main", "paperclip-status", message.to_string());
}

fn emit_error(app: &AppHandle, message: &str) {
    eprintln!("[SquadIA] {message}");
    let _ = app.emit_to("main", "paperclip-error", message.to_string());
}

fn shutdown_server(app: &AppHandle) {
    if let Some(state) = app.try_state::<ServerState>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(mut server) = guard.take() {
                server.stop();
            }
        }
    }
}

fn is_valid_hex_key(value: &str) -> bool {
    value.len() == 64 && value.chars().all(|c| c.is_ascii_hexdigit())
}

fn random_hex(bytes: usize) -> Result<String, String> {
    let mut buffer = vec![0u8; bytes];
    getrandom::fill(&mut buffer).map_err(|e| format!("Falha ao gerar aleatoriedade: {e}"))?;
    let mut out = String::with_capacity(bytes * 2);
    for byte in buffer {
        out.push_str(&format!("{byte:02x}"));
    }
    Ok(out)
}

#[cfg(unix)]
fn write_private_file(path: &Path, content: &str) -> Result<(), String> {
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| format!("Falha ao criar {}: {e}", path.display()))?;
    file.write_all(content.as_bytes())
        .map_err(|e| format!("Falha ao gravar {}: {e}", path.display()))
}

#[cfg(not(unix))]
fn write_private_file(path: &Path, content: &str) -> Result<(), String> {
    fs::write(path, content).map_err(|e| format!("Falha ao gravar {}: {e}", path.display()))
}

const KEYRING_SERVICE: &str = "com.squadia.desktop";
const KEYRING_USER: &str = "squadia-master-key-v1";

fn keyring_disabled() -> bool {
    matches!(
        std::env::var("SQUADIA_DISABLE_KEYRING").ok().as_deref(),
        Some("1") | Some("true")
    )
}

/// Reads the master key from the operating system credential store
/// (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux).
/// Returns `None` when unavailable (headless Linux, locked keyring, etc.).
fn load_keyring_key() -> Option<String> {
    if keyring_disabled() {
        return None;
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).ok()?;
        let secret = entry.get_password().ok()?;
        let trimmed = secret.trim();
        if is_valid_hex_key(trimmed) {
            return Some(trimmed.to_string());
        }
    }
    None
}

/// Stores the master key in the OS credential store. Returns true on success.
fn store_keyring_key(key: &str) -> bool {
    if keyring_disabled() {
        return false;
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER) {
            if entry.set_password(key).is_ok() {
                return true;
            }
        }
    }
    false
}

/// Returns the 32-byte (64 hex chars) master key used by the server to encrypt
/// integration secrets at rest with AES-256-GCM.
///
/// Resolution order:
/// 1. `SQUADIA_MASTER_KEY` environment variable (testing / advanced setups)
/// 2. `master.key` already present in the app data directory (keeps existing
///    encrypted installs decryptable)
/// 3. OS credential store entry (`com.squadia.desktop` / `squadia-master-key-v1`)
/// 4. Newly generated key stored in the OS credential store; if the credential
///    store is unavailable, falls back to `master.key` with mode 0600.
fn load_or_create_master_key(data_dir: &Path) -> Result<String, String> {
    if let Ok(from_env) = std::env::var("SQUADIA_MASTER_KEY") {
        let trimmed = from_env.trim();
        if is_valid_hex_key(trimmed) {
            return Ok(trimmed.to_string());
        }
    }

    let key_path = data_dir.join(MASTER_KEY_FILE);
    if let Ok(existing) = fs::read_to_string(&key_path) {
        let trimmed = existing.trim();
        if is_valid_hex_key(trimmed) {
            return Ok(trimmed.to_string());
        }
    }

    if let Some(from_keyring) = load_keyring_key() {
        return Ok(from_keyring);
    }

    let key = random_hex(32)?;
    if store_keyring_key(&key) {
        return Ok(key);
    }

    match write_private_file(&key_path, &key) {
        Ok(()) => Ok(key),
        Err(write_err) => {
            // Another process may have created the file in the meantime.
            if let Ok(existing) = fs::read_to_string(&key_path) {
                let trimmed = existing.trim();
                if is_valid_hex_key(trimmed) {
                    return Ok(trimmed.to_string());
                }
            }
            Err(format!(
                "Não foi possível gravar a chave mestra em {}: {write_err}",
                key_path.display()
            ))
        }
    }
}

/// Returns true when the URL must open outside the app (default browser):
/// external http/https hosts plus mailto/tel links. Local server and Tauri
/// internal URLs stay inside the webview.
fn is_external_url(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => !matches!(
            url.host_str().map(|host| host.trim_start_matches('[').trim_end_matches(']')),
            Some("127.0.0.1") | Some("localhost") | Some("::1") | Some("tauri.localhost")
        ),
        "mailto" | "tel" => true,
        _ => false,
    }
}

/// Opens an external URL with the operating system's default handler.
fn open_in_default_browser(url: &Url) -> Result<(), String> {
    if !is_external_url(url) {
        return Err("URL não é externa".to_string());
    }
    let target = url.as_str();

    #[cfg(target_os = "linux")]
    let mut command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(target);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("open");
        command.arg(target);
        command
    };
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = std::process::Command::new("rundll32.exe");
        command.args(["url.dll,FileProtocolHandler", target]);
        command
    };

    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Falha ao abrir o navegador padrão: {e}"))
}

/// JS bridge callable from the injected link interceptor.
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = Url::parse(url.trim()).map_err(|e| format!("URL inválida: {e}"))?;
    if !is_external_url(&parsed) {
        return Err("URL não é externa".to_string());
    }
    open_in_default_browser(&parsed)
}

/// Master Reset entry point (Settings > Master Reset).
///
/// Validates the typed confirmation, persists a pending marker, stops the
/// Paperclip server and restarts the app. The actual wipe happens in the new
/// process during `.setup()`, before the window and server are started.
#[tauri::command]
fn master_reset(
    app: AppHandle,
    confirmation: String,
    remove_components: Option<bool>,
) -> Result<serde_json::Value, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Não foi possível localizar o diretório de dados do app: {e}"))?;
    let request = reset::write_pending_request(
        &data_dir,
        &confirmation,
        remove_components.unwrap_or(false),
    )?;

    shutdown_server(&app);

    let handle = app.clone();
    thread::spawn(move || {
        // Give the command response time to reach the webview before exiting.
        thread::sleep(Duration::from_millis(700));
        handle.restart();
    });

    Ok(serde_json::json!({
        "ok": true,
        "restarting": true,
        "removeComponents": request.remove_components,
    }))
}

/// Intercepts external links and window.open calls so they always open in the
/// default browser instead of navigating the app webview or being ignored.
const EXTERNAL_LINKS_INIT_SCRIPT: &str = r##"
(() => {
  if (window.__squadiaExternalLinksInstalled) return;
  window.__squadiaExternalLinksInstalled = true;

  const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "tauri.localhost"]);

  function externalUrl(raw) {
    try {
      const url = new URL(raw, window.location.href);
      if (url.protocol === "mailto:" || url.protocol === "tel:") return url.href;
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      return LOCAL_HOSTS.has(host) ? null : url.href;
    } catch {
      return null;
    }
  }

  function openExternal(href) {
    try {
      const invoke = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
      if (typeof invoke === "function") {
        invoke("open_external_url", { url: href }).catch(() => {
          window.location.href = href;
        });
        return true;
      }
    } catch {}
    return false;
  }

  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const node = event.target && typeof event.target.closest === "function"
      ? event.target.closest("a[href]")
      : null;
    if (!node) return;
    const href = node.getAttribute("href");
    if (!href || href.charAt(0) === "#") return;
    const external = externalUrl(href);
    if (!external) return;
    event.preventDefault();
    if (!openExternal(external)) {
      window.location.href = external;
    }
  });

  const originalOpen = window.open;
  window.open = function(url, target, features) {
    if (url !== undefined && url !== null) {
      const text = String(url).trim();
      if (text && text !== "about:blank") {
        const external = externalUrl(text);
        if (external) {
          openExternal(external);
          return null;
        }
      }
    }
    return originalOpen ? originalOpen.call(window, url, target, features) : null;
  };
})();
"##;

fn bootstrap_runtime(app: AppHandle) {
    emit_status(&app, "Preparando ambiente local do SquadIA...");

    let data_dir = match app.path().app_data_dir() {
        Ok(dir) => dir,
        Err(e) => {
            emit_error(
                &app,
                &format!("Não foi possível localizar o diretório de dados do app: {e}"),
            );
            return;
        }
    };

    if let Err(e) = fs::create_dir_all(&data_dir) {
        emit_error(
            &app,
            &format!(
                "Não foi possível criar o diretório de dados em {}: {e}",
                data_dir.display()
            ),
        );
        return;
    }

    let first_boot = seed::is_first_boot(&data_dir);

    let bundle_src = match paperclip::resolve_bundle_dir(&app) {
        Ok(dir) => dir,
        Err(e) => {
            emit_error(&app, &e);
            return;
        }
    };

    let bundle_dest = match seed::sync_bundle_to_data_dir(&bundle_src, &data_dir) {
        Ok(dir) => dir,
        Err(e) => {
            emit_error(&app, &e);
            return;
        }
    };

    let master_key = match load_or_create_master_key(&data_dir) {
        Ok(key) => key,
        Err(e) => {
            emit_error(&app, &e);
            return;
        }
    };

    let session_token = match random_hex(24) {
        Ok(token) => token,
        Err(e) => {
            emit_error(&app, &e);
            return;
        }
    };

    let port = match paperclip::resolve_server_port(&data_dir) {
        Ok(p) => p,
        Err(e) => {
            emit_error(&app, &e);
            return;
        }
    };

    emit_status(
        &app,
        "Preparando runtime do Paperclip (a primeira execução pode levar alguns segundos)...",
    );

    let context_dir = bundle_dest.join("context");
    let node_bin = paperclip::resolve_node_binary(&app);
    let server = match paperclip::start_server(
        &app,
        &data_dir,
        port,
        &context_dir,
        &node_bin,
        &session_token,
        &master_key,
    ) {
        Ok(srv) => srv,
        Err(e) => {
            emit_error(&app, &e);
            return;
        }
    };

    if let Some(state) = app.try_state::<ServerState>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = Some(server);
        }
    }

    emit_status(&app, "Aguardando servidor ficar pronto...");
    if let Err(e) = paperclip::wait_for_healthcheck(port, Duration::from_secs(60), || {
        if let Some(state) = app.try_state::<ServerState>() {
            if let Ok(mut guard) = state.0.lock() {
                if let Some(srv) = guard.as_mut() {
                    if let Some(exit_err) = srv.try_exit_status() {
                        return Err(exit_err);
                    }
                }
            }
        }
        Ok(())
    }) {
        emit_error(&app, &e);
        return;
    }

    match seed::seed_company_via_api(port, &bundle_dest, &data_dir) {
        Ok(seed::SeedOutcome::Seeded) => {
            emit_status(&app, "Time SquadIA (6 agentes e 17 skills) configurado.");
        }
        Ok(seed::SeedOutcome::Updated) => {
            emit_status(&app, "Agentes e skills do SquadIA atualizados.");
        }
        Ok(seed::SeedOutcome::Unchanged) => {}
        Err(e) => {
            if first_boot {
                emit_error(&app, &e);
                return;
            }
            eprintln!("[SquadIA] Falha ao atualizar bundle (seguindo com a versão anterior): {e}");
        }
    }

    match paperclip::resolve_paperclip_root(&app, &data_dir) {
        Ok(paperclip_root) => {
            match seed::ensure_creative_plugin(port, &paperclip_root) {
                Ok(true) => emit_status(&app, "Creative Engine registrado no Paperclip."),
                Ok(false) => {}
                Err(e) => eprintln!(
                    "[SquadIA] Plugin Creative Engine indisponível (seguindo sem ele): {e}"
                ),
            }
            match seed::ensure_stack_plugin(port, &paperclip_root) {
                Ok(true) => emit_status(&app, "Conectores SquadIA registrados no Paperclip."),
                Ok(false) => {}
                Err(e) => eprintln!(
                    "[SquadIA] Plugin de conectores indisponível (seguindo sem ele): {e}"
                ),
            }
            if let Err(e) = seed::sync_plugin_connections(port, &session_token) {
                eprintln!("[SquadIA] Sincronização das conexões do plugin falhou: {e}");
            }
        }
        Err(e) => eprintln!(
            "[SquadIA] Não foi possível localizar o Paperclip para instalar o plugin: {e}"
        ),
    }

    let target_url = format!("http://127.0.0.1:{port}/squadia?__squadia_token={session_token}");
    let parsed_url = match Url::parse(&target_url) {
        Ok(u) => u,
        Err(e) => {
            emit_error(&app, &format!("URL interna inválida ({target_url}): {e}"));
            return;
        }
    };

    if let Some(window) = app.get_webview_window("main") {
        if let Err(e) = window.navigate(parsed_url) {
            emit_error(&app, &format!("Falha ao abrir {target_url}: {e}"));
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .manage(ServerState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![open_external_url, master_reset])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                if window.label() == "main" {
                    shutdown_server(window.app_handle());
                }
            }
        })
        .setup(|app| {
            // Apply a pending Master Reset before the window is created: the
            // webview has no files open yet and the Paperclip server has not
            // started, so the allowlisted data/cache paths can be removed
            // safely. The normal bootstrap below then performs a fresh boot.
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Não foi possível localizar o diretório de dados do app: {e}"))?;
            match reset::apply_pending_master_reset(&data_dir) {
                Ok(Some(report)) => {
                    eprintln!(
                        "[SquadIA] Master Reset aplicado: {} entradas removidas, {} bytes liberados (componentes removidos: {}).",
                        report.removed_entries, report.freed_bytes, report.remove_components
                    );
                    for warning in &report.warnings {
                        eprintln!("[SquadIA] Master Reset aviso: {warning}");
                    }
                }
                Ok(None) => {}
                Err(e) => {
                    eprintln!("[SquadIA] Master Reset falhou: {e}");
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::Other,
                        format!("Master Reset falhou: {e}"),
                    )
                    .into());
                }
            }

            // The updater plugin requires a `plugins.updater` config block
            // (generated by scripts/build-release.mjs when signing is set up).
            if app.config().plugins.0.contains_key("updater") {
                if let Err(e) = app.handle().plugin(tauri_plugin_updater::Builder::new().build()) {
                    eprintln!("[SquadIA] Plugin updater não inicializado: {e}");
                }
            }
            // The main window is built here (instead of tauri.conf.json) so
            // external links and window.open requests go to the default browser.
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("SquadIA")
            .inner_size(1360.0, 860.0)
            .min_inner_size(1024.0, 680.0)
            .resizable(true)
            .center()
            .background_color(tauri::window::Color(11, 16, 28, 255))
            .initialization_script(EXTERNAL_LINKS_INIT_SCRIPT)
            .on_navigation(|url| {
                if is_external_url(url) {
                    if let Err(e) = open_in_default_browser(url) {
                        eprintln!("[SquadIA] {e}");
                    }
                    false
                } else {
                    true
                }
            })
            .on_new_window(|url, _features| {
                if is_external_url(&url) {
                    if let Err(e) = open_in_default_browser(&url) {
                        eprintln!("[SquadIA] {e}");
                    }
                    tauri::webview::NewWindowResponse::Deny
                } else {
                    tauri::webview::NewWindowResponse::Allow
                }
            })
            .build()?;

            let handle = app.handle().clone();
            thread::spawn(move || {
                bootstrap_runtime(handle);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Falha ao construir o aplicativo SquadIA Desktop");

    // Graceful shutdown on SIGINT/SIGTERM/SIGHUP (e.g. OS logout, kill, CI):
    // stop the Paperclip child process before exiting. Closing the window is
    // handled by the CloseRequested hook above.
    let signal_handle = app.handle().clone();
    if let Err(e) = ctrlc::set_handler(move || {
        shutdown_server(&signal_handle);
        std::process::exit(0);
    }) {
        eprintln!("[SquadIA] Não foi possível instalar handler de sinais: {e}");
    }

    app.run(|app_handle, event| match event {
        RunEvent::Exit | RunEvent::ExitRequested { .. } => {
            shutdown_server(app_handle);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "squadia-lib-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn random_hex_has_expected_shape() {
        let a = random_hex(24).unwrap();
        let b = random_hex(24).unwrap();
        assert_eq!(a.len(), 48);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn external_urls_are_classified_for_default_browser() {
        for (raw, expected) in [
            ("https://support.pagerduty.com/main/docs/pagerduty-mcp-server", true),
            ("http://example.com/path", true),
            ("mailto:suporte@squadia.com.br", true),
            ("http://127.0.0.1:43343/squadia", false),
            ("http://localhost:3100/x", false),
            ("http://[::1]:8080/x", false),
            ("tauri://localhost/index.html", false),
            ("about:blank", false),
            ("javascript:alert(1)", false),
        ] {
            let url = Url::parse(raw).unwrap();
            assert_eq!(is_external_url(&url), expected, "{raw}");
        }
    }

    #[test]
    fn master_key_is_created_once_and_reused() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::set_var("SQUADIA_DISABLE_KEYRING", "1");
        let dir = temp_dir("key");
        // Ensure the env override does not leak from the host environment.
        let previous = std::env::var("SQUADIA_MASTER_KEY").ok();
        std::env::remove_var("SQUADIA_MASTER_KEY");

        let first = load_or_create_master_key(&dir).unwrap();
        assert!(is_valid_hex_key(&first));
        let second = load_or_create_master_key(&dir).unwrap();
        assert_eq!(first, second);
        assert_eq!(
            fs::read_to_string(dir.join(MASTER_KEY_FILE)).unwrap().trim(),
            first
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join(MASTER_KEY_FILE)).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        std::env::remove_var("SQUADIA_DISABLE_KEYRING");
        if let Some(prev) = previous {
            std::env::set_var("SQUADIA_MASTER_KEY", prev);
        }
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn master_key_honors_valid_env_override() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::set_var("SQUADIA_DISABLE_KEYRING", "1");
        let dir = temp_dir("envkey");
        let previous = std::env::var("SQUADIA_MASTER_KEY").ok();
        let override_key = "b".repeat(64);
        std::env::set_var("SQUADIA_MASTER_KEY", &override_key);
        assert_eq!(load_or_create_master_key(&dir).unwrap(), override_key);
        assert!(!dir.join(MASTER_KEY_FILE).exists());

        std::env::remove_var("SQUADIA_DISABLE_KEYRING");
        match previous {
            Some(prev) => std::env::set_var("SQUADIA_MASTER_KEY", prev),
            None => std::env::remove_var("SQUADIA_MASTER_KEY"),
        }
        fs::remove_dir_all(&dir).ok();
    }
}
