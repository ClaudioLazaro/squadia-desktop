# Handoff — SquadIA Desktop

Documento para engenheiros e outras LLMs assumirem o projeto com contexto suficiente para operar, alterar e validar o SquadIA Desktop sem redescobrir o sistema.

Última revisão: 2026-12-31.

## 1. Visão em 30 segundos

- **Produto**: app desktop local (Tauri v2) que sobe um servidor **Paperclip forkado** + PostgreSQL embutido e exibe a UI Paperclip com a camada **SquadIA Agency** em `/squadia`.
- **Repo principal**: `ClaudioLazaro/squadia-desktop` (branch `main`). Contém shell Rust/Tauri, bundle de produto, scripts de release, marca e docs.
- **Submódulo `paperclip/`**: fork `ClaudioLazaro/squadia-paperclip`, branch `squadia`. Contém API/UI SquadIA, plugins de conectores e Creative Engine, tema/marca, i18n, correções de perfil/tarefas e o core Paperclip.
- **Dados de execução**: fora do repo, em `app_data_dir` (`~/.local/share/com.squadia.desktop` no Linux).
- **Idioma**: documentação em português; UI em inglês, português (pt-BR) e espanhol.

Regra de ouro: **nunca commite segredos** (`master.key`, `.env`, tokens, `paperclip-server-port` de máquina local, `src-tauri/resources/`, `src-tauri/target/`).
Checklist de prontidão de produção, diagnóstico por severidade, decisões e pendências: [`docs/PRODUCTION_READINESS.md`](PRODUCTION_READINESS.md).
Arquitetura híbrida opcional, continuidade e o que exige o app aberto: [`docs/HYBRID_ARCHITECTURE.md`](HYBRID_ARCHITECTURE.md).

## 2. Mapa de código

### Raiz (`squadia-desktop/`)

| Caminho | Responsabilidade |
| --- | --- |
| `src-tauri/src/lib.rs` | Janela Tauri, single-instance, setup do servidor, navegação externa (`on_new_window`/`on_navigation` + `open_external_url`), comando `master_reset`, aplicação do reset pendente antes da janela, splash/lifecycle |
| `src-tauri/src/paperclip.rs` | Resolução do runtime Paperclip/Node/bundle, `resolve_server_port` (porta persistida), spawn/stop do sidecar, healthcheck |
| `src-tauri/src/seed.rs` | Import/sync idempotente do bundle via API, instalação dos plugins `squadia.creative-engine` e `squadia.meta-stack`, sync de conexões/config |
| `src-tauri/src/reset.rs` | Master Reset em duas fases: validação da frase, marker `master-reset.pending.json`, allowlist de remoção (banco, artefatos, histórico, integrações, caches) e preservação de porta/chave/runtime/`.env`/componentes |
| `src-tauri/capabilities/{default,remote-local}.json` + `build.rs` | Permissões Tauri: capability `remote-local-ipc` libera a UI local (`http://127.0.0.1:*`) apenas `allow-open-external-url` e `allow-master-reset` via `AppManifest::commands` |
| `src-tauri/tauri.conf.json` | Metadados, CSP, bundle/resources (janela é criada em Rust) |
| `frontend/index.html` | Splash de carregamento localizada (pt/en/es) |
| `squadia-bundle/` | Produto: `COMPANY.md`, `.paperclip.yaml`, `agents/*/AGENTS.md`, `skills/*/SKILL.md`, `context/*.md`, cópia do Brand Kit |
| `SquadIA-Brand-Kit/` | Fonte oficial da identidade visual (não editar cópias sem atualizar aqui) |
| `scripts/prepare-sidecar.mjs` | Monta `paperclip-runtime.tar.gz` com server/UI/deps podados |
| `scripts/build-release.mjs` | Build de instaladores Tauri com recursos e updater opcional |
| `scripts/e2e-headless.sh` | Smoke test headless do binário (Xvfb) |
| `docs/` | `HANDOFF.md`, `SECURITY.md`, `RELEASE.md`, `UPSTREAM.md` |
| `AGENTS.md` | Checklist curto para agentes LLM |

### Fork (`paperclip/`)

| Caminho | Responsabilidade |
| --- | --- |
| `server/src/routes/squadia/index.ts` | Router `/api/squadia` + middleware de token `x-squadia-token` |
| `server/src/routes/squadia/{routes-core,routes-marketing,routes-oauth}.ts` | Endpoints de estado, contexto, leads, campanhas, Instagram, WhatsApp, relatórios, OAuth, webhooks |
| `server/src/routes/squadia/{routes-studio,landing-public}.ts` | Rotas do Creative Studio/Landing Pages (autenticadas) e rotas públicas de sites de landing publicados localmente, leads e eventos (registradas antes do `sessionTokenGuard`) |
| `server/src/routes/squadia/{providers,oauth,storage,plugin-sync,scheduler,errors,types,schemas}.ts` | Provedores, OAuth/PKCE, cifragem AES-256-GCM, sync com plugin, scheduler, validação Zod |
| `packages/plugins/plugin-squadia-stack/` | Plugin Paperclip `squadia.meta-stack` com apps `meta-ads`, `instagram`, `whatsapp` e tools |
| `packages/plugins/plugin-squadia-creative-engine/` | Plugin `squadia.creative-engine` 2.0: 109 tools `creative_*` (inclui Landing Page Engine) (art direction, scene graph, media assets, revisão visual, timeline de vídeo + ferramentas legadas), fontes OFL embarcadas, fila persistente, componentes (FFmpeg LGPL etc.), provedores externos opcionais, validação e entrega no Artifact Manager; ver README/THIRD_PARTY_NOTICES no pacote |
| `packages/plugins/sdk/` + `packages/shared/src/constants.ts` | Extensão mínima do core: `ctx.issues.createAttachment` e capability `issue.attachments.write` |
| `server/src/services/plugin-host-services.ts` | Handler `issues.createAttachment` (valida empresa/issue/tipo/tamanho/SVG, grava no storage, chama `issues.createAttachment` do serviço de issues e registra atividade) |
| `server/src/routes/squadia/plugin-sync.ts` | Além dos conectores Meta/WhatsApp, cria a config da empresa do Creative Engine (escopo proativo de jobs) e a conexão implícita que libera as tools para todos os agentes |
| `ui/src/api/squadia.ts` | Cliente HTTP + token de sessão |
| `ui/src/pages/squadia/` | `SquadiaAgency`, `Wizard`, `TodayTab`, `CampaignsTab`, `WhatsAppTab`, `ConnectionsTab`, `DiagnosticsCard`, `useSquadia`, `constants` |
| `ui/src/i18n/app/{en,pt-BR,es}.json` + `app/index.ts` | Traduções do app, locales selecionáveis (`en`, `pt-BR`, `es`), persistência `paperclip.locale` |
| `ui/src/i18n/squadia-text.ts` | Tradução dos textos-fonte em português das páginas SquadIA (`useSquadiaText` → `tr`) |
| `ui/src/i18n/auto/{pt-BR,es}.json` + `dom-translator.ts` | Dicionários automáticos + tradutor de DOM para telas restantes do Paperclip |
| `ui/src/squadia-brand.css` | Tokens e classes da marca; overrides de tema claro via `html:not(.dark)` |
| `ui/src/components/ThemeToggle.tsx`, `context/ThemeContext.tsx` | Tema claro/escuro/sistema e persistência explícita |
| `ui/src/components/{AgentAvatar,AgentCharacter,CompanyPatternIcon,AnimatedPaperclipIcon}.tsx` | Ícones dos agentes/app e fallbacks de marca |
| `ui/src/components/CoordinatorSidebar.tsx`, `NavigationPinButton.tsx`, `SidebarAccountMenu.tsx`, `LanguageMenu.tsx` | Sidebar inline, pinagem, menu da conta, tema e idioma |
| `server/src/index.ts` | Bootstrap local-board (perfil SquadIA + migração), porta, startup |
| `packages/shared/src/validators/access.ts` | Validação de perfil (inclui assets `/brands/...`) |
| `server/src/services/native-runtime/*`, `server/src/realtime/runner-prp-ws.ts` | Runner nativo durável, recuperação de restart, autoridade PRP na porta local |

## 3. Ambiente local e operação

### Onde ficam os dados (Linux)
`~/.local/share/com.squadia.desktop/`
- `paperclip-server-port` — porta loopback persistida (ex.: `40939`). **Não apague** durante uso normal: runners duráveis reconectam nessa URL após reinício.
- `paperclip/instances/squadia/db` — cluster PostgreSQL embutido (porta `54329`, usuário/banco `paperclip`; senha padrão definida em `paperclip/server/src/index.ts`).
- `paperclip/instances/squadia/data/run-logs/<company>/<agent>/<run>.ndjson` — logs completos de runs.
- `paperclip/instances/squadia/runtime/paperclip-runner/durable-sessions/` — estado durável do runner.
- `paperclip/instances/squadia/isolated-workspace-attempts/...` — arquivos produzidos pelos agentes por tentativa.
- `squadia-integrations.json`, `squadia-context.json`, `squadia-leads.json`, `squadia-instagram-schedules.json`, `squadia-reports.json`, `squadia-audit.log`.
- `creative-engine/` — dados do plugin Creative Engine (`components/` baixados, `artifacts/`, `assets/`, `jobs/`, `studio/`, `brands/`, `tmp/`).
- `localstorage/`, `CacheStorage/`, `WebKitCache/`, `databases/`, `serviceworkers/`, `cookies/`, `storage/`, `hsts-storage.sqlite` — armazenamento/caches do webview.
- `master-reset.pending.json` — marker temporário (0600) escrito pelo comando `master_reset` e consumido/apagado no boot seguinte.

### Subir o app em desenvolvimento

```bash
# Na raiz
cd ~/Projects/squadia/squadia-desktop
cargo build --manifest-path src-tauri/Cargo.toml

# Exemplo de execução limpa (ajuste caminhos/ambiente do host)
nohup env -i \
  HOME="$HOME" USER="$USER" LANG=en_US.UTF-8 \
  PATH="/caminho/para/node/bin:/usr/local/bin:/usr/bin:/bin" \
  DISPLAY=:0 WAYLAND_DISPLAY=wayland-1 \
  XDG_RUNTIME_DIR=/run/user/$(id -u) XDG_CURRENT_DESKTOP=niri \
  XDG_SESSION_TYPE=wayland XDG_DATA_DIRS=/usr/local/share:/usr/share \
  DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus" \
  SQUADIA_NODE_BIN="/caminho/para/node" \
  ./src-tauri/target/debug/squadia-desktop >/tmp/squadia-dev.log 2>&1 &
```

- Em dev, o Rust usa `SQUADIA_PAPERCLIP_DIR`, `SQUADIA_BUNDLE_DIR`, `SQUADIA_NODE_BIN` (ou fallbacks de debug) e roda `paperclip/server/dist/index.js` com `tsx` loader.
- Aguarde `Server startup recovery complete on 127.0.0.1:<porta>` no log; a porta também está em `paperclip-server-port`.
- O servidor serve a UI copiada em `paperclip/server/ui-dist`, não `ui/dist`.

### Reiniciar com segurança
1. Envie `SIGTERM` ao processo `squadia-desktop` (não `kill -9` se houver run ativo).
2. Confirme que `node ... dist/index.js` e `postgres` embutido encerraram.
3. Suba o binário novamente; a porta salva é reutilizada automaticamente.
4. Se havia run nativo ativo, ele deve reconectar na mesma porta e ser adotado pelo novo controller (não altere `paperclip-server-port` entre reinícios).

### Creative Engine (produção de artefatos)

- Plugin: `paperclip/packages/plugins/plugin-squadia-creative-engine/` (id `squadia.creative-engine`; versão **0.3.0**; schema DB `plugin_squadia_creative_55108a1ae6`; **109 tools** `creative_*`, incluindo orquestração, memória criativa, edição incremental, HyperFrames, Three.js, Landing Pages e uso de provedores — evolução `fb28` em `docs/CREATIVE_ENGINE_EVOLUTION.md`, migração `004_creative_evolution.sql`).
- Dados: `app_data_dir/creative-engine/` (`components/`, `jobs/<jobId>/work`, `artifacts/<companyId>`, `brands/<companyId>`, `tmp/`, `assets/<company>/<client>/<campaign>/`, `studio/`); sobrescrevível por `SQUADIA_CREATIVE_DATA_DIR` ou `dataDir` na config do plugin.
- **Creative Studio & Advanced Media Engine (fb28)** (migração `003_creative_studio.sql`): `creative_studio_projects`/`creative_studio_versions` (documentos `squadia.studio.v1` em camadas: texto, imagem, vídeo, vetor, formas, grupos, áudio; keyframes, máscaras, transições, efeitos, timeline), `creative_assets`/`creative_asset_versions` (biblioteca segregada por empresa/cliente/campanha com proveniência, licença, aprovação e versão), `creative_production_runs`/`creative_production_steps` (pipeline briefing → art direction → referências aprovadas → geração quando autorizada → composição determinística → render → revisão visual no arquivo → refinamento limitado → entrega `pending_approval`). Módulos novos: `studio.ts` (Skia `@napi-rs/canvas` + vídeo FFmpeg + OTIO JSON Timeline.1 nativo), `asset-library.ts`, `provider-gateway.ts` (OpenAI, Gemini/Nano Banana/ComfyUI, Google/Veo, fal.ai, Replicate, Runway, Canva Connect, Penpot), `blender.ts` (headless isolado com `--factory-startup --disable-autoexec`), `hardware.ts`, `pipeline.ts`. UI `/studio` (`ui/src/pages/squadia/CreativeStudio.tsx`) **AI-first** (aba padrão “Criar com IA” chama `POST /api/squadia/creative/produce` e acompanha o pipeline em tempo real; “Pedir ajuste à IA” cria novo run com `adjustmentOfRunId`; “Avançado” mantém o editor Konva como opção secundária), biblioteca e “Minhas criações”; rotas em `server/src/routes/squadia/routes-studio.ts` (`/api/squadia/creative/*`, protegidas pelo `sessionTokenGuard`, escopadas por `companyId`; render da UI enfileira job `studio.render` em `creative_jobs`). `squadiaRoutes(db)` agora recebe o `Db` do servidor em `app.ts`. Fila do plugin faz poll a cada ~2 s (`SQUADIA_CREATIVE_QUEUE_POLL_MS`). Componentes novos no catálogo: `blender` 4.2.9 LTS (oficial, SHA-256, autorização, extração dmg via `hdiutil`) e `comfyui` (runtime gerenciado `uv` 0.14.0 + ComfyUI commit fixo com SHA-256; auto-start em loopback como provedor `comfyui-managed`; modelos baixados pelo usuário). Docs completos: `docs/CREATIVE_STUDIO.md`.
- **Creative Engine 2.0** (migração `002_creative_engine_v2.sql`): `creative_art_directions` (planos por segmento/cliente), `creative_scenes` (composições `squadia.scene.v1` e storyboards `squadia.storyboard.v1` versionados por `scene_key`/`version`/`parent_scene_id`), `creative_visual_reviews` (rubrica 0–100, evidências, métodos). Módulos: `art-direction.ts` (15 segmentos; nunca aplica a paleta SquadIA a clientes — o brand kit padrão é neutro "Sua Marca"), `scene-graph.ts` + `scene-builder.ts` (layout/auditoria/adaptação/ render com fontes OFL embarcadas em `assets/fonts` → `dist/fonts`: Inter, Poppins, DM Serif Display, Bebas Neue; métricas reais via opentype.js), `media-assets.ts` (prompts de assets sem texto/logo, procedural local, recorte/fundo/upscale/extensão com Sharp), `visual-review.ts` (rubrica 25/20/15/15/15/10, limiar 85 sem falhas críticas; OCR/multimodal apenas com provedor `kind: "vision"`/`openaiVisionModel`, declarado em `methods` — nunca alega revisão multimodal sem provedor), `timeline.ts` (storyboard + render MP4/WebM por frames do Scene Graph com keyframes/easing/transições/narração/trilha/legendas + revisão de frames). `creative_generate_image` usa o pipeline 2.0 quando recebe `artDirectionId`/`brief`/`segment`/`engine: "scene-graph"`; templates são pontos de partida. `creative_visual_review` complementa (não substitui) `creative_validate_artifact`. Regressão visual em `tests/visual-refs` (`UPDATE_VISUAL_REFS=1` regenera).
- **Referência audiovisual nativa — ReaVideo (fb28)** (migração `005_reavideo.sql`): tabela `creative_video_analyses` (escopo empresa/cliente/campanha, SHA-256 de origem, `VIDEO.md`, `breakdown.json`, keyframes, timeline, `knowledge` observado/inferido com confiança, `semantic` via gateway, limitações, pacote/artefatos). Módulo `reavideo.ts` (normalização de knowledge/evidência×inferência, storyboard original, camera report, prompts por cena, integração semântica/apply-review, comparação determinística, leitura seletiva de seções do `VIDEO.md`); 8 tools novas (`creative_video_analyze`, `creative_video_decompose`, `creative_storyboard_extract`, `creative_camera_analyze`, `creative_audio_separate`, `creative_video_reference_import`, `creative_video_plan`, `creative_video_compare`); componente gerenciado `reavideo` em `components.ts` (reusa `uv` 0.14.0, FFmpeg/FFprobe existentes, OpenCV Headless, ONNX Runtime, RapidOCR, videomd, modelos fixos com SHA-256); orquestrador/pipeline aceitam `referenceVideo`/`spec.referenceAnalysisId` (isola cliente/campanha, gera storyboard original sem copiar conteúdo protegido); Provider Gateway ganhou `vision_analyze` (OpenAI-compatível/Gemini/BYOK/custo/fallback) sem configuração paralela; rotas `/creative/video/analyses*`, `/creative/components*`; UI `/studio` aba “Referência audiovisual” (upload autorizado, pergunta em linguagem natural, câmera/storyboard/áudio/Vídeo.md/limitações, extrair storyboard editável, criar vídeo original, comparar). Docs: `docs/REAVIDEO_INTEGRATION.md`.
- **HyperFrames (fb28)** (sem migração nova; usa projetos/versões/artefatos/ativos/visual reviews existentes): módulo `hyperframes.ts` (gerador original HTML/CSS/JS/GSAP, sandbox estático, edição via `@hyperframes/sdk`, timeline/OTIO derivados, materialização isolada, export ZIP editável, env de runtime), 9 tools `creative_hyperframes_*`, componente gerenciado `hyperframes` em `components.ts` (Node 22.19.0 + pacotes 0.10.82 + GSAP 3.15.0 + Chromium headless-shell 158.0.8127.107 + Registry curado em commit fixo; ~650 MB; requer autorização; 5 plataformas, sem Windows ARM64 por ausência de chrome-headless-shell oficial), orquestração (`renderEngine: auto|studio|hyperframes`), ramo HyperFrames no pipeline (`videoEngine`, `hyperframesProjectId`, `previewConsistency`, sidecars SRT/VTT), orientação por `referenceAnalysisId` do ReaVideo, ciclo sandbox→lint→check→snapshots→revisão visual→render→consistência, rotas `/creative/hyperframes/*` (preview com cookie HttpOnly restrito + CSP `connect-src 'none'`/`frame-src 'none'`), UI `/studio` aba **Motion HTML** (`ui/src/pages/squadia/HyperFramesStudio.tsx`, player local `ui/public/hyperframes-player.js` + chunks/runtime locais), Provider Gateway com OpenAI-compatível local sem segredo em loopback para planejamento por LLM, skills sanitizadas `hyperframes*`, `media-use`, `reverse-any-video`, `style-sampling`. Docs: `docs/HYPERFRAMES_INTEGRATION.md`; demo real em `~/.local/share/com.squadia.desktop/creative-engine/demo-hyperframes/`.
- **Three.js (fb28)** (sem migração nova; usa projetos/versões/artefatos/ativos/visual reviews existentes): módulo `three.ts` (`squadia.3d.scene.v1`, gerador original por templates logo/product/commercial/packaging/environment/data/abstract/custom, edição incremental estruturada/linguagem natural, segurança de shaders/caminhos, HTML HyperFrames determinístico, validação/benchmark, export ZIP/GLB/JSON/HTML), runtime local `src/three-runtime.js` → `dist/three/squadia-three-runtime.min.js` (Three.js 0.188.0 MIT + addons oficiais + decoders Draco/Basis locais; sem CDN), 12 tools `creative_3d_*` (total 109 tools), integração no orquestrador (`renderEngine: threejs`, fluxo híbrido Blender→GLB→Three→HyperFrames→FFmpeg), rotas `/api/squadia/creative/three/*` (create/edit/material/environment/lighting/camera/effects/model-import/preview/render/export/validate/document/runtime/view com preview CSP estrita `connect-src 'none'`, injeção server-side de assets da biblioteca e cookie de sessão HttpOnly), UI `/studio` aba **3D** (`ui/src/pages/squadia/ThreeStudio.tsx`, viewport interativo Three.js local, seleção, presets, edição NL, timeline, import GLB, render vídeo/still inline, validação/benchmark, export e rollback de versões). Render usa HyperFrames CLI com `--no-browser-gpu` (SwiftShader determinístico) + FFmpeg; snapshots/render/validate comparam preview × final. Skills `threejs-*` no bundle e instruções do Diretor Criativo/CEO atualizadas. Docs: `docs/THREEJS_INTEGRATION.md`; demo real em `~/.local/share/com.squadia.desktop/creative-engine/demo-threejs/`.
- **Landing Page Intelligence & Website Builder (fb28)** (sem migração nova; usa projetos/versões/artefatos/ativos/memória/Provider Gateway existentes): módulos `landing.ts` (schema `squadia.landing.v1`, estratégia/copy/CRO/SEO, 7+ arquétipos com direção de arte própria, edição incremental, parser de instruções, A/B, referências, segurança/claims), `landing-render.ts` (HTML/CSS/JS estático sem frameworks, formulários multi-etapas com consentimento/honeypot/UTMs, calculadora CSP-safe, 3D Three.js, export React/Vite e Astro), `landing-quality.ts` (auditoria estática + Chromium headless real em 3 viewports, teste funcional de formulário em prévia, análise de screenshots por pixels, revisão multimodal opcional via Provider Gateway, otimizador determinístico), `landing-publish.ts` (ZIP/HTML único/React/Astro/JSON, publicação local e adaptadores Cloudflare Pages/Vercel/Netlify/S3 SigV4/servidor próprio; BLAKE3 próprio). 10 tools `creative_landing_page_*` (create/edit/preview/render/audit/optimize/export/publish/ab_test/analyze_reference), jobs `landing.*`. Persistência em projetos de Studio `kind: "landing"` (`metadata.landing`); assets originais (PNG gerados de SVG via Resvg/Sharp) na Asset Library; cena `three-d` via `buildThreeScene` (material `productbody` com troca de acabamento persistente via `setMaterial` no runtime Three.js). Rotas de estúdio em `routes-studio.ts` (`/creative/landing/create`, `/projects/:id/{edit,preview,render,audit,optimize,export,publish,ab-test}`, `/analyze-reference`, `/projects/:id/view/:companyId/...` com CSP `connect-src 'none'`/`form-action 'none'`, injeção server-side de assets e cookie `squadia_landing_preview`); rotas públicas em `landing-public.ts` (`/creative/landing/sites/:slug/` com allowlist de arquivos, `POST .../leads` com consentimento LGPD/honeypot/rate limit/UTMs/CRM+SDR issue/webhooks/CRM/CDP, `POST .../events` com allowlist e remoção de PII, `GET .../summary`). UI `/studio` aba **Landing Pages** (`ui/src/pages/squadia/LandingStudio.tsx`): criar por linguagem natural, preview responsivo/variantes, edição de seções/tema/SEO/integrações, IA, qualidade, versões/rollback/comparação, A/B, export/publicação. Bundle: agente `landing-page` + 10 skills; `seed.rs` corrigido para casar agentes por nome antes de role (evita colisão de role `designer`). Docs: `docs/LANDING_PAGE_STUDIO.md`; evidências reais dos 7 casos em `~/.local/share/com.squadia.desktop/creative-engine/demo-landing-pages/`.
- **Artefatos e delegação (fb28)**: todo artefato do Creative Studio (render, imagem, vídeo, ZIP, relatório, snapshot, análise) é publicado automaticamente na página **Artefatos** via issue hub **Estúdio Criativo — Artefatos** (issue hub por empresa, `originId: squadia-creative-studio-artifacts`); backfill idempotente no startup do worker cobre artefatos antigos; a projeção de Artefatos inclui anexos de issues `plugin:*`. A conexão ativa `SquadIA Creative Engine (agentes)` libera as 109 tools `creative_*` para todos os agentes; o CEO delega criativos/motion/vídeo/3D ao Diretor Criativo e landing pages ao Landing Page Agent, que executam pelas ferramentas sem o usuário abrir `/studio`.
- Build do plugin: `pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine build` (depende do SDK/shared compilados). `scripts/prepare-sidecar.mjs` roda `@paperclipai/plugin-sdk ensure-build-deps` (shared + SDK) antes de buildar o server/UI e os plugins do stack (inclui o Creative Engine), então funciona em checkout limpo de CI.
- Testes do plugin: `pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine test` (suíte 2.0 + novos testes de Creative Studio/Skia/OTIO, biblioteca de ativos, gateway multimodal com servidor HTTP mockado, Blender com binário mock + flags isoladas + export/animação FFmpeg, ComfyUI gerenciado com launcher mock, pipeline de qualidade/refinamento/orçamento, SQL/schema 003 e recomendação de motor) + `typecheck`.
- Componentes: FFmpeg/FFprobe LGPL instalam automaticamente quando necessário (SHA-256 fixado; macOS usa build LGPL sem ffprobe e probe via `ffmpeg -i`); Piper/whisper.cpp/vozes/modelos exigem autorização explícita. Nenhum FFmpeg GPL é distribuído.
- Entrega: `ctx.issues.createAttachment` (capability `issue.attachments.write`) valida e anexa via storage do Paperclip; quando `createdByRunId` é uma run registrada, o serviço de issues cria o work product `artifact` (Artifact Manager). Eventos em `activity_log` (`issue.attachment.created`).
- Jobs: persistentes em `creative_jobs`; ferramentas retornam `jobId` se passarem de ~20 s; `creative_job_wait` aguarda; `creative_job_cancel` aborta FFmpeg/Piper; restart reenfileira jobs `running` (até `max_attempts`) ou marca `interrupted_by_restart`.
- Acesso dos agentes: `syncStackPluginConnections` (`POST /api/squadia/plugin/sync`) cria a linha `plugin_config` vazia da empresa (escopo proativo para jobs em background) e a conexão implícita `squadia.creative-engine:default` para todos os agentes. Se as tools não aparecerem, verifique `GET /api/plugins` (status `ready`) e `GET /api/companies/:id/tools/connections`.
- Docs completos e licenças: `paperclip/packages/plugins/plugin-squadia-creative-engine/README.md` e `THIRD_PARTY_NOTICES.md`.

### Build após mudanças

```bash
# Creative Engine (após mudar SDK/shared/plugin)
pnpm --dir paperclip --filter @paperclipai/plugin-sdk build
pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine build

# UI do Paperclip → o servidor serve server/ui-dist
pnpm --dir paperclip --filter @paperclipai/ui build
PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist

# Shared mudou? compile antes
pnpm --dir paperclip --filter @paperclipai/shared build

# Server mudou?
pnpm --dir paperclip --filter @paperclipai/server build

# Shell Rust
cargo build --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --lib

# Instaladores (por SO; targets sobrescrevíveis via SQUADIA_BUNDLE_TARGETS)
node scripts/build-release.mjs
```

### Pipeline de release (GitHub Actions)

`.github/workflows/release.yml` é disparado por `workflow_dispatch` ou tag `v*`. Matriz: Linux x64 (`appimage,deb`), macOS arm64 (`macos-15`, `dmg`), macOS x64 (`macos-15-intel`, `dmg`) e Windows x64 (`nsis,msi`). Cada job envia seu bundle como artifact; tags `v*` criam uma GitHub Release com `SHA256SUMS.txt`.

Antes de rodar, configure o secret de repositório `SUBMODULE_TOKEN` (PAT com `Contents: Read` em `ClaudioLazaro/squadia-paperclip`) porque o submódulo é privado; o `GITHUB_TOKEN` padrão não lê outro repositório privado. Secrets de assinatura/updater são opcionais e documentados em `docs/RELEASE.md`.

Scripts de build multiplataforma:
- `paperclip/scripts/prepare-server-ui-dist.mjs` (usado por `prepare:ui-dist`) e `paperclip/server/scripts/stage-build-assets.mjs` evitam shell Unix no build do servidor.
- `scripts/prepare-sidecar.mjs` resolve `pnpm` via shell no Windows e empacota `resources/node.exe`; `scripts/build-release.mjs` usa o CLI local do Tauri e `resources/node.exe` no Windows.
- Testes dos helpers: `scripts/prepare-sidecar.test.mjs` e `scripts/build-release.test.mjs` (`npm test`).

### Conexão com o PostgreSQL embutido (somente diagnóstico local)

```bash
PGPASSWORD=paperclip psql -h 127.0.0.1 -p 54329 -U paperclip -d paperclip
```

Use somente leitura para diagnóstico; qualquer mutação exige consentimento explícito do usuário e backup (`pg_dump -Fc`). A senha acima é o padrão local do PostgreSQL embutido definido no código do servidor.

## 4. Runbooks

### Recuperação de run nativo preso

Sintoma comum: tarefa em `in_progress` exibindo “Working for …” por muito tempo; run com `status=running`, `error_code=native_execution_ownership_unverified`, `native_phase=terminal_failure` (hold de segurança após falha de adoção do runner, ex.: `native_adopted_runner_authentication_timeout`).

1. **Confirmar que o processo antigo não existe**:
   ```bash
   ps -p <processPid> -o pid,stat,cmd
   ps -axww -o command= | grep -- "--run-id <runId>" | grep -v grep
   ```
   Se o processo ainda estiver vivo, não marque como parado; verifique por que não reconectou (porta estável, log do runnerd).
2. **Backup do banco local**:
   ```bash
   PGPASSWORD=paperclip pg_dump -h 127.0.0.1 -p 54329 -U paperclip -d paperclip -Fc -f /tmp/squadia-before-recovery.dump
   ```
3. **Transação de recuperação** (somente com autorização explícita): em uma transação com lock em `issues`, `heartbeat_runs` e `native_run_finalizations`:
   - inserir evento `native.local_process_stopped` no `heartbeat_run_events` (próximo `seq`, payload com PID/horário/basis `operator_confirmed_process_gone`);
   - `heartbeat_runs`: `status='failed'`, `finished_at=now()`, `error_code='native_adopted_runner_authentication_timeout'`, `error='Native execution ownership could not be verified; automatic recovery is blocked'`, `native_phase='terminal_failure'`, limpar `process_pid/process_group_id/process_started_at`, `next_event_seq+1`;
   - `environment_leases` do run: `status='released'`, `released_at=now()`;
   - `agent_wakeup_requests` preso (`claimed`): `status='failed'`, `finished_at=now()`;
   - `issues`: `status='todo'`, limpar `execution_run_id/checkout_run_id/execution_locked_at/execution_agent_name_key`;
   - `agents` do assignee: `status='idle'`.
4. **Retry via API**:
   ```bash
   PORT=$(cat ~/.local/share/com.squadia.desktop/paperclip-server-port)
   curl -X POST "http://127.0.0.1:$PORT/api/issues/<issueId>/retry" \
     -H 'Content-Type: application/json' -H "Origin: http://127.0.0.1:$PORT" \
     -d "{\"idempotencyKey\":\"$(cat /proc/sys/kernel/random/uuid)\",\"observedRunId\":\"<runId>\"}"
   ```
5. **Acompanhar**: `GET /api/issues/<identifier>/runs`, `GET /api/issues/<identifier>/live-runs` e `GET /api/heartbeat-runs/<runId>/log`. Se uma run falhar com `native_provider_terminal_failed`, o Paperclip pode iniciar automaticamente uma continuação limpa (`predecessorRunId` apontando para a falha); verifique `runs` antes de intervir. O arquivo final pode estar em `isolated-workspace-attempts/...` e anexado à tarefa (`/api/issues/<id>/attachments`).

### UI não mostra alteração
- UI Paperclip: rebuild `ui` + `prepare:ui-dist` + restart.

### Master Reset (Configurações → Master Reset)
- **Fluxo**: a página `/company/settings/reset` (`paperclip/ui/src/pages/MasterResetSettings.tsx`, item “Master Reset” na sidebar de Configurações) exige digitar exatamente `RESETAR TUDO` e chama o comando Tauri `master_reset({ confirmation, removeComponents })`.
- **Fase 1 (processo atual)**: `lib.rs::master_reset` valida a frase, grava `master-reset.pending.json` (0600) em `app_data_dir`, para o servidor Paperclip/PostgreSQL (`shutdown_server`), agenda `app.restart()` e responde `{ ok, restarting }`; a UI mostra overlay bloqueante até o novo processo carregar.
- **Fase 2 (novo processo, antes da janela)**: `reset::apply_pending_master_reset` aguarda as portas `54329`/Paperclip fecharem, remove a allowlist (arquivos SquadIA em `app_data_dir`, caches/webview, conteúdo de `paperclip/instances/*` exceto `.env` e `runtime/`, conteúdo de `creative-engine/` exceto `components/` quando `removeComponents=false`) e apaga o marker. Diretórios somente leitura (ex.: `runtime-context-assets/bundles/*` `dr-xr-xr-x`) são tornados graváveis antes de remover. Em falha o marker é mantido para retry no próximo boot e o app não inicia (mostra o erro no stderr).
- **Boot seguinte**: o bootstrap normal encontra `is_first_boot=true`, re-sincroniza o bundle de `squadia-bundle/`, roda migrações do PostgreSQL zerado, reimporta a empresa **SquadIA**, 10 agentes, skills e plugins (`squadia.creative-engine`, `squadia.meta-stack`) e reconecta as tools implícitas.
- **Preservado**: `paperclip-server-port` (porta estável), chave mestra (keyring ou `master.key`), `.env` gerado da instância, `runtime/` (runner), `creative-engine/components/` (salvo opt-in para remover). `removeComponents=true` apaga `creative-engine/components/` e força novo download quando os engines forem usados.
- **Cuidado**: operação destrutiva e irreversível; só deve ser executada a pedido explícito do usuário (ou por invocação real da UI/command). Para diagnóstico pós-reset, verifique `companies=1`, `agents=7`, `issues=0`, `plugins=2`, 109 tools registradas e `creative-engine/{artifacts,assets,jobs,studio,tmp}` vazios.
- **Tasks e delegação entre agentes (fork SquadIA)**: no workspace coordinator, `Tasks` (`/issues`) abre por padrão na view **Active** (`todo`, `in_progress`, `monitoring`, `in_review`, `blocked`), não em Mine; a preferência usa a chave `paperclip:coordinator-task-view:v3` (as chaves v2/v1 antigas que guardavam `mine`/`inbox` são ignoradas para não prender usuários existentes em Mine). Tarefas criadas por agentes (`createdByAgentId`) aparecem por padrão em todas as listas/projeto (`showAgentCreatedTasks` default `true`, desligável no filtro; `countActiveIssueFilters` conta o opt-out). Chat de um agente só mostra conversas (`conversationAgentId`): tarefas delegadas pelo CEO em Chat mode são tarefas comuns (top-level, em projeto), não mensagens no chat do especialista.
- Bundle (agentes/skills): alterar `squadia-bundle/`, reiniciar o app; `seed.rs` compara hashes e atualiza via API (incluindo as skills desejadas dos agentes existentes). Em debug (`cfg!(debug_assertions)`), `resolve_bundle_dir` lê o bundle do workspace (`squadia-bundle/`) e não a cópia de recursos em `target/debug/_up_`; em release usa os recursos empacotados. Contexto do usuário (`context/*.md`) não é sobrescrito.
- Tema/idioma: preferências em `localStorage` (`paperclip.theme`, `paperclip.locale`); padrão escuro quando não há escolha salva.

## 5. Guias de alteração

### Camada SquadIA (API/UI)
- API: `paperclip/server/src/routes/squadia/`. Novas rotas devem validar com Zod, registrar auditoria em mutações e usar `SquadiaError`/`sendError`; segredos novos entram em `SECRET_SLOTS` (`storage.ts`) e, se precisarem chegar aos agentes, em `collectEnvPairs`.
- Fluxo da agência: 10 agentes no bundle (`ceo-estrategista`, `copywriter`, `diretor-criativo`, `landing-page`, `head-aquisicao`, `social-media`, `pesquisador`, `sdr-comercial`, `especialista-operacao-cs`, `dev-automacoes`); a UI `TodayTab` resolve o especialista pelo **nome exato** (`ui/src/pages/squadia/agent-routing.ts`) porque `designer`/`general` se repetem, com fallback para `urlKey` e role única; o botão Chat abre `/chats/:urlKey` do agente. Guia em `docs/AGENCIA_FLUXO.md`.
- UI: `paperclip/ui/src/pages/squadia/` + `useSquadia.ts`/`api/squadia.ts`. Para textos traduzíveis, use `useSquadiaText()` **com variável `tr`** (evite `st`, já usado para `state?.integrationsStatus`) e adicione as chaves em `ui/src/i18n/squadia-text.ts`.
- Plugin: `packages/plugins/plugin-squadia-stack/`; reinstale/rebuild conforme `README` do plugin e reinicie o app; `seed.rs::ensure_stack_plugin` instala automaticamente em boots.
- Wizard → conexões Paperclip: `plugin-sync.ts` chama APIs locais de conexão; segredo vai ao cofre, settings guardam IDs; re-sync usa `reconnectConnectionId`.

### Landing Pages (fb28)
- Engine no plugin: `src/{landing,landing-render,landing-quality,landing-publish}.ts` + métodos `landingPage*/executeLanding*`/executores `landing.*` em `engine.ts`; manifesto/constantes/worker com as 10 tools `creative_landing_page_*`.
- Rotas: `routes-studio.ts` (jobs/preview) e `routes/squadia/landing-public.ts` (sites/leads/eventos; registrar sempre antes do `sessionTokenGuard` no `index.ts`; cookie de preview aceito no guard para `/creative/landing/projects/`). `landing-public.ts` tem allowlist de eventos; ao adicionar novos `trackEvent` no renderer, atualize `EVENT_ALLOWLIST` (teste em `server/src/__tests__/landing-public.test.ts`).
- Dados: `<creativeDataDir>/landing-published/<slug>/` (site + `site.json`), `landing-leads/<slug>.json` (0600), `landing-events/<slug>.jsonl` (0600); leads também entram em `squadia-leads.json` (CRM) e criam issue para o agente SDR/Comercial.
- UI: `ui/src/pages/squadia/LandingStudio.tsx` (aba `Landing Pages` em `CreativeStudio.tsx`; `?tab=landing`), aba **Landing Pages** na barra de filtros do Artifacts V1 (`ui/src/components/artifacts/v1/ArtifactsV1Filters.tsx`, `?kind=landing`, conteúdo em `ui/src/components/artifacts/LandingPagesArtifactsView.tsx`, página `Artifacts.tsx`; rota `GET /api/squadia/creative/landing/projects?companyId=...`, prévias via `GET /api/squadia/creative/artifacts/:id/thumbnail?companyId=...&size=640` com `sharp`/cache por empresa e fallback em folha com título), API em `ui/src/api/squadia.ts` (`creativeLandingApi`). Abertura no navegador padrão (Artifacts e Studio) passa por `ui/src/lib/open-external.ts` → `POST /api/squadia/system/open-url`; URLs relativas são resolvidas contra a origem local. Preview em iframe requer token por query (`?token=`) porque `clearAccountKeys` limpa storage de conta no boot do Paperclip; o cookie de preview é emitido pelo servidor.
- Segurança: scanner de conteúdo (`scanLandingSecurity`/`assertLandingSecurity`), preview CSP-estrita, sites públicos com allowlist de arquivos (nunca servem `site.json`/`landing.json`), publicação externa só com `authorize: true` e segredos por referência. O runtime Three.js ganhou `setMaterial(id, patch)` para overrides persistentes em `resetBase()`; ids de materiais são normalizados em minúsculas (`productbody`).
- Evidências/demo: 7 casos em `creative-engine/demo-landing-pages/` (`manifest.json`, `benchmark.json`, `functional-checks.json`, `browser-checks.json`, `screens/`, `exports/`, `ui/`); documentação completa em `docs/LANDING_PAGE_STUDIO.md`.

### Bundle / agentes / skills
- Fonte: `squadia-bundle/`. `seed.rs` importa company/agentes/skills e atualiza por hash. Também sincroniza `desiredSkills` de agentes existentes a partir do frontmatter `skills:` via `POST /api/agents/:id/skills/sync` (`mode: replace`, preservando chaves de conector fora de `company/<companyId>/`). Edições feitas pela UI podem ser sobrescritas quando o hash do bundle muda; para permanente, edite o bundle.
- `.paperclip.yaml` é o metadado de import; em runtime os agentes usam o adapter configurado pela instância (`paperclip_runner`/ACPX Claude + AI connection). Teste qualquer mudança de adapter em uma instância nova.
- Agentes sem Harness/Runtime configurado herdam automaticamente a conexão compartilhada e o modelo de **Configurações → Conexões → Resposta rápida** (`server/src/services/company-default-ai-runtime.ts`; reconciliação na criação/hire, importação, `PUT /fast-response` e startup). O marcador `metadata.companyDefaultAiRuntime` permite acompanhar mudanças do padrão sem sobrescrever configurações explícitas; ver `docs/AGENCIA_FLUXO.md`.
- Em dev/espelho pnpm, o servidor fixa `PAPERCLIP_ACPX_PROVIDER_PACKAGE_ROOT`/`PAPERCLIP_ACPX_PROVIDER_PACKAGE_MANIFEST` para a raiz do workspace via `server/src/services/acpx-provider-root.ts`; sem isso o teste de execução ACPX falha porque os pacotes pnpm (ex.: `@agentclientprotocol/claude-agent-acp`) resolvem para fora de `server/`. Se o operador já definiu essas variáveis, elas são preservadas.

### Marca / tema
- Fonte: `SquadIA-Brand-Kit/`. Atualize também:
  - `paperclip/ui/public/brands/squadia/` e `ui/{index.html,public/site.webmanifest,public/favicon*}`;
  - `squadia-bundle/brand/SquadIA-Brand-Kit/` (skill `identidade-visual` e Diretor Criativo usam);
  - `src-tauri/icons/` (regenerar com `npx tauri icon SquadIA-Brand-Kit/app/icon-1024.png`);
  - `paperclip/ui/src/squadia-brand.css` (tokens dark + `html:not(.dark)`), `AgentAvatar.tsx`/`constants.ts` para ícones dos agentes.
- Tema claro: o CSS usa `html:not(.dark)`; `ThemeContext` só grava preferência em `setTheme`/`toggleTheme` explícitos; `ui/index.html` aplica dark por padrão.

### i18n (3 idiomas)
- `ui/src/i18n/locales.ts` valida rigorosamente ~40 locales contra `en.json`; **não adicione chaves só em um idioma**.
- Traduções do app ficam em `ui/src/i18n/app/{en,pt-BR,es}.json` mescladas em runtime; paridade testada em `app-locales.test.ts`.
- Textos estáticos restantes do Paperclip: `ui/src/i18n/auto/{pt-BR,es}.json` (máquina) + `dom-translator.ts` (MutationObserver em nós de texto/placeholder/title/aria-label; ignora editor/código/prosa/textarea/contenteditable; preserva valores curados `APP_LOCALE_MESSAGES` e `SQUADIA_TEXT`).
- Ao trocar idioma, o DOM translator não deve sobrescrever textos React já traduzidos (condição de `original/applied`); evite traduzir “Chat”/“Plugins” via dicionário automático (curadoria explícita).

### Perfil local (`local-board` → SquadIA)
- `server/src/index.ts`: `LOCAL_BOARD_USER_NAME = "SquadIA"`, `LOCAL_BOARD_USER_IMAGE = "/brands/squadia/app-icon.svg"`, migração de nomes legados (“Local user”, “Board”, “Local Board”, vazio) e imagem nula; preserva nome/avatar personalizados.
- `server/src/services/user-display-name.ts` e fallbacks do servidor/UI usam “SquadIA”.
- `packages/shared/src/validators/access.ts` aceita `/brands/...` (extensões de imagem) como imagem de perfil, mantendo bloqueados paths inseguros.

### Sessão SquadIA (token do shell Tauri)
- O shell abre `/squadia?__squadia_token=<token>` a cada launch; o servidor grava um cookie `squadia_session` **HttpOnly; Path=/api/squadia; SameSite=Strict** ao servir `/squadia` com token válido, e o `sessionTokenGuard` aceita header `x-squadia-token`, query `token` ou esse cookie. Assim reloads/navegações do webview não perdem a sessão.
- A UI (`ui/src/api/squadia.ts`) recaptura o token da URL a cada requisição (não só uma vez), persiste em `sessionStorage` e `localStorage` e remove o token da URL. Se aparecer “Sessão SquadIA inválida ou expirada”, verifique se o webview foi recarregado com token antigo ou se o servidor foi reiniciado sem recarregar o app.

### Sidebar, chat e tarefas
- `CoordinatorSidebar.tsx`: páginas do workspace inline (sem menu “More”); `NavigationPinButton` para pinar; labels via i18n.
- `AgentAvatar.tsx`: `squadiaAgentIconUrl(name)` mapeia especialistas SquadIA para `/brands/squadia/agents/*.svg` (`Landing Page Agent` → `engenharia.svg`; `Copywriter / Copy Lead` → `copywriting.svg`; `Social Media` → `trafego.svg`; `Dev / Automações` → `engenharia.svg`) e usa `/brands/squadia/app-icon.svg` como padrão para qualquer agente nomeado sem papel reconhecido (novos agentes incluídos, via `SQUADIA_DEFAULT_AGENT_ICON`); previews anônimos mantêm os presets Paperclip e avatar customizado (`customAvatarAssetId`) continua tendo prioridade. `AgentCharacter.tsx` desativa o personagem padrão quando há ícone de marca; o diálogo de novo agente passa o nome ao preview para refletir o ícone do kit; `IssueDetail.tsx` usa AvatarGroup com espaçamento adequado para ícone de marca.
- `SidebarAccountMenu.tsx` usa `session.user.image/name` (perfil vindo de `/api/auth/get-session`).

### Shell Tauri / links externos
- `src-tauri/src/lib.rs`: `EXTERNAL_LINKS_INIT_SCRIPT` intercepta cliques e `window.open`; links externos (`http/https/mailto/tel`) chamam o comando Rust `open_external_url`, que abre no navegador padrão (`xdg-open`/`open`/`rundll32`); `127.0.0.1`/`localhost`/`tauri.localhost` e `about:blank` permanecem no webview.
- **IPC nativo a partir da UI local**: a janela navega para `http://127.0.0.1:<porta>/squadia`, então o invoke só funciona com capability remota. `build.rs` declara `AppManifest::commands(&["open_external_url", "master_reset"])` (permissões `allow-open-external-url`, `allow-master-reset` em `src-tauri/permissions/autogenerated/`). `capabilities/default.json` concede essas permissões à janela local; `capabilities/remote-local.json` (`local: false`, `remote.urls: ["http://127.0.0.1:*"]`) concede somente esses dois comandos à UI local, sem `core:default`/updater. Ao adicionar um novo comando Rust chamável pelo webview, registre-o em `build.rs`, gere as permissões, adicione ao `invoke_handler` e às capabilities corretas.
- Não use `r#"..."#` em script JS que contenha `"#`; o init script usa `r##"..."##`.
- **Master Reset**: `master_reset` só grava o marker após validar a frase exata; a remoção efetiva acontece em `reset.rs` no boot seguinte antes da janela. Qualquer novo diretório de dados do app deve ser adicionado à allowlist em `reset.rs` e coberto por testes (`reset::tests`).

## 6. Testes e validação

```bash
# Raiz
npm test
cargo test --manifest-path src-tauri/Cargo.toml --lib   # 20+ testes
npm run test:e2e                                        # Xvfb; pare o app aberto antes (single-instance)

# Paperclip (exemplos relevantes)
pnpm --dir paperclip --filter @paperclipai/server exec vitest run \
  src/__tests__/squadia.test.ts \
  src/__tests__/local-trusted-board-principal.test.ts \
  src/services/user-display-name.test.ts

pnpm --dir paperclip --filter @paperclipai/ui exec vitest run \
  src/i18n/app-locales.test.ts \
  src/components/CoordinatorSidebar.test.tsx \
  src/components/SidebarAccountMenu.plugin-slots.test.tsx \
  src/context/ThemeContext.test.tsx \
  src/lib/company-members.test.ts \
  src/lib/agent-creator.test.ts \
  src/lib/assignees.test.ts

pnpm --dir paperclip --filter @paperclipai/ui typecheck
pnpm -w exec vitest run packages/shared/src/validators/access.test.ts   # rodar dentro de paperclip/
```

Checklist mínimo antes de encerrar uma mudança:
1. Testes específicos da área + `npm run test:rust` se tocou Rust/shared.
2. Build do server/UI quando aplicável (`server/dist` e `server/ui-dist` precisam estar atualizados para o app em execução).
3. Verificação visual/DOM quando mudar UI (Playwright/headless).
4. Commit no submódulo primeiro (se mudou `paperclip/`), depois commit do superprojeto apontando o novo gitlink; nunca deixe `paperclip/` com alterações sem commit.
5. Segredos ausentes do diff (`git diff --cached`, `git status`).

## 7. Estado conhecido e backlog

- **Idioma das respostas dos agentes**: o seletor traduz a UI; prompts/`AGENTS.md` e mensagens do servidor continuam em português.
- **Dicionários automáticos**: ~6,6 mil entradas por idioma via Google Translate; revisar amostras ao alterar telas administrativas.
- **Falha transitória de provedor**: foi observado um run longo terminando em `native_provider_terminal_failed` (ACPX sidecar exit 1) após streaming extenso de raciocínio; o Paperclip retomou automaticamente em run limpa. Investigar limites/timeout do provider/ACPX se recorrer.
- **Empacotamento**: builds só foram exercitados em Linux (AppImage/deb) neste ambiente; macOS/Windows e assinatura/updater exigem validação nos respectivos alvos.
- **Submódulo**: o clone do repo principal deve usar `--recurse-submodules`; em CI, se precisar acessar `paperclip/`, habilitar checkout do submódulo (repositório privado pode exigir token com acesso).
- **Bundle**: `paperclip` em runtime usa runner nativo/ACPX gerenciado pela instância; qualquer simplificação de adapter deve ser testada em instância limpa (seed/sync idempotente).

## 8. Publicação no GitHub

- O fork `paperclip/` tem histórico próprio e deve ser enviado primeiro para `ClaudioLazaro/squadia-paperclip` (branch `squadia`); o repo principal `ClaudioLazaro/squadia-desktop` (branch `main`) registra o gitlink desse commit.
- Ordem de push:
  ```bash
  # fork
  git -C paperclip remote rename origin upstream
  git -C paperclip remote add origin https://github.com/ClaudioLazaro/squadia-paperclip.git
  git -C paperclip push -u origin squadia
  # raiz (depois que o commit do submódulo existir no remoto)
  git remote add origin https://github.com/ClaudioLazaro/squadia-desktop.git
  git push -u origin main
  ```
- Em clones novos use `git clone --recurse-submodules`; para atualizar o fork use o remote `upstream` (`https://github.com/paperclipai/paperclip`).

## 9. Handoff checklist (para a próxima LLM)

1. Leia `README.md`, este arquivo e `AGENTS.md`; rode `git status` nos dois repositórios.
2. Rode `npm test` e `cargo test --manifest-path src-tauri/Cargo.toml --lib` para confirmar ambiente.
3. Descubra a porta atual em `~/.local/share/com.squadia.desktop/paperclip-server-port` e confirme `GET /api/health`.
4. Antes de editar UI, lembre: `ui/dist` ≠ `server/ui-dist`; após mudar, rode build + `prepare:ui-dist` e reinicie.
5. Antes de reiniciar com tarefa ativa, verifique runs em `heartbeat_runs`/`/issues/:id/live-runs`; não apague `paperclip-server-port`.
6. Nunca imprima tokens/chaves mestras/segredos; use apenas flags booleanas de diagnóstico.
7. Ao finalizar, registre decisões neste doc ou em `docs/`, commit no repo correto e atualize o gitlink do submódulo se aplicável.
