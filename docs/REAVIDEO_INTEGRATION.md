# Integração nativa do ReaVideo — Inteligência audiovisual (fb28)

Documento de diagnóstico, arquitetura, operação e evidências da integração do
[ReaVideo](https://github.com/JuneYaooo/rea-video) (Apache-2.0) ao SquadIA Creative
Engine. O ReaVideo é uma **camada de inteligência audiovisual**: entende vídeos de
referência autorizados (cenas, keyframes, câmera, luz, ritmo, transições, áudio,
legendas, técnicas) e informa o planejamento/produção. Os motores existentes
(Skia, Konva, FFmpeg, Blender, ComfyUI, gateway multimodal) continuam responsáveis
por geração, composição, renderização e revisão — não há pipeline redundante nem
substituição de motores.

## 1. Diagnóstico arquitetural

| Capacidade existente (reaproveitada) | Como o ReaVideo se integra |
|---|---|
| `studio.ts` (Skia/Konva/FFmpeg/OTIO), `timeline.ts`, `audio.ts` | Storyboard extraído vira projeto `squadia.studio.v1` editável + OTIO; referência guia ritmo/transições/motion, mas cenas continuam sendo compostas/renderizadas pelo Studio/FFmpeg. |
| `pipeline.ts` / `orchestrator.ts` | `spec.referenceAnalysisId` carrega a análise escopada, gera `referenceVideo`/`ReferenceVideoGuidance` e o orquestrador reescreve briefing/copy/prompts/ativos para o cliente (original), registrando aviso de IP. |
| `provider-gateway.ts` / provedores existentes | Nova operação `vision_analyze` nos adaptadores OpenAI-compatível e Gemini/Google já configurados (`providers[]`, `openai*`), com BYOK/`secretRef`, autorização de gasto, teto/custo, fallback e `creative_provider_usage`. Nenhum segundo sistema de configuração de provedores. |
| `asset-library.ts` / `creative-memory.ts` | `VIDEO.md`, `breakdown.json`, storyboard, keyframes, relatório e análise ficam como ativos/artefatos versionados com escopo empresa/cliente/campanha; memórias `video-reference`, `video-analysis`, `storyboard`, `camera-style`. |
| `components.ts` / `process-runner.ts` | Componente gerenciado opcional `reavideo`: `uv` 0.14.0 (já usado pelo ComfyUI), Python 3.12 gerenciado, código em commit fixo, dependências e pesos ONNX verificados, launcher por plataforma, isolamento sem shell, progresso, uninstall. FFmpeg/FFprobe existentes são reutilizados. |
| `routes-studio.ts` + `/studio` (`CreativeStudio.tsx`) | Novas rotas `/creative/video/analyses*`, `/creative/components*`; aba “Referência audiovisual” AI-first sem exigir CLI do ReaVideo. |
| Skills/agente (`squadia-bundle/`) | Skill oficial do ReaVideo adaptada em PT-BR para os papéis SquadIA (Creative Director, Art Director, Cinematographer, Motion Designer, Video Producer, Creative Quality Reviewer), com evidência × inferência e regra de originalidade/IP. |

**O que o ReaVideo não faz aqui**: não gera imagens/vídeos/áudio como substituto dos
motores; não tem configuração paralela de VLM (usa o Provider Gateway); não roda
sem autorização de instalação nem analisa vídeo sem `authorizedUse: true`.

## 2. Componente gerenciado (`reavideo`)

- **ID/licença**: `reavideo`; código Apache-2.0, commit fixo
  `fc2879f92e7392311aa312bbba2fe5c1a7c30362`, zip SHA-256
  `f7dceb1dbf1457b9c14530a9cbcf814123dade9ca587b4c5c6687aa6912e6214`
  (~75 MB). Pesos/dependências têm licenças próprias (BandIt CC BY-SA 4.0,
  UVR/MDX-Net, OpenCV, MediaPipe, RapidOCR) — ver `THIRD_PARTY_NOTICES.md`.
- **Runtime**: Python 3.12 gerenciado via `uv` 0.14.0 (mesmas URLs/SHA-256 do
  componente ComfyUI, para Linux/Windows/macOS x64/arm64). Dependências pinadas:
  `numpy==2.6.0`, `opencv-python-headless==4.14.0.94`, `pillow==13.0.0`,
  `pyyaml==6.0.5`, `videomd==1.2.0`, `onnxruntime==1.32.0` em Linux/Windows e
  `onnxruntime==1.23.2` em macOS (o 1.32.0 não publica wheel para macOS x64 e exige
  macOS 14 no arm64; o 1.23.2 tem wheels Python 3.12 macOS 13 x64/arm64),
  `rapidocr-onnxruntime==1.4.4`; o instalador remove `opencv-python` (GUI) e força
  `opencv-python-headless`. ReaVideo é instalado com `--no-deps` no venv.
- **Pesos fixos (tamanho + SHA-256 verificados)**: `UVR-MDX-NET-Inst_HQ_3.onnx`
  (66.759.214 B), `bandit-v2-multi.onnx` (149.188.142 B),
  `face_detection_yunet_2023mar.onnx` (232.589 B), `face_landmarker.task`
  (3.758.596 B), `en_PP-OCRv4_rec_mobile.onnx` (7.653.044 B). Total aproximado
  do componente instalado: ~720 MB.
- **Instalação**: `creative_components_install(componentId="reavideo", authorize=true)`
  (ou UI `/studio` → “Referência audiovisual” com checkbox de autorização) ou
  `POST /api/squadia/creative/components/install`. Requer autorização explícita
  por causa do tamanho e das licenças de pesos. Status em `creative_components_status`
  / `GET /api/squadia/creative/components` e `creative_system_info` (bloco `reavideo`).
- **Isolamento/relocação**: o runtime é montado em `.staging`, movido atomicamente
  para `components/reavideo/<versão>` e os symlinks/shebangs/`pyvenv.cfg` do Python
  gerenciado são reescritos para o caminho final (correção validada em instalação real).
  Execução via launcher sem shell, ambiente mínimo, timeout/cancelamento; uninstall
  remove diretório e estado (`action: "uninstall"`).
- **Multiplataforma**: catálogo com entradas para `linux-x64`, `linux-arm64`,
  `win32-x64`, `win32-arm64`, `darwin-arm64`, `darwin-x64`; launcher `.cmd` no
  Windows e script POSIX nos demais; caminhos de `venv/Scripts` no Windows e
  `venv/bin` em Unix. A execução real desta sessão foi em **Linux x64** (ver §7);
  a resolução de dependências para os outros alvos foi validada com `uv` e o
  catálogo/launchers têm cobertura automatizada, sem execução em máquinas
  Windows/macOS nesta sessão.

## 3. Persistência e formato aberto VIDEO.md

Migração `migrations/005_reavideo.sql`, tabela
`plugin_squadia_creative_55108a1ae6.creative_video_analyses`:

- identidade/escopo: `id`, `company_id`, `client_id`, `campaign_id`, `issue_id`,
  `source_asset_id`, `source_artifact_id`, `source_sha256`, `source_filename`,
  `source_content_type`, `duration_ms`, `width`, `height`, `fps`, `kind`
  (`analysis`|`decompose`), `status`, `language`, `options`, `created_by`;
- conhecimento: `summary` (resumo público), `knowledge` (estrutura normalizada
  `squadia.video-knowledge.v1`), `semantic` (`squadia.video-semantic.v1`),
  `limitations`, `keyframes`, `provider_ids`, `cost_cents`, `error*`;
- pacote/artefatos: `package_dir`, `video_md_asset_id`, `breakdown_asset_id`,
  `report_asset_id`, `storyboard_asset_id`, `timeline_asset_id`, `artifacts`
  (artefatos/ativos, memória, stems, comparações).

Cada pacote em `<dataDir>/reavideo/<companyId>/<analysisId>/` preserva a saída real
do ReaVideo e extensões SquadIA:

- `VIDEO.md` (formato aberto **videomd**, validado com `rea-video videomd <dir> --check`
  → “符合 VIDEO.md 规范” / conforme a especificação) e `video/*.md` (`content`,
  `cast`, `sound`, `rhythm`, `packaging`, `remake`, `timeline`);
- `breakdown.json`, `report.md`, `report.html`, `storyboard.jpg`,
  `shots/*.jpg` (sheets/keyframes/first/last), `frames/*`, `audio.png`,
  `packaging/*` (subtitles/overlays/timeline), `stems/*` quando aplicável;
- extensões SquadIA: `squadia-analysis.json` (bundle normalizado com
  conhecimento, evidências/inferências, semântica, proveniência e política de
  evidência), `squadia-analysis.md`, `squadia-camera.json`,
  `squadia_review_answers.json` (quando o gateway multimodal é aplicado),
  `squadia-compare-<id>.json/.md` (comparações).

**Consulta seletiva e cache**: `GET /api/squadia/creative/video/analyses/:id?companyId=...&sections=video,timeline,analysis,...`
devolve apenas as seções pedidas do `VIDEO.md`/extensões (limitadas a 32 KB cada).
`creative_video_decompose`/`kind: "decompose"` reaproveita análise bem-sucedida do
mesmo SHA-256 + mesmo cliente/campanha (campo `artifacts.cachedFromAnalysisId`),
sem rodar novamente o ReaVideo (`useGateway` exige cache semântico disponível).
`force: true` reprocessa.

### Evidência × inferência

`knowledge` (`squadia.video-knowledge.v1`) distingue:

- `evidence[]`: itens observados/medidos (`kind: "measured"`/`"derived"` etc.,
  `source`, texto, confiança), extraídos de probe/OCR/áudio/pixels/duração;
- `inferences[]`: hipóteses (método de produção, estilo, intenção) com
  `confidence` 0–1 e `source` (`rules/tools` ou `gateway`);
- por cena: `productionMethod { label, confidence, evidenceType, decidedBy, uncertain }`,
  `camera`, `lighting`, `narrative`, `onScreenText`, `keyframes`, `assets`,
  `prompts`, `productionTechniques`, `evidence`, `narrative`, `cast`, `audio`,
  `packaging`, `creativeGuidance` (técnicas, tokens de estilo, gramática de
  câmera/luz, plano de transições, prompts originais por cena, `doNotCopy`);
- `limitations[]`: declara quando a análise foi determinística local, quando o
  gateway não foi solicitado/indisponível ou retornou JSON inválido, quando não
  há TTS etc. O conhecimento vindo do gateway é marcado com `source: "gateway"`
  e `evidenceType` observado/inferido + `confidence`.

O agente/skill deve tratar `inferred` como hipótese e nunca apresentá-la como fato.

## 4. Ferramentas nativas (8)

Todas estão no manifesto (`src/manifest.ts`), constantes (`src/constants.ts`),
worker e engine; total do plugin: **87 tools** (78 na entrega ReaVideo + 9 HyperFrames). Execuções longas usam a fila
persistente (`creative_jobs`) com progresso, timeout, cancelamento e artefatos.

| Ferramenta | Quando usar / o que faz |
|---|---|
| `creative_video_analyze` | Analisa vídeo autorizado (assetId/source) com ReaVideo (`decompose`) e persiste pacote/knowledge/ativos/memória. Aceita `question`, `actions: get/query/sections`, `useGateway` + `providerId`/`model`/`authorizeSpend` (análise multimodal via Provider Gateway), `force`, `stems`, `ocr`, `packaging`, `language`. Resultado inclui `analysisId`, `jobId`, `videoMdSections`, veredito, cenas, evidências/inferências, limitações. |
| `creative_video_decompose` | Decomposição seletiva/por consulta em linguagem natural. Com `analysisId` devolve recorte do conhecimento sem reprocessar; com fonte nova reaproveita cache por SHA-256/escopo e devolve `decomposition.shots/keyframes/packaging`. |
| `creative_storyboard_extract` | Gera storyboard original (`squadia.storyboard.v1`) a partir da referência + briefing do cliente, persiste `creative_scenes`, memória `storyboard`, projeto editável `squadia.studio.v1` (`projectId`) e `.otio` (Timeline.1) no Artifact Manager/biblioteca. |
| `creative_camera_analyze` | Relatório de câmera/fotografia por cena (movimento, suporte, shot size, posição/ângulo, lente, luz, transições, evidências/confiança) salvo como `squadia-camera.json` + artefato/ativo. |
| `creative_audio_separate` | Separa stems (original/vocals/music/effects) com UVR-MDX-Net e BandIt v2 locais, registra métricas e ativos/artefatos, reutiliza conhecimento/cache e declara limitações. |
| `creative_video_reference_import` | Registra vídeo autorizado na biblioteca (fora do cache), exige `authorizedUse: true`, valida escopo cliente/campanha, grava proveniência/licença e memória `video-reference`, retorna `assetId`/`analysisId`. |
| `creative_video_plan` | Transforma análise + briefing do cliente em plano de produção (`squadia.creative-plan.v1`) guiado por `referenceVideo`, com cenas originais, prompts por cena, motores/operações e limitações de IP. |
| `creative_video_compare` | Compara referência × produção (análise alvo por `targetAnalysisId`/`targetAssetId`/`targetArtifactId`): score e dimensões determinísticas (ritmo, duração, número de cenas, cortes/transições, câmera, luz/estilo/paleta, overlays/legendas, áudio, método de produção) + sugestões, aviso de IP e limitações; salva JSON/MD. |

## 5. Provider Gateway — `vision_analyze`

- `MediaOperation` ganhou `vision_analyze`; `listVisionProviders`,
  `analyzeImages`, `analyzeImagesWithProvider` usam os provedores existentes
  (`providers[]` com `kind: vision|multimodal` ou operação `vision_analyze`,
  inclusive shorthands `openaiBaseUrl`/`openaiVisionModel`).
- Requisição OpenAI-compatível: `/chat/completions` com partes `text` +
  `image_url` (data URL); Google/Gemini: `generateContent` com `inlineData`.
  BYOK/`secretRef` resolvido em runtime; provedores OpenAI-compatíveis locais em
  loopback podem ser keyless (`extra.allowNoSecret` ou host localhost/127.0.0.1/::1,
  útil para llama.cpp/Ollama/vLLM locais).
- Governança compartilhada: `externalProvidersEnabled`, `allowPaidProviders`,
  custo por chamada (`costPerCallCents`), `maxExternalCallsPerJob`,
  `maxCostCentsPerJob`, `authorizeSpend`, registro em `creative_provider_usage`
  (`provider_id`, `kind`, `status`, `cost_cents`, `metadata.operation = vision_analyze`),
  timeout/cancelamento e fallback por `fallbackProviderIds`.
- `extra.responseFormat`: `"json_object"` envia `response_format: {type: "json_object"}`;
  `"json_schema"` envia o schema `VIDEO_SEMANTIC_JSON_SCHEMA` (estrutura de
  `overview`/`shots`/`techniques`/`originalScenePrompts`) para endpoints que
  suportam JSON estruturado (ex.: llama.cpp), garantindo resposta parseável.
- Sem provedor/flag, a análise multimodal retorna `semantic.status = unavailable`
  com motivo e a análise local determinística é mantida — nunca se declara
  multimodal sem `semantic.status === "available"`/evidência de uso.

## 6. Planejamento, produção original e revisão

- `orchestrator.ts`: `ReferenceVideoGuidance` carrega ritmo/duração de cenas,
  câmera, luz, transições e tokens de estilo, além de avisos de IP. `buildScenePlans`
  adapta a estrutura/ritmo da referência ao briefing do cliente, mas reescreve
  títulos, corpo, CTA, prompts e ativos; o plano registra
  `plan.referenceVideo`/limitação de originalidade.
- `pipeline.ts`: `spec.referenceAnalysisId` é validado contra
  empresa/cliente/campanha e `status === "succeeded"` (`reference_analysis_not_found`,
  `reference_cross_client_forbidden`, `reference_cross_campaign_forbidden`,
  `reference_analysis_not_ready`); a produção resultante guarda
  `referenceAnalysisId`, storyboard e proveniência.
- Rotas da UI (`server/src/routes/squadia/routes-studio.ts`):
  `POST/GET /creative/video/analyses`, `GET /creative/video/analyses/:id`
  (`sections`), `POST /creative/video/analyses/:id/storyboard`,
  `POST /creative/video/analyses/:id/compare`, `GET /creative/components`,
  `POST /creative/components/install` (install/uninstall). `POST /creative/produce`
  aceita `referenceAnalysisId` e preserva em ajustes.
- UI `/studio` → aba “Referência audiovisual”: status/instalação autorizada do
  componente, upload de vídeo autorizado (`authorizedUse`), pergunta em linguagem
  natural, gateway multimodal opcional (alinhado à configuração existente),
  cenas/keyframes com evidência/inferência/confiança, técnicas, prévia seletiva do
  `VIDEO.md`, limitações, extrair storyboard editável, criar vídeo original guiado
  e comparar com criação entregue. Textos pt/en/es em `ui/src/i18n/squadia-text.ts`.

## 7. Validação real (evidências desta execução)

Tudo abaixo foi executado no app local (`127.0.0.1:40939`, PostgreSQL embutido),
com o componente instalado pelo próprio fluxo gerenciado (sem Python/Docker
manuais), sem mocks de saída final. Cópia dos artefatos em
`~/.local/share/com.squadia.desktop/creative-engine/demo-reavideo/` (referência
original, `analysis-local/`, `analysis-multimodal/`, `stems/`, `output/` com MP4,
projeto Studio, OTIO, sidecars e relatórios de revisão/comparação).

### 7.1 Instalação automática do componente (critério 1)

- Job real `components.install` (`reavideo`, `authorize: true`) concluído com
  `status: succeeded`, progresso 100; instalação em
  `creative-engine/components/reavideo/f7dceb1dbf14`, versão `f7dceb1dbf14`
  (SHA-256 do zip), commit `fc2879f92e7392311aa312bbba2fe5c1a7c30362`.
- Verificação de integridade dos 5 pesos ONNX e do zip do código; launcher
  `reavideo` executa `--help`; `venv/bin/python` e `python/cpython-3.12...`
  apontam para o caminho final; `uv`/pacotes pinados instalados.
- Licenças e tamanho (~720 MB) exigidos antes de instalar; `creative_system_info`
  reporta `reavideo.installed=true` e capacidades.

### 7.2 Análise local sem APIs externas (critério 2)

- Vídeo de referência **original e autorizado** criado no SquadIA: 1080×1920,
  30 fps, 7,5 s, H.264+AAC, 3 cenas com cortes, movimentos de câmera distintos
  (push-in/pull-out), temperaturas de cor diferentes, legendas e trilha original
  procedural (`/tmp/demo-reavideo/reference-original.mp4`, SHA-256
  `fe11471dd2760b789fc9810f8156ca9f7cc75b18ea07184ce32b46bc619cf7e6`), enviado
  como ativo aprovado no cliente/campanha `cliente-demo-serra-alta` /
  `campanha-demo-colheita-2026`.
- Job `reavideo.analyze` (`useGateway:false`, `authorizedUse:true`) concluído
  `succeeded`: análise `f4702225-3d69-47c3-83b7-3d99d8067af3`, 3 cenas detectadas
  (`still_motion 75.8%`, `code_render 71.1%`, `still_motion 79.7%`), 39 evidências
  observadas, 3 inferências, 9 keyframes, `VIDEO.md` 4,8 KB validado (`videomd
  --check` conforme a especificação), `breakdown.json` 119,6 KB, `report.html`,
  `storyboard.jpg`, `squadia-analysis.md/json`, timeline e legendas SRT.
- Persistência: ativos aprovados na biblioteca (`VIDEO.md` id
  `6896421b-…`, `breakdown.json` id `776907eb-…`, `storyboard.jpg` id `a30892d6-…`,
  `report.html` id `4afa7570-…`, keyframes), artefatos registrados (7), memória
  criativa `video-analysis` id `f738a6c8-…` no escopo campanha.
- Consulta seletiva: `GET .../analyses/:id?sections=video,timeline,analysis`
  retornou as 3 seções; `kind:"decompose"` no mesmo escopo reutilizou cache em
  segundos (`artifacts.cachedFromAnalysisId = f4702225-…`).

### 7.3 Análise multimodal via Provider Gateway (critério 3)

- Configuração existente do Provider Gateway (`POST /api/plugins/:id/config`):
  `externalProvidersEnabled=true`, provedor `id:"local-qwen-vl"`, `kind:"vision"`,
  `type:"openai"`, `baseUrl:"http://127.0.0.1:18080/v1"` (servidor llama.cpp local,
  sem chave via `extra.allowNoSecret` por ser loopback), `extra.responseFormat:
  "json_schema"` (schema `VIDEO_SEMANTIC_JSON_SCHEMA`), sem segundo sistema de
  configuração.
- Modelo real local **Qwen2.5-VL-3B-Instruct** (GGUF Q4_K_M + mmproj Q8_0,
  `llama.cpp` em CPU). Análise `6ab9f8f1-21a3-4ced-8637-488d8c5f4d36` (job
  `bb9a7162-c3f3-4487-8440-86b40d6af93c`) concluída `succeeded`: chamada real
  `/chat/completions` com 3 keyframes (`image_url` data URL), 2.147 tokens gerados,
  registrada em `creative_provider_usage` (`provider_id=local-qwen-vl`,
  `kind=vision`, `status=succeeded`, `metadata.operation=vision_analyze`,
  `metadata.images=3`, custo 0).
- Resultado semântico: `semantic.status: "available"`, `providerId:
  "local-qwen-vl"`, `model: "qwen2.5-vl-3b-instruct"`, `appliedToReaVideo: true`
  (respostas aplicadas via `rea-video apply-review`), `providerIds:
  ["local-qwen-vl"]`. Overview em português descreveu cenas com texto em tela e
  produtos de café, técnicas mistas (still motion, code render, pan/zoom),
  `observed`/`inferred` separados e limitações de confiança; `techniques` trouxe
  3 técnicas com `evidence` medida + `confidence` (0.758/0.711/0.797),
  `originalScenePrompts` trouxe prompt por cena e `inferences` passou de 3 para 9,
  `evidence` de 39 para 42. Pacote em `demo-reavideo/analysis-multimodal/`
  (`VIDEO.md`, `squadia-analysis.json/md`, `squadia_review_answers.json`,
  `semantic-result.json`).
- Tentativa inicial com SmolVLM-256M serviu de teste negativo real: o endpoint
  respondeu JSON válido pelo schema, porém com conteúdo raso/eco de instruções;
  foi substituído pelo Qwen2.5-VL-3B e permanece como evidência de que a
  qualidade depende do VLM configurado (limitação documentada em §9). O cache
  semântico foi corrigido para não reutilizar análise de provedor/modelo diferente
    do solicitado. A configuração de teste do provedor local foi removida ao final
  da sessão; a análise multimodal permanece persistida no banco/biblioteca.

### 7.4 Extração de storyboard editável + OTIO (critérios 5 e 7)

- Job `reavideo.storyboard` sobre a análise `f4702225-…` concluído `succeeded`:
  projeto Studio `e39306c7-b191-4492-81f5-b00ebbb6b66c` (1080×1920, 3 cenas
  `scene-1..3`, 2,5 s cada, 7,5 s totais), storyboard id
  `8d6957bd-54ee-4fa0-a895-cbece8c9ea85`, memória `storyboard` id `9a3d0113-…`,
  ativo `storyboard-original-serra-alta-…` e artefato OTIO `7a530b5f-…`/ativo
  `99693752-…`. O `.otio` baixado tem `OTIO_SCHEMA: "Timeline.1"`, track V1 com
  8 clipes (Fundo, Cena 1 título/texto, Cena 2 título/texto, Cena 3 …), duração
  7,5 s em 24 fps.

### 7.5 Criação de vídeo original guiado pela análise (critério 6)

- `POST /api/squadia/creative/produce` com `referenceAnalysisId=f4702225-…`
  (cliente/campanha iguais), `videoMode:"programmatic"`, modo local:
  run `db5424cb-e47c-45c2-b739-dc371dda792d`, job `d7b02983-…`, `status: succeeded`,
  `outcome: "delivered"`, **score 97** (`passed: true`), `deliveryEngine:
  "studio+ffmpeg (programmatic)"`, `referenceAnalysisId` preservado na resposta.
- Entregue MP4 real `pipeline-serra-alta-caf-especial-serra-alta-v1.mp4`
  (artefato `6d716b9c-1f74-4c9b-9c7f-23e1f531f583`, 1080×1920, 30 fps, 7,5 s,
  H.264+AAC, cópia `output/video-original-guiado.mp4`) + sidecars SRT/VTT
  (`37b7af97-…`, `d316b553-…`), projeto Studio `df05fd0b-4842-49d9-a887-5be9d93cda0e`
  (versão 1, 10 camadas, `metadata.storyboard` com 3 cenas), storyboard com
  títulos/copy do cliente e técnicas da referência (push-in/rythm/cut), sem copiar
  conteúdo protegido. Limitações registradas: vídeo programático, sem TTS
  disponível (legendas), revisão multimodal indisponível (determinística +
  scene graph), aviso de IP.
- Comparação `reavideo.compare` referência × entrega (job `65032640-…`):
  JSON/MD artefatos `b010eab5-…`/`be31359a-…`, score estrutural 50/100 com
  dimensões (ritmo 94,9; duração 100; aspectRatio 100; áudio 80; shotCount 33,3;
  câmera 20; overlays 31,1; transições 0; style/palette 0 porque a identidade é
  do cliente) e sugestões honestas (a entrega foi detectada como 1 plano contínuo
  apesar de 3 cenas no storyboard; revisar cortes/transições e gramática de câmera).
  Isso evidencia o uso da comparação como feedback real, não como carimbo.

### 7.6 Revisão audiovisual automatizada (critério 8)

- `visualReview` do pipeline: **97/100**, `passed: true`, zero falhas críticas,
  dimensões `realism 100`, `hierarchy 100`, `aesthetics 96.9`, `legibility 100`,
  `composition 100`, `brandFidelity 100`, `briefFidelity 100`,
  `visualConsistency 97.3`, `temporalContinuity 93.2`, `generationArtifacts 100`,
  `technicalAudiovisual 85`; `methods` declara `ocr/multimodal: "unavailable"`
  (sem provedor de visão na produção) e `deterministic: true`.
- `creative_video_compare` gerou relatório de comparação com dimensões, sugestões,
  aviso de IP e limitações; `creative_camera_analyze`/`creative_audio_separate`
  expõem relatórios/stems separados.

### 7.7 Separação de áudio real (stems)

- Launcher instalado executou `rea-video stems` no vídeo de referência com os
  modelos verificados `UVR-MDX-NET-Inst_HQ_3.onnx` e `bandit-v2-multi.onnx`,
  gerando `stems/original.wav`, `vocals.wav`, `music.wav`, `effects.wav` e
  métricas (`level_db`), em `/tmp/demo-reavideo/stems-test/` (cópia em
  `demo-reavideo/stems/`).

### 7.8 Isolamento entre clientes/campanhas (critério 9)

- `GET /creative/video/analyses?clientId=cliente-demo-serra-alta&campaignId=campanha-demo-colheita-2026`
  retorna as análises do escopo; `clientId=outro-cliente` retorna `[]`.
- `POST /creative/video/analyses` sem `authorizedUse:true` → HTTP 400 com
  mensagem de autorização.
- `POST /creative/produce` com `referenceAnalysisId` de `cliente-demo-serra-alta`
  e `clientId=outro-cliente` → HTTP 403 “A análise de referência pertence a outro
  cliente e não pode orientar esta produção.”
- Testes automatizados cobrem também cross-campaign (`reference_cross_campaign_forbidden`)
  e `creative_video_reference_import` cross-client; rotas/UI filtram por empresa
  e cliente/campanha em todas as consultas.

### 7.9 Multiplataforma (critério 10)

- Catálogo `reavideo` presente nos 6 alvos (`linux-x64/arm64`, `win32-x64/arm64`,
  `darwin-arm64/x64`) com URL/SHA-256/tamanho do `uv`, código-fonte fixo, modelos
  e dependências pinadas; testes automatizados verificam o catálogo/licenças em
  todos os alvos.
- Resolução real de dependências Python com `uv pip install --dry-run --python-platform`
  para os 6 alvos confirmou wheels disponíveis para Python 3.12 em
  `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`,
  `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`,
  `x86_64-apple-darwin` e `aarch64-apple-darwin`. A resolução revelou que
  `onnxruntime==1.32.0` não tem wheel macOS x64 (e no arm64 exige macOS 14);
  por isso o catálogo usa `onnxruntime==1.23.2` em macOS via marcador PEP 508,
  mantendo 1.32.0 em Linux/Windows — todos os 6 alvos resolvem com o mesmo
  comando do instalador.
- **Limitação honesta**: a execução real (instalação, análise, stems, produção)
  ocorreu em **Linux x64**; não houve máquina Windows/macOS nesta sessão, então
  caminhos `.cmd`/`Scripts` e validação em runtime nesses sistemas permanecem
  cobertos por lógica/testes de catálogo e resolução, não por execução nativa.
  Nenhum arquivo `.github/workflows/` foi alterado e o CI não foi habilitado.

## 8. Testes e comandos

- `pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine test`:
  **29 arquivos / 159 testes** passando (inclui `tests/reavideo.test.ts`: catálogo/
  licenças, normalização observado×inferido, storyboard original, comparação
  determinística, referência no orquestrador, `VIDEO.md` seletivo + semântica,
  Provider Gateway `vision_analyze` com servidor HTTP local real, importação
  autorizada/isolamento/`component_required`).
- `typecheck` do plugin, da UI e do servidor passam; builds do plugin, UI
  (`ui/dist` → `server/ui-dist`) e servidor atualizados.
- `rea-video videomd <pacote> --check` → conforme a especificação; `uv pip install
  --dry-run` por plataforma; execução real descrita em §7.

## 9. Limitações e riscos conhecidos

- **Qualidade do modelo multimodal**: o resultado semântico depende do modelo
  configurado no Provider Gateway; modelos minúsculos (ex.: SmolVLM-256M)
  produzem JSON válido porém raso/ruidoso — use um VLM adequado (ex.:
  Qwen2.5-VL-3B local ou provedor de visão autorizado) e sempre revise
  `confidence`/`limitations`. Sem provedor, a análise local determinística é o
  fallback real e declara `semantic.status` como indisponível/não solicitado.
- **Produção guiada**: a referência orienta técnicas/ritmo; o resultado pode
  divergir em segmentação/transições (como mostrou a comparação score 50), o que
  é feedback acionável e não deve ser escondido. Regeneração fina usa
  `creative_incremental_edit`/Studio.
- **TTS/visão de revisão na produção local**: sem Piper/TTS ou provedor de visão
  configurados, o vídeo sai com legendas/trilha procedural e revisão determinística,
  explicitado nas limitações.
- **Plataformas**: ver §7.9 — execução real apenas Linux x64 nesta sessão; CI
  intocado por restrição do pedido.
- **Licenças de pesos**: BandIt v2 é CC BY-SA 4.0 e demais pesos/modelos têm
  termos próprios; antes de distribuição comercial, revise `THIRD_PARTY_NOTICES.md`
  e os termos dos modelos. O plugin baixa o código/pesos sob autorização do
  usuário; não redistribui pesos no pacote npm.
