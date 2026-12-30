---
name: threejs-3d-artist
description: Direção de arte 3D e produção programática com Three.js no SquadIA Creative Engine (cenas PBR, geometria, hierarquia, materiais, luzes, câmera, animação, efeitos, preview, render, GLB e export editável). Use para logo 3D, produto 360°, embalagem, ambiente, dados 3D, VFX, still de alta resolução ou importar GLB do Blender.
---

# 3D Artist — Three.js no Creative Engine

Three.js é a camada 3D **em tempo real** (WebGL2) compartilhada entre o HyperFrames e o Creative Studio. Não é um editor independente nem obrigatório: use quando a peça ganha com 3D programático, interatividade, rotação 360°, PBR, shaders, partículas ou consistência determinística entre preview e render. Para fotorrealismo/simulação física avançada, combine com Blender (Blender → GLB → Three.js → HyperFrames → FFmpeg → revisão visual).

## Ferramentas (12)

- `creative_3d_scene_create`: cria cena `squadia.3d.scene.v1` + composição HTML/CSS/GSAP compatível com HyperFrames. Templates: `logo`, `product`, `commercial`, `packaging`, `environment`, `data`, `abstract`, `custom`. Parâmetros úteis: `brief`, `prompt`, `template`, `motion`, `palette`, `assets` (assetId/role logo), `data`, `seed`, `lightingPreset`, `effectsPreset`.
- `creative_3d_scene_edit`: edição incremental por `operations` ou `instruction` (linguagem natural). Nunca reconstrua a cena inteira.
- `creative_3d_model_import`: importa GLB/glTF 2.0 (assetId da biblioteca ou `source` embutido; até 10 MB por request HTTP no Studio — para modelos maiores salve na biblioteca e passe `assetId`). Registra metadados, SHA-256 e limitações de fidelidade.
- `creative_3d_material_apply`, `creative_3d_environment_setup`, `creative_3d_lighting_setup`, `creative_3d_camera_animate`, `creative_3d_effects_apply`: ajustes incrementais de aparência, atmosfera, luz, câmera e pós-processamento.
- `creative_3d_scene_preview`: frames PNG reais em Chromium/WebGL2 + `previewUrl`/`editorUrl`.
- `creative_3d_scene_render`: vídeo (mp4/webm/mov/gif) ou still de alta resolução (png/webp/jpg, até 7680 px), com consistência preview × render e benchmark opcional.
- `creative_3d_scene_export`: ZIP editável (scene3d.json + HTML + runtime Three.js + GSAP + ativos + licenças), GLB real (GLTFExporter), JSON ou HTML autocontido.
- `creative_3d_scene_validate`: schema, segurança, lint/check HyperFrames, snapshots, revisão visual, equivalência preview × composição de render e benchmark.

## Fluxo recomendado

1. Entenda o objetivo e escolha a técnica: produto/embalagem/logo/ambiente/dados/VFX ou modelo importado.
2. `creative_3d_scene_create` com briefing rico (produto, headline, oferta, CTA, texto obrigatório, `palette` da marca, ativos `logo`).
3. `creative_3d_scene_preview` e inspecione os frames (composição, legibilidade, identidade).
4. Ajustes incrementais: material → iluminação → câmera → efeitos → overlay. Cada chamada cria versão com rollback.
5. `creative_3d_scene_validate` (benchmark/consistência) antes de finalizar.
6. `creative_3d_scene_render` (vídeo ou still) e `creative_3d_scene_export` (ZIP/GLB).

## Composição espacial, perspectiva e profundidade

- Enquadramento: produto/logo no terço central; overlay em `bottom-left`/`top-left`/`bottom-right` sem cobrir o hero. Use `bottom-left` para headline+subtítulo e `bottom-right` para CTA.
- Perspectiva: FOV 33–38° para produto premium (menos distorção); 40–45° para ambientes amplos. Aproxime a câmera em vez de aumentar FOV para não deformar.
- Profundidade: piso + pedestal + backdrop/halo criam camadas; partículas e DOF suave separam planos. Evite saturar a cena: 5–12 objetos hero + instâncias/partículas.
- Escala: mantenha o produto entre 30–55% da altura do quadro; overlay não deve competir com o rótulo.
- Hierarquia de cena: use `group` para conjuntos que giram juntos (produto/embalagem) e `instances` para repetição eficiente (LOD/instancing).

## Originalidade e marca

- Nunca copie composições protegidas; referências ReaVideo orientam apenas ritmo/câmera/luz (técnicas). Gere geometria, materiais, textos e ritmo originais.
- Preserve identidade: paleta do brand kit ou `palette` explícita, logo oficial da biblioteca (`role: "logo"`), nome correto da marca e textos obrigatórios no rótulo/overlay. Verifique contraste e leitura em mobile.
- Ativos precisam existir na biblioteca da empresa com escopo compatível (cliente/campanha). Sem CDN/rede: tudo local e embutido.

## Limites e interoperabilidade

- GLB é a ponte Blender ↔ Three: preserva geometria, UVs, texturas PBR básicas e animações por clipes; perde modificadores procedurais, shaders proprietários, simulações, luzes de área complexas e lentes físicas avançadas.
- Three → GLB perde shaders GLSL, pós-processamento (bloom/DOF/vinheta/grão), HDRI procedural, animações de luz/material/efeito, partículas `Points` e overlay HTML/CSS/GSAP.
- GLBs com Draco/KTX2 exigem decoders locais WASM e política de CSP compatível; prefira GLB não comprimido para preview embutido e render local.
- Render depende do componente `hyperframes` (Chromium headless + FFmpeg); o viewport interativo da UI usa o runtime local `SquadiaThree`.
