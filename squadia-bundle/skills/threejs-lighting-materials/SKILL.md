---
name: threejs-lighting-materials
description: Iluminação física, materiais PBR, shaders GLSL, ambientes/HDRI e pós-processamento no Three.js do SquadIA Creative Engine. Use para definir luz, sombras, metal/rugosidade, vidro/clearcoat, emissivos, rótulos, bloom/DOF/vinheta/grão e aparência premium consistente.
---

# Lighting and Materials — PBR, luz e pós-processamento

## Ferramentas

- `creative_3d_lighting_setup`: presets `studio`, `product`, `cinematic`, `soft`, `dramatic`, `rim`, `neon`, `outdoor`, `golden` ou lista `lights[]` (`directional`, `spot`, `point`, `ambient`, `hemisphere`; `color`, `intensity`, `position`, `target`, `angle`, `penumbra`, `distance`, `decay`, `castShadow`).
- `creative_3d_material_apply`: `materialId` ou `objectId`; propriedades `type` (`physical`/`standard`/`basic`/`shader`), `color`, `metalness`, `roughness`, `emissive`, `emissiveIntensity`, `transmission`, `thickness`, `ior`, `clearcoat`, `clearcoatRoughness`, `sheen`, `iridescence`, `opacity`, `side`, `map`/`normalMap`/... (ativos locais), `label` (rótulo canvas: `title`, `subtitle`, `footer`, `logoAsset`, `background`, `gradientTo`, `accent`, `textColor`), `vertexShader`/`fragmentShader`/`uniforms` (GLSL seguro).
- `creative_3d_environment_setup`: preset `studio`/`dark`/`light`/`neon`/`gradient`/`color`/`room`/`hdri`; `environment {type, background, skyColor, groundColor, intensity, fog, asset}`; HDRI `.hdr` equirretangular da biblioteca local.
- `creative_3d_effects_apply`: presets `clean`, `product`, `cinematic`, `film`, `neon`, `soft`, `none` ou `effects[]` (`bloom`, `dof`, `vignette`, `grain`, `chromatic`, `grade`).
- `creative_3d_scene_edit` (`instruction` como “deixe o produto dourado e metálico”, “iluminação cinematográfica”, “fundo #102030”, “tampa dourada”) ou `operations` (`set_material`, `set_lights`, `set_environment`, `set_effects`).

## Presets de iluminação (quando usar)

- `studio`: equilíbrio key/fill/rim para logo e cenas gerais.
- `product`: softbox + rim + accent — padrão para produto/embalagem.
- `cinematic`: key spot + rim colorido + luz prática + fill baixo — comerciais e drama.
- `soft`: baixo contraste, institucional/clean.
- `dramatic`: key spot forte, pouca luz ambiente — hero escuro.
- `rim`: contraluz forte para silhueta/borda.
- `neon`: pontos coloridos saturados + bloom — abstrato/VFX.
- `outdoor`/`golden`: luz solar direcional + céu + rebote quente.

## Materiais PBR (referência rápida)

| Superfície | metalness | roughness | Extras |
|---|---|---|---|
| Ouro/latão | 0.95–1.0 | 0.15–0.22 | `clearcoat` 0.3–0.5, `envMapIntensity` 1.2–1.3 |
| Plástico premium | 0.1–0.3 | 0.25–0.4 | `clearcoat` 0.6–0.85 |
| Fosco/matte | 0.0–0.1 | 0.6–0.8 | sem clearcoat |
| Vidro | 0.0–0.05 | 0.05–0.1 | `transmission` 0.8–0.9, `ior` 1.45, `thickness` 0.6 |
| Rótulo/impresso | 0.0 | 0.55–0.7 | `clearcoat` ≤ 0.15, `envMapIntensity` ≤ 0.5 (evita lavar o texto) |
| Emissivo/neon | 0.0–0.2 | 0.3 | `emissive` + `emissiveIntensity` 0.8–2.0 |

## Boas práticas

- Exposição (`render.exposure` ~0.98) + tone mapping ACES: se o rótulo “estourar”, reduza `clearcoat`/`envMapIntensity`/intensidade das luzes antes de baixar exposição global.
- Rótulos legíveis: material `physical` com `color:#ffffff`, `metalness:0`, `roughness:0.6`, `clearcoat:0.08`, `envMapIntensity:0.45` + `label` com fundo escuro, acento e texto de alto contraste; logo no topo.
- Sombras: `castShadow` em key/spot; `shadowMapSize` 1024–2048; `shadowBias` -0.0004; `floor` recebe sombra. Evite 2048 em cenas muito pesadas sem GPU.
- Ambiente: sem HDRI local, use gradiente local + `RoomEnvironment`/PMREM (IBL) com `environment.intensity` 0.35–0.55 para reflexos realistas sem lavar a cena.
- Shaders GLSL autores: apenas código seguro (verificado pela varredura); sem rede, DOM, `eval`, `fetch`, URLs ou APIs privilegiadas. Uniforms animam por tempo determinístico (`uTime`).
- Pós-processamento: `bloom` (threshold 0.86, strength 0.32–0.34 em presets clean), `dof` (foco na distância do hero), `vignette` (0.25–0.5), `grain` (0.04–0.07), `frame` só quando pedido. Em still 4K, considere reduzir DOF/bloom se o tempo de render for crítico.

## Verificação

- `creative_3d_scene_preview` para checar contraste/legibilidade do rótulo e overlay.
- `creative_3d_scene_validate` (contraste/lint/check + visual review) e `creative_3d_scene_render` com consistência.
- Sempre documente materiais/HDRI importados que perderam propriedades no caminho Blender → GLB → Three.js (ver limitações de interoperabilidade).
