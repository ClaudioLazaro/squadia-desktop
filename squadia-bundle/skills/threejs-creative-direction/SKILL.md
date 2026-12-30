---
name: threejs-creative-direction
description: Direção criativa para produções 3D no SquadIA (conceito, identidade, escolha de motor Three.js vs Blender vs Studio, orçamento de cena, consistência de campanha, revisão e entrega). Use ao planejar peças 3D, briefings, campanhas com múltiplos formatos ou decidir a stack de produção.
---

# Creative Direction — 3D no SquadIA

## Decisão de motor (orquestração)

- **Three.js** (camada 3D em tempo real): logo 3D, produto/embalagem 360°, mockups PBR, cena 3D em vídeo HyperFrames, dados 3D, VFX/shader, still de alta resolução, GLB interativo. Preview/edit local sem componente extra; render final usa HyperFrames (Chromium/FFmpeg).
- **Blender**: fotorrealismo, modelagem avançada, simulação física/fluidos, materiais complexos, render de produto fotorreal. Fluxo híbrido: **Blender → GLB → Three.js (tempo real/interatividade) → HyperFrames (overlay/áudio/vídeo) → FFmpeg → revisão visual**.
- **Studio/Skia + FFmpeg**: peças 2D determinísticas, tipografia, carrosséis, vídeo clássico.
- **HyperFrames puro**: motion graphics 2D/tipografia/dados sem necessidade de 3D.
- **Provider Gateway/ComfyUI**: imagens/vídeos generativos quando autorizados; nunca para redesenhar logo/embalagem/texto exato.
- Three.js **não é obrigatório**: escolha só quando 3D/tempo real agrega valor. Registre a justificativa e limitações.

## Da ideia à peça

1. **Conceito**: uma big idea clara; herói visual único; emoção e promessa alinhadas à oferta.
2. **Identidade**: paleta (brand kit ou `palette` explícita), tipografia (Poppins/Inter embutidas), logo oficial (`assets` role `logo`), textos obrigatórios. Nunca invente marca nem copie referências protegidas; ReaVideo orienta técnicas (ritmo/câmera/luz), não conteúdo.
3. **Orçamento de cena**: 5–12 objetos hero; instâncias (`instances`) para repetição; partículas ≤ 1800; sombras 1–2 luzes; efeitos 2–5 passes; 1–2 movimentos de câmera. Complexidade alta em software/SwiftShader custa tempo de render — meça com `benchmark`.
4. **Briefing estruturado**: `product`, `headline`, `subheadline`, `offer`, `callToAction`, `mandatoryText`/`legal`, `eyebrow`, `brandName`, `data` (para `data`), `palette`, `seed`, `motion`, `durationSeconds`, `kind`.
5. **Variações**: mude `seed`/`palette`/`motion`/`template` para explorar conceitos; evite templates repetitivos (“cara de template”): altere ângulo de câmera, luz, composição e overlay.
6. **Formatos**: 16:9 (`video`), 1:1 (`ad`), 9:16 (`story`); adapte câmera/overlay e valide cada formato (evite cortar produto/CTA).
7. **Revisão**: `creative_3d_scene_preview` (frames), `creative_3d_scene_validate` (segurança/lint/check/visual/benchmark/equivalência), revise contraste, hierarquia, fidelidade de marca e clareza do CTA.
8. **Entrega**: render final (vídeo/still) + ZIP editável + GLB (quando útil) + relatório/benchmark; tudo em Artefatos e biblioteca com proveniência e limitações explícitas.

## Critérios de qualidade

- Fidelidade à marca: logo/nome/paleta/textos corretos; nenhum artefato de IA sobre a marca.
- Hierarquia: hero domina; headline legível em 2 s; CTA claro; texto obrigatório visível.
- Cinematografia: FOV coerente, movimento suave, sem colisões/planos vazios, profundidade intencional.
- Materiais/luz: contraste suficiente, sem rótulo estourado ou cena escura demais; PBR coerente com a superfície.
- Técnico: preview × render ≥ 90% de similaridade; lint/check sem erros; orçamento de tempo conhecido (benchmark real).
- Governança: escopo de empresa/cliente/campanha; ativos da biblioteca; sem CDN/rede; sem APIs privilegiadas em shaders/scripts; determinismo (seed, sem relógio real).

## Comunicação com o usuário (AI-first)

- Fale em linguagem de negócio: o que a peça comunica, não jargão de shader.
- Ofereça 1–2 próximos passos objetivos (“gerar still 4K”, “trocar iluminação para cinematográfica”, “virar vertical 9:16”).
- Se o pedido for melhor resolvido em 2D/Blender, diga isso e use a ferramenta certa — não force Three.js.
