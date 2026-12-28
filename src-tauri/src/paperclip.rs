use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

pub struct PaperclipServer {
    child: Child,
}

impl PaperclipServer {
    pub fn try_exit_status(&mut self) -> Option<String> {
        match self.child.try_wait() {
            Ok(Some(status)) => Some(format!(
                "O servidor Paperclip encerrou prematuramente ({status}). Verifique os logs acima."
            )),
            Ok(None) => None,
            Err(e) => Some(format!(
                "Não foi possível verificar o status do processo Paperclip: {e}"
            )),
        }
    }

    pub fn stop(&mut self) {
        if let Ok(Some(_)) = self.child.try_wait() {
            return;
        }

        #[cfg(unix)]
        {
            let pid = self.child.id().to_string();
            let _ = Command::new("kill")
                .args(["-TERM", &pid])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();

            let deadline = Instant::now() + Duration::from_secs(4);
            while Instant::now() < deadline {
                if let Ok(Some(_)) = self.child.try_wait() {
                    return;
                }
                thread::sleep(Duration::from_millis(100));
            }
        }

        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for PaperclipServer {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn find_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Falha ao alocar porta TCP local livre: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Falha ao ler endereço da porta local: {e}"))?
        .port();
    Ok(port)
}

/// Candidate locations for a bundled resource directory/file. Tauri places
/// resources either at the resource root or under a `resources/` prefix
/// depending on how the path was declared in `tauri.conf.json`.
fn resource_candidates(res_dir: &Path, name: &str) -> Vec<PathBuf> {
    vec![
        res_dir.join(name),
        res_dir.join("resources").join(name),
        res_dir.join("_up_").join(name),
        res_dir.join("_up_").join("resources").join(name),
    ]
}

pub fn resolve_paperclip_root(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("SQUADIA_PAPERCLIP_DIR") {
        let p = PathBuf::from(custom);
        if p.is_dir() {
            return Ok(p);
        }
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        for candidate in resource_candidates(&res_dir, "paperclip") {
            if candidate.is_dir() {
                return Ok(candidate);
            }
        }
    }

    if cfg!(debug_assertions) {
        let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../paperclip");
        if dev_path.is_dir() {
            return Ok(dev_path);
        }
    }

    Err(format!(
        "Diretório do Paperclip não encontrado nos recursos do aplicativo. \
         Reinstale o SquadIA Desktop ou, em desenvolvimento, rode `npm run prepare:paperclip` \
         (esperado em {})",
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../paperclip")
            .display()
    ))
}

pub fn resolve_bundle_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("SQUADIA_BUNDLE_DIR") {
        let p = PathBuf::from(custom);
        if p.is_dir() {
            return Ok(p);
        }
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        for candidate in resource_candidates(&res_dir, "squadia-bundle") {
            if candidate.is_dir() {
                return Ok(candidate);
            }
        }
    }

    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../squadia-bundle");
    if dev_path.is_dir() {
        return Ok(dev_path);
    }

    Err(format!(
        "Diretório squadia-bundle não encontrado. Esperado em {}",
        dev_path.display()
    ))
}

/// Resolves the Node.js binary: explicit override → bundled sidecar next to the
/// app resources → `node` from PATH (development).
pub fn resolve_node_binary(app: &AppHandle) -> PathBuf {
    if let Ok(custom) = std::env::var("SQUADIA_NODE_BIN") {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return p;
        }
    }

    let exe_name = if cfg!(target_os = "windows") { "node.exe" } else { "node" };
    if let Ok(res_dir) = app.path().resource_dir() {
        for candidate in resource_candidates(&res_dir, exe_name) {
            if candidate.is_file() {
                return candidate;
            }
        }
    }

    PathBuf::from(exe_name)
}

fn server_command(node_bin: &Path, paperclip_root: &Path) -> Result<Command, String> {
    let server_dir = paperclip_root.join("server");
    let dist_entry = server_dir.join("dist").join("index.js");
    let src_entry = server_dir.join("src").join("index.ts");
    let tsx_loader = server_dir
        .join("node_modules")
        .join("tsx")
        .join("dist")
        .join("loader.mjs");

    if tsx_loader.is_file() && dist_entry.is_file() {
        let mut c = Command::new(node_bin);
        c.args(["--import", "./node_modules/tsx/dist/loader.mjs", "dist/index.js"])
            .current_dir(&server_dir);
        Ok(c)
    } else if tsx_loader.is_file() && src_entry.is_file() {
        let mut c = Command::new(node_bin);
        c.args(["--import", "./node_modules/tsx/dist/loader.mjs", "src/index.ts"])
            .current_dir(&server_dir);
        Ok(c)
    } else if dist_entry.is_file() {
        let mut c = Command::new(node_bin);
        c.arg("dist/index.js").current_dir(&server_dir);
        Ok(c)
    } else if cfg!(debug_assertions) {
        #[cfg(target_os = "windows")]
        let pnpm_bin = "pnpm.cmd";
        #[cfg(not(target_os = "windows"))]
        let pnpm_bin = "pnpm";

        let mut c = Command::new(pnpm_bin);
        c.args(["--filter", "@paperclipai/server", "dev"])
            .current_dir(paperclip_root);
        Ok(c)
    } else {
        Err(format!(
            "Servidor Paperclip não encontrado em {}. O pacote de recursos está incompleto; \
             reinstale o SquadIA Desktop.",
            server_dir.display()
        ))
    }
}

pub fn start_server(
    app: &AppHandle,
    data_dir: &Path,
    port: u16,
    context_dir: &Path,
    node_bin: &Path,
    session_token: &str,
    master_key: &str,
) -> Result<PaperclipServer, String> {
    let paperclip_root = resolve_paperclip_root(app)?;
    let paperclip_home = data_dir.join("paperclip");
    fs::create_dir_all(&paperclip_home)
        .map_err(|e| format!("Falha ao criar diretório de dados do Paperclip: {e}"))?;

    let mut cmd = server_command(node_bin, &paperclip_root)?;

    cmd.env("HOST", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("PAPERCLIP_HOME", &paperclip_home)
        .env("PAPERCLIP_INSTANCE_ID", "squadia")
        .env("PAPERCLIP_DEPLOYMENT_MODE", "local_trusted")
        .env("SERVE_UI", "true")
        .env("PAPERCLIP_MIGRATION_AUTO_APPLY", "true")
        .env("PAPERCLIP_MIGRATION_PROMPT", "never")
        .env("SQUADIA_DATA_DIR", data_dir)
        .env("SQUADIA_CONTEXT_DIR", context_dir)
        .env("SQUADIA_SESSION_TOKEN", session_token)
        .env("SQUADIA_MASTER_KEY", master_key)
        .env("SQUADIA_APP_VERSION", env!("CARGO_PKG_VERSION"))
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd.spawn().map_err(|e| {
        format!(
            "Falha ao iniciar o servidor Paperclip em {} usando {}: {e}. \
             Verifique se o Node.js está instalado ou se o runtime empacotado está presente.",
            paperclip_root.display(),
            node_bin.display()
        )
    })?;

    Ok(PaperclipServer { child })
}

pub fn wait_for_healthcheck<F>(
    port: u16,
    timeout: Duration,
    mut check_alive: F,
) -> Result<(), String>
where
    F: FnMut() -> Result<(), String>,
{
    let url = format!("http://127.0.0.1:{port}/api/health");
    let deadline = Instant::now() + timeout;
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(2))
        .build();

    let mut last_error = String::from("Servidor ainda não respondeu.");

    while Instant::now() < deadline {
        check_alive()?;
        match agent.get(&url).call() {
            Ok(resp) if resp.status() == 200 => match resp.into_json::<serde_json::Value>() {
                Ok(body) => {
                    if body.get("status").and_then(|v| v.as_str()) == Some("ok") {
                        return Ok(());
                    }
                    last_error = format!("Healthcheck retornou status intermediário: {body}");
                }
                Err(e) => {
                    last_error = format!("Resposta inválida do healthcheck: {e}");
                }
            },
            Ok(resp) => {
                last_error = format!("Healthcheck retornou HTTP {}", resp.status());
            }
            Err(e) => {
                last_error = e.to_string();
            }
        }
        thread::sleep(Duration::from_millis(400));
    }

    Err(format!(
        "Tempo esgotado aguardando {url} ({}s). Último erro: {last_error}",
        timeout.as_secs()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_usable_free_port() {
        let port = find_free_port().expect("free port");
        assert!(port > 0);
        // The port should be bindable right after discovery (single-process test).
        let _listener = TcpListener::bind(("127.0.0.1", port)).expect("bind discovered port");
    }

    #[test]
    fn resource_candidates_cover_root_resources_and_up_layouts() {
        let base = Path::new("/opt/squadia");
        let candidates = resource_candidates(base, "paperclip");
        assert!(candidates.contains(&PathBuf::from("/opt/squadia/paperclip")));
        assert!(candidates.contains(&PathBuf::from("/opt/squadia/resources/paperclip")));
        assert!(candidates.contains(&PathBuf::from("/opt/squadia/_up_/paperclip")));
        assert!(candidates.contains(&PathBuf::from("/opt/squadia/_up_/resources/paperclip")));
    }

    #[test]
    fn server_command_prefers_compiled_dist_with_tsx_loader() {
        let base = std::env::temp_dir().join(format!("squadia-server-cmd-{}", std::process::id()));
        let server_dir = base.join("server");
        fs::create_dir_all(server_dir.join("dist")).unwrap();
        fs::create_dir_all(server_dir.join("node_modules/tsx/dist")).unwrap();
        fs::write(server_dir.join("dist/index.js"), "// dist").unwrap();
        fs::write(server_dir.join("node_modules/tsx/dist/loader.mjs"), "// loader").unwrap();

        let cmd = server_command(Path::new("/usr/bin/node"), &base).unwrap();
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            vec!["--import", "./node_modules/tsx/dist/loader.mjs", "dist/index.js"]
        );

        fs::remove_dir_all(&base).ok();
    }
}
