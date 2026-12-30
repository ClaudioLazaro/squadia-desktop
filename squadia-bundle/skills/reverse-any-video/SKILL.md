---
name: reverse-any-video
description: Engenharia reversa audiovisual autorizada com ReaVideo no SquadIA — decompõe um vídeo de referência em VIDEO.md, breakdown.json, storyboard, keyframes, câmera, áudio, transições e técnicas, e alimenta produções originais (HyperFrames, pipeline, Studio) guiadas por referenceAnalysisId. Use para entender “por que esse vídeo funciona” e recriar a técnica com conteúdo original.
---

# Reverse Any Video — técnica sim, cópia não

Esta skill adapta o fluxo de análise de vídeo do ReaVideo ao SquadIA. O objetivo é extrair **conhecimento técnico e estrutural** de um vídeo autorizado e transformá-lo em uma produção **original**, sem plagiar cenas, roteiro, música, marca ou ativos protegidos.

## Ferramentas (SquadIA Creative Engine)

- `creative_video_analyze` / `creative_video_decompose` — análise local determinística (metadados, cenas, keyframes, OCR/textos em tela, enquadramento, luz, áudio/stems, ritmo) e pacote com `VIDEO.md` (formato aberto videomd), `breakdown.json`, storyboard e relatório.
- `creative_video_reference_import` — importa a referência para um projeto de produção com escopo e proveniência.
- `creative_video_plan` — gera plano de produção original guiado pela análise (copy/prompts/ativos novos para o briefing do cliente).
- `creative_storyboard_extract` — extrai storyboard editável (Studio + OTIO) a partir da análise.
- `creative_camera_analyze` — relatório de câmera/enquadramento.
- `creative_audio_separate` — separa stems (voz/música/efeitos) para estudo técnico; não reutilize faixas protegidas na entrega.
- `creative_video_compare` — compara a referência com uma criação entregue (determinístico).
- `creative_video_analyze` aceita `useGateway: true`/provedor de visão configurado para enriquecimento multimodal; sem provedor, declara `multimodal: unavailable` e mantém análise local. Nunca alegue análise multimodal sem provedor.

## Fluxo recomendado

1. **Autorização e escopo**: confirme que o usuário tem direito de analisar o vídeo. Faça upload pelo fluxo autorizado (`POST /api/squadia/creative/assets` com `kind: "video"`/referência) e registre cliente/campanha. ReaVideo valida empresa/cliente/campanha e status.
2. **Analisar**: chame `creative_video_analyze` (ou UI `/studio` → “Referência audiovisual”); aguarde conclusão e leia o `VIDEO.md` por seções (evite despejar tudo no contexto). Confira `knowledge` (observado × inferido com confiança) e `limitations`.
3. **Interpretar**: identifique ritmo (BPM/cortes), estrutura de beats, transições, gramática de câmera/luz, tipografia/legendas, densidade de texto e técnicas de motion. Separe o que é **técnica reutilizável** do que é **conteúdo protegido** (narrativa, letra, marca, imagens, trilha).
4. **Planejar produção original**: use `creative_video_plan`/`/creative/produce` com `referenceAnalysisId` + briefing/brand kit do cliente. O pipeline/gerador reescreve copy e ativos; a referência orienta apenas técnica, com aviso de IP nas limitações.
5. **Produzir e validar**: escolha o motor adequado (HyperFrames para motion programático; Blender/3D; Studio/Skia; Provider Gateway para assets) e rode o ciclo de revisão (score ≥ 85, zero falhas críticas; check/lint no HyperFrames).
6. **Comparar**: `creative_video_compare` para métricas estruturais referência × entrega; use como diagnóstico, não como meta de cópia.
7. **Entregar com transparência**: inclua `referenceAnalysisId`, limitações (determinístico vs multimodal) e confirme que nenhum ativo/áudio/copy da referência foi copiado.

## Regras de propriedade intelectual e segurança

- **Proibido** copiar cenas, roteiro, locução, música, fontes protegidas ou identidade visual de terceiros para a entrega. A referência é insumo de técnica.
- Não burle escopo: análise de outro cliente/campanha não pode orientar produção fora do escopo (bloqueio 403/404/409).
- Não use o vídeo de referência como ativo final sem autorização explícita de direitos; para ReaVideo, o vídeo precisa ser autorizado.
- Componente ReaVideo é opcional e requer autorização de instalação (~720 MB); se ausente, informe a limitação e não finja análise.
- Segredos/credenciais nunca aparecem em prompts, análise ou artefatos; multimodal via Provider Gateway segue governança de custo/uso.
- Se a análise falhar ou tiver baixa confiança, reporte `limitations`/`confidence` e peça nova referência ou configuração de visão — sem inventar conclusões.
