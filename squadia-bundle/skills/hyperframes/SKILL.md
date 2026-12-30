---
name: hyperframes
description: Criação de motion graphics e vídeos programáticos originais com HyperFrames no SquadIA Creative Engine (HTML/CSS/JS/GSAP determinístico, cenas, preview, edição incremental, validação, render, consistência e export editável). Use quando a peça pedir animação tipográfica, lower-thirds, dados animados, legendas dinâmicas, anúncio animado, institucional, produto ou explicação em motion design.
---

# HyperFrames — composição audiovisual programática

HyperFrames é um **motor especializado**, não um pipeline paralelo. Ele entra no Creative Engine quando a peça é melhor resolvida com HTML/CSS/JS/GSAP determinístico (motion graphics, tipografia cinética, gráficos animados, legendas dinâmicas, transições cinematográficas), enquanto Blender, Skia/Konva, FFmpeg, ComfyUI, Provider Gateway e ReaVideo continuam disponíveis e podem ser combinados.

## Contrato de composição

- `index.html` é a entrada; cada cena é uma subcomposição em `compositions/<scene>.html` montada com `data-composition-src`.
- Raiz: `data-composition-id="main"`, `data-start`, `data-duration`, `data-width`, `data-height`.
- Elementos temporizados: `class="clip"`, `data-start`, `data-duration`, `data-track-index`; papéis úteis: `data-hf-role="headline|body|cta|logo|caption"`.
- Timeline GSAP **pausada** registrada em `window.__timelines["<sceneId>"] = tl`; use **GSAP local** em `assets/vendor/gsap.min.js` (nunca CDN).
- Render determinístico: sem `Date.now()`, `Math.random()` sem semente, rede, storage ou APIs do navegador fora do permitido.
- A **fonte de verdade** da timeline é o HTML/CSS/JS. A timeline/OTIO devolvidos pelas ferramentas são derivados (não convertem tweens GSAP nem expandem subcomposições).

## Quando usar (roteamento)

- Use HyperFrames para: anúncio animado, institucional multicena, apresentação de produto com motion graphics, tipografia cinética, explicador, gráfico/dados animados, legendas animadas queimadas, lower-thirds, conteúdo social vertical.
- Prefira Blender para 3D fotorrealista/PBR e animação de objeto; Skia/Scene Graph para peças estáticas com tipografia medida e auditoria; FFmpeg para montagem/áudio; ReaVideo para analisar referência audiovisual.
- Combine motores por cena: por exemplo, render 3D no Blender → PNG aprovado na biblioteca → cena HyperFrames com esse ativo; copy/headline gerada por LLM via Provider Gateway; orientação técnica por `referenceAnalysisId` do ReaVideo.
- Se o componente `hyperframes` não estiver instalado, o plano deve declarar a limitação e o fallback explícito para Studio+FFmpeg; nunca finja ter renderizado com HyperFrames. Instalação exige autorização (`creative_components_install` com `authorize: true`, ~650 MB).

## Ferramentas nativas (`squadia.creative-engine:`)

- `creative_hyperframes_create` — cria a composição original (prompt/brief, `scenes`, `html/files`, `components` do Registry, ativos aprovados, `referenceAnalysisId`). Persiste no Creative Studio versionado.
- `creative_hyperframes_edit` — edição incremental por instrução em linguagem natural e/ou operações estruturadas; preserva o que não mudou, cria nova versão.
- `creative_hyperframes_preview` — snapshots representativos + URL embed do player local.
- `creative_hyperframes_render` — MP4/WebM/MOV/GIF/PNG-sequence com lint, snapshot, consistência preview × render e registro de artefato/ativo.
- `creative_hyperframes_validate` — sandbox + lint + check Chromium + snapshots + revisão visual; só `ok=true` com todos os gates aprovados.
- `creative_hyperframes_snapshot` — frames em tempos/faixas e contact sheet.
- `creative_hyperframes_timeline` — timeline derivada (e OTIO opcional, com limitações).
- `creative_hyperframes_catalog_search` — busca offline no Registry curado instalado.
- `creative_hyperframes_export` — ZIP editável com fontes, GSAP local, ativos autorizados e avisos de licença.

## Ciclo de qualidade obrigatório

**Planejar → compor → validar (sandbox/lint/check) → capturar frames → revisão visual → refinar → renderizar → validar consistência/artefato final.**

1. Leia briefing, brand kit (`creative_brand_get`), biblioteca aprovada e referência ReaVideo quando houver.
2. Gere a composição com cenas intencionais (não repita layout/gradiente genérico; um foco por cena; contraste e hierarquia reais).
3. Valide antes de renderizar; `check` com erros bloqueia a entrega. Avisos (`line_unread`, `outside_safe_zone`, `audio_none`) devem ser reduzidos/entendidos e reportados, não escondidos.
4. Ajuste com `creative_hyperframes_edit` ou nova composição; mantenha versão anterior para rollback. Máximo prático de 3–4 iterações.
5. Renderize, confirme `previewConsistency.passed` (limiar 85%), `probeMedia` e registre/entregue o artefato real via Artifact Manager.
6. Se multimodal/OCR não estiver disponível (`methods.multimodal === "unavailable"`), diga que a revisão foi determinística/pixels + scene graph; nunca alegue revisão multimodal sem provedor de visão configurado.

## Segurança e conformidade (inegociável)

- Código executável é bloqueado se contiver: scripts/CSS/mídia remotos, `fetch`/XHR/WebSocket/beacon, `require`/APIs Node, `eval`/`new Function`, `__TAURI__`, `window.parent/top/opener`, `localStorage`/`cookie`/`credentials`, `<iframe>`, `<base>`, `javascript:`. Não tente contornar: o gate é intencional.
- Render roda offline (rede restrita), sem segredos e com telemetria desligada; preview usa cookie restrito + CSP. Não peça acesso à bridge Tauri nem armazenamento do navegador.
- Use somente ativos aprovados da biblioteca no escopo empresa/cliente/campanha. Não use ativo arquivado nem de outro cliente/campanha.
- ReaVideo orienta **técnica** (ritmo, transições, câmera, luz); conteúdo/copy/ativos devem ser originais. Nunca copie material protegido.
- Licenças: fontes mapeadas devem ser OFL/licenciadas; GSAP é “Standard no charge” (não OSI) e consta no aviso do componente/ZIP; não embuta fonte proprietária desconhecida.
- Sem funcionalidades fictícias ou mocks como entrega: todo demo/entrega deve ter MP4/ZIP/relatório real ou a limitação explícita.

## Limitações conhecidas

- `win32-arm64` não é suportado (Chrome for Testing não publica chrome-headless-shell para Windows ARM64 na versão fixada). Execução real validada neste ambiente apenas em Linux x64.
- OTIO é derivado: importar de volta não reconstitui HTML/GSAP. Edite via `creative_hyperframes_edit`/Studio.
- Legibilidade/safe areas dependem do layout; legendas verticais podem gerar avisos de safe area de UI social — ajuste ou reporte.
- Geração de imagens exige provedor de imagem/ComfyUI configurado; o HyperFrames em si não é gerador fotorrealista.
