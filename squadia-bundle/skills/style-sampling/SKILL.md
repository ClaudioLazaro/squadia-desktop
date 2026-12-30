---
name: style-sampling
description: Amostragem de estilo para produções SquadIA — extrai paleta, tipografia, ritmo, composição e tokens visuais de brand kit, memória criativa e referências autorizadas, e aplica consistentemente em HyperFrames, Studio, Blender e pipeline sem copiar obras de terceiros. Use para “deixar no estilo da marca/referência aprovada”.
---

# Style Sampling — estilo consistente e original

“Estilo” no SquadIA é um conjunto de **decisões visuais e de motion** mensuráveis e reutilizáveis — não uma cópia de peça de terceiros. Esta skill define como amostrar, versionar e aplicar estilo em qualquer motor (HyperFrames, Studio/Skia, Blender, FFmpeg, Provider Gateway).

## Fontes de estilo (em ordem de autoridade)

1. **Brand kit do cliente** (`creative_brand_get`/`creative_brand_set`): paleta, fontes, logo, tom e restrições. Sempre prevalece. Se não existir, crie a partir do contexto/identidade aprovada — nunca aplique a estética da SquadIA a um cliente.
2. **Memória criativa** (`creative_memory_save/list/get/update`): tokens de estilo, paleta, tipografia, continuidade, referências aprovadas com escopo empresa/cliente/campanha. Compartilhamento só explícito.
3. **Referência audiovisual ReaVideo** (`referenceAnalysisId` + `VIDEO.md`/`knowledge`): ritmo, transições, câmera, luz, composição — usados como **técnica**, nunca como conteúdo.
4. **Ativos/moodboards aprovados da biblioteca**: amostre deles paleta/contraste/textura, não reutilize peça protegida sem licença.

## O que amostrar (e registrar)

- **Paleta**: primária, secundária, acento, fundo, superfície, texto, muted; contraste AA/AAA; modo claro/escuro. Heurística segura: extrair do brand kit/memória quando existir; de imagens aprovadas usar clustering por área/dominância com validação de contraste.
- **Tipografia**: famílias licenciadas (OFL embarcadas ou do cliente), escala (título/eyebrow/corpo/CTA), peso, tracking, line-height. Respeite o mapa do HyperFrames (Inter, Poppins, Playfair Display, League Gothic, Open Sans, etc.) e nunca use fonte proprietária desconhecida.
- **Layout/composição**: grid, margens/safe area, alinhamento, densidade, hierarquia, uso de imagem/3D vs. tipografia, motivo gráfico.
- **Motion**: ritmo (calmo/dinâmico/cinematográfico/corporativo/divertido), durações de entrada/saída, easing, stagger, transições (fade/zoom/slide/wipe/cut), intensidade de movimento e respeito a reduced-motion/legibilidade.
- **Áudio** (quando houver): BPM/energia, sync de cortes, presença de narração/música — sem copiar faixas.
- **Tokens persistentes**: grave paleta/fontes/estilo no brand kit ou memória (`promptTokens`, `styleTokens`) para continuidade entre peças e campanhas.

## Aplicação por motor

- **HyperFrames**: passe `palette`, `fonts`, `motion`, `components` e `referenceGuidance` (via `referenceAnalysisId`); o gerador aplica tokens na composição, e a revisão visual mede marca/brief/consistência. Ajsute contraste/texto mínimo e valide com `creative_hyperframes_validate`.
- **Studio/Scene Graph**: `artDirectionId`/brand kit/`applyMemoryStyleToBrand`; preserva fontes e paleta do cliente. Use `creative_visual_review` para confirmar fidelidade de marca.
- **Blender**: cores de material/luz derivadas da paleta do cliente; `creative_blender_render` gera ativo original, não cópia.
- **Provider Gateway/ComfyUI**: prompts de estilo derivados de tokens aprovados, sem nomes de artistas vivos ou marcas de terceiros; imagens nunca imitam embalagem/logo protegido.
- **Edição incremental**: ao mudar estilo, preserve o restante (`creative_hyperframes_edit`/`creative_incremental_edit`) e registre `changed`/`preserved`.

## Regras e limites

- **Originalidade**: não reproduza obra, personagem, música, layout assinatura ou identidade visual de terceiros; “no estilo de” significa aplicar princípios (paleta, ritmo, tipografia, composição), não clonar.
- **Consistência com função**: estilo não vence legibilidade, contraste, safe area ou mensagem do briefing. Se o estilo amostrado reduzir leitura, adapte e registre a decisão.
- **Acessibilidade**: mantenha contraste para texto, tamanho mínimo legível e um foco claro por cena; em legendas verticais evite áreas de UI social e cubra texto com elementos decorativos.
- **Escopo**: memória/ativos de outro cliente/campanha não entram sem compartilhamento explícito; valide `clientId`/`campaignId`.
- **Evidência**: sempre que amostrar de referência, registre a fonte (`referenceAnalysisId`/asset/memory id) nas limitações ou metadados; nunca invente uma amostragem que não foi feita.
- **Sem mocks**: tokens aplicados devem aparecer no artefato real renderizado e, quando possível, confirmados por revisão visual/pixels.
