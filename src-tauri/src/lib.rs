mod paperclip;
mod seed;

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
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

/// Returns the 32-byte (64 hex chars) master key used by the server to encrypt
/// integration secrets at rest with AES-256-GCM.
///
/// Resolution order:
/// 1. `SQUADIA_MASTER_KEY` environment variable (testing / advanced setups)
/// 2. `master.key` in the app data directory (mode 0600 on Unix), created on
///    first launch from OS randomness.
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

    let key = random_hex(32)?;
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

    let port = match paperclip::find_free_port() {
        Ok(p) => p,
        Err(e) => {
            emit_error(&app, &e);
            return;
        }
    };

    emit_status(&app, "Iniciando Paperclip e módulos SquadIA...");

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

    if first_boot {
        emit_status(&app, "Configurando time SquadIA e 11 skills...");
        if let Err(e) = seed::seed_company_via_api(port, &bundle_dest, &data_dir) {
            emit_error(&app, &e);
            return;
        }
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(ServerState(Mutex::new(None)))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                if window.label() == "main" {
                    shutdown_server(window.app_handle());
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            thread::spawn(move || {
                bootstrap_runtime(handle);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Falha ao construir o aplicativo SquadIA Desktop");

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
    fn master_key_is_created_once_and_reused() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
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

        if let Some(prev) = previous {
            std::env::set_var("SQUADIA_MASTER_KEY", prev);
        }
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn master_key_honors_valid_env_override() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp_dir("envkey");
        let previous = std::env::var("SQUADIA_MASTER_KEY").ok();
        let override_key = "b".repeat(64);
        std::env::set_var("SQUADIA_MASTER_KEY", &override_key);
        assert_eq!(load_or_create_master_key(&dir).unwrap(), override_key);
        assert!(!dir.join(MASTER_KEY_FILE).exists());

        match previous {
            Some(prev) => std::env::set_var("SQUADIA_MASTER_KEY", prev),
            None => std::env::remove_var("SQUADIA_MASTER_KEY"),
        }
        fs::remove_dir_all(&dir).ok();
    }
}
