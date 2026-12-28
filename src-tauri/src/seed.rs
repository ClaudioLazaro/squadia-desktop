use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

const SEED_MARKER: &str = ".squadia-seeded-v1";
const MANIFEST_FILE: &str = ".squadia-bundle-manifest.json";

/// Tracks, for each bundle file we seeded, the hash of the content we wrote.
/// On the next boot:
/// - file missing in data dir           → copied from the bundle
/// - file unchanged since we seeded it   → upgraded to the new bundle version
/// - file edited by the user             → preserved (never overwritten)
/// - `context/*` files                   → only copied when absent (user content)
#[derive(Debug, Default, Serialize, Deserialize)]
struct SeedManifest {
    #[serde(default)]
    files: BTreeMap<String, String>,
}

fn read_manifest(path: &Path) -> SeedManifest {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<SeedManifest>(&raw).ok())
        .unwrap_or_default()
}

fn write_manifest(path: &Path, manifest: &SeedManifest) -> Result<(), String> {
    let body = serde_json::to_string_pretty(manifest)
        .map_err(|e| format!("Falha ao serializar manifesto do bundle: {e}"))?;
    fs::write(path, body).map_err(|e| format!("Falha ao gravar {}: {e}", path.display()))
}

/// FNV-1a 64-bit — stable, dependency-free content hash for manifest tracking.
pub fn content_hash(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

pub fn is_first_boot(data_dir: &Path) -> bool {
    let marker = data_dir.join(SEED_MARKER);
    if marker.exists() {
        return false;
    }

    let db_dir = data_dir
        .join("paperclip")
        .join("instances")
        .join("squadia")
        .join("db");

    match fs::read_dir(&db_dir) {
        Ok(mut entries) => entries.next().is_none(),
        Err(_) => true,
    }
}

pub fn sync_bundle_to_data_dir(bundle_src: &Path, data_dir: &Path) -> Result<PathBuf, String> {
    let bundle_dest = data_dir.join("squadia-bundle");
    fs::create_dir_all(&bundle_dest)
        .map_err(|e| format!("Falha ao criar diretório {}: {e}", bundle_dest.display()))?;

    let manifest_path = data_dir.join(MANIFEST_FILE);
    let mut manifest = read_manifest(&manifest_path);
    let mut manifest_changed = !manifest_path.exists();

    let mut stack = vec![bundle_src.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = fs::read_dir(&dir)
            .map_err(|e| format!("Falha ao ler diretório {}: {e}", dir.display()))?;
        for entry in entries {
            let entry =
                entry.map_err(|e| format!("Erro ao ler entrada em {}: {e}", dir.display()))?;
            let file_type = entry
                .file_type()
                .map_err(|e| format!("Erro ao inspecionar {}: {e}", entry.path().display()))?;
            let src_path = entry.path();
            if file_type.is_dir() {
                stack.push(src_path);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }

            let rel = src_path
                .strip_prefix(bundle_src)
                .map_err(|e| format!("Falha ao calcular caminho relativo de {}: {e}", src_path.display()))?;
            let rel_key = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            let dst_path = bundle_dest.join(rel);
            let is_context = rel
                .components()
                .next()
                .map(|first| first.as_os_str() == "context")
                .unwrap_or(false);

            let src_bytes = fs::read(&src_path)
                .map_err(|e| format!("Falha ao ler {}: {e}", src_path.display()))?;
            let src_hash = content_hash(&src_bytes);

            let dest_bytes = fs::read(&dst_path).ok();
            let dest_hash = dest_bytes.as_ref().map(|bytes| content_hash(bytes));
            let previously_seeded = manifest.files.get(&rel_key).cloned();

            let should_copy = match &dest_hash {
                // context files are user-owned: seed once, never overwrite.
                None => true,
                Some(_) if is_context => false,
                Some(existing) if existing == &src_hash => false,
                // Destination still matches what we seeded last time → safe to upgrade.
                Some(existing) => previously_seeded.as_deref() == Some(existing.as_str()),
            };

            if should_copy {
                if let Some(parent) = dst_path.parent() {
                    fs::create_dir_all(parent).map_err(|e| {
                        format!("Falha ao criar diretório {}: {e}", parent.display())
                    })?;
                }
                fs::write(&dst_path, &src_bytes).map_err(|e| {
                    format!(
                        "Falha ao copiar {} para {}: {e}",
                        src_path.display(),
                        dst_path.display()
                    )
                })?;
                if !is_context {
                    manifest.files.insert(rel_key, src_hash);
                    manifest_changed = true;
                }
            } else if !is_context && previously_seeded.is_none() {
                // A pre-existing file from an older app version (no manifest yet):
                // record its hash only if it equals the bundle, so future upgrades work.
                if dest_hash.as_deref() == Some(src_hash.as_str()) {
                    manifest.files.insert(rel_key, src_hash);
                    manifest_changed = true;
                }
            }
        }
    }

    if manifest_changed {
        write_manifest(&manifest_path, &manifest)?;
    }

    Ok(bundle_dest)
}

fn collect_portable_files(bundle_root: &Path) -> Result<Map<String, Value>, String> {
    let mut files = Map::new();

    for root_file in ["COMPANY.md", ".paperclip.yaml"] {
        let path = bundle_root.join(root_file);
        if path.is_file() {
            let content = fs::read_to_string(&path)
                .map_err(|e| format!("Falha ao ler {}: {e}", path.display()))?;
            files.insert(root_file.to_string(), Value::String(content));
        }
    }

    collect_matching_markdown(bundle_root, &bundle_root.join("agents"), "AGENTS.md", &mut files)?;
    collect_matching_markdown(bundle_root, &bundle_root.join("skills"), "SKILL.md", &mut files)?;

    Ok(files)
}

fn collect_matching_markdown(
    bundle_root: &Path,
    dir: &Path,
    target_filename: &str,
    files: &mut Map<String, Value>,
) -> Result<(), String> {
    if !dir.is_dir() {
        return Ok(());
    }

    let entries =
        fs::read_dir(dir).map_err(|e| format!("Falha ao ler diretório {}: {e}", dir.display()))?;

    for entry in entries {
        let entry = entry.map_err(|e| format!("Erro ao ler entrada em {}: {e}", dir.display()))?;
        let path = entry.path();
        if path.is_dir() {
            collect_matching_markdown(bundle_root, &path, target_filename, files)?;
        } else if path.is_file()
            && path.file_name().and_then(|n| n.to_str()) == Some(target_filename)
        {
            let rel = path
                .strip_prefix(bundle_root)
                .map_err(|e| format!("Falha ao calcular caminho relativo de {}: {e}", path.display()))?;
            let key = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            let content = fs::read_to_string(&path)
                .map_err(|e| format!("Falha ao ler {}: {e}", path.display()))?;
            files.insert(key, Value::String(content));
        }
    }

    Ok(())
}

pub fn seed_company_via_api(port: u16, bundle_dest: &Path, data_dir: &Path) -> Result<bool, String> {
    let marker = data_dir.join(SEED_MARKER);
    if marker.exists() {
        return Ok(false);
    }

    let files = collect_portable_files(bundle_dest)?;
    let expected_file_count = files.len();

    let payload = json!({
        "source": {
            "type": "inline",
            "files": files,
            "expectedFileCount": expected_file_count
        },
        "include": {
            "company": true,
            "agents": true,
            "projects": false,
            "issues": false,
            "skills": true
        },
        "target": {
            "mode": "new_company",
            "newCompanyName": "SquadIA"
        },
        "collisionStrategy": "skip"
    });

    let url = format!("http://127.0.0.1:{port}/api/companies/import");
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(30))
        .build();

    let response = agent
        .post(&url)
        .send_json(payload)
        .map_err(|e| format!("Falha ao importar empresa SquadIA via {url}: {e}"))?;

    let status = response.status();
    let body = response
        .into_string()
        .unwrap_or_else(|_| String::from("{\"status\":\"ok\"}"));

    if !(200..=299).contains(&status) {
        return Err(format!(
            "Importação inicial via {url} retornou HTTP {status}: {body}"
        ));
    }

    fs::write(&marker, body)
        .map_err(|e| format!("Falha ao gravar marcador {}: {e}", marker.display()))?;

    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "squadia-seed-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn write(path: &Path, content: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    #[test]
    fn content_hash_is_stable_and_distinct() {
        assert_eq!(content_hash(b"hello"), content_hash(b"hello"));
        assert_ne!(content_hash(b"hello"), content_hash(b"hello!"));
        assert_eq!(content_hash(b"").len(), 16);
    }

    #[test]
    fn sync_copies_bundle_and_preserves_context_and_user_edits() {
        let base = temp_dir("sync");
        let bundle = base.join("bundle");
        let data = base.join("data");

        write(&bundle.join("COMPANY.md"), "company v1");
        write(&bundle.join("agents/sdr/AGENTS.md"), "agent v1");
        write(&bundle.join("context/business.md"), "template context");

        let dest = sync_bundle_to_data_dir(&bundle, &data).unwrap();
        assert_eq!(fs::read_to_string(dest.join("COMPANY.md")).unwrap(), "company v1");
        assert_eq!(fs::read_to_string(dest.join("agents/sdr/AGENTS.md")).unwrap(), "agent v1");
        assert_eq!(fs::read_to_string(dest.join("context/business.md")).unwrap(), "template context");
        assert!(data.join(MANIFEST_FILE).exists());

        // User edits the agent and the context; bundle ships new content.
        write(&dest.join("agents/sdr/AGENTS.md"), "agent customized by user");
        write(&dest.join("context/business.md"), "user business context");
        write(&bundle.join("COMPANY.md"), "company v2");
        write(&bundle.join("agents/sdr/AGENTS.md"), "agent v2");
        write(&bundle.join("context/business.md"), "template context v2");

        sync_bundle_to_data_dir(&bundle, &data).unwrap();

        // Untouched file follows the bundle update.
        assert_eq!(fs::read_to_string(dest.join("COMPANY.md")).unwrap(), "company v2");
        // User customization survives the update.
        assert_eq!(
            fs::read_to_string(dest.join("agents/sdr/AGENTS.md")).unwrap(),
            "agent customized by user"
        );
        // Context files are never overwritten once they exist.
        assert_eq!(
            fs::read_to_string(dest.join("context/business.md")).unwrap(),
            "user business context"
        );

        // New files in the bundle are added.
        write(&bundle.join("skills/new/SKILL.md"), "new skill");
        sync_bundle_to_data_dir(&bundle, &data).unwrap();
        assert_eq!(fs::read_to_string(dest.join("skills/new/SKILL.md")).unwrap(), "new skill");

        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn sync_is_idempotent() {
        let base = temp_dir("idempotent");
        let bundle = base.join("bundle");
        let data = base.join("data");
        write(&bundle.join("COMPANY.md"), "company v1");

        sync_bundle_to_data_dir(&bundle, &data).unwrap();
        let manifest_first = fs::read_to_string(data.join(MANIFEST_FILE)).unwrap();
        let mtime_first = fs::metadata(data.join("squadia-bundle/COMPANY.md")).unwrap().modified().unwrap();

        std::thread::sleep(std::time::Duration::from_millis(20));
        sync_bundle_to_data_dir(&bundle, &data).unwrap();

        let manifest_second = fs::read_to_string(data.join(MANIFEST_FILE)).unwrap();
        let mtime_second = fs::metadata(data.join("squadia-bundle/COMPANY.md")).unwrap().modified().unwrap();
        assert_eq!(manifest_first, manifest_second);
        assert_eq!(mtime_first, mtime_second, "unchanged file must not be rewritten");

        fs::remove_dir_all(&base).ok();
    }
}
