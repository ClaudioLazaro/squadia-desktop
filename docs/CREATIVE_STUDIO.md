# Creative Studio & Advanced Media Engine (fb28)

> **Landing Pages (fb28)**: o Creative Studio inclui a aba **Landing Pages** (`LandingStudio.tsx`), que usa o mesmo modelo de projetos/versões/ativos/artefatos para o Landing Page Engine. Arquitetura, tools, segurança, publicação e evidências estão em [`LANDING_PAGE_STUDIO.md`](LANDING_PAGE_STUDIO.md).

Documento técnico da evolução do Creative Engine 2.0 para um estúdio de produção multimídia profissional, operável por **agentes** (ferramentas estruturadas `creative_*`) e por **usuários** (página `/studio` da UI do Paperclip).

## 1. Decisões de arquitetura e avaliação de tecnologias

| Tecnologia | Decisão | Motivo / licença / multiplataforma |
|---|---|---|
| **Skia Canvas** (`@napi-rs/canvas`) | **Integrado** no worker do plugin | Renderer em camadas do Creative Studio (formas, gradientes, texto com fontes OFL, máscaras, efeitos, vetores, imagens/vídeo) com bindings nativos pré-compilados para Linux/Windows/macOS x64/arm64; MIT. Evita Chromium headless para renders 2D e funciona offline. |
| **Konva.js** (`konva` + `react-konva`) | **Integrado** na UI | Preview em tempo real e edição direta no canvas (arrastar camadas, seleção, propriedades, timeline) no navegador do app; MIT. A UI edita o mesmo documento `squadia.studio.v1` que o servidor renderiza com Skia. |
| **FFmpeg** | **Reutilizado** (componente LGPL já existente) | Codificação/mux de vídeo do Studio (`image2pipe` + áudio), frames de vídeo em camadas, conversões e animações do Blender. Sem dependência nova. |
| **Blender Headless** (4.2 LTS) | **Integrado via componente opcional** | Render 3D real, PBR, câmeras, luzes, animação e export `.blend/GLB/glTF/OBJ/FBX/STL` por script Python estruturado; GPL-3.0 (o material gerado não é derivado da GPL). Builds oficiais 4.2.9 com SHA-256 fixados; instalação sob demanda com autorização (`creative_components_install`). `ahujasid/mcp-for-blender` foi usado apenas como referência conceitual de operações estruturadas — **não** foi embutido (depende de addon/servidor MCP e amplia superfície de execução). |
| **ComfyUI** | **Integrado como provedor HTTP + componente gerenciado** | Provedor `type: "comfyui"` no gateway multimodal (workflows com placeholders `{{prompt}}`, `{{width}}`, `{{height}}`, `{{seed}}`, `{{input_image}}`, `{{mask_image}}`, `{{duration}}`, `{{operation}}`). Componente `comfyui` instala runtime local sem Python/Node/Docker manuais: baixa `uv` (Astral, 0.14.0) e arquivo do ComfyUI em commit fixo `b4856d12…` com SHA-256, cria Python 3.12 gerenciado + venv e instala dependências com `uv`; quando instalado, o engine inicia o launcher em porta loopback livre e o expõe como `comfyui-managed`. Licença GPL-3.0; modelos/checkpoints têm licenças próprias e são baixados pelo usuário. |
| **OpenTimelineIO** | **Formato suportado via implementação nativa TS** | Import/export JSON `Timeline.1` (`Stack`/`Track`/`Clip`/`Gap`/`ExternalReference`/`Transition`) sem adicionar Python ou SDK C++; round-trip lossless via `metadata.squadia_studio`. Interoperabilidade com ferramentas OTIO preservada no subconjunto de timeline de vídeo/áudio. |
| **Revideo** | **Não integrado** | Stack Node/Chromium com React para vídeo programático; adicionaria Chromium pesado e sobreposição ao Studio (Skia/Konva/FFmpeg) já capaz de keyframes, transições, timeline e export. Licença Apache-2.0, mas custo de bundle/manutenção sem vantagem demonstrada. |
| **MLT Framework** | **Não integrado** | Dependência C/C++ com plugins e codecs heterogêneos; FFmpeg + pipeline próprio de frames cobrem o escopo com multiplataforma mais simples. |
| **Fabric.js** | **Não integrado** | Sobreposto ao Konva (editor canvas); Konva tem ecossistema React (`react-konva`) e integração direta com o mesmo modelo de camadas. |

### Por que não há dependência redundante

- Skia (`@napi-rs/canvas`) é o único renderer 2D no servidor; Sharp/Resvg continuam para validação, manipulação de mídia, SVG/documentos e revisão visual.
- Konva é usado apenas na UI para preview/edição; não é empacotado no worker do plugin.
- FFmpeg é compartilhado entre Studio, timeline legada e Blender.
- ComfyUI/Blender são componentes opcionais: o app permanece funcional sem eles (fallback local determinístico).

## 2. Creative Studio

### Documento `squadia.studio.v1`

Projetos ficam em `creative_studio_projects` (documento JSONB, dimensões, fps, duração, versão, cliente/campanha/status) com histórico imutável em `creative_studio_versions` (versão, SHA-256, sumário). O documento contém:

- Canvas: `width` (16–8192), `height`, `fps` (1–60), `durationMs` (100 ms–30 min), `background` (cor sólida ou gradiente CSS limitado).
- Camadas: `rect`, `ellipse`, `line`, `polygon`, `star`, `text`, `image`, `video`, `vector`, `group`, `audio` com posição, dimensões, rotação, opacidade, visibilidade, bloqueio, recorte temporal (`startMs`/`endMs`), blend mode, preenchimento (cor/gradiente), traço, raio, sombra/filtros (blur, brilho, contraste, saturação, grayscale), máscaras (`rect`, `ellipse`, `path`, `image`/alpha, invert), tipos de imagem (`cover`/`contain`/`fill`/`none`, crop), tipografia (família OFL, peso, corpo, alinhamento, vertical, entrelinha, tracking, caixa, maxLines), vetores (paths SVG + viewBox), grupos.
- Keyframes por propriedade (`x`, `y`, `width`, `height`, `rotation`, `opacity`, `fontSize`, `scaleX`, `scaleY`, `radius`, `blur`, etc.) com easing; transições de entrada/saída (`fade`, `slide-*`, `wipe-*`, `zoom`, `cut`).
- Timeline: `tracks` (organização), `audio` (fonte, start/end, volume, fades), `markers`.

Limites são validados no worker e no servidor da UI (camadas ≤ 250, documento ≤ 4 MB na UI, texto ≤ 20k caracteres, bases inline ≤ 30 MB no worker).

### Renderização

- **Skia** (`src/studio.ts`): render de frame em PNG/JPEG/WebP com escala/qualidade; fontes OFL embarcadas registradas via `GlobalFonts`; resolução de imagens por `assetId`/`artifactId`/`attachmentId`/`filePath` autorizado/data URL; `video` extrai frame via FFmpeg no tempo pedido; assets ausentes geram placeholder + `missingAssets` (QA), nunca crash silencioso.
- **Vídeo** (`renderStudioVideo`): frames reais via Skia → `image2pipe` FFmpeg + trilhas de áudio, limite de frames, progresso/cancelamento. Encoder escolhido por capacidades reais do FFmpeg (`getFfmpegCapabilities`/`selectEncoders`: `libx264`, `libopenh264`/`mpeg4` na build LGPL gerenciada, hardware quando disponível) com fallback automático para CPU se o encoder acelerado falhar; áudio e vídeo Blender usam a mesma seleção/fallback.
- **OTIO**: `studioToOtio`/`studioFromOtio`; URLs remotas não são baixadas implicitamente na importação; mídia externa só é lida se autorizada na renderização.

### Ferramentas de agente

`creative_studio_project_create/get/list/save/delete`, `creative_studio_layer_edit` (add/update/remove/duplicate/reorder + keyframes), `creative_studio_render` (still/vídeo), `creative_studio_otio_export/import`, `creative_studio_version` (list/snapshot/restore).

### UI `/studio` — AI-first para usuários leigos

- **Aba padrão “Criar com IA”**: o usuário descreve em linguagem natural o que quer criar (ex.: “Quero um post anunciando 20% de desconto…”), com ideias rápidas e opções simples (formato — IA escolhe por padrão — e qualidade). A IA deriva título/apoio/CTA quando não informados (`normalizeProductionBrief`), infere formato (vídeos verticais/9:16 viram 1080×1920 e duração pedida em segundos é respeitada), busca marca e ativos aprovados, escolhe o motor disponível (provedor externo quando configurado/autorizado ou design inteligente local), compõe, renderiza, revisa e entrega. O botão “Criar com IA” chama `POST /api/squadia/creative/produce`, que cria a execução em `creative_production_runs` e enfileira um job `production.run`; a UI acompanha em tempo real as etapas (linguagem simples), mostra o preview/download do arquivo final, score da revisão, limitações e permite **“Pedir ajuste à IA”** em linguagem natural (novo run com `adjustmentOfRunId` a partir do briefing anterior) e excluir criações.
- **Aba “Minhas criações”**: histórico de execuções/deliveries com etapas, scores, falhas críticas, métodos de revisão, material entregue e exclusão.
- **Aba “Biblioteca”**: busca/filtros, miniaturas, tipo/versão/dimensões/licença/proveniência, aprovar/arquivar, inserir em projeto.
- **Aba “Avançado” (opcional)**: editor manual Konva com lista de projetos, canvas em tempo real, propriedades, camadas, texto/formas/selo/imagem, timeline/keyframes, render server-side (`POST /api/squadia/creative/projects/:id/render` → job `studio.render` → preview/download) e OTIO. Fica visualmente secundário: o fluxo esperado para usuários leigos é o Criar com IA, sem edição manual.
- Sidebars (`Sidebar` e `CoordinatorSidebar`) têm link “Creative Studio”/“Estúdio Criativo” (`nav.creativeStudio` em `ui/src/i18n/app/{en,pt-BR,es}.json`).

## 3. Biblioteca de ativos criativos

`creative_assets` + `creative_asset_versions`:

- Segregação por `company_id`, `client_id`, `campaign_id` (e diretório `<dataDir>/assets/<company>/<client>/<campaign>/`).
- Tipos: `brand-kit`, `design-tokens`, `product-photo`, `character`, `moodboard`, `style`, `3d-model`, `texture`, `material`, `font`, `logo`, `icon`, `graphic`, `template`, `editable-project`, `prompt`, `mask`, `composition-reference`, `reference`, `image`, `video`, `audio`, `document`, `other`.
- Metadados: tags, status (`draft`/`approved`/`archived`), `approved`, SHA-256, dimensões, proveniência (JSON preservado e sanitizado), licença (`type`, holder, url, restrictions, commercialUse, attributionRequired), versão, pai; histórico em `creative_asset_versions`.
- Ativos textuais (prompts/workflows/params/seeds) podem ser salvos com `textContent`.
- Aprovação explícita (`action=approve`) para uso oficial; pipeline só seleciona ativos `approved=true` da empresa (preferindo cliente/campanha) — continuidade visual.
- Elementos de fidelidade exata (produto, logo, texto, CTA) nunca são confiados à geração: são camadas editáveis determinísticas com proveniência `exactFidelity`.

Ferramentas: `creative_asset_library_save/list/get/update`.

## 4. Gateway multimodal de provedores

`src/provider-gateway.ts` evita acoplamento a fornecedores: cada provedor configurado declara tipo, modelo, URL, credencial, custo e (opcionalmente) `capabilities`, `formats`, `limits`, `extra`.

| Tipo | Operações suportadas | Observações |
|---|---|---|
| `openai` | `text_to_image`, `image_to_image`, `inpainting`, `outpainting`, `upscaling` | `/images/generations` e `/images/edits` (multipart com imagem/máscara/referências). |
| `gemini`/`google` | imagem (`text_to_image`, `image_to_image`, `inpainting`, `outpainting`, `upscaling`, `segmentation`) e vídeo via Veo (`text_to_video`, `image_to_video`) | `generateContent` com `inlineData` (Nano Banana/Gemini Omni) e `predictLongRunning` + polling (`operations/...`) para Veo; `x-goog-api-key`. |
| `comfyui` | todas as 9 operações de mídia (conforme workflow) | Upload de entradas, substituição de placeholders, polling `/history`, download `/view`. Local gerenciado ou URL configurada. |
| `fal` | 9 operações | Fila `queue.fal.run` (submit → status → result), `Authorization: Key`, download de URLs de saída. |
| `replicate` | 9 operações | `models/{owner}/{name}/predictions` ou `predictions` com `version`, polling e output URL/base64. |
| `runway` | `image_to_video`, `text_to_video`, `video_to_video` | Tarefas assíncronas `/tasks/{id}`, `X-Runway-Version`, `promptImage`/`videoUri` data URL. |
| `canva` | `design_list`, `design_export` | Canva Connect API (`/designs`, export assíncrono PNG/PDF/JPG). |
| `penpot` | `design_list`, `design_export` | RPC Penpot (`get-projects`, `get-project-files`, `export-binfile`) com token `Authorization: Token`. |

Cada adaptador declara: operações, suporte a referência visual, formatos de entrada/saída, limites, custos (por chamada + nota), URL de docs, licença e modelos padrão. `creative_provider_capabilities` retorna catálogo + provedores configurados (disponibilidade, motivo) + motores locais.

Governança de custo (reutilizada do ProviderService, aplicada no gateway): `externalProvidersEnabled`, `allowPaidProviders`, `maxExternalCallsPerJob`, `maxCostCentsPerJob`, `authorizeSpend=true`; cada chamada gera linha em `creative_provider_usage`. Segredos são resolvidos por `ctx.secrets.resolve` em tempo de chamada e nunca aparecem em logs/resultados.

Operações de mídia são expostas por `creative_media_generate` (resultado vira artefato no Artifact Manager + ativo `draft` na biblioteca com proveniência e licença `provider-terms`); Canva/Penpot por `creative_design_bridge`.

## 5. Blender headless

- Especificação `squadia.blender.scene.v1`: engine (`CYCLES`, `BLENDER_EEVEE_NEXT`, `BLENDER_WORKBENCH`), device CPU/GPU, resolução, amostras, transparente, mundo (cor/textura), câmera (posição/alvo/lente/orto/keyframes), objetos (primitivas, texto, malha por vértices/faces, importação GLB/glTF/OBJ/FBX/STL com origem `assetId`/`artifactId`/`attachmentId`/`filePath`/base64), materiais PBR (cor base, metallic, roughness, emissão, alpha, transmissão, textura), modificadores (bevel, subdivision, array), luzes (area/point/sun/spot + keyframes), animação (fps/duração/faixas) e export.
- Isolamento: cada execução usa workspace temporário sob `<dataDir>/jobs/<job>/blender-*`; ativos referenciados são **copiados** para `inputs/` e o JSON entregue ao Blender contém apenas caminhos relativos (sem IDs ou caminhos do host); script Python embutido é gravado no workspace e não expõe `eval`/execução arbitrária; processo roda com `--factory-startup --disable-autoexec -noaudio --python-exit-code 1`, sem shell, ambiente mínimo, timeout e saída limitada; HOME/TMP apontam para o workspace.
- Operações: `creative_blender_render` (still PNG/JPEG/WebP; animation PNG frames → MP4 via FFmpeg) e `creative_blender_export` (`blend`, `glb`, `gltf`, `obj`, `fbx`, `stl`). Resultados vão para o Artifact Manager e biblioteca (`3d-model`/imagem/vídeo) com proveniência.
- Instalação: componente `blender` (4.2.9 LTS, builds oficiais Linux tar.xz, Windows zip, macOS dmg; SHA-256 e tamanho fixados; licença GPL-3.0; `requiresAuthorization: true`); extração `.dmg` via `hdiutil` no macOS. Sem Blender instalado, retorna `component_required` com instruções e sem executar nada.
- `ahujasid/mcp-for-blender`: referência de operações estruturadas; não incluído para evitar servidor MCP/addon com acesso amplo ao host.

## 6. Pipeline de produção com qualidade profissional

`src/pipeline.ts` executa e persiste (`creative_production_runs` + `creative_production_steps`) as etapas:

1. **briefing** — normaliza objetivo/produto/oferta/público/textos obrigatórios/proibidos/elementos.
2. **art_direction** — reutiliza `resolvePlanFor` (segmento + brand kit).
3. **reference_selection** — apenas ativos aprovados da biblioteca (escopo cliente/campanha; fallback empresa) + logos do brand kit.
4. **asset_generation** — provedor externo quando habilitado/autorizado (texto→imagem sem texto/logo; prompt incorpora correções da revisão anterior); sem provedor/autorização, fallback local determinístico (nunca finge geração fotorrealista).
5. **composition** — composição em camadas `squadia.studio.v1` com tipografia/CTA/logo/foto de produto exatos; quando há cena gerada, produto original permanece em card determinístico sobre a cena; feedback de refinamento adiciona textos obrigatórios ausentes, remove termos proibidos, reforça contraste e adiciona acentos visuais controlados.
6. **rendering** — render Skia real do arquivo; `missingAssets` falha a etapa (não entrega placeholder).
7. **visual_review** — revisão no arquivo renderizado: checagens determinísticas de pixels + scene graph (conversão automática do documento Studio para `squadia.scene.v1` com auditoria de encaixe/contraste/sobreposição/formato) + OCR/multimodal quando provedor de visão configurado. Rubrica 0–100; limiar mínimo 85 (padrão do pipeline 88, configurável até 98), com falhas críticas eliminando aprovação.
8. **refinement** — até `maxAttempts` (1–5), respeitando `maxCostCents`, `maxCentsPerJob` e `timeoutMs`; esgotou tentativa/custo/tempo → `needs_revision`/`canceled` com motivos e sugestões.
9. **delivery** — somente após o gate: registra artefato no Artifact Manager (`pending_approval`, anexo/work product quando há issue), com score, threshold, reviewId, métodos, limitações, proveniência e projeto do estúdio.

Regras anti-aprovação-frágil:
- Validade técnica (dimensões/codec) **não** aprova: exige score ≥ threshold e zero falhas críticas.
- Briefing com `requiresPhotorealism` (ou `spec.requireVisionReview`) sem revisão multimodal/OCR disponível recebe falha crítica `multimodal_review_unavailable` e não é entregue.
- Texto obrigatório ausente, texto proibido presente, ativo ausente e contraste/sobreposição detectados bloqueiam a entrega.

Ferramentas: `creative_production_run` (enfileira job com timeout limitado), `creative_production_get`, `creative_production_list`, `creative_recommend_engine`.

### Recomendação de motor

`creative_recommend_engine` cruza objetivo, qualidade, referências, orçamento, produto/logo (fidelidade), hardware detectado (SO/arch, CPU, memória, GPU/VRAM, aceleração), binários (FFmpeg/Blender) e provedores configurados para recomendar Studio local, Blender, provedores externos (por operação/custo/disponibilidade) e composição determinística, com requisitos, custo estimado, restrições e próximos passos.

## 7. Hardware, distribuição multiplataforma e componentes

- `src/hardware.ts`: detecção multiplataforma (Linux: DRM/sysfs + `nvidia-smi`; macOS: `system_profiler`/Apple Silicon; Windows: `Win32_VideoController` + `nvidia-smi`), CPU/memória/features, tier (`minimal`/`standard`/`workstation`/`gpu-workstation`), relatório de capacidades com indisponibilidades e fallbacks explícitos por plataforma/arquitetura.
- Componentes gerenciados: FFmpeg/FFprobe (LGPL, autoinstalação essencial), Piper, whisper.cpp, vozes/modelos, **Blender 4.2.9** (GPL, autorização), **ComfyUI** (GPL, autorização, runtime Python via `uv`). Todos usam HTTPS, SHA-256 fixado, verificação de tamanho, extração com proteção de path e estado persistido em `creative_components`.
- `creative_system_info` inclui hardware, capabilities, gateway, status do Studio/Blender/ComfyUI gerenciado e fontes embarcadas.
- Build multiplataforma: `@napi-rs/canvas` distribui binários pré-compilados por SO/arch via dependências opcionais npm copiadas no runtime do Paperclip (mesmo mecanismo de `sharp`); UI Konva é JavaScript puro. `scripts/prepare-sidecar.mjs` já espelha `node_modules` do plugin no runtime. Testes automatizados validam o pipeline e lógica em Linux; builds de instaladores por SO/arch são validados no workflow de release (fora do escopo desta mudança, sem alterar `.github/workflows/`).

## 8. Migração e persistência

`migrations/003_creative_studio.sql` (schema `plugin_squadia_creative_55108a1ae6`):

- `creative_studio_projects`, `creative_studio_versions`
- `creative_assets`, `creative_asset_versions`
- `creative_production_runs`, `creative_production_steps`

`migrations/004_creative_evolution.sql`:

- `creative_memory_items` (referências persistentes, escopo empresa/cliente/campanha, `shared_with` explícito, ativo principal + `reference_asset_ids`, conteúdo JSON, aprovação/status).
- índices de consulta de uso por empresa em `creative_provider_usage`.

Rotas da UI (`server/src/routes/squadia/routes-studio.ts`, montadas sob `/api/squadia/creative/*`, protegidas pelo `sessionTokenGuard` e escopadas por `companyId`):

- Criação com IA: `POST /creative/produce` (briefing em linguagem natural → run + job `production.run`; aceita `adjustmentOfRunId` para ajustes conversacionais/incrementais; aceita qualidade, orçamento/`authorizeSpend`, `videoMode`, `requireGenerative`, `referenceAssetIds`, `memoryIds`, provedor/modelo, cliente/campanha, `script`/`narrationScript`).
- Projetos (editor avançado): `GET/POST /creative/projects`, `GET/PUT/DELETE /creative/projects/:id`, `POST /creative/projects/:id/duplicate`, `POST /creative/projects/:id/restore` (restaura uma versão como nova versão), `POST /creative/projects/:id/render`.
- Jobs: `GET /creative/jobs/:id`, `POST /creative/jobs/:id/cancel`.
- Execuções: `GET /creative/runs`, `GET/DELETE /creative/runs/:id`.
- Ativos: `POST /creative/assets` (upload base64 ≤20 MB de PNG/JPEG/WebP/GIF/MP4/WebM com escopo cliente/campanha, grava conteúdo + ativo + versão), `GET /creative/assets`, `GET/PATCH /creative/assets/:id`, `GET /creative/assets/:id/content`.
- Memória criativa: `GET/POST /creative/memories`, `PATCH /creative/memories/:id` (mesma lógica de visibilidade/compartilhamento explícito do plugin).
- Artefatos: `GET /creative/artifacts/:id/content`.
- Pipeline: `GET /creative/runs`, `GET /creative/runs/:id`, `GET /creative/reviews`.

## 9. Segurança e limites

- Todas as origens de arquivo continuam restritas ao diretório do Creative Engine ou `SQUADIA_CREATIVE_ALLOWED_ROOTS`; ativos/artefatos são escopados por empresa.
- Scripts/documentos nunca usam shell ou `eval`; JSON do Studio/Blender é validado, sanitizado (chaves proibidas removidas) e limitado em tamanho/quantidades.
- Provedores externos só com flag explícita; custos exigem autorização e teto; credenciais nunca persistem em artefatos, logs ou respostas.
- Revisão multimodal/OCR nunca é alegada sem provedor (`methods` declara `vision` vs `unavailable`).
- Blender/ComfyUI são opcionais: indisponibilidade/arquitetura sem suporte é reportada com fallback e instrução de instalação; modelos do ComfyUI não são baixados automaticamente (licenças próprias).
- Limites de execução: tamanho de documento, dimensões, camadas, frames de vídeo/animação, tentativas/custo/tempo do pipeline, timeout de processos e saída limitada.

## 10. Evolução do Creative Engine (fb28)

Detalhes de diagnóstico, plano P0/P1/P2 e evidências em [`CREATIVE_ENGINE_EVOLUTION.md`](CREATIVE_ENGINE_EVOLUTION.md).

### 10.1 Orquestração e planejamento criativo

- `src/orchestrator.ts` + `creative_orchestrate`: plano `squadia.creative-plan.v1` com conceito/big idea/narrativa, direção de arte/fotografia/cinematografia, copy, storyboard multicenas (duração exata, câmera, iluminação, prompt, continuidade), tarefas decompostas com motor/operação/disponibilidade/custo/fallback, orçamento, critérios de revisão, riscos e limitações.
- LLM como planejador criativo quando há provedor de texto autorizado (OpenAI-compatível ou Gemini), com validação de estrutura e fallback determinístico explícito (`planning.method = llm | rules`). Operações de mídia são escolhidas por necessidade detectada e capacidade real do gateway; exigir geração sem provedor/autorização falha explicitamente (`generative_provider_unavailable`, `spend_authorization_required`, `spend_limit_exceeded`), sem substituição silenciosa.
- Etapas do pipeline: `briefing → art_direction → reference_selection → orchestration → asset_generation → composition → rendering → visual_review → refinement → delivery`.

### 10.2 Memória criativa e referências persistentes

- `src/creative-memory.ts` + `creative_memory_save/list/get/update`: tipos `brand-identity`, `logo`, `typography`, `character`, `product`, `packaging`, `scenery`, `photo-style`, `palette`, `scene-continuity`, `campaign`, `negative`, `other`.
- Escopo `company`/`client`/`campaign`; visibilidade estrita e `sharedWith` explícito (`client:<id>`, `campaign:<id>`); ativos de outro cliente/campanha bloqueados (`reference_cross_client_forbidden`, `reference_cross_campaign_forbidden`) salvo `shareExistingAsset=true`. Resolução retorna tokens de prompt, paleta/tipografia, continuidade, restrições de marca, IDs de referência e auditoria de isolamento.
- A memória aprovada influencia de fato a produção: `palette`/`typography`/`brandName` são aplicados à composição Skia, à direção de arte efetiva, ao planejamento/orquestração, ao storyboard programático (tema, fundo, fontes, marca) e à revisão visual (`paletteOverride`); logo/produto viram camadas de fidelidade no anúncio e hero image/logo nas cenas de vídeo. Sempre registra seed, modelo, parâmetros, referências (assetId, versão, sha256), memória e lineage no resultado/metadados.

### 10.3 Vídeo profissional

- Detecção de necessidade de vídeo e escolha explícita entre **generativo** (`text_to_video`/`image_to_video`/`video_to_video`, clipes + keyframes por cena) e **programático** (cenas compostas + motion/transições Skia/FFmpeg), incluindo modo `hybrid`.
- `timeline.ts`: `assembleVideoClips` para vídeo generativo; render multicenas programático com `renderStoryboardFrames` aceitando `logoImage`/`productImage` (produto em hero com `contain`, logo aprovado e tema da memória), transições/fades preservando duração total, legendas queimadas + SRT/VTT, trilha/narração mixadas.
- `audio.ts`: `synthesizeProceduralMusicBed` (trilha original procedural PCM WAV via FFmpeg lavfi) com licença original. Narração usa Piper/TTS disponível; ausência é registrada como limitação explícita e o material segue com legendas (nunca finge narração).
- Regeneração por cena via edição incremental (modo programático varia motion/transição da cena escolhida sem refazer as demais; nova composição visual exige provedor de imagem).

### 10.4 Qualidade híbrida e edição incremental

- `visual-review.ts`: dimensões `aesthetics`, `composition`, `hierarchy`, `legibility`, `briefFidelity`, `brandFidelity`, `realism`, `generationArtifacts`, `visualConsistency`, `temporalContinuity`, `technicalAudiovisual`; vídeo analisa frames representativos via contact sheet e mede continuidade temporal (luma/cor/nitidez/marca). `premium` exige revisão multimodal e termina `needs_revision` (`multimodal_review_unavailable`) sem artefato quando não há provedor de visão.
- `src/incremental-edit.ts` + `creative_incremental_edit`: parser PT/EN (com merge opcional por LLM) para operações estruturais preservando camadas não envolvidas; adaptação de formato com reflow/limites; `changedLayers`/`preservedLayers`, `editHistory`, lineage e novas versões no mesmo projeto; `GET /projects/:id` lista versões e `POST /projects/:id/restore` restaura snapshot como nova versão.

### 10.5 Provider Gateway, UI e skills

- Gateway: `kind: "text"` + `generateText`, `models` por operação, `fallbackProviderIds`/fallback automático transitório, `estimateOperationCost`, uso agregado (`creative_provider_usage`), validação de parâmetros oficiais OpenAI (sem `response_format` em `gpt-image*`; tamanhos normalizados 1024×1024/1536×1024/1024×1536; DALL·E 3 mantém 1792×1024/1024×1792). Governança de flags, BYOK, autorização de gasto, tetos e observabilidade preservada.
- UI `/studio`: painel “Referências visuais (opcional)” (upload por tipo, seleção de ativos aprovados, chips de memória, salvar memória), “Mais detalhes” (orçamento, autorizar gasto, provedor/modelo, modo de vídeo, cliente/campanha), resultados com modo generativo vs programático, dimensões, sidecars SRT/VTT, timeline do storyboard com “Regenerar cena”; “Avançado” com exportar/importar `.studio.json` e histórico de versões com “Restaurar”. Textos em `ui/src/i18n/squadia-text.ts` (pt/en/es).
- Skills/agente atualizados: `producao-multimidia`, `identidade-visual`, `criativos-anuncios`, `artefatos-entregaveis` e `agents/diretor-criativo/AGENTS.md` com matriz de papéis criativos, quando/como/por que usar as ferramentas, restrições, exemplos e critérios de qualidade.


## 11. Integração nativa do ReaVideo (fb28)

Detalhes completos, contrato das ferramentas, formato `VIDEO.md`, componente/licenças e evidências reais em [`REAVIDEO_INTEGRATION.md`](REAVIDEO_INTEGRATION.md).

- **Camada de inteligência audiovisual**, não substituição dos motores: ReaVideo analisa/decompõe vídeos autorizados (cenas, keyframes, câmera, luz, ritmo, transições, áudio/stems, legendas, técnicas), enquanto Skia/Konva/FFmpeg/Blender/ComfyUI/gateway continuam responsáveis por geração, composição e render.
- **Componente gerenciado opcional `reavideo`** (`components.ts`): Apache-2.0 commit `fc2879f92e7392311aa312bbba2fe5c1a7c30362`, Python 3.12 via `uv` 0.14.0 (reaproveitado do ComfyUI), dependências pinadas (`numpy`, `opencv-python-headless`, `pillow`, `pyyaml`, `videomd`, `onnxruntime`, `rapidocr-onnxruntime`), pesos ONNX com tamanho/SHA-256 fixos (UVR-MDX-NET-Inst_HQ_3, BandIt-v2, YuNet, MediaPipe FaceLandmarker, PP-OCRv4), instalação sob autorização (~720 MB), verificação de integridade, progresso, uninstall e isolamento de processo. Licenças: Apache-2.0 + pesos/dependências próprios (BandIt CC BY-SA 4.0 etc.) em `THIRD_PARTY_NOTICES.md`.
- **Persistência** (`005_reavideo.sql`, `creative_video_analyses`): análise escopada por empresa/cliente/campanha com SHA-256 da origem, `VIDEO.md` (videomd, validado por `rea-video videomd --check`), `breakdown.json`, relatório, storyboard, keyframes/stems, timeline/OTIO, `knowledge` estruturado (observado × inferido com `confidence`), `semantic` (Provider Gateway opcional), limitações e artefatos/ativos.
- **8 ferramentas**: `creative_video_analyze`, `creative_video_decompose`, `creative_storyboard_extract`, `creative_camera_analyze`, `creative_audio_separate`, `creative_video_reference_import`, `creative_video_plan`, `creative_video_compare` (detalhes e parâmetros no doc dedicado e em `src/manifest.ts`).
- **Provider Gateway**: nova operação `vision_analyze` (`analyzeImages`/`analyzeImagesWithProvider`) usando os provedores existentes (OpenAI-compatível/chat completions e Gemini generateContent), BYOK/segredos, `authorizeCall`, `usage` e fallback. Sem provedor de visão, a análise local determinística persiste e `semantic`/`multimodal` declaram indisponibilidade.
- **Planejamento e produção original**: `orchestrator.ts`/`pipeline.ts` aceitam `referenceVideo`/`spec.referenceAnalysisId`; validam escopo e status, usam ritmo/duração/enquadramento/luz/transições como técnica e reescrevem copy/prompts/ativos para o briefing e brand kit do cliente, com aviso de IP. `creative_video_plan` chama o mesmo planejador; `creative_storyboard_extract` gera projeto editável do Studio + OTIO; `creative_video_compare` mede aderência estrutural/ritmo/câmera/luz/transições/áudio/legendas.
- **UI `/studio`** (`CreativeStudio.tsx`): aba “Referência audiovisual” com instalação autorizada do componente, upload de vídeo autorizado, pergunta em linguagem natural, modalidade gateway opcional, cenas/keyframes/evidências/inferências/técnicas/prévia seletiva do `VIDEO.md`/limitações, extrair storyboard editável, criar vídeo original e comparar com criação entregue. Textos em `ui/src/i18n/squadia-text.ts` (pt/en/es).
- **Skills/agente**: `producao-multimidia`, `identidade-visual`, `criativos-anuncios`, `artefatos-entregaveis` e `agents/diretor-criativo/AGENTS.md` adaptam a skill oficial do ReaVideo aos papéis SquadIA (Creative Director, Art Director, Cinematographer, Motion Designer, Video Producer, Creative Quality Reviewer), com regra de evidência×inferência e uso de referência apenas para técnicas (conteúdo original).

## 12. Integração nativa do HyperFrames (fb28)

O HyperFrames foi adicionado como motor especializado de composição programática (HTML/CSS/JS/GSAP → Chromium headless → FFmpeg) sem substituir Skia/Konva/FFmpeg/Blender/ComfyUI/ReaVideo/Provider Gateway. Componente opcional gerenciado `hyperframes` (~650 MB, autorização explícita) com Node 22.19.0, pacotes 0.10.82, GSAP 3.15.0 local, Chromium headless-shell 158.0.8127.107 e Registry curado em commit fixo; plataformas linux-x64/arm64, darwin-x64/arm64, win32-x64 (sem Windows ARM64 por ausência de chrome-headless-shell oficial). 9 ferramentas `creative_hyperframes_*` na fila persistente; aba **Motion HTML** no `/studio` com preview embarcado (`@hyperframes/player` local), timeline, edição via SDK, validação/revisão, render, consistência preview × render, export ZIP e rollback. Segurança: gate estático (sem CDN/fetch/eval/Tauri/iframe/storage/parent), Chromium com rede restrita, telemetria desligada, preview autenticado com cookie restrito e CSP, isolamento empresa/cliente/campanha. `renderEngine: auto|studio|hyperframes` no orchestrator/pipeline; pipeline devolve `videoEngine`, `hyperframesProjectId`, `previewConsistency` e sidecars SRT/VTT; ReaVideo orienta técnica via `referenceAnalysisId`; OTIO é derivado e não faz round-trip de tweens GSAP. Evidências, licenças, matriz de plataformas e limites em [`docs/HYPERFRAMES_INTEGRATION.md`](HYPERFRAMES_INTEGRATION.md).

## 13. Publicação automática em Artefatos e delegação pelos agentes (fb28)

- **Artifacts**: todo artefato registrado pelo `ArtifactService` (imagens, vídeos, ZIPs editáveis, relatórios, snapshots, análises ReaVideo, renders de pipeline) é publicado automaticamente na página **Artefatos** (`/artifacts`) do Paperclip. Quando não há issue/tarefa, o plugin resolve/cria a issue de empresa **Estúdio Criativo — Artefatos** (`originId: squadia-creative-studio-artifacts`, `originKind: plugin:squadia.creative-engine`, status backlog) e anexa o arquivo; quando há issue (tarefa delegada/run), mantém o anexo na própria tarefa. O worker executa um backfill idempotente no startup para artefatos antigos sem anexo; a projeção de Artefatos do Paperclip inclui anexos diretos de issues com origem `plugin:*` (mantendo uploads humanos fora).
- **Agentes sem abrir o Studio**: a conexão ativa `SquadIA Creative Engine (agentes)` libera as **87 ferramentas `creative_*`** (incluindo as 9 HyperFrames, Blender, ReaVideo, Provider Gateway, Asset Library, Creative Memory, edição incremental e pipeline) para todos os agentes da empresa. O CEO (`CEO / Estrategista`) tem instruções de delegação obrigatória: pedidos de criativos/motion/vídeo/3D/identidade vão para o **Diretor Criativo** (`role: designer`), que possui as skills `producao-multimidia`, `hyperframes*`, `media-use`, `reverse-any-video`, `style-sampling`, etc. e executa a produção diretamente pelas ferramentas, sem o usuário precisar abrir `/studio`.


## 14. Integração Three.js — 3D em tempo real integrado ao HyperFrames e ao Creative Studio (fb28)

O Three.js 0.188.0 (MIT) foi adicionado como camada 3D local compartilhada (runtime `dist/three/squadia-three-runtime.min.js`, sem CDN) entre o HyperFrames e o Studio, sem substituir Skia/Konva/FFmpeg/Blender/ComfyUI/ReaVideo/Provider Gateway. 12 ferramentas `creative_3d_*` (total 109 tools com o Landing Page Engine) operam sobre o esquema versionado `squadia.3d.scene.v1` persistido em `metadata.three.scene3d` (projetos/versões/rollback existentes, sem migração). A composição gerada é HTML/CSS/GSAP pausada + canvas WebGL2 sincronizado por seek determinístico (`window.__timelines["main"]`), com overlay 2D agrupado por posição, fontes/ativos locais embutidos e render HyperFrames (`--no-browser-gpu` SwiftShader) + FFmpeg para MP4/WebM/MOV/GIF ou still até 7680 px. A aba **3D** do `/studio` (`ThreeStudio.tsx`) mantém a jornada AI-first (criar/ajustar por linguagem natural, presets, importar GLB, preview/render inline, validação/benchmark, export ZIP/GLB/JSON/HTML, histórico de versões) com viewport interativo (OrbitControls, raycast/BoxHelper, timeline, recuperação de contexto WebGL). Interoperabilidade: Blender → GLB → `creative_3d_model_import` → Three.js → HyperFrames → FFmpeg → revisão visual, com perdas documentadas. Segurança: varredura de shaders GLSL/caminhos (sem rede/DOM/eval/Tauri), ativos escopados por empresa/cliente/campanha, preview com CSP estrita (`connect-src 'none'`), sem APIs privilegiadas. Arquitetura, esquema, ferramentas, evidências reais (logo, comercial, embalagem, GLB do Blender, still 4K, edição incremental, export, benchmark, equivalência preview×render) e limitações em [`docs/THREEJS_INTEGRATION.md`](THREEJS_INTEGRATION.md).
