---
name: threejs-motion-designer
description: Motion design 3D e sincronização 2D/3D em composições HyperFrames + Three.js no SquadIA Creative Engine (timeline GSAP pausada, seek determinístico, ritmo, transições, overlay HTML/CSS, export e render). Use para animar cenas 3D, logos, produtos, dados e VFX com movimento cinematográfico consistente entre preview e render.
---

# Motion Designer — 3D sincronizado a HyperFrames

O Three.js no SquadIA não usa relógio real: cada frame é definido por `seek(t)` sobre uma timeline GSAP pausada registrada em `window.__timelines["main"]`. Overlay HTML/CSS e canvas WebGL2 compartilham o mesmo tempo, garantindo preview = render.

## Ferramentas

- `creative_3d_scene_create` (`motion`: `calm`, `dynamic`, `cinematic`, `playful`, `corporate`, `smooth`; `durationSeconds`, `kind`).
- `creative_3d_scene_edit` com `operations`:
  - `add_animation` / `set_animation` / `remove_animation` (alvos `object`, `camera`, `light`, `material`, `effect`; propriedades `position`, `rotation`, `scale`, `fov`, `target`, `intensity`, `color`, `emissiveIntensity`, `strength`, etc.).
  - `animate_camera` (dolly, órbita, reveal, fov), `set_overlay`, `set_duration`.
- `creative_3d_camera_animate`, `creative_3d_effects_apply`.
- `creative_3d_scene_render` (`mp4`, `checkPreviewConsistency`), `creative_3d_scene_preview`, `creative_3d_scene_export`.

## Ritmo e coreografia

- **Reveal (0–25%)**: assentar câmera e luz; logo/produto entra com escala (`scale` 0.72→1, easing `backOut`) ou rotação suave. Overlay headline entra em ~0.4–0.6 s.
- **Desenvolvimento (25–75%)**: movimento contínuo principal — turntable 360° linear no grupo do produto/embalagem, órbita de câmera em arco, luz varrendo, partículas derivando, barras crescendo (template `data` com `scale` Y em `backOut`).
- **Fechamento (75–100%)**: câmera desacelera, CTA entra a ~60–65% da duração e permanece até o fim; headline/subtítulo permanecem legíveis (evite janelas curtas demais).
- Duração: 6 s para logo/still animado curto, 7–8 s para embalagem/produto, 8–10 s para comercial, 7 s para dados. Ajuste com `set_duration` e mantenha keyframes dentro da duração.

## Sincronização 2D/3D

- O canvas ocupa o quadro inteiro; o overlay HTML/CSS usa grupos por posição (`bottom-left`, `top-left`, `bottom-right`) para nunca sobrepor textos. Headline + subtítulo + métrica empilham no mesmo grupo.
- Use o canvas como palco e o HTML como camada de marca/tipografia/CTA — nunca tente desenhar texto longo em texturas 3D.
- Movimento de câmera e de objeto devem complementar, não competir: se o produto gira 360°, use câmera com push-in suave; se a câmera orbita, mantenha o produto estável.
- Transições: no template `commercial`, combine movimento de câmera com sweep de luz e partículas; evite cortes secos sem motivo.

## Determinismo (obrigatório)

- Proibido em código autoral da composição: `Math.random`, `Date.now`, `new Date()`, `performance.now`, `requestAnimationFrame`, timers e relógio real. Use `seed` e o PRNG determinístico do runtime.
- Animações são keyframes avaliados por tempo (`easeInOut`, `linear`, `easeOut`, `easeIn`, `backOut`, `sine`). O runtime ignora animações internas de clipes glTF; recrie o movimento com `add_animation`.
- Overlay usa `tl.fromTo`/`tl.to` em seletores literais estáveis; o canvas é sincronizado por `tl.time/seek/progress` (somente setters disparam render; getters não renderizam).
- Efeitos como grão de filme e `uTime` de shaders são atualizados por tempo determinístico.

## Verificação

1. `creative_3d_scene_preview` em 2–3 tempos (início/meio/fim) para checar entrada, clímax e CTA.
2. `creative_3d_scene_validate` (lint/check HyperFrames, snapshots, revisão visual, equivalência preview × render).
3. `creative_3d_scene_render` com `checkPreviewConsistency: true` (similaridade ≥ 90%); guarde o benchmark (`benchmark: true`) quando precisar comparar custo/tempo.
4. Exporte o ZIP editável (`creative_3d_scene_export`, `format: "zip"`) para arquivar a fonte (scene3d.json + HTML/CSS/GSAP + runtime + ativos).
