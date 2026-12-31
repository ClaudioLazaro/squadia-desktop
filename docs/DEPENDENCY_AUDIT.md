# Auditoria de dependências e runtime

Atualizado em 2026-12-31 (snapshot somente leitura; nenhum arquivo foi removido ainda).

## Inventário inicial

- **Raiz Desktop**: `@tauri-apps/cli` (dev); shell Rust `serde`, `serde_json`, `ureq`, `getrandom`, `ctrlc`, `flate2`, `tar`, `keyring` e plugins Tauri (`single-instance`, `updater`).
- **Paperclip server** (`paperclip/server/package.json`): 77 dependências de produção e 20 de desenvolvimento. Entre as pesadas/estruturais: `embedded-postgres` (PostgreSQL embutido + binário nativo), `acpx` + `@agentclientprotocol/*`, `@anthropic-ai/claude-agent-sdk` (binários por SO/arch), `opencode-ai`, `sharp`, `@napi-rs/canvas`, `@resvg/resvg-js`, SDKs de provedores de IA/nuvem, adaptadores de chat, `playwright`/Chromium opcional, `tsx` (loader usado no espelho atual), plugins `squadia.meta-stack` e `squadia.creative-engine`.
- **Store pnpm local**: ~4,0 GB em `paperclip/node_modules/.pnpm`; `server/provider-assets` ~342 MB (Copilot CLI), já removido pelo `pruneMirror` do instalador.
- **Dependências nativas** relevantes: `embedded-postgres` (Linux/macOS/Windows), `sharp` (libvips), `@napi-rs/canvas` (Skia), `@resvg/resvg-js`, binários de agentes (`claude-agent-sdk`, `acpx`/Codex), FFmpeg/Piper/Whisper/Blender/ComfyUI/HyperFrames/ReaVideo são componentes opcionais baixados sob demanda pelo plugin (não estão no core do instalador).
- **Assets versionados**: ~20.559 arquivos / ~297 MB de fonte no repositório; maior arquivo 2,34 MB (snapshot de migração DB). `skills/` e `skills-releases/` são resolvidos em runtime pelo servidor.

## Classificação para o empacotamento (Fase 2)

| Classe | Exemplos | Estratégia |
|---|---|---|
| Obrigatório no Core | servidor compilado, UI compilada, migrations, `@squadia` plugins dist, assets de rotas/skills, runnerd nativo, Node runtime | manter no runtime de produção com manifesto/hash |
| Nativo por plataforma | `sharp`, `@napi-rs/canvas`, `@resvg/resvg-js`, `embedded-postgres` (até SQLite homologar) | selecionar por SO/arch e validar carregamento |
| Opcional/sob demanda | FFmpeg, Piper, Whisper, Blender, ComfyUI, Chromium/HyperFrames, ReaVideo, modelos ONNX, fontes | Component Manager; nunca bloquear boot |
| Adaptadores não usados no SquadIA | binários de agentes OpenCode/Copilot/Codex não selecionados, provider-assets | podar com allowlist e comprovar ausência de import dinâmico |
| Dev/teste/docs | `typescript`, `vitest`, `esbuild` (se usado só no build), testes, exemplos, caches, `.map`/docs de pacotes | excluir do runtime quando rastreado como não usado |

## Método obrigatório antes de remover qualquer dependência

1. Gerar `metafile` com `paperclip/server/scripts/bundle-runtime.mjs` (esbuild) e listar imports estáticos/dinâmicos.
2. Rastrear resoluções dinâmicas (`import()`, plugins, adaptadores, migrations, arquivos de assets, `require` em runtime, workers).
3. Executar smoke de boot + rotas críticas + plugins + runner/ACPX + Creative Engine em diretório de dados limpo.
4. Só então mover para allowlist; manter fallback do espelho atual por flag até validação Linux/macOS/Windows.

## Evidências atuais

- `prepare-sidecar.mjs` já remove pacotes binários de OpenCode/Copilot e binários >20 MB em `vendor/bin` — evidência de que a poda por allowlist reduz tamanho, mas ainda copia o workspace inteiro e `tsx`.
- `bundle-runtime.mjs` já existe e produz `server/dist-runtime` com esbuild/splitting/metafile; será promovido a caminho principal na Fase 2.
- Execuções atuais dos agentes SquadIA usam `paperclip_runner`/ACPX/Claude; binários de Codex/OpenCode/outros adaptadores não são necessários para a experiência Core.
