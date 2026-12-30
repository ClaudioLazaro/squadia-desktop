---
name: threejs-cinematography
description: Cinematografia 3D para cenas Three.js/HyperFrames no SquadIA Creative Engine (câmera, lentes, movimento, enquadramento, profundidade, composição e ritmo). Use para comerciais, institucionais, reveals de produto, ambientes e planos com movimento de câmera.
---

# Cinematografia 3D — câmera, lentes e movimento

## Ferramentas

- `creative_3d_camera_animate`: anima `position`, `target` (lookAt), `fov` com `from/to/fromTarget/toTarget`, `duration` e `easing` (`easeInOut`, `easeOut`, `easeIn`, `linear`, `backOut`, `sine`). Também define câmera estática (`from=to`) e `keepAnimation` conforme o caso.
- `creative_3d_scene_edit` (`operations` com `animate_camera`, `set_camera`, `update_object`) e `creative_3d_lighting_setup` para combinar movimento e luz.
- `creative_3d_effects_apply` (`cinematic` → bloom + DOF Bokeh + aberração cromática + vinheta + grão + grade).
- `creative_3d_scene_preview` em tempos-chave; `creative_3d_scene_render` com `checkPreviewConsistency`.

## Gramática de planos

- **Abertura (wide/establishing)**: câmera a ~1.3–1.5× da distância hero, FOV 34–38°, produto ocupa 25–35% do quadro; apresenta ambiente/luz. Ex.: `[6.8, 3.3, 9.8]`.
- **Desenvolvimento (push-in/medium)**: aproxima até ~0.65× da distância, altura levemente menor, alvo no centro do produto; revela rótulo/detalhes. Ex.: `[3.6, 2.4, 6.2]`.
- **Hero/close**: FOV 30–33° (comprime perspectiva, dá peso premium), produto 45–55% da altura; reserve para o CTA/oferta.
- **Órbita**: arco lateral de 60–180° em torno do alvo (`target` fixo, `radius` constante) — use para mostrar forma/volume; cuidado com rótulo saindo de vista em 360°.
- **Reveal de logo**: push-in frontal lento + pequena inclinação; anéis/partículas giram em eixo próprio; scale do emblema 0.72→1 com `backOut`.
- **Dolly + luz**: combine `camera position` com `light position` (sweep) e partículas; mantenha o alvo estável para evitar tontura.

## Regras técnicas

- Sempre anime `position` E `target` quando quiser enquadramento previsível; defina o alvo no centro do hero (ex.: `[0, 1.5, 0]`).
- FOV é propriedade da lente: 28–33° cinematográfico/premium, 34–38° produto, 40–48° ambiente amplo. Evite < 25° (distorção tipo teleobjetiva extrema) e > 55° (distorção de grande-angular).
- Use `easeOut` para aproximações que desaceleram no hero; `easeInOut` para órbitas; `linear` apenas para giros contínuos de objeto/turntable.
- Profundidade de campo (`dof`/`bokeh`): `focus` ≈ distância câmera→hero; `aperture` 0.0001–0.0002; `maxBlur` ≤ 0.012. Em stills de produto, mantenha o rótulo nítido.
- Câmera não atravessa geometria: valide distância mínima > 1.5× raio do hero e `near` 0.05.
- Duração: 6 s (reveal curto), 8 s (comercial/produto), 10 s (institucional); 2–3 movimentos por peça, não mais.
- Determinismo: keyframes apenas; proibido `performance.now`/`requestAnimationFrame` em código autoral da composição. O viewport interativo pode usar OrbitControls/RAF (fora da composição renderizada).

## Enquadramento e overlay

- Reserva de área: hero no centro/levemente à direita; headline/subtítulo em `bottom-left`, CTA em `bottom-right`, eyebrow em `top-left`. Nunca cubra o rótulo com texto.
- Em 9:16, aumente a distância da câmera (~1.25×) e prefira órbita/push vertical leve; headline em até 2 linhas.
- Em 1:1, centralize o hero e reduza o overlay a headline + CTA.

## Verificação

- Preview em 0.5 s (abertura), meio (desenvolvimento) e fim-0.3 s (hero/CTA).
- Validar `previewConsistency` ≥ 90% no render; conferir se a câmera não corta o produto em nenhum tempo.
- Documentar limitações de interpolação/lente (perspectiva padrão Three.js PerspectiveCamera; sem lentes físicas/distorção de filme).
