# AGENTS.md — SquadIA Desktop

Guia operacional curto para agentes LLM e pessoas trabalhando neste repositório. Leia também [`docs/HANDOFF.md`](docs/HANDOFF.md) antes de tarefas não triviais.

## Contexto essencial

- **SquadIA Desktop** = shell Tauri v2 (Rust) + fork do Paperclip como sidecar/UI (`paperclip/`, código versionado neste repositório) + bundle de produto (`squadia-bundle/`).
- O app sobe um servidor local `127.0.0.1` com **porta persistida** em `app_data_dir/paperclip-server-port` (não apague: runners duráveis reconectam nela) e PostgreSQL embutido na porta `54329`.
- Em dev, o servidor roda `paperclip/server/dist/index.js` servindo **`paperclip/server/ui-dist`** (não `ui/dist`).
- Dados de execução ficam em `~/.local/share/com.squadia.desktop/` (Linux); nunca os commite.
- Documentação de referência: `README.md`, `docs/HANDOFF.md`, `docs/SECURITY.md`, `docs/RELEASE.md`, `docs/CREATIVE_STUDIO.md`, `docs/LANDING_PAGE_STUDIO.md`, `docs/UPSTREAM.md`, `CONTRIBUTING.md`.

## Regras invioláveis

1. **Nunca imprima nem commite segredos**: tokens, `master.key`, `SQUADIA_MASTER_KEY`, `.env`, chaves de keyring, senhas de produção, headers de auth. Para checar presença use booleanos.
2. **Nunca commite** `node_modules/`, artefatos de build (`dist/`, `server/ui-dist/`, `target/`, `src-tauri/target/`, `src-tauri/resources/`), `*.log` ou `.env*` (exceto arquivos de exemplo já versionados).
3. **Monorepo**: todo o código (shell desktop, bundle, Paperclip, plugins e UI) está versionado neste repositório; não há submódulo. Mudanças em `paperclip/` entram normalmente no branch/PR do Desktop, com commits temáticos.
4. **Não reescreva a marca**: fonte oficial é `SquadIA-Brand-Kit/`; cópias ficam em `paperclip/ui/public/brands/squadia/`, `squadia-bundle/brand/SquadIA-Brand-Kit/` e `src-tauri/icons/`. Atualize todas se a marca mudar.
5. **i18n**: não adicione chaves em `paperclip/ui/src/i18n/locales/*.json` (validação rigorosa de ~40 locales). Adicione em `ui/src/i18n/app/{en,pt-BR,es}.json` (com paridade) ou em `ui/src/i18n/squadia-text.ts` para textos SquadIA. No SquadIA UI use `useSquadiaText()` com variável `tr` (não `st`, já usado para `state?.integrationsStatus`).
6. **Build certo**: após mudar a UI do Paperclip, rode build da UI **e** `PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist`; após mudar `packages/shared`, compile-o antes do server/UI.
7. **Porta estável**: não altere `resolve_server_port`/`paperclip-server-port` sem intenção; reiniciar o app com run nativo ativo depende da mesma porta para o runner reconectar.
8. **Banco local**: diagnóstico pode ler com `psql` (Postgres embutido `127.0.0.1:54329`, user/db `paperclip`); qualquer escrita/recuperação de run preso é mutação destrutiva e exige pedido explícito do usuário + backup. Runbook: `docs/HANDOFF.md#recuperação-de-run-nativo-preso`. O **Master Reset** (Configurações → Master Reset, `RESETAR TUDO`) também é destrutivo e irreversível: execute-o somente a pedido explícito do usuário; o fluxo completo está em `docs/HANDOFF.md#master-reset-configurações--master-reset`.
9. **Idioma**: responda ao usuário no idioma dele (normalmente pt-BR); documentação do projeto em português.

## Comandos frequentes

```bash
# Testes e checks
npm test
cargo test --manifest-path src-tauri/Cargo.toml --lib
# Plugin Creative Engine / UI do Paperclip
pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine test
pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine typecheck
pnpm --dir paperclip --filter @paperclipai/ui build
npm run test:e2e                         # pare o app aberto antes (single-instance)

# Paperclip
pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine test
pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine build
pnpm --dir paperclip --filter @paperclipai/ui typecheck
pnpm --dir paperclip --filter @paperclipai/ui build
PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist
pnpm --dir paperclip --filter @paperclipai/server build
pnpm --dir paperclip --filter @paperclipai/shared build

# Rodar local (build debug já existente)
./src-tauri/target/debug/squadia-desktop
# Log: /tmp/squadia-dev.log · porta atual: cat ~/.local/share/com.squadia.desktop/paperclip-server-port

# Pipeline de instaladores (GitHub Actions): .github/workflows/release.yml
# Matriz: Linux x64, macOS arm64/x64, Windows x64. Manual (workflow_dispatch) ou tag v*.
```

## Onde mexer para cada tarefa

- **UI/Jornada SquadIA** (`/squadia`, Wizard, abas): `paperclip/ui/src/pages/squadia/` + `paperclip/ui/src/api/squadia.ts`.
- **API SquadIA / integrações / OAuth / plugin sync**: `paperclip/server/src/routes/squadia/` (ver `HANDOFF.md` seção 5).
- **Creative Studio & Advanced Media Engine (fb28) / Creative Engine 2.0**: `paperclip/packages/plugins/plugin-squadia-creative-engine/` (109 tools `creative_*`, versão 0.3.0; fontes OFL em `assets/fonts/`; README/THIRD_PARTY_NOTICES no pacote; arquitetura e decisões em `docs/CREATIVE_STUDIO.md` e `docs/CREATIVE_ENGINE_EVOLUTION.md`). Módulos novos: `studio.ts` (Skia/Konva/FFmpeg/OTIO), `asset-library.ts`, `provider-gateway.ts`, `blender.ts`, `hardware.ts`, `pipeline.ts`, `orchestrator.ts`, `creative-memory.ts`, `incremental-edit.ts`, `reavideo.ts`, `hyperframes.ts`, `three.ts`, `three-runtime.js`; migrações `003_creative_studio.sql`, `004_creative_evolution.sql` e `005_reavideo.sql` (ReaVideo: componente `reavideo`, tools `creative_video_*`, análise/VIDEO.md, referência audiovisual no pipeline/UI; ver `docs/REAVIDEO_INTEGRATION.md`). Integração nativa do HyperFrames (componente gerenciado `hyperframes` com Node 22.19.0/Chromium headless-shell 158/GSAP 3.15/pacotes 0.10.82, 9 tools `creative_hyperframes_*`, aba Motion HTML em `ui/src/pages/squadia/HyperFramesStudio.tsx`, player local `ui/public/hyperframes-player.js` + chunks/runtime em `ui/public/`, rotas `/creative/hyperframes/*` em `routes-studio.ts` com preview CSP/cookie, sandbox estático e isolamento de execução, orquestração multi-engine, orientação ReaVideo, validação/revisão/consistência e OTIO derivado; ver `docs/HYPERFRAMES_INTEGRATION.md`). **Three.js (fb28)**: runtime local `dist/three/squadia-three-runtime.min.js` (Three.js 0.188.0 MIT + addons/decoders locais, sem CDN), `three.ts` (`squadia.3d.scene.v1`, gerador/validador/editor incremental/HTML HyperFrames/export), 12 tools `creative_3d_*` (total 109), aba **3D** (`ui/src/pages/squadia/ThreeStudio.tsx`, runtime em `ui/public/three/`), rotas `/creative/three/*` em `routes-studio.ts` (documento, preview CSP estrita sem rede, runtime/fontes/decoders), render de vídeo/still 4K via HyperFrames (`--no-browser-gpu`) e export ZIP/GLB; ver `docs/THREEJS_INTEGRATION.md`). **Landing Page Intelligence & Website Builder (fb28)**: `src/landing.ts` (schema `squadia.landing.v1`, estratégia/CRO/SEO, 7 arquétipos, edição incremental, A/B, referências, segurança), `src/landing-render.ts` (HTML/CSS/JS estático, formulários, 3D, export React/Astro), `src/landing-quality.ts` (auditoria estática + Chromium real, otimizador, análise visual), `src/landing-publish.ts` (ZIP/HTML/React/Astro/JSON, publicação local e adaptadores Cloudflare Pages/Vercel/Netlify/S3 SigV4/servidor próprio) e 10 tools `creative_landing_page_*`; rotas de estúdio em `routes-studio.ts` (preview CSP-estrita `/creative/landing/projects/:id/view/:companyId/...` com cookie `squadia_landing_preview`) e públicas em `routes/squadia/landing-public.ts` (`/creative/landing/sites/:slug/` com leads/eventos, registradas antes do `sessionTokenGuard`); aba **Landing Pages** em `ui/src/pages/squadia/LandingStudio.tsx` (abertura no navegador padrão via `ui/src/lib/open-external.ts` → `POST /api/squadia/system/open-url`); aba **Landing Pages** na barra do Artifacts V1 (`ui/src/components/artifacts/v1/ArtifactsV1Filters.tsx`, conteúdo em `ui/src/components/artifacts/LandingPagesArtifactsView.tsx`, rotas `GET /creative/landing/projects` e `GET /creative/artifacts/:id/thumbnail` em `routes-studio.ts`); agente `landing-page` e 10 skills no bundle; ver `docs/LANDING_PAGE_STUDIO.md`. UI `/studio`: `paperclip/ui/src/pages/squadia/CreativeStudio.tsx`; API da UI: `paperclip/server/src/routes/squadia/routes-studio.ts` (`squadiaRoutes(db)` em `app.ts`). O sync em `routes/squadia/plugin-sync.ts` cria config + conexão implícita que libera as tools aos agentes. Skills/agentes atualizados em `squadia-bundle/skills/{producao-multimidia,identidade-visual,criativos-anuncios,artefatos-entregaveis,hyperframes,hyperframes-cli,hyperframes-registry,threejs-3d-artist,threejs-motion-designer,threejs-product-visualization,threejs-cinematography,threejs-lighting-materials,threejs-creative-direction,media-use,reverse-any-video,style-sampling,landing-page-designer,web-creative-director,ux-ui-designer,conversion-copywriter,cro-specialist,seo-specialist,frontend-creative-developer,motion-web-designer,accessibility-reviewer,visual-quality-reviewer,copy-oferta,social-media,dev-automacoes}`, `agents/landing-page/AGENTS.md`, `agents/diretor-criativo/AGENTS.md` e `agents/ceo-estrategista/AGENTS.md`. **Equipe (10 agentes) e fluxo**: CEO/Estrategista, Copywriter / Copy Lead, Diretor Criativo, Landing Page Agent, Head de Aquisição, Social Media, Pesquisador / Analista de Mercado, SDR / Comercial, Especialista de Operação / CS e Dev / Automações; a UI de Início/Minha agência (`TodayTab`/`constants.ts`) resolve o agente pelo nome exato via `agent-routing.ts` (evita colisão de `role` designer/general), abre chat `/chats/:urlKey` e os playbooks rápidos roteiam para o especialista certo; ver `docs/AGENCIA_FLUXO.md`.
- **Plugins**: `paperclip/packages/plugins/plugin-squadia-stack/` (conectores) e `plugin-squadia-creative-engine/` (produção multimídia).
- **Agentes, skills, contexto do produto**: `squadia-bundle/` (sync idempotente via `src-tauri/src/seed.rs`; edições pela UI podem ser sobrescritas quando o hash do bundle muda).
- **Tema, marca, ícones**: `paperclip/ui/src/squadia-brand.css`, `ui/index.html`, `ui/public/`, `AgentAvatar.tsx`, `src/main.tsx`, `frontend/index.html`. Agentes nomeados usam tiles do kit (`Landing Page Agent` → `/brands/squadia/agents/engenharia.svg`; qualquer agente novo sem papel reconhecido → `/brands/squadia/app-icon.svg`, via `SQUADIA_DEFAULT_AGENT_ICON`); avatar customizado (`customAvatarAssetId`) tem prioridade.
- **Shell desktop, janela, links externos, porta, seed**: `src-tauri/src/{lib,paperclip,seed}.rs`.
- **Master Reset**: `src-tauri/src/reset.rs` (allowlist, marker, testes), comando `master_reset` em `src-tauri/src/lib.rs`, página `paperclip/ui/src/pages/MasterResetSettings.tsx` (rota `/company/settings/reset`, item na sidebar de Configurações) e strings em `paperclip/ui/src/i18n/squadia-text.ts`. IPC remoto da UI local exige permissões em `src-tauri/build.rs` (`AppManifest::commands`), `src-tauri/permissions/autogenerated/` e `src-tauri/capabilities/{default,remote-local}.json` (novo comando chamável pelo webview precisa constar nos três).
- **i18n**: `paperclip/ui/src/i18n/` (ver regra 5).

## Verificação antes de concluir

1. Rode os testes específicos da área + `npm test` + `npm run test:rust` quando aplicável.
2. Se mudou UI/servidor, garanta que `server/dist` e `server/ui-dist` foram atualizados antes de validar no app.
3. Se mudou `paperclip/`, rode os testes/builds específicos do Paperclip; tudo é commitado neste repositório (não há submódulo/gitlink).
4. `git status` limpo neste repositório; nenhum segredo no diff.
5. Atualize docs (`README.md`/`docs/`) quando mudar comportamento, comando ou arquitetura.

## Armadilhas conhecidas

- `ui/dist` não é servido diretamente: o server usa `server/ui-dist`.
- `docs/UPSTREAM.md` explica o fork e como sincronizar com o upstream; evite patches grandes no core do Paperclip (prefira a camada SquadIA/plugin).
- Tema claro usa `html:not(.dark)`; `ThemeContext` não deve gravar preferência no mount (preserva dark como padrão).
- DOM translator automático não pode sobrescrever textos curados/React; dicionários automáticos ficam em `ui/src/i18n/auto/`.
- Run preso em “Working” com `native_execution_ownership_unverified` é hold de segurança do Paperclip; siga o runbook em `docs/HANDOFF.md` e só altere o banco com autorização explícita.
