---
name: threejs-product-visualization
description: Visualização de produto e embalagem 3D no SquadIA Creative Engine (mockups PBR, giro 360°, rótulos fiéis à marca, stills de alta resolução, Blender → GLB → Three.js, comerciais de produto). Use para produto, packaging, rótulo, lançamento, vitrine e imagem publicitária.
---

# Product Visualization — produto e embalagem em 3D

Objetivo: apresentar produto/embalagem com aparência premium e **identidade preservada**, usando Three.js em tempo real quando a peça pede 3D programático/rotação/still de alta resolução, e Blender quando há necessidade de modelagem/simulação fotorrealista.

## Escolha da técnica

- **Produto/embalagem 3D programático** → templates `product`, `packaging`, `commercial` (`creative_3d_scene_create`) com `palette` da marca e `assets` (`role: "logo"`).
- **Modelo real feito no Blender** → exporte GLB 2.0 do Blender e importe com `creative_3d_model_import` (assetId ou source embutido). O modelo entra no estúdio com piso, pedestal, halo, luz de produto, DOF/bloom e turntable.
- **Peça 2D com foto real** → use o pipeline determinístico do Studio/Provider Gateway; 3D não é obrigatório.

## Regras de ouro para produto/embalagem

1. **Rótulo fiel**: texto, logo, oferta e obrigatoriedades vêm do briefing (`product`, `headline`, `subheadline`, `offer`, `callToAction`, `mandatoryText`) e do brand kit. Nunca invente logotipo/texto; nunca use IA generativa para redesenhar marca.
2. **Paleta**: use o brand kit ou passe `palette` explícita (primary/secondary/accent/background/surface/text/muted). O rótulo usa fundo escuro + acento + texto legível; verifique contraste.
3. **Giro 360°**: o template `packaging` aplica rotação linear 0→360° no grupo da embalagem quando o prompt menciona 360°/giro/turntable; para manter o rótulo visível em still, escolha um tempo em que a frente esteja voltada à câmera (ex.: t≈0.6–1.0 s em giro de 8 s) ou use animação de vai-e-vem.
4. **Produto no centro, rótulo frontal**: o material `*label` usa CanvasTexture (logo + título + subtítulo + rodapé + faixa de acento). Ajuste `label` via `creative_3d_material_apply` (`title`, `subtitle`, `footer`, `logoAsset`, `background`, `accent`, `textColor`).
5. **Materiais**: corpo com `clearcoat`/`roughness` coerentes (fosco 0.55–0.75, acetinado 0.3–0.45, brilho 0.15–0.25); metais (`metalness` 0.9–1.0, `roughness` 0.15–0.22); vidro com `transmission` 0.8–0.9, `ior` 1.45–1.5.
6. **Luz de produto**: `product` (key softbox + fill + rim + accent) ou `studio`; para comercial cinematográfico use `cinematic` (key spot + rim colorido + luz prática).
7. **Still de alta resolução**: `creative_3d_scene_render` com `mode: "still"`, `width/height` (ex.: 4096×4096 para anúncio quadrado; 4096×2304 para 16:9), `time` escolhido e `format: "png"` (ou webp/jpg). Salve em Artefatos + biblioteca.
8. **Vídeo**: `mode: "video"`, `format: "mp4"`, `quality: "standard"/"high"`, `fps: 30`, `checkPreviewConsistency: true`, `benchmark` quando solicitado.

## Fluxo de importação Blender → GLB → Three

1. Modele no Blender (unidades coerentes, origem no centro, escala realista, materiais Principled BSDF, sem modificadores destrutivos não aplicados). Exporte `glTF 2.0 (glb)` com modificadores aplicados.
2. `creative_3d_model_import` (`source` ou `assetId`): o tool valida glTF 2.0, rejeita recursos remotos/externos, extrai metadados (malhas/materiais/animações/extensões) e salva o GLB na biblioteca (`kind: "3d-model"`).
3. Ajuste `position`, `rotation`, `scale`, `materialOverride`, `spin`, `palette` e finalize com preview/render/export.

### Perdas conhecidas (documente quando relevantes)

- Blender → glTF/GLB → Three: modificadores procedurais, shaders proprietários, simulações (física/fluidos/partículas), luzes de área complexas, lentes físicas e materiais específicos de Cycles/EEVEE não são transportados.
- Three → GLB: shaders GLSL, pós-processamento, HDRI procedural, animações de luz/material/efeito, Points e overlay HTML/CSS/GSAP não são exportados.
- Draco/KTX2: suportados via decoders locais, mas preview embedado com CSP estrita pode bloquear WASM; prefira GLB não comprimido no fluxo local.

## Checklist de entrega

- [ ] Rótulo com logo/nome/oferta/obrigatoriedades legíveis e sem cortes.
- [ ] Paleta e tipografia coerentes com a marca; nenhum texto inventado.
- [ ] Preview em 2–3 tempos + still 4K (quando pedido) + vídeo consistente (≥90% preview × render).
- [ ] Export ZIP editável (e GLB quando o modelo precisar ir para outra ferramenta).
- [ ] Evidências registradas no Artifact Manager/Artefatos e limitações explícitas.
