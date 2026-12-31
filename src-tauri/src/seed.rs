use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

const SEED_MARKER: &str = ".squadia-seeded-v1";
const SYNC_MARKER_FILE: &str = ".squadia-bundle-sync.json";
const MANIFEST_FILE: &str = ".squadia-bundle-manifest.json";

#[derive(Debug, PartialEq, Eq)]
pub enum SeedOutcome {
    Unchanged,
    Seeded,
    Updated,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct SyncMarker {
    hash: String,
    #[serde(rename = "companyId")]
    company_id: String,
}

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

/// Stable hash over the importable bundle files, used to detect when agents,
/// skills or company metadata changed and need to be re-imported.
pub fn bundle_files_hash(files: &Map<String, Value>) -> String {
    let mut keys: Vec<&String> = files.keys().collect();
    keys.sort();
    let mut buffer = String::new();
    for key in keys {
        buffer.push_str(key);
        buffer.push('\0');
        if let Some(Value::String(content)) = files.get(key) {
            buffer.push_str(content);
        }
        buffer.push('\0');
    }
    content_hash(buffer.as_bytes())
}

fn parse_company_id(body: &str) -> Option<String> {
    serde_json::from_str::<Value>(body)
        .ok()?
        .get("company")?
        .get("id")?
        .as_str()
        .map(|id| id.to_string())
        .filter(|id| !id.is_empty())
}

fn read_sync_marker(path: &Path) -> Option<SyncMarker> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<SyncMarker>(&raw).ok())
}

fn write_sync_marker(path: &Path, company_id: &str, hash: &str) -> Result<(), String> {
    let marker = SyncMarker {
        hash: hash.to_string(),
        company_id: company_id.to_string(),
    };
    let body = serde_json::to_string_pretty(&marker)
        .map_err(|e| format!("Falha ao serializar marcador de sincronização: {e}"))?;
    fs::write(path, body).map_err(|e| format!("Falha ao gravar {}: {e}", path.display()))
}

fn post_company_import(port: u16, payload: &Value) -> Result<String, String> {
    let url = format!("http://127.0.0.1:{port}/api/companies/import");
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(30))
        .build();

    let response = agent
        .post(&url)
        .send_json(payload.clone())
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
    Ok(body)
}

/// Runs on every boot:
/// - first boot: imports the company, agents and skills (`new_company`), writing
///   `.squadia-seeded-v1` and `.squadia-bundle-sync.json`;
/// - later boots: when the bundle content hash changes, re-imports into the
///   existing company with `collisionStrategy: "replace"` so existing installs
///   receive updated agent instructions and skills;
/// - unchanged bundle: no-op.
pub fn seed_company_via_api(
    port: u16,
    bundle_dest: &Path,
    data_dir: &Path,
) -> Result<SeedOutcome, String> {
    let marker = data_dir.join(SEED_MARKER);
    let sync_marker_path = data_dir.join(SYNC_MARKER_FILE);
    let files = collect_portable_files(bundle_dest)?;
    let expected_file_count = files.len();
    let hash = bundle_files_hash(&files);

    if !marker.exists() {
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
        let body = post_company_import(port, &payload)?;
        fs::write(&marker, &body)
            .map_err(|e| format!("Falha ao gravar marcador {}: {e}", marker.display()))?;
        let company_id = parse_company_id(&body).unwrap_or_default();
        if !company_id.is_empty() {
            write_sync_marker(&sync_marker_path, &company_id, &hash)?;
        }
        return Ok(SeedOutcome::Seeded);
    }

    let existing_marker = read_sync_marker(&sync_marker_path);
    if existing_marker
        .as_ref()
        .map(|entry| entry.hash == hash)
        .unwrap_or(false)
    {
        return Ok(SeedOutcome::Unchanged);
    }

    let seeded_body = fs::read_to_string(&marker).unwrap_or_default();
    let company_id = existing_marker
        .as_ref()
        .map(|entry| entry.company_id.clone())
        .filter(|id| !id.is_empty())
        .or_else(|| parse_company_id(&seeded_body))
        .unwrap_or_default();

    if company_id.is_empty() {
        // Legacy install without a recorded company id: do not risk a wrong
        // import; mark as synced so we do not retry every boot.
        write_sync_marker(&sync_marker_path, "", &hash)?;
        return Ok(SeedOutcome::Unchanged);
    }

    let updated = apply_bundle_updates_to_company(port, &company_id, &files)?;
    write_sync_marker(&sync_marker_path, &company_id, &hash)?;
    if updated > 0 {
        Ok(SeedOutcome::Updated)
    } else {
        Ok(SeedOutcome::Unchanged)
    }
}

fn ureq_json(method: &str, url: &str, body: Option<&Value>) -> Result<(u16, Value), String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(30))
        .build();
    let request = agent.request(method, url);
    let response = match body {
        Some(payload) => request.send_json(payload.clone()),
        None => request.call(),
    };
    match response {
        Ok(resp) => {
            let status = resp.status();
            let value = resp.into_json::<Value>().unwrap_or(Value::Null);
            Ok((status, value))
        }
        Err(ureq::Error::Status(code, resp)) => {
            let text = resp.into_string().unwrap_or_default();
            let snippet: String = text.chars().take(300).collect();
            Err(format!("{method} {url} retornou HTTP {code}: {snippet}"))
        }
        Err(err) => Err(format!("{method} {url} falhou: {err}")),
    }
}

fn extract_list(value: &Value, keys: &[&str]) -> Vec<Value> {
    if let Some(array) = value.as_array() {
        return array.clone();
    }
    for key in keys {
        if let Some(array) = value.get(*key).and_then(|v| v.as_array()) {
            return array.clone();
        }
    }
    Vec::new()
}

/// Splits YAML frontmatter from the markdown body: returns (fields, body).
fn split_frontmatter(raw: &str) -> (std::collections::HashMap<String, String>, String) {
    let mut fields = std::collections::HashMap::new();
    let normalized = raw.replace("\r\n", "\n");
    if !normalized.starts_with("---\n") {
        return (fields, normalized);
    }
    let rest = &normalized[4..];
    let Some(end_idx) = rest.find("\n---") else {
        return (fields, normalized);
    };
    let header = &rest[..end_idx];
    for line in header.lines() {
        if let Some((key, value)) = line.split_once(':') {
            let clean = value.trim().trim_matches('"').trim_matches('\'').to_string();
            fields.insert(key.trim().to_string(), clean);
        }
    }
    let body_start = end_idx + 4;
    let body = rest[body_start..].trim_start_matches('\n').to_string();
    (fields, body)
}

fn parse_frontmatter_list(raw: &str, list_key: &str) -> Vec<String> {
    let normalized = raw.replace("\r\n", "\n");
    if !normalized.starts_with("---\n") {
        return Vec::new();
    }
    let rest = &normalized[4..];
    let Some(end_idx) = rest.find("\n---") else {
        return Vec::new();
    };
    let header = &rest[..end_idx];
    let mut in_list = false;
    let mut items = Vec::new();
    for line in header.lines() {
        if !in_list {
            if let Some((key, value)) = line.split_once(':') {
                if key.trim() == list_key {
                    let inline = value.trim();
                    if inline.is_empty() {
                        in_list = true;
                    } else if inline.starts_with('[') {
                        let inner = inline.trim_matches(|c| c == '[' || c == ']');
                        for part in inner.split(',') {
                            let clean = part.trim().trim_matches('"').trim_matches('\'');
                            if !clean.is_empty() {
                                items.push(clean.to_string());
                            }
                        }
                    } else {
                        items.push(inline.trim_matches('"').trim_matches('\'').to_string());
                    }
                }
            }
        } else {
            let trimmed = line.trim();
            if let Some(item) = trimmed.strip_prefix("- ") {
                let clean = item.trim().trim_matches('"').trim_matches('\'');
                if !clean.is_empty() {
                    items.push(clean.to_string());
                }
            } else {
                break;
            }
        }
    }
    items
}

fn fetch_company_skills(
    base: &str,
    company_id: &str,
) -> Result<std::collections::HashMap<String, (String, String)>, String> {
    let (_, value) = ureq_json("GET", &format!("{base}/companies/{company_id}/skills"), None)?;
    let list = extract_list(&value, &["skills", "data"]);
    let mut map = std::collections::HashMap::new();
    for skill in &list {
        let id = skill.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if id.is_empty() {
            continue;
        }
        let slug = skill.get("slug").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let key = skill.get("key").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if !slug.is_empty() {
            map.insert(slug, (id, key));
        }
    }
    Ok(map)
}

/// Matches a bundle agent to an existing company agent.
///
/// Matching by name is always preferred. Role matching is only used as a
/// fallback when the role is unique inside the bundle: several bundle agents
/// may legitimately share a role (e.g. Creative Director and Landing Page
/// Agent are both `designer`), and matching by role alone would overwrite the
/// wrong agent's instructions and skills.
fn match_existing_agent_id(
    frontmatter_slug: Option<&str>,
    frontmatter_name: Option<&str>,
    frontmatter_role: Option<&str>,
    bundle_role_count: &std::collections::HashMap<String, usize>,
    agents_by_key: &std::collections::HashMap<String, String>,
    agents_by_name: &std::collections::HashMap<String, String>,
    agents_by_role: &std::collections::HashMap<String, String>,
) -> Option<String> {
    // Stable functional identity wins over mutable display names.
    if let Some(slug) = frontmatter_slug {
        if let Some(id) = agents_by_key.get(slug) {
            return Some(id.clone());
        }
    }
    if let Some(name) = frontmatter_name {
        if let Some(id) = agents_by_name.get(name) {
            return Some(id.clone());
        }
    }
    let role = frontmatter_role?;
    if bundle_role_count.get(role).copied().unwrap_or(0) > 1 {
        return None;
    }
    agents_by_role.get(role).cloned()
}

fn agent_metadata_key(agent: &Value) -> Option<String> {
    agent
        .get("metadata")
        .and_then(|metadata| metadata.get("squadiaAgentKey"))
        .and_then(|key| key.as_str())
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty())
}

fn agent_metadata_with_key(agent: &Value, slug: &str) -> Value {
    let mut metadata = agent
        .get("metadata")
        .and_then(|value| value.as_object())
        .cloned()
        .unwrap_or_default();
    metadata.insert("squadiaAgentKey".to_string(), Value::String(slug.to_string()));
    Value::Object(metadata)
}

fn resolve_manager_agent_id(
    manager_slug: Option<&String>,
    bundle_names_by_slug: &std::collections::HashMap<String, String>,
    bundle_role_by_slug: &std::collections::HashMap<String, String>,
    bundle_role_count: &std::collections::HashMap<String, usize>,
    agents_by_key: &std::collections::HashMap<String, String>,
    agents_by_name: &std::collections::HashMap<String, String>,
    agents_by_role: &std::collections::HashMap<String, String>,
) -> Option<String> {
    let manager_slug = manager_slug?.trim();
    if manager_slug.is_empty() || manager_slug == "null" {
        return None;
    }
    if let Some(id) = agents_by_key.get(manager_slug) {
        return Some(id.clone());
    }
    if let Some(manager_name) = bundle_names_by_slug.get(manager_slug) {
        if let Some(id) = agents_by_name.get(manager_name) {
            return Some(id.clone());
        }
    }
    let role = bundle_role_by_slug.get(manager_slug)?;
    if bundle_role_count.get(role).copied().unwrap_or(0) > 1 {
        return None;
    }
    agents_by_role.get(role).cloned()
}

const VALID_AGENT_ROLES: [&str; 12] = [
    "ceo", "cto", "cmo", "cfo", "security", "engineer", "designer", "pm", "qa", "devops",
    "researcher", "general",
];

/// `adapterConfig` keys that define an agent's AI provider/model and are safe to
/// inherit from an existing agent. Paths, skill sync and other per-agent state
/// stay out so the new agent gets its own instructions bundle.
const AGENT_AI_ADAPTER_KEYS: &[&str] = &[
    "model",
    "provider",
    "acpxAgent",
    "acpxPermissionMode",
    "codexPermissionMode",
    "modelReasoningEffort",
    "effort",
    "thinking",
    "maxTokens",
];

/// Picks the company's reference AI configuration for agents created by the
/// bundle sync. Without it, a new agent would fall back to `claude_local` with
/// no model and no AI connection binding, which fails against companies that
/// run on a non-Anthropic provider (for example DeepSeek).
fn agent_ai_template(existing_agents: &[Value]) -> Option<(String, Value, Value)> {
    let template = existing_agents
        .iter()
        .find(|agent| agent.get("role").and_then(|v| v.as_str()) == Some("ceo"))
        .or_else(|| {
            existing_agents.iter().find(|agent| {
                agent
                    .get("adapterConfig")
                    .and_then(|v| v.as_object())
                    .map(|config| !config.is_empty())
                    .unwrap_or(false)
            })
        })?;
    let adapter_type = template
        .get("adapterType")
        .and_then(|v| v.as_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("claude_local")
        .to_string();
    let mut adapter_config = serde_json::Map::new();
    if let Some(config) = template.get("adapterConfig").and_then(|v| v.as_object()) {
        for key in AGENT_AI_ADAPTER_KEYS {
            if let Some(value) = config.get(*key).filter(|value| !value.is_null()) {
                adapter_config.insert((*key).to_string(), value.clone());
            }
        }
    }
    let mut runtime_config = serde_json::Map::new();
    if let Some(ai_connection) = template
        .get("runtimeConfig")
        .and_then(|v| v.get("aiConnection"))
        .filter(|value| !value.is_null())
    {
        runtime_config.insert("aiConnection".to_string(), ai_connection.clone());
    }
    Some((
        adapter_type,
        Value::Object(adapter_config),
        Value::Object(runtime_config),
    ))
}

/// Reads `adapterConfig.paperclipSkillSync.desiredSkills` from an agent API
/// payload. Entries may be plain key strings or `{ key, versionId }` objects.
fn agent_desired_skill_keys(agent: &Value) -> Vec<String> {
    agent
        .get("adapterConfig")
        .and_then(|config| config.get("paperclipSkillSync"))
        .and_then(|sync| sync.get("desiredSkills"))
        .and_then(|value| value.as_array())
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    entry
                        .as_str()
                        .map(|key| key.trim().to_string())
                        .or_else(|| {
                            entry
                                .get("key")
                                .and_then(|key| key.as_str())
                                .map(|key| key.trim().to_string())
                        })
                })
                .filter(|key| !key.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn skill_sets_equal(current: &[String], desired: &[String]) -> bool {
    let current_set: std::collections::BTreeSet<&str> =
        current.iter().map(|key| key.as_str()).collect();
    let desired_set: std::collections::BTreeSet<&str> =
        desired.iter().map(|key| key.as_str()).collect();
    current_set == desired_set
}

/// Syncs the bundle into an existing company: updates instructions/skills whose
/// content changed, creates agents and skills that do not exist yet, and skips
/// everything that is already up to date. Returns how many items were changed.
fn apply_bundle_updates_to_company(
    port: u16,
    company_id: &str,
    files: &Map<String, Value>,
) -> Result<usize, String> {
    let base = format!("http://127.0.0.1:{port}/api");
    let mut updated = 0usize;

    // --- Skills: update existing, then create missing -----------------------
    let mut skills_by_slug = fetch_company_skills(&base, company_id)?;

    for (key, value) in files {
        let Some(rest) = key.strip_prefix("skills/") else { continue };
        let Some(slug) = rest.strip_suffix("/SKILL.md") else { continue };
        let Some(Value::String(raw)) = Some(value) else { continue };
        let Some((skill_id, _)) = skills_by_slug.get(slug).cloned() else { continue };
        let files_url = format!("{base}/companies/{company_id}/skills/{skill_id}/files");
        let (_, current) = ureq_json("GET", &files_url, None)?;
        let current_content = current.get("content").and_then(|v| v.as_str()).unwrap_or("");
        if current_content.trim_end() == raw.trim_end() {
            continue;
        }
        let payload = json!({ "path": "SKILL.md", "content": raw });
        ureq_json("PATCH", &files_url, Some(&payload))?;
        updated += 1;
    }

    let mut created_skill = false;
    for (key, value) in files {
        let Some(rest) = key.strip_prefix("skills/") else { continue };
        let Some(slug) = rest.strip_suffix("/SKILL.md") else { continue };
        if skills_by_slug.contains_key(slug) {
            continue;
        }
        let Some(Value::String(raw)) = Some(value) else { continue };
        let (frontmatter, _) = split_frontmatter(raw);
        let name = frontmatter
            .get("name")
            .filter(|name| !name.is_empty())
            .cloned()
            .unwrap_or_else(|| slug.to_string());
        let description = frontmatter.get("description").cloned().unwrap_or_default();
        let payload = json!({
            "name": name,
            "slug": slug,
            "description": description,
            "markdown": raw,
        });
        ureq_json("POST", &format!("{base}/companies/{company_id}/skills"), Some(&payload))?;
        updated += 1;
        created_skill = true;
    }
    if created_skill {
        skills_by_slug = fetch_company_skills(&base, company_id)?;
    }

    // --- Agents: update existing, then create missing -----------------------
    let (_, agents_value) = ureq_json("GET", &format!("{base}/companies/{company_id}/agents"), None)?;
    let existing_agents = extract_list(&agents_value, &["agents", "data"]);
    let ai_template = agent_ai_template(&existing_agents);
    let mut agents_by_role: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut agents_by_name: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut agents_by_key: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut name_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut key_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut role_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for agent in &existing_agents {
        let id = agent.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if id.is_empty() {
            continue;
        }
        if let Some(role) = agent.get("role").and_then(|v| v.as_str()) {
            *role_counts.entry(role.to_string()).or_insert(0) += 1;
            agents_by_role.entry(role.to_string()).or_insert_with(|| id.clone());
        }
        if let Some(name) = agent.get("name").and_then(|v| v.as_str()) {
            *name_counts.entry(name.to_string()).or_insert(0) += 1;
            agents_by_name.entry(name.to_string()).or_insert_with(|| id.clone());
        }
        if let Some(key) = agent_metadata_key(agent) {
            *key_counts.entry(key.clone()).or_insert(0) += 1;
            agents_by_key.entry(key).or_insert_with(|| id.clone());
        }
    }
    // Ambiguous display names or duplicated stable keys must never route silently.
    for (name, count) in &name_counts {
        if *count > 1 {
            agents_by_name.remove(name);
        }
    }
    for (key, count) in &key_counts {
        if *count > 1 {
            agents_by_key.remove(key);
        }
    }
    for (role, count) in &role_counts {
        if *count > 1 {
            agents_by_role.remove(role);
        }
    }

    let mut bundle_role_by_slug: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut bundle_role_count: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut bundle_names_by_slug: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    for (key, value) in files {
        let Some(rest) = key.strip_prefix("agents/") else { continue };
        let Some(slug) = rest.strip_suffix("/AGENTS.md") else { continue };
        let Some(Value::String(raw)) = Some(value) else { continue };
        let (frontmatter, _) = split_frontmatter(raw);
        if let Some(name) = frontmatter.get("name").filter(|name| !name.is_empty()) {
            bundle_names_by_slug.insert(slug.to_string(), name.clone());
        }
        if let Some(role) = frontmatter.get("role") {
            bundle_role_by_slug.insert(slug.to_string(), role.clone());
            *bundle_role_count.entry(role.clone()).or_insert(0) += 1;
        }
    }

    for (key, value) in files {
        let Some(rest) = key.strip_prefix("agents/") else { continue };
        let Some(slug) = rest.strip_suffix("/AGENTS.md") else { continue };
        let Some(Value::String(raw)) = Some(value) else { continue };
        let (frontmatter, body) = split_frontmatter(raw);

        let existing_id = match_existing_agent_id(
            Some(slug),
            frontmatter.get("name").map(String::as_str),
            frontmatter.get("role").map(String::as_str),
            &bundle_role_count,
            &agents_by_key,
            &agents_by_name,
            &agents_by_role,
        );

        if let Some(agent_id) = existing_id {
            // Backfill the stable functional key and canonical reporting line
            // for installations created before those fields existed.
            if let Some(existing_agent) = existing_agents.iter().find(|a| {
                a.get("id").and_then(|v| v.as_str()) == Some(agent_id.as_str())
            }) {
                let mut agent_patch = Map::new();
                if agent_metadata_key(existing_agent).as_deref() != Some(slug) {
                    agent_patch.insert("metadata".to_string(), agent_metadata_with_key(existing_agent, slug));
                    agents_by_key.insert(slug.to_string(), agent_id.clone());
                }
                let current_manager = existing_agent.get("reportsTo").and_then(|v| v.as_str());
                let desired_manager = resolve_manager_agent_id(
                    frontmatter.get("reportsTo"),
                    &bundle_names_by_slug,
                    &bundle_role_by_slug,
                    &bundle_role_count,
                    &agents_by_key,
                    &agents_by_name,
                    &agents_by_role,
                );
                if let Some(manager_id) = desired_manager {
                    if current_manager != Some(manager_id.as_str()) {
                        agent_patch.insert("reportsTo".to_string(), Value::String(manager_id));
                    }
                }
                if !agent_patch.is_empty() {
                    ureq_json(
                        "PATCH",
                        &format!("{base}/agents/{agent_id}"),
                        Some(&Value::Object(agent_patch)),
                    )?;
                    updated += 1;
                }
            }
            let file_url = format!("{base}/agents/{agent_id}/instructions-bundle/file?path=AGENTS.md");
            let (_, current) = ureq_json("GET", &file_url, None)?;
            let current_content = current.get("content").and_then(|v| v.as_str()).unwrap_or("");
            if current_content.trim_end() != body.trim_end() {
                let base_hash = current
                    .get("contentHash")
                    .and_then(|v| v.as_str())
                    .or_else(|| current.get("revision").and_then(|r| r.get("contentHash")).and_then(|v| v.as_str()))
                    .map(|v| v.to_string());
                let base_revision = current
                    .get("revision")
                    .and_then(|r| r.get("id"))
                    .and_then(|v| v.as_str())
                    .map(|v| v.to_string());

                let mut payload = json!({ "path": "AGENTS.md", "content": body });
                if let Some(hash) = base_hash {
                    payload["baseHash"] = Value::String(hash);
                } else if let Some(revision) = base_revision {
                    payload["baseRevisionId"] = Value::String(revision);
                } else {
                    payload["baseRevisionId"] = Value::Null;
                }
                ureq_json("PUT", &file_url, Some(&payload))?;
                updated += 1;
            }

            // Keep the agent's desired company skills in sync with the bundle
            // frontmatter. Connector-prefixed keys (anything outside this
            // company's library) are preserved.
            let bundle_skill_keys: Vec<String> = parse_frontmatter_list(raw, "skills")
                .into_iter()
                .filter_map(|skill_slug| skills_by_slug.get(&skill_slug).map(|(_, key)| key.clone()))
                .filter(|key| !key.is_empty())
                .collect();
            if let Some(agent) = existing_agents.iter().find(|a| {
                a.get("id").and_then(|v| v.as_str()) == Some(agent_id.as_str())
            }) {
                let current_keys = agent_desired_skill_keys(agent);
                let company_prefix = format!("company/{company_id}/");
                let mut desired_keys = bundle_skill_keys;
                for key in &current_keys {
                    if !key.starts_with(&company_prefix) && !desired_keys.contains(key) {
                        desired_keys.push(key.clone());
                    }
                }
                if !skill_sets_equal(&current_keys, &desired_keys) {
                    let payload = json!({
                        "mode": "replace",
                        "desiredSkills": desired_keys,
                    });
                    ureq_json(
                        "POST",
                        &format!("{base}/agents/{agent_id}/skills/sync"),
                        Some(&payload),
                    )?;
                    updated += 1;
                }
            }
        } else {
            let name = frontmatter
                .get("name")
                .filter(|name| !name.is_empty())
                .cloned()
                .unwrap_or_else(|| slug.to_string());
            let role = frontmatter
                .get("role")
                .filter(|role| VALID_AGENT_ROLES.contains(&role.as_str()))
                .cloned()
                .unwrap_or_else(|| "general".to_string());
            let (adapter_type, adapter_config, runtime_config) = match &ai_template {
                Some((adapter_type, adapter_config, runtime_config)) => (
                    adapter_type.clone(),
                    adapter_config.clone(),
                    runtime_config.clone(),
                ),
                None => ("claude_local".to_string(), json!({}), json!({})),
            };
            let mut payload = json!({
                "name": name,
                "role": role,
                "metadata": { "squadiaAgentKey": slug },
                "adapterType": adapter_type,
                "adapterConfig": adapter_config,
                "runtimeConfig": runtime_config,
                "instructionsBundle": {
                    "entryFile": "AGENTS.md",
                    "files": { "AGENTS.md": body }
                }
            });
            if let Some(title) = frontmatter.get("title") {
                payload["title"] = Value::String(title.clone());
            }
            if let Some(capabilities) = frontmatter.get("capabilities") {
                payload["capabilities"] = Value::String(capabilities.clone());
            }
            if let Some(manager_id) = resolve_manager_agent_id(
                frontmatter.get("reportsTo"),
                &bundle_names_by_slug,
                &bundle_role_by_slug,
                &bundle_role_count,
                &agents_by_key,
                &agents_by_name,
                &agents_by_role,
            ) {
                payload["reportsTo"] = Value::String(manager_id);
            }
            let skill_keys: Vec<Value> = parse_frontmatter_list(raw, "skills")
                .into_iter()
                .filter_map(|skill_slug| skills_by_slug.get(&skill_slug).map(|(_, key)| key.clone()))
                .filter(|key| !key.is_empty())
                .map(Value::String)
                .collect();
            payload["desiredSkills"] = Value::Array(skill_keys);

            let (_, created) =
                ureq_json("POST", &format!("{base}/companies/{company_id}/agents"), Some(&payload))?;
            let new_id = created
                .get("id")
                .and_then(|v| v.as_str())
                .or_else(|| created.get("agent").and_then(|a| a.get("id")).and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            if new_id.is_empty() {
                return Err(format!(
                    "Criação do agente {slug} não retornou id: {}",
                    created.to_string().chars().take(200).collect::<String>()
                ));
            }
            agents_by_role.entry(role).or_insert_with(|| new_id.clone());
            agents_by_name.entry(name).or_insert_with(|| new_id.clone());
            agents_by_key.insert(slug.to_string(), new_id);
            updated += 1;
        }
    }

    Ok(updated)
}

const STACK_PLUGIN_KEY: &str = "squadia.meta-stack";
const STACK_PLUGIN_RELATIVE_DIR: &str = "packages/plugins/plugin-squadia-stack";
const CREATIVE_PLUGIN_KEY: &str = "squadia.creative-engine";
const CREATIVE_PLUGIN_RELATIVE_DIR: &str = "packages/plugins/plugin-squadia-creative-engine";

fn find_plugin(port: u16, plugin_key: &str) -> Result<Option<Value>, String> {
    let (_, value) = ureq_json("GET", &format!("http://127.0.0.1:{port}/api/plugins"), None)?;
    let plugins = extract_list(&value, &["plugins"]);
    Ok(plugins
        .into_iter()
        .find(|plugin| plugin.get("pluginKey").and_then(|v| v.as_str()) == Some(plugin_key)))
}

fn ensure_plugin(
    port: u16,
    paperclip_root: &Path,
    plugin_key: &str,
    relative_dir: &str,
    label: &str,
) -> Result<bool, String> {
    let plugin_dir = paperclip_root.join(relative_dir);
    if !plugin_dir.join("dist").join("manifest.js").is_file() {
        eprintln!(
            "[SquadIA] {label} não encontrado em {} (ignorando).",
            plugin_dir.display()
        );
        return Ok(false);
    }

    let mut changed = false;
    if let Some(existing) = find_plugin(port, plugin_key)? {
        let status = existing.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status != "ready" {
            if let Some(id) = existing.get("id").and_then(|v| v.as_str()) {
                let _ = ureq_json(
                    "POST",
                    &format!("http://127.0.0.1:{port}/api/plugins/{id}/enable"),
                    Some(&json!({})),
                );
                changed = true;
            }
        }
    } else {
        let payload = json!({
            "packageName": plugin_dir.to_string_lossy().to_string(),
            "isLocalPath": true
        });
        ureq_json("POST", &format!("http://127.0.0.1:{port}/api/plugins/install"), Some(&payload))?;
        changed = true;
    }

    for _ in 0..60 {
        if let Some(found) = find_plugin(port, plugin_key)? {
            match found.get("status").and_then(|v| v.as_str()).unwrap_or("") {
                "ready" => return Ok(changed),
                "error" => {
                    let message = found
                        .get("lastError")
                        .and_then(|v| v.as_str())
                        .unwrap_or("erro desconhecido");
                    return Err(format!("{label} falhou ao iniciar: {message}"));
                }
                _ => {}
            }
        }
        std::thread::sleep(Duration::from_millis(500));
    }

    Err(format!("Tempo esgotado aguardando {label} ficar pronto."))
}

/// Ensures the `squadia.meta-stack` connector plugin is installed (from the
/// bundled local path) and its worker is ready. Returns true when it was
/// installed or enabled by this call.
pub fn ensure_stack_plugin(port: u16, paperclip_root: &Path) -> Result<bool, String> {
    ensure_plugin(
        port,
        paperclip_root,
        STACK_PLUGIN_KEY,
        STACK_PLUGIN_RELATIVE_DIR,
        "Plugin de conectores",
    )
}

/// Ensures the `squadia.creative-engine` multimedia production plugin is
/// installed (from the bundled local path) and its worker is ready.
pub fn ensure_creative_plugin(port: u16, paperclip_root: &Path) -> Result<bool, String> {
    ensure_plugin(
        port,
        paperclip_root,
        CREATIVE_PLUGIN_KEY,
        CREATIVE_PLUGIN_RELATIVE_DIR,
        "Plugin Creative Engine",
    )
}

/// Asks the SquadIA server to push the persisted Wizard/Connections settings
/// into Paperclip tool connections (Meta Ads, Instagram, WhatsApp).
pub fn sync_plugin_connections(port: u16, session_token: &str) -> Result<(), String> {
    let url = format!("http://127.0.0.1:{port}/api/squadia/plugin/sync");
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(30))
        .build();
    match agent
        .post(&url)
        .set("x-squadia-token", session_token)
        .send_json(json!({ "force": false }))
    {
        Ok(resp) if (200..300).contains(&resp.status()) => Ok(()),
        Ok(resp) => Err(format!("sync retornou HTTP {}", resp.status())),
        Err(ureq::Error::Status(code, resp)) => Err(format!(
            "sync retornou HTTP {code}: {}",
            resp.into_string().unwrap_or_default()
        )),
        Err(err) => Err(format!("sync falhou: {err}")),
    }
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
    #[test]
    fn bundle_hash_changes_when_any_file_changes() {
        let mut a: Map<String, Value> = Map::new();
        a.insert("COMPANY.md".into(), Value::String("v1".into()));
        a.insert("agents/ceo/AGENTS.md".into(), Value::String("ceo v1".into()));
        let mut b = a.clone();
        b.insert("agents/ceo/AGENTS.md".into(), Value::String("ceo v2".into()));
        assert_eq!(bundle_files_hash(&a), bundle_files_hash(&a.clone()));
        assert_ne!(bundle_files_hash(&a), bundle_files_hash(&b));
    }

    #[test]
    fn parse_company_id_reads_import_response() {
        let body = r#"{"company":{"id":"abc-123","name":"SquadIA","action":"created"}}"#;
        assert_eq!(parse_company_id(body).as_deref(), Some("abc-123"));
        assert_eq!(parse_company_id("{}"), None);
        assert_eq!(parse_company_id("not json"), None);
    }

    #[test]
    fn split_frontmatter_returns_fields_and_body() {
        let raw = "---\nname: \"CEO / Estrategista\"\nslug: ceo-estrategista\nrole: ceo\n---\n\n# CEO\n\nConteúdo";
        let (fields, body) = split_frontmatter(raw);
        assert_eq!(fields.get("slug").map(|s| s.as_str()), Some("ceo-estrategista"));
        assert_eq!(fields.get("role").map(|s| s.as_str()), Some("ceo"));
        assert_eq!(body, "# CEO\n\nConteúdo");

        let (empty, same) = split_frontmatter("# Sem frontmatter");
        assert!(empty.is_empty());
        assert_eq!(same, "# Sem frontmatter");
    }

    #[test]
    fn extract_list_handles_arrays_and_wrapped_objects() {
        let direct = serde_json::json!([{"id": "1"}]);
        assert_eq!(extract_list(&direct, &["agents"]).len(), 1);
        let wrapped = serde_json::json!({"agents": [{"id": "1"}, {"id": "2"}]});
        assert_eq!(extract_list(&wrapped, &["agents", "data"]).len(), 2);
    }
    #[test]
    fn parse_frontmatter_list_reads_skills() {
        let raw = "---\nname: \"Diretor Criativo\"\nrole: designer\nskills:\n  - identidade-visual\n  - criativos-anuncios\n---\n\n# Corpo";
        assert_eq!(
            parse_frontmatter_list(raw, "skills"),
            vec!["identidade-visual".to_string(), "criativos-anuncios".to_string()]
        );
        assert!(parse_frontmatter_list("# sem frontmatter", "skills").is_empty());
    }

    #[test]
    fn agent_ai_template_inherits_ceo_provider_and_connection() {
        let agents = vec![
            json!({
                "role": "designer",
                "adapterType": "claude_local",
                "adapterConfig": { "model": "old-model" }
            }),
            json!({
                "role": "ceo",
                "adapterType": "claude_local",
                "adapterConfig": {
                    "model": "deepseek-flash",
                    "provider": "acpx",
                    "acpxAgent": "claude",
                    "paperclipSkillSync": { "desiredSkills": [] },
                    "instructionsFilePath": "/tmp/AGENTS.md"
                },
                "runtimeConfig": {
                    "heartbeat": { "enabled": false },
                    "aiConnection": {
                        "mode": "shared",
                        "method": "api_key",
                        "grantId": "grant-1",
                        "provider": "openai",
                        "connectionId": "conn-1"
                    }
                }
            }),
        ];
        let (adapter_type, adapter_config, runtime_config) =
            agent_ai_template(&agents).expect("ceo template");
        assert_eq!(adapter_type, "claude_local");
        assert_eq!(adapter_config.get("model").and_then(|v| v.as_str()), Some("deepseek-flash"));
        assert_eq!(adapter_config.get("provider").and_then(|v| v.as_str()), Some("acpx"));
        assert_eq!(adapter_config.get("acpxAgent").and_then(|v| v.as_str()), Some("claude"));
        assert!(adapter_config.get("paperclipSkillSync").is_none());
        assert!(adapter_config.get("instructionsFilePath").is_none());
        assert_eq!(
            runtime_config.pointer("/aiConnection/connectionId").and_then(|v| v.as_str()),
            Some("conn-1")
        );
        assert!(runtime_config.get("heartbeat").is_none());
    }

    #[test]
    fn agent_ai_template_falls_back_to_first_configured_agent() {
        let agents = vec![
            json!({ "role": "engineer", "adapterType": "claude_local", "adapterConfig": {} }),
            json!({
                "role": "general",
                "adapterType": "paperclip_runner",
                "adapterConfig": { "model": "deepseek-flash", "provider": "acpx", "acpxAgent": "claude" }
            }),
        ];
        let (adapter_type, adapter_config, runtime_config) =
            agent_ai_template(&agents).expect("configured agent");
        assert_eq!(adapter_type, "paperclip_runner");
        assert_eq!(adapter_config.get("model").and_then(|v| v.as_str()), Some("deepseek-flash"));
        assert_eq!(runtime_config, json!({}));
        assert!(agent_ai_template(&[]).is_none());
    }
    #[test]
    fn agent_desired_skill_keys_reads_strings_and_entries() {
        let agent = serde_json::json!({
            "adapterConfig": {
                "paperclipSkillSync": {
                    "desiredSkills": [
                        "company/c1/identidade-visual",
                        { "key": "company/c1/criativos-anuncios", "versionId": null }
                    ]
                }
            }
        });
        assert_eq!(
            agent_desired_skill_keys(&agent),
            vec![
                "company/c1/identidade-visual".to_string(),
                "company/c1/criativos-anuncios".to_string()
            ]
        );
        assert!(agent_desired_skill_keys(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn skill_sets_equal_ignores_order_and_duplicates() {
        let a = vec!["company/c1/a".to_string(), "company/c1/b".to_string()];
        let b = vec![
            "company/c1/b".to_string(),
            "company/c1/a".to_string(),
            "company/c1/a".to_string(),
        ];
        assert!(skill_sets_equal(&a, &b));
        assert!(!skill_sets_equal(&a, &["company/c1/a".to_string()]));
    }

    #[test]
    fn match_existing_agent_prefers_stable_key_then_name_and_ignores_ambiguous_role() {
        let mut roles = std::collections::HashMap::new();
        roles.insert("designer".to_string(), "director-id".to_string());
        roles.insert("ceo".to_string(), "ceo-id".to_string());
        let names = std::collections::HashMap::new();
        let keys = std::collections::HashMap::new();
        // Landing Page Agent (designer) must not overwrite the Creative Director
        // when the bundle has two agents sharing the designer role.
        let mut bundle_roles = std::collections::HashMap::new();
        bundle_roles.insert("designer".to_string(), 2usize);
        bundle_roles.insert("ceo".to_string(), 1usize);
        assert_eq!(
            match_existing_agent_id(Some("landing-page"), Some("Landing Page Agent"), Some("designer"), &bundle_roles, &keys, &names, &roles),
            None
        );
        // Unique role fallback still works for a renamed legacy agent (e.g. CEO).
        assert_eq!(
            match_existing_agent_id(Some("ceo-estrategista"), None, Some("ceo"), &bundle_roles, &keys, &names, &roles),
            Some("ceo-id".to_string())
        );
        // Name match wins regardless of role ambiguity.
        let mut names_with_director = std::collections::HashMap::new();
        names_with_director.insert("Diretor Criativo".to_string(), "director-id".to_string());
        assert_eq!(
            match_existing_agent_id(Some("diretor-criativo"), Some("Diretor Criativo"), Some("designer"), &bundle_roles, &keys, &names_with_director, &roles),
            Some("director-id".to_string())
        );
        // Stable functional key wins over a renamed display name.
        let mut keys_with_copy = std::collections::HashMap::new();
        keys_with_copy.insert("copywriter".to_string(), "copy-id".to_string());
        assert_eq!(
            match_existing_agent_id(Some("copywriter"), Some("Redator Sênior"), Some("designer"), &bundle_roles, &keys_with_copy, &names, &roles),
            Some("copy-id".to_string())
        );
    }

    #[test]
    fn resolve_manager_agent_id_uses_slug_key_and_unique_role_only() {
        let mut names_by_slug = std::collections::HashMap::new();
        names_by_slug.insert("diretor-criativo".to_string(), "Diretor Criativo".to_string());
        names_by_slug.insert("head-aquisicao".to_string(), "Head de Aquisição".to_string());
        let mut roles_by_slug = std::collections::HashMap::new();
        roles_by_slug.insert("diretor-criativo".to_string(), "designer".to_string());
        roles_by_slug.insert("head-aquisicao".to_string(), "cmo".to_string());
        let mut role_counts = std::collections::HashMap::new();
        role_counts.insert("designer".to_string(), 3usize);
        role_counts.insert("cmo".to_string(), 1usize);
        let mut keys = std::collections::HashMap::new();
        keys.insert("diretor-criativo".to_string(), "director-id".to_string());
        let mut names = std::collections::HashMap::new();
        names.insert("Head de Aquisição".to_string(), "head-id".to_string());
        let roles = std::collections::HashMap::new();
        assert_eq!(
            resolve_manager_agent_id(Some(&"diretor-criativo".to_string()), &names_by_slug, &roles_by_slug, &role_counts, &keys, &names, &roles),
            Some("director-id".to_string())
        );
        assert_eq!(
            resolve_manager_agent_id(Some(&"head-aquisicao".to_string()), &names_by_slug, &roles_by_slug, &role_counts, &keys, &names, &roles),
            Some("head-id".to_string())
        );
        assert_eq!(
            resolve_manager_agent_id(Some(&"null".to_string()), &names_by_slug, &roles_by_slug, &role_counts, &keys, &names, &roles),
            None
        );
    }

}
