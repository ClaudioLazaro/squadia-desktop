---
name: hyperframes-cli
description: Operação segura do runtime e da CLI HyperFrames gerenciados pelo SquadIA (instalação autorizada, lint/check/timeline/snapshot/render/catalog, ambiente offline e telemetria desligada, fila/timeout/cancelamento). Use ao diagnosticar ou executar renderizações HyperFrames no SquadIA Desktop.
---

# HyperFrames CLI no SquadIA

A CLI `hyperframes` **não é instalada manualmente** pelo usuário nem por Docker. O Component Manager do SquadIA instala o componente opcional `hyperframes` sob autorização explícita e o worker do Creative Engine executa a CLI com ambiente mínimo isolado.

## Runtime gerenciado (fixo e verificado)

- Node.js **22.19.0** (arquivo oficial, SHA-256/tamanho verificados).
- Pacotes npm **0.10.82**: `hyperframes`, `@hyperframes/sdk`, `@hyperframes/player`, `@hyperframes/producer`, `@hyperframes/engine` (`--ignore-scripts`, sem download de Puppeteer no npm).
- GSAP **3.15.0** local, copiado para `assets/vendor/gsap.min.js` de cada projeto.
- Chromium headless-shell **158.0.8127.107** (Chrome for Testing, SHA-256/versão verificados).
- Registry curado em commit fixo; FFmpeg/FFprobe existente é reutilizado.

Instalação: `POST /api/squadia/creative/components/install` (ou UI Motion HTML) com `componentId: "hyperframes"`, `authorize: true`, `action: "install"`; desinstalação com `action: "uninstall"`. Tamanho ~650 MB. `autoInstall: false`; nunca instale sem autorização do usuário. Plataformas: linux-x64/arm64, darwin-x64/arm64, win32-x64 (sem Windows ARM64 — não há chrome-headless-shell oficial).

## Comandos e ferramentas equivalents

| Necessidade | CLI (executada pelo engine) | Ferramenta do agente |
|---|---|---|
| Validar estrutura/lint | `hyperframes lint <dir> --json` | `creative_hyperframes_validate` |
| Auditoria de layout/runtime/contraste/motion | `hyperframes check <dir> --json --no-faces --no-cache` | `creative_hyperframes_validate` |
| Timeline derivada | `hyperframes timeline <dir> --json` | `creative_hyperframes_timeline` |
| Frames/contact sheet | `hyperframes snapshot <dir> --json -o <out> --at <t>` | `creative_hyperframes_snapshot` / `_preview` |
| Render | `hyperframes render <dir> --format mp4\|webm\|mov\|gif --output <file> --fps <n> --quality <q> [--resolution ...] [--variables JSON]` | `creative_hyperframes_render` |
| Catálogo offline | `hyperframes catalog --json <query>` | `creative_hyperframes_catalog_search` |

Prefira as ferramentas/rotas do Creative Engine: elas usam a fila persistente, registram progresso, timeout, cancelamento, artefatos e ativos, e não expõem execução arbitrária de shell a agentes.

## Ambiente de execução (aplicado automaticamente)

- `HYPERFRAMES_NO_TELEMETRY=1`, `HYPERFRAMES_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=1`, `HYPERFRAMES_SKIP_SKILLS=1`, `HYPERFRAMES_NO_AUTO_INSTALL=1`, `HYPERFRAMES_NO_OPTIONAL_INSTALL=1`, `PRODUCER_RESTRICT_PAGE_NETWORK=1`.
- `HYPERFRAMES_BROWSER_PATH` aponta para o chrome-headless-shell gerenciado.
- `HOME`, `TMPDIR`, config/cache/histórico isolados por job; sem segredos no ambiente; `spawn` sem shell; saída limitada.
- Progresso parseado de `@hf-progress {json}`; falhas retornam `CreativeError` com código e stderr resumido.
- Preview: rota autenticada do projeto; token inicial define cookie HttpOnly/SameSite=Strict restrito a `/creative/hyperframes/`; CSP bloqueia rede (`connect-src 'none'`) e embeds (`frame-src 'none'`, `object-src 'none'`).

## Segurança operacional

- Nunca rode a CLI diretamente sobre HTML não confiável fora do engine. O gate estático do SquadIA (`scanHyperframesSecurity`) bloqueia recursos remotos, `fetch`/XHR/WebSocket, `require`/Node APIs, `eval`/`new Function`, Tauri, parent/top/opener, storage/cookies, iframes, `<base>` e `javascript:`.
- Não desative `PRODUCER_RESTRICT_PAGE_NETWORK`, CSP ou telemetria-off. Não habilite serviços comerciais ou envio de eventos/telemetria.
- Limites: jobs têm timeout configurável (render até 30 min), cancelamento e recuperação após reinício; não repita render indefinidamente.
- Em erro: leia `errorCode`/findings; `hyperframes_security_blocked` exige corrigir o HTML (não contornar), `hyperframes_runtime_invalid` exige reinstalar o componente com autorização.

## Diagnóstico rápido

1. `creative_components_status` / `GET /creative/components` — o componente `hyperframes` está instalado com metadados (`nodePath`, `cliPath`, `chromePath`, `sdkEntry`, `gsapPath`, versões)?
2. `creative_hyperframes_validate` — retorna `security.ok`, `lint.ok`, `check.errors/warnings`, `visualReview.score/passed` e `reportArtifact`.
3. `creative_hyperframes_snapshot` — inspecione frames/contact sheet para confirmar visualmente.
4. `creative_hyperframes_render` — confirme `probeMedia`, `previewConsistency.passed` e IDs de artefato/ativo.
5. Plataforma não suportada (win32-arm64) ou componente ausente: informe a limitação e use o fallback explícito (Studio/FFmpeg) sem alegar uso de HyperFrames.
