# Three.js no SquadIA Creative Engine e HyperFrames (fb28)

Documento de referência da integração do **Three.js 0.188.0** como camada 3D em tempo real compartilhada entre o HyperFrames, o Creative Studio e as ferramentas dos agentes (12 ferramentas `creative_3d_*`; total atual **109 tools** `creative_*` com o Landing Page Engine).

## 1. Diagnóstico inicial da arquitetura

Antes desta integração, o Creative Engine já dispunha de:

- **Creative Studio & Advanced Media Engine 3.4** (`studio.ts`, Skia/Konva, FFmpeg, OTIO, biblioteca de ativos versionada, Provider Gateway, Blender headless, pipeline com revisão visual, memória criativa, edição incremental e entregáveis no Artifact Manager → Artifacts).
- **HyperFrames 0.10.82** (`hyperframes.ts`, componente gerenciado com Node 22.19.0, GSAP 3.15.0 local, Chromium headless-shell 158, CLI/SDK/player; 9 ferramentas `creative_hyperframes_*`; HTML/CSS/JS/GSAP determinístico, CSP estrita com `connect-src 'none'` no preview, render MP4/WebM/MOV/GIF, lint/check, snapshots, export ZIP).
- **Blender 4.2.9 LTS** headless (`blender.ts`; render/export `.blend`/GLB; instalação opcional autorizada).
- **ReaVideo** (`reavideo.ts`; análise audiovisual/VIDEO.md/breakdown/keyframes/câmera/áudio/planejamento/orientação por referência) como camada de inteligência, sem composição/render próprios.
- **Orquestração** (`orchestrator.ts`, `recommendEngine`, `buildOrchestrationCapabilities`) escolhendo entre Studio/Skia+FFmpeg, HyperFrames, Blender, Provider Gateway/ComfyUI, Piper e ReaVideo.
- **Artifacts**: todo artefato do Studio era publicado automaticamente no hub “Estúdio Criativo — Artefatos” (issue de origem `squadia-creative-studio-artifacts`) e projetado em Artefatos do Paperclip.

**Lacuna identificada**: não havia uma camada 3D **programática, interativa e em tempo real** para 3D dentro de composições HyperFrames (canvas WebGL2 sincronizado à timeline), para edição incremental de cena 3D estruturada, viewport interativo no Studio, stills 4K e importação GLB com proveniência — sem reconstruir o que já existia (Blender para modelagem/render fotorreal, HyperFrames para composição/render, Studio para 2D/edição/versões, ReaVideo para inteligência, FFmpeg para pós, ArtifactService para entrega).

## 2. Arquitetura adotada (sem infraestrutura redundante)

```text
Blender (modelagem/simulação/fotorreal) ──GLB──┐
ReaVideo (técnicas: ritmo/câmera/luz) ─────────┤
Brand kit + Biblioteca de ativos aprovados ────┤
                                               ▼
        Creative Engine: three.ts (gerador/validador/editor incremental/export)
                                               │  squadia.3d.scene.v1
                 ┌─────────────────────────────┴───────────────────────────┐
                 ▼                                                         ▼
      Composição HyperFrames (HTML/CSS/GSAP pausada)            Creative Studio (aba 3D)
      + canvas WebGL2 via SquadiaThree local                    viewport interativo + IA
                 │                                                         │
                 ▼                                                         ▼
   HyperFrames CLI (Chromium headless WebGL2 + FFmpeg)      runtime Three.js local (/three/…)
                 │                                                         │
                 ▼                                                         ▼
   MP4/WebM/MOV/GIF + still 4K + ZIP/GLB/JSON/HTML  ◄──── ArtifactService / biblioteca / Artefatos
```

Responsabilidades preservadas:

| Camada | Responsabilidade |
|---|---|
| **Three.js (local)** | 3D programático/tempo real: PBR, sombras, shaders GLSL, partículas/instancing/LOD, câmera animada, pós-processamento (bloom/DOF/vinheta/grão/aberração/grade), GLTFLoader/Exporter, DRACOLoader/KTX2Loader, HDRLoader/RGBELoader, OrbitControls, interatividade. |
| **GSAP + HyperFrames** | Composição audiovisual: HTML/CSS/overlay 2D, timeline pausada, seek determinístico, lint/check, render Chromium+FFmpeg, export HTML/ZIP. |
| **Blender** | Modelagem avançada, fotorrealismo, simulação física, materiais/luzes complexas; GLB como ponte. |
| **ReaVideo** | Inteligência audiovisual/referência: ritmo, câmera, luz, transições — apenas técnicas, conteúdo original. |
| **FFmpeg** | Codificação/decodificação, extração de frames, pós-produção. |
| **ArtifactService + biblioteca** | Proveniência, SHA-256, versões, licenças, entrega em Artefatos. |

Três.js **não é obrigatório**: o orquestrador (`recommendEngine`/`orchestrateCreativePlan`) só seleciona `threejs` quando o objetivo se beneficia de 3D/tempo real/interatividade; produções 2D continuam em Studio/HyperFrames/FFmpeg. O orquestrador inclui o fluxo híbrido `Blender → GLB → Three.js → HyperFrames → FFmpeg → revisão visual`.

## 3. Runtime local (sem CDN)

- Dependência npm: `three@0.188.0` (MIT) em `packages/plugins/plugin-squadia-creative-engine/package.json` + `pnpm-lock.yaml`.
- Build (`esbuild.config.mjs`): gera `dist/three/squadia-three-runtime.min.js` (IIFE, global `SquadiaThree`, ~1 MB) e copia decoders locais `dist/three/draco` e `dist/three/basis` (Apache-2.0); também copia fontes Poppins para `dist/fonts`.
- Addons incluídos: `GLTFLoader`, `GLTFExporter`, `DRACOLoader`, `KTX2Loader`, `HDRLoader` (alias compatível `RGBELoader`), `EffectComposer`, `RenderPass`, `UnrealBloomPass`, `BokehPass`, `ShaderPass`, `OutputPass`, `OrbitControls`, `RoomEnvironment`, `RoundedBoxGeometry`.
- Cópia pública para o viewport da UI: `ui/public/three/squadia-three-runtime.min.js` + `ui/public/three/fonts/{Poppins-*.ttf,three-fonts.css}` (sem rede/CDN).
- Runtime expõe `createController`/`mountViewport`/`mountComposition`/`capabilities`/`exportGLB` com: limites de dimensão/objetos, inicialização WebGL2, PBR, sombras, ambiente/PMREM, efeitos, animações determinísticas (PRNG mulberry32 + keyframes), seleção por raycast + BoxHelper, LOD/instancing, disposal de GPU e tratamento de perda/restauração de contexto WebGL.
- Decoders Draco/KTX2 são configurados para caminhos locais (`assets/vendor/three/draco|basis/`); o caminho padrão usa GLB sem compressão. Em preview embarcado com CSP estrita (`connect-src 'none'`, sem `wasm-unsafe-eval`/workers blob), WASM pode ser bloqueado — documentado como limitação.

## 4. Esquema de cena versionado — `squadia.3d.scene.v1`

Persistido em `creative_studio_projects.document.metadata.three.scene3d` (reutiliza projetos/versões/rollback existentes; sem migração nova). Campos principais:

- `schema`, `name`, `version`, `createdAt`, `updatedAt`, `width`, `height`, `fps`, `durationSeconds`, `seed`, `template`, `style`, `motion`, `palette`, `background`.
- `objects[]`: `id`, `name`, `type` (group, model, particles/points, text, primitivas incluindo roundedbox/lathe/torusknot/capsule), `parentId` (hierarquia), `geometry{type,params}`, `materialId`, `materialOverride`, `position/rotation/scale`, `castShadow/receiveShadow/visible`, `instances` (ring/grid/line/scatter), `lod`, `src` (modelo).
- `materials{}`: PBR `physical`/`standard`/`basic` e `shader` (GLSL `vertexShader`/`fragmentShader`/`uniforms`), cor/metal/rugosidade/emissivo/transmissão/clearcoat/sheen/iridescência/opacidade, mapas locais (`map`, `normalMap`, …), `label` (rótulo canvas: título, subtítulo, rodapé, logoAsset, cores, faixa, borda).
- `lights[]`: directional/spot/point/ambient/hemisphere com cor, intensidade, posição, alvo, ângulo, penumbra, distância, decay, sombras (mapSize/bias/far/radius).
- `camera`: `fov`, `position`, `target`, `near`, `far`.
- `environment`: `color|gradient|room|studio|hdri` + `background`, `skyColor`, `groundColor`, `intensity`, `asset` (HDRI local), `fog`.
- `effects[]`: `bloom`, `dof`, `vignette`, `grain`, `chromatic`, `grade` com parâmetros limitados.
- `animations[]`: `targetType` (`object|camera|light|material|effect`), `targetId`, `property`, `keyframes[{time, value, easing}]`, `duration`.
- `overlay[]`: elementos HTML/CSS (eyebrow, headline, subtitle, body, cta, legal, metric, brand) com `start`, `duration`, `position`.
- `render`: antialias, toneMapping (`aces_filmic|linear|reinhard|cineon|agx`), exposure, shadows, powerPreference.
- `assets[]` + `provenance`: referências de ativos da biblioteca (assetId, path, contentType, role, sha256), briefing, seed, referência ReaVideo (técnica), modelo importado, `sourceHash` (SHA-256 determinístico excluindo timestamps).
- `metadata.three.previewHtml`: template HTML do preview (sem assets embutidos; o servidor injeta os ativos da biblioteca no request, mantendo o documento pequeno). `sourceOfTruth` = `scene3d` + composição derivada.

**Edição incremental** (`applyThreeEdits`): `add_object/remove_object/update_object`, `add_material/remove_material/set_material` (clona material compartilhado quando o alvo é um objeto específico), `set_environment`, `apply_lighting_preset/set_lights/add_light/update_light/remove_light`, `set_camera/animate_camera`, `set_effects/apply_effects_preset/add_effect/remove_effect`, `set_animation/add_animation/update_animation/remove_animation`, `set_duration`, `set_render`, `set_overlay/remove_overlay`, `add_asset/replace_asset`. Retorna `changed`, `preserved` (objetos/materiais/luzes/efeitos/animações/overlay/assets não tocados) e `warnings`. Instruções em linguagem natural (`parseThreeInstruction`) cobrem cor/material (incluindo nomes como dourado/prateado/fosco/brilhante/vidro/clearcoat), iluminação, efeitos, fundo/preset de ambiente, rotação 360°, câmera (aproximar/afastar/órbita), escala, adicionar primitiva, título e duração.

**Segurança** (`scanThreeSecurity`/`assertThreeSecurity`): bloqueia tokens proibidos em shaders (rede, DOM, `eval`/`Function`, `fetch`, WebSocket, Worker, `process`, `require`, Tauri, `__TAURI__`), valida caracteres GLSL e tamanho, rejeita caminhos de ativos com `..`/URLs remotas/sem `assets/`, rejeita recursos externos e aplica limites (240 objetos, 120 materiais, 40 luzes, 32 efeitos, 240 animações, 240 keyframes/faixa, 96 assets, 24 overlays, 24 KB shader, 120 s).

## 5. Integração com HyperFrames

`buildThreeCompositionHtml` gera uma composição HTML real compatível com o contrato HyperFrames:

- `<div id="root" data-composition-id="main" data-start="0" data-duration="…" data-width="…" data-height="…">` com canvas `#three-canvas` e overlay `#three-overlay` em clipes.
- Scripts locais: `assets/vendor/gsap.min.js` e `assets/vendor/three/squadia-three-runtime.min.js` (nunca CDN).
- Timeline GSAP pausada registrada em `window.__timelines["main"]` com duração exata; overrides de `time/seek/progress` **somente em setters** chamam `controller.seek(t)` com cache de último tempo (getters não renderizam — evita render repetido em polling do HyperFrames).
- `boot()` aguarda carregamento de fontes (`document.fonts.load`) e monta a cena com **todos os modelos/texturas/HDRI carregados antes de registrar `__squadia_three_ready`**; assets embutidos em base64/data URI no HTML materializado (ou injetados pelo servidor no preview).
- Sem relógio real: não há `Math.random`, `Date.now`, `performance.now`, `requestAnimationFrame`, timers ou rede no código autoral da composição; grão e `uTime` de shaders são derivados do tempo.
- Overlay HTML/CSS agrupado por posição (`bottom-left`, `top-left`, `bottom-right`, `center`) para evitar sobreposição; fontes Poppins/Inter locais (inline no HTML renderizado; `@font-face` externo no preview).
- Render: CLI HyperFrames com `snapshot`/`render` usando `--no-browser-gpu` (SwiftShader determinístico), `--workers 1` e `.hyperframesignore` incluindo `assets/vendor/` (vendor não é lintado como código autoral). O render final usa a **mesma composição HTML e o mesmo seek determinístico** do preview; `checkPreviewConsistency` compara snapshot no meio da timeline com frame extraído do MP4 (similaridade ≥ 90%) e o validate compara o HTML do preview (template CSP + assets injetados) com o HTML materializado do render (≥ 95%).
- `creative_3d_scene_export format:"zip"` gera ZIP editável com `scene3d.json`, `source/index.html` autocontido, runtime Three.js local, GSAP, fontes, ativos originais, `meta.json`, `README.md` e `THIRD_PARTY_NOTICES.md` (limitações de interoperabilidade); `format:"glb"` exporta GLB real via `GLTFExporter` no Chromium.

## 6. Ferramentas dos agentes (12)

| Ferramenta | Função | Job |
|---|---|---|
| `creative_3d_scene_create` | Gera cena original `squadia.3d.scene.v1` (templates logo/product/commercial/packaging/environment/data/abstract/custom), marca/ativos, seed, orientação ReaVideo | `three.create` |
| `creative_3d_scene_edit` | Edição incremental estruturada/linguagem natural | `three.edit` |
| `creative_3d_model_import` | Importa GLB/glTF 2.0 (assetId ou source), valida, salva na biblioteca, adiciona à cena | `three.model-import` |
| `creative_3d_material_apply` | Material PBR/GLSL/textura/rótulo (clone incremental por objeto) | `three.material-apply` |
| `creative_3d_environment_setup` | Ambiente/fundo/gradiente/HDRI/fog | `three.environment-setup` |
| `creative_3d_lighting_setup` | Presets/luzes físicas e sombras | `three.lighting-setup` |
| `creative_3d_camera_animate` | Câmera estática/animada (posição/alvo/fov/easing) | `three.camera-animate` |
| `creative_3d_effects_apply` | Pós-processamento (preset/lista) | `three.effects-apply` |
| `creative_3d_scene_preview` | Preview embarcado + frames reais em Chromium/WebGL2 + artefatos | `three.preview` |
| `creative_3d_scene_render` | Vídeo (mp4/webm/mov/gif) ou still de alta resolução (png/webp/jpg até 7680 px), consistência/benchmark | `three.render` |
| `creative_3d_scene_export` | ZIP editável, GLB, JSON, HTML | `three.export` |
| `creative_3d_scene_validate` | Schema/segurança/lint/check/snapshots/revisão visual/equivalência preview×render/benchmark | `three.validate` |

Todas enfileiram na fila persistente existente (`enqueueCreativeJob`/JobQueue, timeout, progresso, cancelamento); artefatos são registrados via `ArtifactService.registerFile` (hub “Estúdio Criativo — Artefatos” → Artifacts) e ativos salvos na biblioteca com proveniência/SHA-256. Rotas HTTP da UI: `/api/squadia/creative/three/*` (create, edit, material, environment, lighting, camera, effects, model-import, preview, render, export, validate, document, runtime, view).

## 7. Creative Studio (aba 3D)

- `ui/src/pages/squadia/ThreeStudio.tsx` integrada ao `/studio` como aba **3D** (também acessível por `/studio?tab=3d&project=<id>`), mantendo a jornada AI-first:
  - Criar descrevendo em linguagem natural (templates como chips, formato 16:9/1:1/9:16, movimento, duração).
  - Viewport interativo real com runtime local (`/three/squadia-three-runtime.min.js`, WebGL2, OrbitControls, raycast/BoxHelper, timeline play/pause/scrub, redimensionamento, recuperação de contexto).
  - Ajustes com IA (linguagem natural), presets de iluminação/efeitos/ambiente/câmera e cor de fundo.
  - Ajustes avançados: objeto selecionado (posição/escala), material (cor/metal/rugosidade), histórico de versões com restauração (rollback existente `/creative/projects/:id/restore`).
  - Importar GLB/glTF (inline até ~6 MB por causa do limite HTTP de 10 MB; maiores via biblioteca/assetId), preview de frames, render de vídeo/still inline (`<video>`/`<img>` via blob autenticado), validação/benchmark, export ZIP/GLB/JSON/HTML com download.
- i18n: textos em `ui/src/i18n/squadia-text.ts` (pt-BR/en/es) — nenhuma chave adicionada a `i18n/locales/*.json`.

## 8. Orquestração e escolha de tecnologia

- `recommendEngine`: detecta objetivos 3D em tempo real (logo 3D, 360°, produto/embalagem 3D, shader/GLSL, partículas/VFX, dados 3D, GLB/glTF, WebGL) e recomenda `threejs` com `availability: available` (preview/edição local) e requisito do componente `hyperframes` para render; mantém Blender para fotorrealismo/simulação e adiciona o fluxo híbrido Blender→GLB→Three→HyperFrames→FFmpeg→revisão visual.
- `orchestrateCreativePlan`: `renderEngine` aceita `"threejs"`; tarefas `compose_scenes/render_video/generate_3d` com engine `threejs` e capacidades `engines.threejs`; fallback explícito para Studio+FFmpeg; limites/limitações registrados.
- `systemInfo` reporta `threejs` (versão, addons, WebGL2/WebGPU, local, sem CDN, ferramentas, limitações de interoperabilidade).
- `buildOrchestrationCapabilities` expõe `engines.threejs: true`.

## 9. Interoperabilidade Blender ⇄ glTF/GLB ⇄ Three.js ⇄ HyperFrames (perdas documentadas)

- **Blender → glTF/GLB → Three.js**: preserva geometria, UVs, texturas PBR básicas, câmeras e animações por clipes; perde modificadores procedurais não aplicados, nós de shader proprietários, simulações (física/fluidos/partículas), luzes de área complexas, materiais específicos de Cycles/EEVEE e lentes físicas avançadas. O runtime não reproduz automaticamente animações internas de clipes glTF (recrie com `add_animation`).
- **Three.js → GLB (GLTFExporter)**: preserva geometria/malhas e materiais suportados; perde shaders GLSL, pós-processamento (bloom/DOF/vinheta/grão/aberração), HDRI/procedural environment, animações de luz/material/efeito, partículas `Points` e overlay HTML/CSS/GSAP.
- **GLB comprimido**: Draco/KTX2 exigem decoders locais WASM e política de CSP compatível; o caminho local-first padrão usa GLB sem compressão.
- **Importação**: `parseThreeModelMetadata` valida glTF 2.0, rejeita recursos remotos e buffers/imagens externos, extrai gerador, contagens e extensões e registra avisos (Draco/KTX2/meshopt). O arquivo é salvo como ativo `3d-model` com SHA-256 e licença de origem.

## 10. Performance, segurança e multiplataforma

- **Render determinístico**: `--no-browser-gpu` (SwiftShader) no snapshot/render/check Three.js evita caminhos de GPU instáveis e mantém preview = render em Linux/Windows/macOS; `--workers 1` no render Three.js. O harness de benchmark também força SwiftShader e reporta o renderer real.
- **Otimizações**: cache de último tempo no sync do canvas (gêtters não renderizam), canvas label em textura 2D, instancing/LOD, partículas limitadas, `maxAnisotropy ≤ 8`, pós-processamento opcional, sombras configuráveis, compressão base64/asset única por cena, preview HTML sem ativos embutidos (injeção no request), `.hyperframesignore` para vendor, render sob demanda.
- **GPU/VRAM**: runtime faz dispose de geometrias/materiais/texturas/env/composer/controls, trata `webglcontextlost/restored` (viewport) e limita dimensões a 8192 px; render still 4K validado (4096×4096, 41,5 s em SwiftShader/28 núcleos; 24,8 MB PNG).
- **Segurança**: CSP estrita no preview (`default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`), sem Tauri/APIs privilegiadas, validação de shaders e caminhos, escopo empresa/cliente/campanha em ativos, leitura de runtime/fontes/decoders/ativos somente de diretórios permitidos, sanitização de nomes, limites de tamanho (ativos 64 MB cada/128 MB total; HTML do preview sem rede). Rotas de preview/documento exigem sessão SquadIA (`x-squadia-token`, query token ou cookie HttpOnly `squadia_session`).
- **Multiplataforma**: runtime JS puro + binários gerenciados existentes (Chromium/FFmpeg via componente `hyperframes` em Linux/Windows/macOS x64/arm64 exceto win32-arm64 do Chromium); fontes Poppins embutidas; paths com `path.*`; sem CDN.

## 11. Evidências reais (sem mocks)

Diretório durável: `~/.local/share/com.squadia.desktop/creative-engine/demo-threejs/` (manifesto e arquivos reais). Executado no app SquadIA Desktop local (porta `40939`, banco PostgreSQL embutido, plugin worker com 99 tools, Chromium headless-shell 158 + Three.js r188 + SwiftShader/WebGL2 + FFmpeg).

| # | Critério | Evidência real |
|---|---|---|
| 1 | Logo 3D animado | Projeto “Logo 3D SquadIA” (`template: logo`, 6 s 1920×1080): frames `logo-preview-t1s.png`, `logo-preview-t3s.png`, `logo-preview-t5.82s.png`; anéis/placa/partículas animados por keyframes. |
| 2 | Comercial cinematográfico de produto | Projeto “Comercial 3D Café Serra Alta” (`template: commercial`, 8 s 1920×1080): frames de preview + vídeo MP4 real `serra-alta-comercial-3d.mp4` (ver seção 11.1). |
| 3 | Mockup de embalagem preservando identidade | Projeto “Embalagem 3D Café Serra Alta” (`template: packaging`, 8 s 1080×1080): rótulo CanvasTexture com logo oficial Serra Alta, nome, subtítulo, oferta/texto obrigatório e paleta explícita; `packaging-preview-t*.png`. |
| 4 | Cena 3D integrada a composição HyperFrames | Todas as cenas geram HTML/CSS/GSAP HyperFrames com canvas Three.js sincronizado; lint/check HyperFrames reais aprovados na validação; render MP4 via CLI HyperFrames. |
| 5 | Importar modelo produzido no Blender | Blender 4.2.9 LTS headless gerou `serra-alta-canister-blender.glb` (207.880 bytes; 7 malhas, 3 materiais, gerador `Khronos glTF Blender I/O v4.2.83`, SHA-256 `2511a183…`); `creative_3d_model_import` salvou na biblioteca e renderizou `blender-import-preview-t*.png`. |
| 6 | Imagem publicitária em alta resolução | `serra-alta-3d-still-4096.png` (4096×4096, 24.790.363 bytes, PNG real em 41,5 s). |
| 7 | Edição incremental de materiais/iluminação | Embalagem v1→v6: `set_material` (clone incremental do corpo preservando 11 objetos/4 luzes/12 materiais), preset de iluminação `cinematic`, instrução NL (“tampa dourada e metálica, gire 360°, título …”), câmera animada e efeitos `cinematic`; `preserved` retornado em cada passo. |
| 8 | Exportação de vídeo + projeto editável | Vídeo MP4 real + `creative_3d_scene_export` ZIP editável (scene3d.json, index.html, runtime Three.js, GSAP, ativos, fontes, README/licenças), GLB real via GLTFExporter e JSON; artefatos e ativos registrados. |
| 9 | Benchmark CPU/GPU/memória/tempo | Resultado de `creative_3d_scene_validate`/`render` com `benchmark: true` (renderer GPU, WebGL2, frame médio/p95/FPS efetivo, heap JS, RSS do processo, CPU, tempo de render/CLI). Ver seção 11.1. |
| 10 | Equivalência preview × render | `checkPreviewConsistency` compara snapshot do preview com frame do MP4 extraído via FFmpeg; `validate` compara HTML do preview (template CSP + assets injetados) com HTML materializado do render; resultados reais em 11.1. |

### 11.1 Resultados medidos no run real (2026-12-30)

Máquina: Intel Core i7-14700HX (28 threads), Linux, Chromium headless-shell 158 com rasterização por software (`--no-browser-gpu` / SwiftShader), WebGL2 (`WebGL GLSL ES 3.00`), FFmpeg LGPL gerenciado. Manifesto completo e artefatos em `~/.local/share/com.squadia.desktop/creative-engine/demo-threejs/` (`manifest.json`, `benchmark.json`, `packaging-validation-report.json`).

- **Vídeo comercial 3D** (`serra-alta-comercial-3d.mp4`): 8 s, 1920×1080, 30 fps, 240 frames, 34.849.423 bytes; tempo de render CLI **273.982 ms (~274 s; 0,88 fps efetivos em CPU/SwiftShader)**; consistência preview × render **99,53%** (limiar 90%, aprovada).
- **Still publicitário 4K** (`serra-alta-3d-still-4096.png`): 4096×4096 (16,78 MP), PNG 25.477.683 bytes em **40,2–41,5 s**, com rótulo/identidade visíveis e overlay "Edição especial".
- **Validação** (packaging v6, 1080×1080): `ok: true`; segurança `ok`; lint HyperFrames `ok` (0 erros, 2 avisos de estrutura aninhada); check Chromium `ok` (0 erros, 6 avisos); revisão visual **88/100** (limiar 82, aprovada); equivalência preview × composição de render **100%** (limiar 95%, aprovada); job completo em **88,3–89 s** incluindo benchmark.
- **Benchmark (validate, cena packaging)**: frame JS médio **2,33 ms** (p95 5,6 ms; 430 fps efetivos em 12 seeks com `gl.finish()`, incluindo compilação/upload no 1º frame), heap JS **10,0 MB** (total 16,1 MB), RSS do processo Node **459,6 MB**, CPU do processo **296 ms user / 27 ms system**, load average 8,63, GPU reportada `WebKit WebGL` (WebGL2, rasterização software), WebGPU detectado como disponível no navegador.
- **Benchmark (render vídeo)**: 12 seeks com frame médio 1,51 ms (p95 3,3 ms), heap JS 12,7 MB, RSS do processo **462,3 MB**, CPU 271 ms user / 35 ms system, wall do harness de benchmark ~5,9 s; tempo de render CLI 273.982 ms (métrica de parede confiável; comandos GPU no Chromium podem ser assíncronos, então `frameTiming` é referência relativa).
- **Importação Blender**: GLB 207.880 bytes, 7 malhas, 3 materiais, 0 animações, gerador `Khronos glTF Blender I/O v4.2.83`; importado e renderizado em cena Three.js com preview real.
- **ZIP editável**: 678.717 bytes, 8 entradas (`scene3d.json`, `source/index.html` 680.864 bytes autocontido, runtime Three.js local, GSAP local, logo PNG original, `meta.json`, `README.md`, `THIRD_PARTY_NOTICES.md`); **GLB via GLTFExporter**: 1.208.596 bytes, cabeçalho `glTF` versão 2; **JSON**: 14.589 bytes.
- **Preview CSP**: HTTP 200 com `Content-Security-Policy` contendo `connect-src 'none'`, `frame-src 'none'`, `object-src 'none'`; runtime/GSAP/fonte servidos localmente via cookie de sessão HttpOnly; placeholder de assets substituído no servidor (0 requisições externas).
- **UI**: aba 3D carregada em `/studio?tab=3d&project=…` com `SquadiaThree` r188, canvas WebGL2 ativo (692×558 em viewport 1440), projeto v6 renderizado em tempo real, sem erros de página/console (`ui-3d-studio.png`).

## 12. Limitações conhecidas

- Render 3D em Chromium headless sem GPU dedicada usa SwiftShader (CPU); vídeos longos em 4K são lentos — use `quality`, resolução e duração adequadas, e meça com `benchmark`.
- GLBs comprimidos com Draco/KTX2 dependem de decoders locais WASM e podem falhar em preview com CSP estrita; prefira GLB não comprimido no fluxo local-first.
- O runtime não reproduz animações de clipes glTF automaticamente; use `add_animation`/`creative_3d_scene_edit`.
- O preview embarcado não executa rede (`connect-src 'none'`); todos os ativos são locais da biblioteca/inline.
- `creative_3d_scene_export format:"glb"` não preserva pós-processamento, shaders GLSL, partículas nem overlay HTML/CSS/GSAP (exporte o ZIP para preservar a composição completa).
- O modelo importado via UI inline está limitado pelo body JSON de 10 MB do servidor (~6 MB de arquivo); modelos maiores devem ser salvos na biblioteca e importados por `assetId` ou `filePath`.
- Three.js é opcional; a escolha por Blender/Studio continua válida e recomendada conforme o objetivo.
