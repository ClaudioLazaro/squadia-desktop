# Integração nativa do HyperFrames (fb28)

Data da implementação e validação: **2026-12-30**.
Referência avaliada: `heygen-com/hyperframes` commit `16ada556f04b074bfe166c5b5516cbee3a7e42ef`, pacotes npm **0.10.82**.

O HyperFrames foi integrado ao SquadIA Creative Engine como **motor especializado de composição audiovisual programática** (HTML/CSS/JS/GSAP → Chromium headless → FFmpeg), preservando a arquitetura existente. Ele não substitui nem cria um pipeline paralelo: é um componente opcional gerenciado, um módulo adaptador (`src/hyperframes.ts`), 9 ferramentas nativas, uma aba no Creative Studio, roteamento dinâmico no Creative Orchestrator e um ramo explícito do pipeline de produção. Skia/Canvas, Konva, FFmpeg, Blender, ReaVideo, ComfyUI e Provider Gateway continuam sendo usados conforme a tarefa.

## 1. Diagnóstico arquitetural e plano priorizado

### 1.1 Pontos de integração identificados

| Camada existente | Como o HyperFrames se integra |
|---|---|
| Creative Engine / plugin (`paperclip/packages/plugins/plugin-squadia-creative-engine`) | Novo módulo `src/hyperframes.ts` (gerador original, sandbox estático, edição via `@hyperframes/sdk`, timeline/OTIO derivados, export editável, materialização isolada, ambiente de runtime). Executores e fila persistente em `src/engine.ts`. |
| Creative Orchestrator (`src/orchestrator.ts`) | `renderEngine: auto\|studio\|hyperframes`; detecção de intenção (motion graphics, tipografia cinética, dados animados, explicador, lower-third) e seleção dinâmica com fallback explícito para Studio+FFmpeg quando o componente não está instalado. |
| Pipeline de produção (`src/pipeline.ts`) | `ProductionSpec.renderEngine`; ramo `renderVideo` para `hyperframes` cria o projeto a partir do storyboard (ou das cenas geradas), valida/lint, renderiza e devolve `videoEngine`, `hyperframesProjectId`, `previewConsistency` e sidecars SRT/VTT. |
| Creative Studio / UI (`ui/src/pages/squadia/HyperFramesStudio.tsx`) | Aba **Motion HTML** em `/studio`: instalação autorizada do componente, criação por linguagem natural, preview embarcado com `@hyperframes/player`, timeline, edição de propriedades/instrução, validação/revisão, snapshots, render, consistência preview × render, export ZIP e versões/rollback. |
| Component Manager (`src/components.ts`) | Componente opcional `hyperframes` com Node.js, pacotes npm, GSAP e Chromium fixos, SHA-256/tamanho, instalação sob autorização, verificação, desinstalação, metadados e `resolveHyperframes()`. |
| Provider Gateway (`src/provider-gateway.ts`) | Reutilizado para planejamento/copy por LLM (ex.: Qwen local) e revisão multimodal quando configurada. Provedores OpenAI-compatíveis em loopback podem operar sem segredo (`keylessLocalOpenAi`), mantendo custo/uso em `creative_provider_usage`. |
| Asset Library (`src/asset-library.ts`) | Ativos aprovados da biblioteca com escopo empresa/cliente/campanha são materializados em `assets/media/…`; bloqueio de ativo arquivado e de cross-client/cross-campaign. |
| Creative Memory / Brand Kit | Paleta, fontes, logo e tokens de marca/memória alimentam o gerador e a revisão visual; fontes são mapeadas para as famílias OFL embarcadas/do componente. |
| Visual Review Engine / Creative Quality Engine | Validação em ciclo: sandbox estático → lint → check (Chromium headless: runtime/layout/contraste/motion/safe-area) → snapshots → revisão visual (scene graph autoral sintético + análise de pixels; multimodal se configurado) → refinamento → render → compare preview × render → relatório/entrega. |
| ReaVideo (`src/reavideo.ts`, `creative_video_*`) | `referenceAnalysisId` valida escopo/status e orienta ritmo, transições, gramática de câmera/luz e templates de cena como **técnica**, sem copiar conteúdo protegido. `VIDEO.md`/storyboard/keyframes permanecem fonte de inteligência audiovisual. |
| Fila persistente (`src/job-queue.ts`) | Todas as operações longas usam `enqueueAndWait`/fila existente (`hyperframes.create/edit/render/validate/snapshot/preview/export`), com progresso (`@hf-progress`), timeout, cancelamento e recuperação após reinício. |
| Artifact Manager / Asset Library | MP4/WebM/MOV/GIF/PNG-sequence, ZIP editável, relatórios de validação, snapshots e contact sheets são registrados como artefatos (e vídeo/ZIP também como ativo aprovável). |

### 1.2 Plano incremental executado

1. **P0 — Núcleo seguro e reproduzível**: módulo adaptador, contrato de composição offline, gerador original, sandbox estático, runtime gerenciado com versões fixas, fila e 9 ferramentas.
2. **P0 — Integração de produto**: rotas de API, preview autenticado com CSP/cookie, player embarcado, aba no Studio, i18n en/pt-BR/es.
3. **P1 — Orquestração e qualidade**: roteamento no orchestrator/pipeline, orientação ReaVideo, validação lint/check/snapshot, revisão visual com scene graph autoral, consistência preview × render, edição incremental via SDK, export editável e OTIO derivado.
4. **P1 — Multimotor e governança**: combinação com Blender e modelo generativo local via Provider Gateway; testes automatizados; documentação, licenças e skills.
5. **P2 — Endurecimento e evidências**: testes reais de isolamento de código executável, escopo de ativos/referências, CSP, matriz de plataformas e artefatos reais de demonstração.

## 2. Pacotes avaliados e decisões

- **`@hyperframes/sdk` 0.10.82**: usado para edição incremental sobre o HTML/CSS/JS original (`openComposition`, `find`, `setText`, `setStyle`, `setTiming`, `setAttribute`, `addElement`, `removeElement`, `setVariableValue`, `serialize`), sempre em processo separado do render. Observação: a API `attributes` do SDK não expõe `data-hf-role`/atributos data arbitrários; o adaptador resolve alvos `role:headline`, `role:cta`, `role:body`, `#id`, `.classe`, `tag` e `[attr=valor]` de forma determinística.
- **`@hyperframes/player` 0.10.82**: bundle `hyperframes-player.js` (Apache-2.0) servido localmente em `ui/public/`, carregado como módulo na UI; preview aponta para a rota autenticada do projeto, sem CDN.
- **`@hyperframes/producer` e `@hyperframes/engine` 0.10.82**: usados indiretamente pela CLI/pacote `hyperframes` para captura Chromium headless determinística (seek por frame), snapshots e render via FFmpeg existente.
- **CLI `hyperframes` 0.10.82**: fonte de verdade para `lint`, `check`, `timeline`, `snapshot`, `render` e `catalog`. Comandos executados com `spawn` sem shell, ambiente mínimo isolado, `HYPERFRAMES_NO_TELEMETRY=1`, `HYPERFRAMES_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `HYPERFRAMES_SKIP_SKILLS=1`, `HYPERFRAMES_NO_AUTO_INSTALL=1`, `PRODUCER_RESTRICT_PAGE_NETWORK=1`, `HYPERFRAMES_BROWSER_PATH` gerenciado, home/config/cache/histórico por job.
- **Registry**: catálogo curado em commit fixo (`16ada556…`), itens `blocks/bar-chart-race`, `blocks/cinematic-zoom`, `blocks/lt-clean-bar`, `blocks/whip-pan` e `components/grain-overlay`; fontes são baixadas apenas na instalação e sanitizadas (remoção de CDN/recursos remotos) antes de qualquer composição.
- **Skills oficiais**: avaliadas como referência de contrato de composição/formato. Foram adaptadas skills SquadIA sanitizadas (`hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use`, `reverse-any-video`, `style-sampling`), sem instruções de serviços comerciais, telemetria, eventos ou credenciais de fornecedores específicos.
- **Sem mocks como entrega**: todos os artefatos de aceitação abaixo foram produzidos com o runtime real (`Node 22.19.0`, CLI 0.10.82, Chromium headless-shell 158.0.8127.107, FFmpeg existente, Blender 4.2.9 LTS gerenciado e llama.cpp/Qwen2.5-0.5B local).

## 3. Componente gerenciado e compatibilidade multiplataforma

### 3.1 Versões fixas

| Item | Versão/pin | Integridade |
|---|---|---|
| Node.js | 22.19.0 (arquivos oficiais nodejs.org) | SHA-256 + tamanho por plataforma; verificado contra `SHASUMS256.txt` oficial |
| HyperFrames (`hyperframes`, `@hyperframes/sdk`, `player`, `producer`, `engine`) | 0.10.82 | instalados com `npm install --ignore-scripts`, `package-lock.json` com SHA-256 registrado |
| GSAP | 3.15.0 (cópia local em `assets/vendor/gsap.min.js`) | pacote npm fixo; licença própria |
| Chromium headless-shell | 158.0.8127.107 (Chrome for Testing) | binário verificado por SHA-256 e `--version` |
| Registry curado | commit `16ada556f04b074bfe166c5b5516cbee3a7e42ef` | itens conhecidos no momento da instalação |

Tamanho aproximado: **650 MB** (`approxBytes 650_000_000`). O componente é opcional (`autoInstall: false`), pesado e exige `authorize: true` explícito na instalação. A desinstalação é suportada pelo fluxo existente (`action: "uninstall"`). O FFmpeg/FFprobe já existente é reutilizado.

### 3.2 Plataformas e limitação real

Plataformas declaradas no catálogo: **`linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`**.

- **`win32-arm64` não é suportado** porque o Chrome for Testing não publica `chrome-headless-shell` para Windows ARM64 na versão fixada 158.0.8127.107 (metadados oficiais só têm `linux-arm64`, `linux64`, `mac-arm64`, `mac-x64`, `win32`, `win64`). O componente é ocultado nessa plataforma e a limitação está declarada em `HYPERFRAMES_PLATFORM_LIMITATIONS`.
- Os arquivos Node oficiais existem para as 6 plataformas (inclusive `win32-arm64`), e os SHA-256 fixados foram conferidos contra o `SHASUMS256.txt` oficial; a exclusão é exclusivamente pela ausência do navegador.
- O Blender gerenciado cobre `linux-x64`, `win32-x64`, `darwin-x64`, `darwin-arm64`.
- **Execução real validada apenas em Linux x64** neste ambiente. Windows e macOS têm catálogo, SHA-256 e arquitetura preparados, mas não foram executados aqui; isso é uma limitação de qualificação, não uma alegação de teste.

Evidência coletada: `cross-platform-evidence.json` no diretório de demonstração (importação real de `@hyperframes/sdk` sob Node 22.19.0, CLI 0.10.82, hashes oficiais Node conferidos, plataformas oficiais do Chrome for Testing).

## 4. Segurança e isolamento

O HyperFrames executa HTML/JS autorado por agentes. A fronteira de segurança não é um iframe: é combinação de **sandbox estático + processo isolado + Chromium sem rede + CSP + permissões de arquivo/escopo**.

### 4.1 Gate estático antes de qualquer execução

`scanHyperframesSecurity`/`assertHyperframesSecurity` bloqueiam (erro `hyperframes_security_blocked`), por arquivo:

- scripts/CSS/mídia remotos (`http://`, `https://`, `//`), `url()` e `@import` remotos;
- `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `importScripts`;
- `require(`, `process.env/binding/mainModule`, `child_process`, `node:fs`, imports `node:*`;
- `eval(`, `new Function(`;
- bridge Tauri (`__TAURI__`, `__TAURI_INTERNALS__`, `window.__TAURI`);
- `window.parent/top/opener`, `parent.postMessage`;
- `document.cookie`, `localStorage`, `sessionStorage`, `indexedDB`, `navigator.credentials`;
- `<iframe>`, `<base>`, URLs `javascript:` em HTML/CSS/SVG;
- `index.html` ausente e referências de ativo inválidas.

O gate roda no create, na edição, na materialização, na validação, no export e antes do render.

### 4.2 Isolamento de execução e preview

- CLI/Chromium/FFmpeg rodam em workspace por job, com `HOME`, `TMPDIR`, config/cache/histórico isolados, sem segredos no ambiente, rede bloqueada por padrão (`PRODUCER_RESTRICT_PAGE_NETWORK=1`), telemetria/update check desligados e `--factory-startup` não aplicável (Chromium headless-shell gerenciado).
- Preview: rota `/api/squadia/creative/hyperframes/projects/:projectId/view/:companyId/index.html`; token de sessão pode ser enviado por query apenas na carga inicial, que define cookie `squadia_hf_preview` **HttpOnly; Path=/api/squadia/creative/hyperframes; SameSite=Strict**. O guard só aceita esse cookie em caminhos `/creative/hyperframes/`. Sem token/cookie → 401; empresa errada → 404.
- CSP da resposta de preview: `default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`.
- O player embarcado (`ui/public/hyperframes-player.js` + chunks locais + `hyperframe.runtime.iife.js`) é servido localmente, sem CDN. Para funcionar sob `connect-src 'none'`, a rota de preview injeta no `index.html` (somente na resposta HTTP; os arquivos-fonte do projeto não são alterados) o runtime local e um shim de `fetch` em memória com os arquivos de texto do próprio projeto, usado pelo runtime para montar subcomposições via `data-composition-src`. Nenhuma requisição de rede é feita pelo preview; o lint/render continuam sobre os arquivos-fonte originais (sem runtime vendorizado no projeto, preservando o lint determinístico do HyperFrames).
- `assets/vendor/gsap.min.js` é servido do componente instalado; subcomposições e ativos da biblioteca só são servidos após checagem de empresa/cliente/campanha.
- O render usa o mesmo material e o mesmo seek determinístico do preview (permitindo comparar pixels snapshot × frame do MP4). A composição não recebe credenciais nem acesso à bridge Tauri.

### 4.3 Escopo e isolamento de dados

- Projetos, versões, artefatos e ativos respeitam `companyId`; ativos da biblioteca têm checagem de cliente/campanha (`hyperframes_cross_client_forbidden`, `hyperframes_cross_campaign_forbidden`, ativo arquivado rejeitado).
- `referenceAnalysisId` ReaVideo é validada por empresa, cliente, campanha e status (403/404/409 antes da fila).
- O export ZIP inclui apenas fontes do projeto, GSAP, ativos autorizados do escopo, `hyperframes.json`, `meta.json`, `README.md` e `THIRD_PARTY_NOTICES.md`.

## 5. Capacidades criativas e contrato de composição

O gerador original produz `index.html` + subcomposições `compositions/<scene>.html`, sem CDN e sem templates fixos. Contrato seguido:

- raiz `data-composition-id="main"`, `data-start`, `data-duration`, `data-width`, `data-height`;
- elementos temporizados com `class="clip"`, `data-start`, `data-duration`, `data-track-index` e `data-composition-src` para subcomposições;
- timelines GSAP pausadas registradas em `window.__timelines["<sceneId>"]`, GSAP local;
- render determinístico (sem `Date.now`, aleatoriedade sem semente ou rede).

Tipos de cena suportados pelo gerador: `title`, `statement`, `feature`, `product`, `metric`, `chart`, `captions`, `cta`, `outro`, `quote`, além de `html`/`css`/`js` autorais por cena. Templates de partida: anúncio, institucional, produto, explicador, tipografia cinética, dados e vertical com legendas. Fontes mapeadas para famílias embarcadas/licenciadas (Inter, Poppins, Playfair Display, League Gothic, Open Sans, entre outras) — fontes desconhecidas caem em fallback seguro. O gerador aceita `assets` aprovados (logo/produto), `components` do Registry (ex.: `grain-overlay`), `variables`, `palette`, `fonts` e `referenceGuidance` do ReaVideo. Toda composição é inspecionável/editável em HTML/CSS/JS e versionada no Creative Studio (`metadata.hyperframes`, `sourceOfTruth` = fonte HTML).

### 5.1 Timeline, OTIO e limites

- A timeline é derivada de `hyperframes timeline --json` e armazenada em `metadata.hyperframesTimeline` (`schema: squadia.hyperframes-timeline.v1`), exibida/clickável na UI.
- **Fonte de verdade é o HTML/CSS/JS do HyperFrames**, não a timeline nem o OTIO.
- `creative_hyperframes_timeline` exporta JSON OTIO `Timeline.1` (Track/Clip/Gap/ExternalReference) com metadados `squadia_hyperframes`.
- **Limites documentados**: OTIO representa janelas de clipes e metadados; não contém tweens GSAP internos, não expande subcomposições aninhadas em keyframes e importar o OTIO de volta não reconstitui HTML/GSAP. Edições devem ser feitas no HyperFrames/Studio.

### 5.2 Edição incremental e export editável

- `creative_hyperframes_edit` aceita operações estruturadas (`set_text`, `set_style`, `set_timing`, `set_attribute`, `set_variable`, `set_background`, `add_scene`, `remove_scene`, `set_transition`, `replace_asset`) e instruções em linguagem natural (parser determinístico PT/EN). A edição usa `@hyperframes/sdk`, preserva elementos não envolvidos (`changed`/`preserved`), cria nova versão no Studio e permite rollback pela rota existente.
- `creative_hyperframes_export` gera ZIP com `source/` (HTML/CSS/JS original, subcomposições, GSAP local e ativos autorizados), `hyperframes.json`, `meta.json`, `README.md` e `THIRD_PARTY_NOTICES.md`. O ZIP foi extraído e validado/snapshotado de forma independente pela CLI gerenciada, offline.
- A aba Motion HTML exibe o **preview animado embarcado** (`@hyperframes/player` lendo o HTML original) e, após o render, também um **player `<video>` inline** do artefato MP4/WebM/MOV com controles e download; o card de render preserva o resultado e a consistência preview × render.

## 6. Ferramentas nativas (9)

Todas têm schema estruturado em `src/manifest.ts`, erros `CreativeError` tipados, uso da fila persistente (exceto timeline/catálogo síncronos), progresso, timeout, cancelamento e registro de artefatos.

| Ferramenta | Função |
|---|---|
| `creative_hyperframes_create` | Cria composição original a partir de prompt/brief/scenes/html/files, ativos da biblioteca, componentes do Registry e referência ReaVideo; persiste projeto versionado no Studio. |
| `creative_hyperframes_edit` | Edição incremental via instrução natural e/ou operações estruturadas; nova versão, `changed`/`preserved` e warnings. |
| `creative_hyperframes_preview` | Gera snapshots representativos e URL embed do player local (rota autenticada/CSP). |
| `creative_hyperframes_render` | Render local MP4/WebM/MOV/GIF/PNG-sequence com lint, snapshot prévio, consistência preview × render, artefato e ativo na biblioteca. |
| `creative_hyperframes_validate` | Ciclo de qualidade: sandbox, lint, check Chromium, snapshots, revisão visual (scene graph + pixels + multimodal opcional), relatório JSON; só `ok` com todos os gates aprovados. |
| `creative_hyperframes_snapshot` | Captura frames em tempos/faixas definidos e contact sheet. |
| `creative_hyperframes_timeline` | Retorna timeline derivada e/ou OTIO com limitações explícitas. |
| `creative_hyperframes_catalog_search` | Busca no Registry curado instalado (offline), com metadados e caminho local. |
| `creative_hyperframes_export` | Exporta projeto editável ZIP com fontes, GSAP, ativos e avisos de licença. |

## 7. Multi-engine orchestration

O Orchestrator escolhe dinamicamente o motor: HyperFrames para motion graphics/HTML/GSAP, Blender para 3D, Studio/Skia/Konva/FFmpeg para composição/render programática, ComfyUI/Gateway para geração de ativos, ReaVideo para análise/referência. `renderEngine: "auto"` respeita o cue criativo e a disponibilidade (`hyperframes: true/false`); `"hyperframes"` força o uso; `"studio"` desativa o roteamento. Quando o componente não está instalado, o plano declara `requires_component` e fallback explícito para Studio+FFmpeg — nunca finge executar HyperFrames.

No pipeline `/creative/produce`, `renderEngine: "hyperframes"` usa o storyboard/plano como fonte das cenas, cria o projeto HyperFrames, renderiza e devolve `videoEngine`, `hyperframesProjectId`, `previewConsistency`, MP4 e sidecars SRT/VTT. O pipeline genérico de imagens/provedores continua disponível; quando um provedor não suporta a operação, a limitação é registrada e a composição local determinística substitui apenas o ativo, sem se passar por geração generativa.

### 7.1 Produção combinando HyperFrames + Blender + modelo generativo

Fluxo real executado e reproduzível:

1. **Modelo generativo local**: Qwen2.5-0.5B-Instruct (GGUF, licença Apache-2.0) servido por `llama-server` em loopback `127.0.0.1:18080`, configurado como provedor `kind: text`, `type: openai` no Provider Gateway. O planejamento criativo do `/creative/produce` registrou `planning.method: "llm"`, `providerId: "local-qwen25-05b"`, `model: "qwen2.5-0.5b-instruct"`, gerando headline e CTA usados literalmente na composição. Observação honesta: por ser um modelo de 0,5B, respostas variam; algumas execuções retornam JSON inválido e caem no planejamento determinístico por regras, registrado em `planning.fallbackReason`. Nenhuma saída é fabricada como se fosse do modelo.
2. **Blender gerenciado**: componente oficial 4.2.9 LTS instalado sob autorização; cena `squadia.blender.scene.v1` renderizada via ferramenta `creative_blender_render` (`BLENDER_EEVEE_NEXT`, CPU, 960×960, 8 objetos, 3 luzes), gerando PNG real (asset `9530321e-1e7b-4ef3-9856-45befdacd7e9`, SHA-256 `79228caeb1a162efa12277a647265fbf43c1d000780792b703fd5e9ff8405403`).
3. **HyperFrames + ReaVideo**: composição 1080×1080 de 8s com 4 cenas (abertura, produto com o render Blender, métricas, CTA), logo oficial SquadIA/Café Serra Alta, paleta de marca e orientação técnica da análise ReaVideo `f4702225-3d69-47c3-83b7-3d99d8067af3`. Resultado: projeto `13ce6956-21b3-4d9d-ac9c-662f26af5c62`, validação `ok=true`, score **91**, check 0 erros, render sem áudio, consistência preview × render **99,46%**, ZIP editável com 2 ativos incluindo o PNG do Blender.

## 8. Integração com ReaVideo

- Reutiliza as 8 ferramentas `creative_video_*`, `creative_video_analyses` e `VIDEO.md` sem duplicar análise.
- `creative_hyperframes_create` valida `referenceAnalysisId` por empresa/cliente/campanha/status; `buildReferenceGuidance` extrai ritmo, transições, gramática de câmera/luz e beats de cena; esses sinais orientam motion, transições e ritmo do gerador e ficam registrados em `metadata.hyperframes.generation.referenceAnalysisId`.
- Conteúdo, copy, paleta e ativos são sempre originais do briefing/brand kit; a referência é usada como **técnica**, com aviso de IP nas limitações.
- A aba de referência audiovisual do Studio continua independente; o HyperFrames apenas consome a análise já concluída.

## 9. Creative Quality Engine — ciclo completo

1. **Plan**: briefing/brand kit/memória/referência → plano criativo; motor selecionado.
2. **Compose**: gerador original cria HTML/CSS/JS/GSAP; gate estático de segurança.
3. **Validate**: `hyperframes lint --json` + `hyperframes check --json` (runtime, layout, overflow, contraste, texto mínimo, safe areas, motion; `--no-faces --no-cache`) + snapshots em 0,35s, meio da cena intermediária (evita fronteiras de transição) e fim-0,2s.
4. **Snapshot frames**: frames PNG + contact sheet registrados como artefatos.
5. **Visual review**: Visual Review Engine recebe um scene graph autoral sintético (textos, cores, hierarquia e papéis derivados da geração) + frame capturado; calcula score 0–100 (limiar 85) e dimensões. OCR/multimodal só com provedor de visão configurado; métodos são declarados (`unavailable` quando não há).
6. **Refine**: ciclo via edição incremental ou recriação; versão nova preservando a anterior.
7. **Render**: CLI render com Chromium headless + FFmpeg existente, saída MP4/WebM/MOV/GIF/PNG-sequence; artefato e ativo.
8. **Validate final artifact**: `probeMedia` (dimensões, duração, fps, frames) + comparação de pixels (256×256 RGB) entre snapshot do preview e frame extraído do MP4 final (limiar 85%). O resultado entra em `previewConsistency`.

Evidências reais (produções executadas em 2026-12-30; artefatos em `~/.local/share/com.squadia.desktop/creative-engine/demo-hyperframes/`):

| Produção | Projeto HyperFrames | Validação (score / check) | Render | Consistência |
|---|---|---|---|---|
| Anúncio animado Café Serra Alta (6s 1080×1080, grain-overlay, ReaVideo) | `e833eeaf-338f-47b5-a3b3-9458ac49183a` | `ok=true`, **92**, 0 erros / 8 warnings | 1,11 MB MP4 (180 frames) | **99,46%** (v2) |
| Vídeo institucional SquadIA (12s 1920×1080, 4 cenas) | `758b2450-a534-4211-a9f4-db2d2a2de806` | `ok=true`, **92**, 0 erros / 6 warnings | 3,09 MB MP4 (360 frames) | **99,58%** |
| Apresentação de produto SquadIA (8s 1080×1080, ativos oficiais) | `695522ca-7359-4fea-89fc-279195ae4834` | `ok=true`, **92**, 0 erros / 14 warnings | 1,64 MB MP4 (240 frames) | **99,46%** |
| Vídeo vertical 9:16 com legendas animadas (8s 1080×1920) | `4795720e-b8bd-42ea-9fa5-2f5698aae83a` | `ok=true`, **90**, 0 erros / 30 warnings | 2,11 MB MP4 (240 frames) | **99,65%** |
| Visualização de dados animada (8s 1920×1080, gráfico de barras + métricas) | `56d96a71-df34-4c49-a2be-fd9fab82d96e` | `ok=true`, **92**, 0 erros / 0 warnings | 2,07 MB MP4 (240 frames) | **99,58%** |
| Multi-engine Qwen + Blender + HyperFrames (8s 1080×1080) | `13ce6956-21b3-4d9d-ac9c-662f26af5c62` | `ok=true`, **91**, 0 erros / 14 warnings | 1,59 MB MP4 (240 frames) | **99,46%** |
| Edição incremental do anúncio (instrução + operações; v3) | `e833eeaf-338f-47b5-a3b3-9458ac49183a` | `ok=true`, **91**, v3 | MP4 v3 editado 633 KB | **99,61%** |
| Pipeline `/creative/produce` com `renderEngine:"hyperframes"` + ReaVideo | `cdd255e6-03ea-42ed-840c-0ff432fe59ca` | score **97** | MP4 + SRT/VTT | **99,57%** |

Notas honestas sobre achados de qualidade:

- O `check` do HyperFrames emite avisos de `line_unread` (tempo de leitura de linhas) e, no vertical, `outside_safe_zone` residual para legendas centralizadas nas zonas de UI do TikTok/Reels/Shorts; são avisos não bloqueantes (0 erros). O gerador foi ajustado para aumentar margem inferior e reduzir clipping de texto no gráfico (erros `clipped_text` corrigidos; o demo de dados ficou com 0 findings).
- A revisão visual é determinística + scene graph sintético porque não havia provedor multimodal configurado na execução dos demos; quando um provedor de visão é configurado, o mesmo fluxo chama o multimodal via Provider Gateway.
- O primeiro run de instalação do Blender registrou timeout de RPC do banco (`db.execute` 30s) no momento de salvar metadados após extração pesada, mas o componente ficou registrado como `installed` com binário validado (`Blender 4.2.9 LTS`). O incidente não afetou os renders.

## 10. Demonstração real de segurança

- Payload malicioso (`<script src=https://evil…>`, `fetch`, `__TAURI__`, `localStorage`, `<iframe>`): job `failed` com `errorCode: hyperframes_security_blocked` e findings das regras `remote_script`, `remote_media`, `network_fetch`, `tauri_bridge`, `storage_access`, `iframe_forbidden`.
- Ativo de outro cliente: `hyperframes_cross_client_forbidden`; outra campanha: `hyperframes_cross_campaign_forbidden`.
- Referência ReaVideo de outro cliente: HTTP 403 síncrono antes da fila.
- Projeto inexistente: HTTP 404.
- Preview sem token: 401; com token/cookie: 200 com CSP contendo `connect-src 'none'`, `frame-src 'none'`, `object-src 'none'`; subcomposição e GSAP com cookie: 200; empresa errada: 404.
- Export editável (ZIP de 86 KB do anúncio e 1,0 MB do multi-engine) extraído e validado com a CLI gerenciada em ambiente isolado: `lint ok=true, errorCount=0, warningCount=0`; snapshot offline gerou frames e contact sheet.
- Preview embarcado validado em Chrome headless real contra o app em execução: `hyperframes-player` definido, iframe do projeto com `data-composition-id="main"` e timelines `main`, `scene-1`, `scene-2`, `scene-3`, conteúdo das cenas renderizado e **zero erros de console/CSP**; render pela UI exibiu `<video>` inline com `readyState=4`, duração 6s, 1080×1080, controles e consistência 99,61%.

## 11. Licenças e conformidade

- **HyperFrames**: repositório Apache-2.0 (`LICENSE`); pacotes npm principais não declaram campo `license` no `package.json` — a licença do repositório é registrada como referência. Uso por adaptador local, sem embed do app desktop.
- **Node.js 22.19.0**: MIT.
- **Chromium headless-shell 158.0.8127.107**: licenças BSD-style e componentes de terceiros do Chrome for Testing.
- **GSAP 3.15.0**: licença “Standard no charge” da Webflow/GSAP (não OSI); aceita explicitamente pelo usuário na autorização do componente e documentada em `THIRD_PARTY_NOTICES.md` e no ZIP exportado.
- **Dependências npm transitivas**: mantêm suas licenças próprias (Apache-2.0/MIT/BSD/ISC etc.); instaladas com `--ignore-scripts` e `PUPPETEER_SKIP_DOWNLOAD=true`.
- **Registry curado**: itens do repositório HyperFrames Apache-2.0 em commit fixo; HTML sanitizado para remover CDNs.
- **Fontes**: famílias OFL embarcadas/licenciadas (`assets/fonts`, fontes empacotadas do HyperFrames); mapeamento nunca usa fonte proprietária desconhecida.
- **Blender 4.2.9 LTS**: GPL-3.0-or-later (binário oficial); material gerado não é derivado da GPL.
- **Qwen2.5-0.5B-Instruct** (modelo local em `~/LocalAI/models-test`): Apache-2.0; usado apenas localmente, sem envio externo.

## 12. Limitações conhecidas e backlog

1. **Execução multiplataforma**: somente `linux-x64` foi executado com artefatos reais. Windows/macOS têm runtime/catálogo preparados, mas não foram qualificados neste ambiente; `win32-arm64` está fora do suporte HyperFrames por ausência de Chrome headless-shell oficial.
2. **Revisão multimodal**: os demos usaram revisão determinística + scene graph; revisão multimodal depende de provedor de visão configurado no Provider Gateway.
3. **Modelo local 0,5B**: o planejamento por LLM é real, mas a qualidade/variabilidade do JSON é limitada; fallback determinístico é declarado em `planning.fallbackReason`.
4. **Geração de imagens via gateway**: o provedor de texto local não é um gerador de imagens; cenas que pedem geração de imagem caem em composição local determinística com limitação explícita (`provider_secret_required` quando o provedor escolhido é o texto local). Para geração fotorrealista, configure ComfyUI local ou provedor de imagem com segredo dedicado.
5. **OTIO**: exportação derivada de janelas de clipes; não faz round-trip de tweens GSAP nem expande subcomposições.
6. **Avisos de qualidade**: legendas verticais ainda recebem avisos não bloqueantes de safe area de UI social; ajuste o layout ou trate como residuo visual intencional.
7. **`check` do HyperFrames**: `--no-faces` desativa detecção de rostos (privacidade/velocidade); não há verificação facial automática.
8. **Instalação pesada**: ~650 MB para HyperFrames e ~350 MB para Blender; o download exige autorização explícita e o primeiro install do Blender pode ser lento (RPC de metadados com timeout de 30s em ambientes com I/O saturado).

## 13. Como reproduzir localmente

```bash
# 1) Instalar HyperFrames (via UI Motion HTML ou API, requiresAuthorization)
curl -X POST -H "x-squadia-token: $SQUADIA_SESSION_TOKEN" -H "content-type: application/json" \
  --data '{"companyId":"<companyId>","componentId":"hyperframes","authorize":true}' \
  http://127.0.0.1:$PORT/api/squadia/creative/components/install

# 2) Criar composição
curl -X POST -H "x-squadia-token: $SQUADIA_SESSION_TOKEN" -H "content-type: application/json" \
  --data '{"companyId":"<companyId>","prompt":"Crie um anúncio animado de 6s ...","kind":"ad","width":1080,"height":1080,"durationSeconds":6}' \
  http://127.0.0.1:$PORT/api/squadia/creative/hyperframes/create

# 3) Acompanhar job em /api/squadia/creative/jobs/:jobId?companyId=... e validar/renderizar/exportar nas rotas
#    /creative/hyperframes/projects/:id/{validate,render,snapshot,preview,export}
```

Na UI: `/studio` → aba **Motion HTML** (criação, preview, timeline, edição, validação, render, export e rollback).

Artefatos e evidências desta integração: `~/.local/share/com.squadia.desktop/creative-engine/demo-hyperframes/` (`manifest.json`, MP4s, ZIPs editáveis, relatórios de validação, snapshots, contact sheets e `cross-platform-evidence.json`).
