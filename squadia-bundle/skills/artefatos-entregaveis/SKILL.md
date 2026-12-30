---
name: artefatos-entregaveis
description: Padroniza como gerar, validar e anexar entregáveis reais (imagens, vídeos, áudios, PDFs, DOCX, PPTX, HTML/SVG, roteiros, relatórios) como artefatos versionados da tarefa no Paperclip, com nomenclatura e resumo no chat.
---

# Artefatos e Entregáveis

Toda entrega relevante (documento, roteiro, criativo, imagem, vídeo, narração, legenda, relatório, proposta, pesquisa, guia de marca) deve existir como **arquivo real anexado ao artefato da tarefa e registrado no Artifact Manager**, não apenas como texto no chat. Um caminho local no workspace não é visível para o usuário.

## Caminho preferido: Creative Engine 2.0

Quando as ferramentas `squadia.creative-engine:*` estiverem disponíveis, **use-as para produzir o arquivo final** (detalhes na skill `producao-multimidia`):

- **Criativos visuais (anúncio, post, carrossel, identidade visual, story/reel estático)**: jornada obrigatória `creative_art_direction` → `creative_generate_asset`/`creative_edit_asset` → `creative_scene_save` → `creative_scene_render` (`review: true`) → `creative_visual_review`/refinamento → `creative_scene_adapt` para outros formatos.
- **Vídeo/motion/VSL**: `creative_video_storyboard` → `creative_render_video_timeline` (keyframes/transições/legendas/narração sincronizada + revisão de frames). Legado: `creative_compose_video`, `creative_generate_motion_graphics`.
- **Imagem isolada/legado**: `creative_generate_image` (com `artDirectionId`/`brief`/`segment` usa o pipeline 2.0; templates são pontos de partida) ou `creative_edit_image`.
- **Voz/transcrição/legendas/áudio**: `creative_generate_voiceover`, `creative_transcribe_audio`, `creative_generate_subtitles`, `creative_mix_audio`.
- **Documentos (PDF/DOCX/HTML/MD)**: `creative_create_document`; **Apresentações (PPTX/PDF/PNG)**: `creative_create_presentation`; **HTML/SVG renderizado**: `creative_render`; **Conversão/compressão**: `creative_convert_file`.
- **Revisão de qualidade visual**: `creative_visual_review` (rubrica 0–100, limiar 85, evidências e falhas críticas) para imagens/SVG/vídeo renderizados. OCR/multimodal só quando `methods.multimodal === "vision"`.
- **Validação técnica**: `creative_validate_artifact` (dimensões, codecs, páginas, tamanho, idioma, checagens básicas).
- **Anexar arquivo já existente**: `creative_register_artifact`.

Essas ferramentas **anexam e versionam automaticamente** o arquivo na issue atual (work product `artifact` no Artifact Manager). Se retornarem `status: "running"` com `jobId`, aguarde com `creative_job_wait` antes de concluir.

## Fluxo obrigatório

1. **Gere o arquivo real** com nome claro e data (ex.: `vsl-<oferta>-<AAAA-MM-DD>.mp4`, `criativos-<campanha>-<AAAA-MM-DD>.png`, `proposta-<cliente>-<AAAA-MM-DD>.pdf`, `relatorio-<cliente>-<periodo>.pdf`).
2. **Para materiais visuais/vídeo, passe pelo gate de qualidade**: briefing → direção de arte → assets → composição → renderização → **revisão visual ≥ 85/100 sem falhas críticas** (ou itere com base em `criticalFailures`/`suggestions`; registre limitações se não houver provedor multimodal). Não confunda `creative_validate_artifact` (técnico) com qualidade estética.
3. **Valide tecnicamente** com `creative_validate_artifact` usando as expectativas do pedido (dimensões, proporção, duração, codecs, páginas, idioma, cores da marca). Se falhar, corrija e gere nova versão.
4. **Anexe/registre** o artefato final. Confirme no retorno que `attachmentId` está presente e que `attachmentStatus` é `attached`. Se o upload falhar, avise no chat com o erro e como corrigir. Para peças editáveis, inclua `sceneId`/`artDirectionId` e os assets usados.
5. **Aprovação** (quando entrega final, sensível, publicação ou gasto): use `creative_request_approval` com `artifactIds` e um prompt claro.
6. **Resuma no chat** apenas: resumo executivo (até 5 linhas), lista dos artefatos entregues (nome, tipo, versão, anexo) e 1 próximo passo claro.

## Fallback (quando o Creative Engine não estiver disponível)

1. **Crie o arquivo** no workspace da tarefa com nome claro e data.
2. **Anexe como artefato** usando `register_deliverable` (preferido em runs nativos) ou:
   `bash skills/paperclip/scripts/paperclip-upload-artifact.sh <arquivo> --title "<título>" --issue <issueId>`
3. **Nunca anexe** arquivos temporários, rascunhos ou segredos (tokens, chaves, `.env`).

## Formatos recomendados por tipo

- Documentos e roteiros: Markdown (`.md`) + PDF (`.pdf`) para envio; `.docx` quando o cliente for editar.
- Apresentações: `.pptx` + `.pdf` de preview.
- Templates visuais, landing pages e guias de marca: HTML/CSS autocontido e/ou PDF.
- Imagens finais: PNG/JPG/WebP/SVG em dimensões corretas por canal (1:1, 4:5, 9:16, 16:9).
- Vídeos: MP4 (H.264/AAC) com legendas SRT/VTT quando houver fala; WebM quando necessário.
- Áudios: MP3/WAV; transcrições TXT + SRT/VTT.
- Dados tabulares: CSV.

## Regras

- Um arquivo por entregável, com conteúdo completo e pronto para uso (sem placeholders `{{...}}`, `TODO` ou `Lorem ipsum`).
- Se o arquivo depender de aprovação interna (preço, garantia, verba), marque claramente `[VALIDAR INTERNAMENTE]` no ponto exato — em metadados/descrição, não em artefato visual final.
- Verifique se o arquivo foi realmente anexado antes de concluir a tarefa.
- Adapte a explicação ao perfil do usuário: explique o que é o arquivo e como usar em 1–2 linhas simples.

## Entrega com pipeline e biblioteca (3.0)

Entregas do pipeline `creative_production_run` chegam ao Artifact Manager com `pending_approval`, metadados de score/threshold/visualReviewId, projeto do estúdio, proveniência e limitações; só informe sucesso quando `status="succeeded"` e `result.delivered` existir. Ativos reutilizáveis (fotos de produto, logos, templates, modelos 3D, prompts/workflows) devem ser salvos/aprovados na biblioteca (`creative_asset_library_save/update`), com licença e proveniência explícitas; arquivos vindos de provedores externos entram como rascunho (`provider-terms`) e exigem aprovação antes de reuso oficial. O usuário pode revisar projeto, biblioteca e pipeline em `/studio`.

## Pacote de entrega: final + editável + sidecars + linhagem (3.2)

- **Artefato final**: sempre inclua o arquivo principal (PNG/JPEG/WebP/MP4/WebM) e confira `attachmentStatus: "attached"`/`attachmentId`. Para vídeos com fala/legendas, entregue também os artefatos auxiliares SRT/VTT retornados em `delivered.sidecars` (o pipeline os registra automaticamente quando há storyboard/legendas).
- **Projeto editável**: informe `studioProjectId` e como abrir/exportar. No Estúdio (`/studio` → Avançado) o projeto `squadia.studio.v1` pode ser exportado/importado em JSON, tem histórico de versões com restauração e, para vídeo, exibe a timeline de cenas do storyboard. Via agente, use `creative_studio_project_get/save/version` (`list`/`snapshot`/`restore`) e `creative_studio_otio_export`/`import` quando o cliente usar OpenTimelineIO; para cenas de vídeo, `metadata.storyboard` guarda o storyboard regenerável por cena.
- **Proveniência e linhagem**: em entregas geradas/derivadas, verifique `orchestrationPlan` (planejamento, tarefas, modo de vídeo), `editPlan`/`lineage` (run/projeto/artefato/versão base, operações, `changedLayers`, `preservedLayers`), `memory`/`referenceAssetIds` (referências usadas) e `visualReview.dimensions` (estética, composição, hierarquia, legibilidade, fidelidade, realismo, artefatos, consistência, continuidade temporal, técnico). Registre no resumo quando houver limitações (sem provedor de visão, narração indisponível, fallback local explícito, Blender ausente).
- **Versionamento e rollback**: cada entrega gera artefato versionado no Artifact Manager e versão do projeto no Studio; nunca sobrescreva a versão aprovada para “corrigir” — gere nova versão e preserve a anterior para restauração/comparação. Ajustes pedidos pelo cliente devem preferentialmente usar `creative_incremental_edit` (preserva camadas aprovadas e registra linhagem) em vez de recriar do zero.
- **Governança de entrega**: em produções com provedores pagos, anexe/resuma o consumo (`creative_provider_usage`: chamadas/custo/falhas por operação/modelo) e o orçamento autorizado. Em modo premium, só entregue com revisão multimodal efetiva (`methods.multimodal === "vision"`); se ficou `needs_revision` por `multimodal_review_unavailable`/`generative_provider_unavailable`, entregue o status pendente + próximo passo (configurar provedor/autorizar gasto) em vez de chamar de concluído. Nunca publique nem ative campanha sem aprovação explícita.


## Referências audiovisuais e relatórios (3.3 — ReaVideo)

- **Pacote de análise**: `creative_video_analyze`/`creative_video_decompose` persistam e registram como artefatos/ativos o `VIDEO.md` (videomd), `breakdown.json`, keyframes/storyboard, timeline, relatório Markdown/HTML, stems de áudio (quando aplicável) e metadados de proveniência. Cite no resumo os IDs/hashes e onde consultar (biblioteca/memória no escopo `clientId`/`campaignId`).
- **Planejamento e produção guiada**: `creative_video_plan` gera plano estruturado e prompts por cena; `creative_production_run` com `spec.referenceAnalysisId` entrega vídeo original + projeto editável + sidecars. `creative_storyboard_extract` entrega projeto Studio `.squadia.studio.v1` + `.otio` editável.
- **Comparação e revisão**: `creative_video_compare` gera relatório/artefato de comparação referência × entrega; anexe-o junto com `creative_visual_review` e declare limitações (`analysis.limitations`, `semantic.provider`/`methods.multimodal`). Evidências observadas e inferências com `confidence` devem permanecer distinguíveis no texto entregue.
- **Originalidade e direitos**: registre autorização (`authorizedUse`) e licença da referência; o material produzido deve ser original (técnicas, não copia de cena/música/marca/elenco). Nunca entregue o vídeo de referência como se fosse criação original.

## Entregáveis HyperFrames (3.4)

- **Pacote de entrega**: MP4/WebM/MOV/GIF/PNG-sequence registrado no Artifact Manager e na biblioteca (quando aprovado), ZIP editável de `creative_hyperframes_export` (contém `source/` com HTML/CSS/JS, subcomposições, GSAP local, ativos e `hyperframes.json`/`meta.json`/`README.md`/`THIRD_PARTY_NOTICES.md`), relatório JSON de `creative_hyperframes_validate`, snapshots/contact sheets e `previewConsistency`.
- **Versões e rollback**: projetos HyperFrames vivem em `creative_studio_projects`/`creative_studio_versions` com `metadata.hyperframes` e `metadata.hyperframesTimeline`; cada `creative_hyperframes_edit` gera nova versão (use restauração/versões do Studio). Não sobrescreva a versão aprovada.
- **Transparência técnica**: informe `hyperframesProjectId`, `sourceHash`, `engine: "hyperframes"`, `previewConsistency.similarityPct`, score/dimensões da revisão, versões fixas do runtime e limitações (avisos de check, multimodal indisponível, OTIO derivado, plataforma não suportada). O ZIP exportado valida offline pela CLI gerenciada (`lint`/`snapshot`) — se possível, anexe essa evidência.
- **Licenças**: mantenha `THIRD_PARTY_NOTICES.md` no ZIP e cite HyperFrames (Apache-2.0), Node.js (MIT), Chromium (BSD-style), GSAP 3.15.0 (Standard no-charge) e Registry curado no commit fixo. Ativos de terceiros só com licença registrada.

## Publicação automática no Artifacts (Creative Studio)

- **Tudo que é criado no Estúdio Criativo aparece em Artefatos**: o plugin publica automaticamente cada artefato registrado no Artifact Manager (imagens, vídeos MP4/WebM/MOV, ZIPs editáveis, relatórios JSON/MD, snapshots, análises ReaVideo, assets gerados) no grupo **Estúdio Criativo — Artefatos** (issue de origem `plugin:squadia.creative-engine`, status backlog) da página **Artefatos** (`/artifacts`), com download/visualização. Quando há uma issue/tarefa (ex.: delegação do CEO), o artefato também é anexado à própria tarefa.
- **Sem ida manual ao Studio**: as 87 ferramentas `creative_*` estão liberadas para todos os agentes na conexão `SquadIA Creative Engine (agentes)`, incluindo HyperFrames, Blender, ReaVideo, Gateway, biblioteca e memória. O especialista deve executar a tarefa delegada diretamente por ferramentas e entregar o arquivo real; o usuário não precisa abrir `/studio`.


## Artefatos 3D

- Renders 3D (`creative_3d_scene_render`), frames de prévia (`creative_3d_scene_preview`), relatórios (`creative_3d_scene_validate`) e exports ZIP/GLB/JSON/HTML (`creative_3d_scene_export`) são registrados automaticamente no Artifact Manager e publicados no hub "Estúdio Criativo — Artefatos" (visível em Artefatos).
- Salve também na biblioteca (`saveToLibrary`/`registerArtifact` padrão true) para reutilização e proveniência (SHA-256, versão do projeto, engine `threejs`, runtime Three.js).
