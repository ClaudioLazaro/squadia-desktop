use std::fs;
use std::fs::File;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use flate2::read::GzDecoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tar::Archive;
use tauri::{AppHandle, Manager};

pub const RUNTIME_ARCHIVE_NAME: &str = "paperclip-runtime.tar.gz";
const RUNTIME_VERSION_MARKER: &str = ".squadia-runtime-version";
const RUNTIME_MANIFEST_NAME: &str = "runtime-manifest.json";
const RUNTIME_MANIFEST_SCHEMA: &str = "squadia.runtime-manifest.v1";

#[derive(Deserialize)]
struct RuntimeManifest {
    schema: String,
    files: Vec<RuntimeManifestFile>,
}

#[derive(Deserialize)]
struct RuntimeManifestFile {
    path: String,
    #[serde(rename = "type")]
    kind: String,
    size: Option<u64>,
    sha256: Option<String>,
    target: Option<String>,
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path)
        .map_err(|e| format!("Falha ao abrir {} para integridade: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = std::io::Read::read(&mut file, &mut buffer)
            .map_err(|e| format!("Falha ao ler {} para integridade: {e}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Verifies `runtime-manifest.json` when present. Older archives without a
/// manifest remain accepted during the transition; a present manifest is
/// enforced strictly (schema, relative paths, sizes, SHA-256, symlinks).
fn verify_runtime_manifest(root: &Path) -> Result<bool, String> {
    let manifest_path = root.join(RUNTIME_MANIFEST_NAME);
    if !manifest_path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Falha ao ler manifesto do runtime: {e}"))?;
    let manifest: RuntimeManifest = serde_json::from_str(&raw)
        .map_err(|e| format!("Manifesto do runtime inválido: {e}"))?;
    if manifest.schema != RUNTIME_MANIFEST_SCHEMA {
        return Err(format!(
            "Schema de manifesto do runtime não suportado: {}",
            manifest.schema
        ));
    }
    for entry in &manifest.files {
        let relative = Path::new(&entry.path);
        if entry.path.is_empty()
            || relative.is_absolute()
            || relative
                .components()
                .any(|component| matches!(component, std::path::Component::ParentDir))
        {
            return Err(format!("Caminho inseguro no manifesto: {}", entry.path));
        }
        let absolute = root.join(relative);
        match entry.kind.as_str() {
            "symlink" => {
                let target = entry
                    .target
                    .as_deref()
                    .ok_or_else(|| format!("Symlink sem alvo no manifesto: {}", entry.path))?;
                let actual = fs::read_link(&absolute)
                    .map_err(|e| format!("Symlink ausente no runtime {}: {e}", entry.path))?;
                if actual.to_string_lossy() != target {
                    return Err(format!("Alvo de symlink divergente: {}", entry.path));
                }
            }
            "file" => {
                let metadata = fs::metadata(&absolute)
                    .map_err(|e| format!("Arquivo do manifesto ausente {}: {e}", entry.path))?;
                if !metadata.is_file() {
                    return Err(format!("Entrada de manifesto não é arquivo: {}", entry.path));
                }
                if let Some(expected_size) = entry.size {
                    if metadata.len() != expected_size {
                        return Err(format!("Tamanho divergente no runtime: {}", entry.path));
                    }
                }
                let expected_hash = entry
                    .sha256
                    .as_deref()
                    .ok_or_else(|| format!("Hash ausente no manifesto: {}", entry.path))?;
                if sha256_file(&absolute)? != expected_hash {
                    return Err(format!("SHA-256 divergente no runtime: {}", entry.path));
                }
            }
            other => return Err(format!("Tipo de entrada desconhecido ({other}): {}", entry.path)),
        }
    }
    Ok(true)
}

fn runtime_version() -> String {
    // Bump the suffix when the extracted layout or archive format changes.
    format!("{}-v1", env!("CARGO_PKG_VERSION"))
}

#[cfg(unix)]
fn ensure_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = fs::metadata(path) {
        let mode = meta.permissions().mode();
        if mode & 0o111 == 0 {
            let mut perms = meta.permissions();
            perms.set_mode(mode | 0o755);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

#[cfg(not(unix))]
fn ensure_executable(_path: &Path) {}

fn find_runtime_archive(app: &AppHandle) -> Option<PathBuf> {
    let res_dir = app.path().resource_dir().ok()?;
    resource_candidates(&res_dir, RUNTIME_ARCHIVE_NAME)
        .into_iter()
        .find(|candidate| candidate.is_file())
}

/// Extracts `paperclip-runtime.tar.gz` into `dest` (preserving symlinks and
/// permissions) and writes the runtime version marker. Removes `dest` on error.
pub fn extract_runtime_archive(
    archive_path: &Path,
    dest: &Path,
    version: &str,
) -> Result<(), String> {
    if dest.exists() {
        fs::remove_dir_all(dest)
            .map_err(|e| format!("Falha ao limpar {}: {e}", dest.display()))?;
    }
    fs::create_dir_all(dest).map_err(|e| format!("Falha ao criar {}: {e}", dest.display()))?;

    let result = (|| -> Result<(), String> {
        let file = File::open(archive_path)
            .map_err(|e| format!("Falha ao abrir {}: {e}", archive_path.display()))?;
        let mut archive = Archive::new(GzDecoder::new(file));
        archive.unpack(dest).map_err(|e| {
            format!(
                "Falha ao extrair o runtime de {}: {e}",
                archive_path.display()
            )
        })?;
        let has_dist_entry = dest.join("server").join("dist").join("index.js").is_file();
        let has_bundle_entry = dest
            .join("server")
            .join("dist-runtime")
            .join("index.mjs")
            .is_file();
        if !has_dist_entry && !has_bundle_entry {
            return Err(
                "Runtime extraído não contém server/dist/index.js nem server/dist-runtime/index.mjs."
                    .to_string(),
            );
        }
        verify_runtime_manifest(dest)?;
        fs::write(dest.join(RUNTIME_VERSION_MARKER), version)
            .map_err(|e| format!("Falha ao gravar marcador do runtime: {e}"))?;
        Ok(())
    })();

    if result.is_err() {
        let _ = fs::remove_dir_all(dest);
    }
    result
}

/// Returns the extracted runtime directory, extracting the bundled archive on
/// first boot or after an app update (version marker mismatch).
fn ensure_extracted_runtime(app: &AppHandle, data_dir: &Path) -> Result<Option<PathBuf>, String> {
    let runtime_root = data_dir.join("runtime");
    let target = runtime_root.join("paperclip");
    let version = runtime_version();

    let marker_ok = fs::read_to_string(target.join(RUNTIME_VERSION_MARKER))
        .map(|value| value.trim() == version)
        .unwrap_or(false);
    let extracted_entry_ok = target.join("server").join("dist").join("index.js").is_file()
        || target
            .join("server")
            .join("dist-runtime")
            .join("index.mjs")
            .is_file();
    if marker_ok && extracted_entry_ok {
        return Ok(Some(target));
    }

    let Some(archive) = find_runtime_archive(app) else {
        return Ok(None);
    };

    fs::create_dir_all(&runtime_root)
        .map_err(|e| format!("Falha ao criar {}: {e}", runtime_root.display()))?;
    let staging = runtime_root.join(format!("paperclip.extract-{}", std::process::id()));
    let _ = fs::remove_dir_all(&staging);
    extract_runtime_archive(&archive, &staging, &version)?;
    activate_runtime_directory(&staging, &target, &runtime_root)?;
    Ok(Some(target))
}

/// Swaps the freshly extracted runtime into place while keeping the previous
/// directory as a rollback backup. On any failure the previous runtime is
/// restored and the staging directory is removed.
fn activate_runtime_directory(staging: &Path, target: &Path, runtime_root: &Path) -> Result<(), String> {
    let backup = runtime_root.join(format!("paperclip.previous-{}", std::process::id()));
    let _ = fs::remove_dir_all(&backup);
    let had_target = target.exists();
    if had_target {
        fs::rename(target, &backup).map_err(|e| {
            let _ = fs::remove_dir_all(staging);
            format!("Falha ao preparar rollback do runtime: {e}")
        })?;
    }
    if let Err(error) = fs::rename(staging, target) {
        if had_target {
            let _ = fs::rename(&backup, target);
        }
        let _ = fs::remove_dir_all(staging);
        return Err(format!(
            "Falha ao ativar o runtime extraído em {}: {error}",
            target.display()
        ));
    }
    if had_target {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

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

const SERVER_PORT_FILE: &str = "paperclip-server-port";

fn read_persisted_port(data_dir: &Path) -> Option<u16> {
    let raw = fs::read_to_string(data_dir.join(SERVER_PORT_FILE)).ok()?;
    let port = raw.trim().parse::<u16>().ok()?;
    if port == 0 { None } else { Some(port) }
}

fn persist_port(data_dir: &Path, port: u16) -> Result<(), String> {
    fs::write(data_dir.join(SERVER_PORT_FILE), format!("{port}\n"))
        .map_err(|e| format!("Falha ao salvar a porta local do Paperclip: {e}"))
}

fn is_port_bindable(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// Reuses the last loopback port across app restarts. Durable native runner
/// processes reconnect to the controller URL captured at launch time, so a
/// new random port on every boot would strand an in-flight run in ownership
/// recovery. Falls back to a fresh free port when the saved port is taken.
pub fn resolve_server_port(data_dir: &Path) -> Result<u16, String> {
    if let Some(saved) = read_persisted_port(data_dir) {
        if is_port_bindable(saved) {
            return Ok(saved);
        }
    }
    let port = find_free_port()?;
    persist_port(data_dir, port)?;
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

pub fn resolve_paperclip_root(app: &AppHandle, data_dir: &Path) -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("SQUADIA_PAPERCLIP_DIR") {
        let p = PathBuf::from(custom);
        if p.is_dir() {
            return Ok(p);
        }
    }

    if let Some(extracted) = ensure_extracted_runtime(app, data_dir)? {
        return Ok(extracted);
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
        "Runtime do Paperclip não encontrado ({} ausente nos recursos do aplicativo). \
         Reinstale o SquadIA Desktop ou, em desenvolvimento, rode `npm run prepare:paperclip` \
         (esperado em {})",
        RUNTIME_ARCHIVE_NAME,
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

    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../squadia-bundle");

    // In debug/dev runs the workspace bundle is the source of truth: Tauri
    // copies resources into target/debug/_up_ at build time, which would
    // otherwise shadow edits made to squadia-bundle/ after the last build.
    #[cfg(debug_assertions)]
    if dev_path.is_dir() {
        return Ok(dev_path);
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        for candidate in resource_candidates(&res_dir, "squadia-bundle") {
            if candidate.is_dir() {
                return Ok(candidate);
            }
        }
    }

    #[cfg(not(debug_assertions))]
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
            ensure_executable(&p);
            return p;
        }
    }

    let exe_name = if cfg!(target_os = "windows") { "node.exe" } else { "node" };
    if let Ok(res_dir) = app.path().resource_dir() {
        for candidate in resource_candidates(&res_dir, exe_name) {
            if candidate.is_file() {
                ensure_executable(&candidate);
                return candidate;
            }
        }
    }

    PathBuf::from(exe_name)
}

fn server_command(node_bin: &Path, paperclip_root: &Path) -> Result<Command, String> {
    let server_dir = paperclip_root.join("server");
    let bundle_entry = server_dir.join("dist-runtime").join("index.mjs");
    let dist_entry = server_dir.join("dist").join("index.js");

    if bundle_entry.is_file() {
        let mut c = Command::new(node_bin);
        c.arg("dist-runtime/index.mjs").current_dir(&server_dir);
        return Ok(c);
    }

    // Production fallback boots compiled dist with plain Node (no tsx loader).
    // Shared @squadia packages resolve through workspace symlinks to erasable
    // TypeScript sources, which Node 24+ strips natively.
    if dist_entry.is_file() {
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
    let paperclip_root = resolve_paperclip_root(app, data_dir)?;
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
    fn server_command_prefers_bundled_runtime_entry_when_present() {
        let base = std::env::temp_dir().join(format!("squadia-bundle-entry-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let server_dir = base.join("server");
        fs::create_dir_all(server_dir.join("dist-runtime")).unwrap();
        fs::create_dir_all(server_dir.join("dist")).unwrap();
        fs::create_dir_all(server_dir.join("node_modules/tsx/dist")).unwrap();
        fs::write(server_dir.join("dist-runtime/index.mjs"), "// bundle").unwrap();
        fs::write(server_dir.join("dist/index.js"), "// dist").unwrap();
        fs::write(server_dir.join("node_modules/tsx/dist/loader.mjs"), "// loader").unwrap();

        let cmd = server_command(Path::new("/usr/bin/node"), &base).unwrap();
        let args: Vec<String> = cmd
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        assert_eq!(args, vec!["dist-runtime/index.mjs"]);

        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn server_command_uses_compiled_dist_without_tsx_loader() {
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
        assert_eq!(args, vec!["dist/index.js"]);

        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn server_command_prefers_dist_fallback_when_bundle_is_missing() {
        let base = std::env::temp_dir().join(format!("squadia-server-fallback-{}", std::process::id()));
        let server_dir = base.join("server");
        fs::create_dir_all(server_dir.join("dist")).unwrap();
        fs::write(server_dir.join("dist/index.js"), "// dist").unwrap();

        let cmd = server_command(Path::new("/usr/bin/node"), &base).unwrap();
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args, vec!["dist/index.js"]);

        fs::remove_dir_all(&base).ok();
    }
    fn build_runtime_archive(path: &Path) {
        let file = File::create(path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        let mut builder = tar::Builder::new(encoder);

        let content = b"// runtime entry\n";
        let mut header = tar::Header::new_gnu();
        header.set_size(content.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, "server/dist/index.js", &content[..])
            .unwrap();

        #[cfg(unix)]
        {
            let mut link_header = tar::Header::new_gnu();
            link_header.set_entry_type(tar::EntryType::Symlink);
            link_header.set_size(0);
            link_header.set_mode(0o777);
            builder
                .append_link(&mut link_header, "node_modules/link", "../server")
                .unwrap();
        }

        builder.into_inner().unwrap().finish().unwrap();
    }

    fn build_archive_with_manifest(archive_path: &Path, entry: &[u8], manifest_hash: &str) {
        let file = File::create(archive_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        let mut builder = tar::Builder::new(encoder);
        let mut header = tar::Header::new_gnu();
        header.set_size(entry.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, "server/dist/index.js", entry)
            .unwrap();
        let manifest = format!(
            "{{\"schema\":\"squadia.runtime-manifest.v1\",\"files\":[{{\"path\":\"server/dist/index.js\",\"type\":\"file\",\"size\":{},\"sha256\":\"{}\"}}]}}",
            entry.len(),
            manifest_hash
        );
        let mut manifest_header = tar::Header::new_gnu();
        manifest_header.set_size(manifest.len() as u64);
        manifest_header.set_mode(0o644);
        manifest_header.set_cksum();
        builder
            .append_data(&mut manifest_header, "runtime-manifest.json", manifest.as_bytes())
            .unwrap();
        builder.into_inner().unwrap().finish().unwrap();
    }

    #[test]
    fn verifies_runtime_manifest_and_rejects_tampered_files() {
        let base = std::env::temp_dir().join(format!("squadia-manifest-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let entry = b"// runtime entry\n";
        let hash = format!("{:x}", Sha256::digest(entry));
        let valid_archive = base.join("valid.tar.gz");
        build_archive_with_manifest(&valid_archive, entry, &hash);
        let dest = base.join("valid");
        extract_runtime_archive(&valid_archive, &dest, "1.0.0-v1").unwrap();
        assert!(dest.join(RUNTIME_MANIFEST_NAME).is_file());

        let tampered_archive = base.join("tampered.tar.gz");
        build_archive_with_manifest(&tampered_archive, entry, &"0".repeat(64));
        let bad_dest = base.join("tampered");
        let err = extract_runtime_archive(&tampered_archive, &bad_dest, "1.0.0-v1").unwrap_err();
        assert!(err.contains("SHA-256 divergente"), "unexpected error: {err}");
        assert!(!bad_dest.exists());
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn activate_runtime_directory_swaps_and_restores_previous_runtime() {
        let base = std::env::temp_dir().join(format!("squadia-activate-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("runtime");
        let target = root.join("paperclip");
        let staging = root.join("staging");
        fs::create_dir_all(target.join("server/dist")).unwrap();
        fs::write(target.join("server/dist/index.js"), "// old\n").unwrap();
        fs::create_dir_all(staging.join("server/dist")).unwrap();
        fs::write(staging.join("server/dist/index.js"), "// new\n").unwrap();

        activate_runtime_directory(&staging, &target, &root).unwrap();
        assert_eq!(fs::read_to_string(target.join("server/dist/index.js")).unwrap(), "// new\n");
        assert!(!staging.exists());

        let missing_staging = root.join("missing");
        let err = activate_runtime_directory(&missing_staging, &target, &root).unwrap_err();
        assert!(err.contains("Falha ao ativar"));
        assert_eq!(fs::read_to_string(target.join("server/dist/index.js")).unwrap(), "// new\n");
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn extracts_runtime_archive_preserving_symlinks_and_writes_marker() {
        let base = std::env::temp_dir().join(format!("squadia-archive-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let archive_path = base.join("runtime.tar.gz");
        build_runtime_archive(&archive_path);
        let dest = base.join("extracted");

        extract_runtime_archive(&archive_path, &dest, "1.0.0-v1").unwrap();

        assert_eq!(
            fs::read_to_string(dest.join("server/dist/index.js")).unwrap(),
            "// runtime entry\n"
        );
        assert_eq!(
            fs::read_to_string(dest.join(".squadia-runtime-version")).unwrap(),
            "1.0.0-v1"
        );
        #[cfg(unix)]
        {
            let link = dest.join("node_modules/link");
            assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
            assert!(dest.join("node_modules/link/dist/index.js").is_file());
        }

        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn extracts_bundle_only_runtime_archive() {
        let base = std::env::temp_dir().join(format!("squadia-bundle-archive-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let archive_path = base.join("bundle.tar.gz");
        {
            let file = File::create(&archive_path).unwrap();
            let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
            let mut builder = tar::Builder::new(encoder);
            let content = b"// bundled runtime entry\n";
            let mut header = tar::Header::new_gnu();
            header.set_size(content.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder
                .append_data(&mut header, "server/dist-runtime/index.mjs", &content[..])
                .unwrap();
            builder.into_inner().unwrap().finish().unwrap();
        }
        let dest = base.join("extracted");
        extract_runtime_archive(&archive_path, &dest, "1.0.0-v1").unwrap();
        assert_eq!(
            fs::read_to_string(dest.join("server/dist-runtime/index.mjs")).unwrap(),
            "// bundled runtime entry\n"
        );
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn rejects_invalid_archive_and_cleans_up_destination() {
        let base = std::env::temp_dir().join(format!("squadia-bad-archive-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let archive_path = base.join("broken.tar.gz");
        fs::write(&archive_path, b"not a gzip archive").unwrap();
        let dest = base.join("extracted");

        let err = extract_runtime_archive(&archive_path, &dest, "1.0.0-v1").unwrap_err();
        assert!(err.contains("Falha ao extrair"));
        assert!(!dest.exists());

        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn reuses_persisted_server_port_across_restarts() {
        let dir = std::env::temp_dir().join(format!("squadia-port-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        let port = find_free_port().expect("free port");
        persist_port(&dir, port).expect("persist port");
        assert_eq!(resolve_server_port(&dir).expect("resolve port"), port);
        let _ = fs::remove_dir_all(&dir);
    }
}
