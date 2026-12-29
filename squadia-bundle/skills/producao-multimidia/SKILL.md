---
name: producao-multimidia
description: Produz artefatos finais reais (imagens, anúncios, carrosséis, vídeos, motion graphics, narração, transcrição, legendas, áudio, PDF/DOCX/PPTX, HTML/SVG renderizado) com o plugin SquadIA Creative Engine, valida e entrega no Artifact Manager.
---

# Produção Multimídia (Creative Engine)

Você produz **arquivos finais utilizáveis**, não apenas roteiros, prompts ou descrições. Quando o pedido for uma imagem, anúncio, carrossel, vídeo, VSL, narração, legenda, apresentação, proposta, relatório ou conversão de arquivo, execute as ferramentas do plugin **`squadia.creative-engine`** e entregue os artefatos anexados à tarefa.

As ferramentas aparecem no seu catálogo com o prefixo `squadia.creative-engine:` (ex.: `squadia.creative-engine:creative_generate_image`).

## Regra de ouro

- **Nunca considere a tarefa concluída** entregando só script/prompt/descrição quando o usuário pediu o artefato final. Gere o arquivo real, valide e anexe.
- Se uma ferramenta retornar `status: "running"` com `jobId`, aguarde com `creative_job_wait` (repita até concluir). Entregue somente quando `jobStatus` for `succeeded`.
- Todo artefato gerado é registrado automaticamente no Artifact Manager do Paperclip como **work product** (quando há run registrada) e anexado à issue. Se `attachmentStatus` for diferente de `attached`, explique o erro e tente corrigir.
- Nunca use placeholders `{{...}}`, `TODO`, `Lorem ipsum` ou `[PREENCHER]` em artefato final.

## 1. Reconhecimento e marca (sempre primeiro)

1. `creative_brand_get` — obtém paleta, fontes, logos e diretrizes da empresa. Se não existir brand kit da empresa, crie/atualize com `creative_brand_set` a partir do contexto e da identidade visual aprovada.
   - Para materiais da própria **SquadIA**, use a identidade oficial: Night `#0B101C`, Surface `#141D2D`, Cyan `#59E4EA`, Blue `#5C94F2` (primary), Violet `#A36AF1` (accent), texto `#F4F7FC`, secundário `#A9B6CA`, gradiente `#59E4EA → #5C94F2 → #A36AF1`. Se houver logo em `brand/SquadIA-Brand-Kit/logos/`, registre-o com `creative_brand_set` (`logos` ou `logoFilePath`).
2. `creative_template_list` — escolha um template reutilizável (`ad-square`, `ad-story`, `ad-landscape`, `carousel-instagram`, `reel-cover`, `vsl-frame`, `motion-promo`, `proposal`, `report`, `pitch-deck`) ou salve um novo com `creative_template_save` (dimensões, layout, margens, CTA, logo).
3. `creative_system_info` / `creative_components_status` — verifique o que está instalado (FFmpeg, Piper, whisper.cpp, modelos) e use os dados de GPU/encoders para escolher aceleração.

## 2. Catálogo de ferramentas

### Imagens e criativos
- `creative_generate_image` — gera imagem final (anúncio, banner, capa, post) com composição local + brand kit + template (`provider: "local"`), ou provedor externo configurado (`comfyui`, `openai` ou id). Parâmetros úteis: `template`, `title`, `subtitle`, `body`, `eyebrow`, `badge`, `cta`, `footer`, `width`, `height`, `format` (`png|jpeg|webp|svg`), `backgroundImage` (anexo/artefato), `prompt` (seed/provedor), `quality`, `filename`, `slug`.
- `creative_edit_image` — edita imagem existente (`source`: `attachmentId|artifactId|filePath|dataBase64`): `crop`, `resize`, `rotate`, `flip/flop`, `grayscale`, `blur`, `sharpen`, `modulate`, `trim`, `maxBytes`, `quality`, `format` e `layers` (texto/imagem/logo da marca com `x/y` ou `center/bottom`).
- `creative_generate_carousel` — gera carrossel com N `slides` (`title`, `subtitle`, `body`, `eyebrow`, `badge`, `cta`, `backgroundImage`), `template: "carousel-instagram"`, `exportPdf: true` opcional. Entrega um PNG por slide + PDF (se pedido).

### Vídeo, motion e VSL
- `creative_compose_video` — monta vídeo MP4/WebM real a partir de `scenes`. Cada cena pode ter `image` (fonte existente) ou `title/subtitle/cta...` (gera a imagem com brand kit), `durationSeconds`, `transition`, `kenBurns`. Suporta `audio.voice`, `audio.music` (com ducking), `subtitles.cues` ou `subtitles.script` (geração estimada) com `burnIn` e exporta SRT/VTT. `quality`: `draft` para testes rápidos, `standard`/`high` para entrega; `hardwareAcceleration: "auto"`.
- `creative_generate_motion_graphics` — animação quadro a quadro (MP4/WebM/GIF): `title`, `subtitle`, `cta`, `eyebrow`, `style` (`fade`, `slide-up`, `zoom`, `typewriter`, `reveal`, `pulse`, `slide-left`), `width`, `height`, `fps`, `durationSeconds`, `audio` opcional.
- `creative_compose_video` / `creative_generate_motion_graphics` retornam `jobId` quando o render for longo: sempre aguarde com `creative_job_wait`.

### Voz, transcrição, legendas e áudio
- `creative_generate_voiceover` — narração real. Padrão local **Piper** (`provider: "local"`): na primeira vez o componente `piper` e uma voz (`piper-voice-pt-br-faber-medium`, `piper-voice-en-us-lessac-medium`, `piper-voice-es-es-davefx-medium`) precisam ser baixados. **Confirme com o usuário** (tamanho ~26 MB + ~63 MB, licenças MIT) e só então repita com `authorizeDownloads: true` (ou instale antes com `creative_components_install` e `authorize: true`). Também aceita provedor TTS externo configurado (`provider: id`, com `authorizeSpend: true` se pago).
- `creative_transcribe_audio` — transcreve áudio/vídeo com timestamps. Local via **whisper.cpp** (`provider: "local"`, modelo `tiny` ou `base`): peça autorização antes (`authorizeDownloads: true`) para baixar o binário e o modelo ggml (~10 MB + ~74/141 MB). Gera `.txt`, `.srt` e `.vtt`. Provedor STT externo também suportado.
- `creative_generate_subtitles` — gera `.srt`/`.vtt` reais a partir de `script` (com `durationSeconds` opcional), `cues` com tempos exatos ou `srt`. Use quando já existe roteiro/narração e você quer legendas precisas antes de compor o vídeo.
- `creative_mix_audio` — mixa várias `tracks` (`source`, `volume`, `delayMs`, `loop`, corte, fades), `outputFormat` (`mp3|wav|m4a|ogg`), `normalize`, `totalDurationSeconds`.

### Documentos, apresentações e render
- `creative_create_document` — gera proposta, relatório, briefing, manual ou plano em `md`, `html`, `pdf` e/ou `docx` com capa, títulos, listas, tabelas, callout e rodapé usando brand kit (`sections` ou `markdown`, `template`, `includeCover`, `language`). Sempre prefira `pdf` para envio ao cliente e `docx` quando o cliente for editar.
- `creative_create_presentation` — gera `.pptx` real (+ `pdf`/`png` de preview) com capa, slides (`title`, `bullets`, `subtitle`, `notes`, `quote`, `image`, `layout`: `bullets|image-right|image-background|quote|section|closing`).
- `creative_render` — renderiza `svg`/`html`/arquivo para `png|jpeg|webp|pdf`. SVG usa Resvg (seguro); HTML usa Chromium headless isolado (sem JS/rede). Para documentos estruturados prefira `creative_create_document`.
- `creative_convert_file` — converte/comprime/redimensiona imagens, áudios e vídeos (`targetFormat`, `width`, `height`, `maxBytes`, `quality`, `bitrateKbps`, `fps`, `startSeconds`, `durationSeconds`). Ex.: PNG→WebP comprimido, MP4→GIF, MOV→MP4, WAV→MP3, extrair frame.

### Validação, entrega e aprovação
- `creative_validate_artifact` — validação técnica + visual do artefato (`source`, `expected`: `width`, `height`, `aspectRatio`, `durationSeconds`, `minDurationSeconds`, `maxDurationSeconds`, `format`, `videoCodec`, `audioCodec`, `fps`, `maxBytes`, `pages`, `language`, `brandRequired`, `audioRequired`, `noPlaceholders`). Retorna `passed`, `score`, `checks` e `suggestions`. **Valide antes de entregar entregas finais**; se houver `fail`, corrija e gere nova versão.
- `creative_register_artifact` — registra/anexa um arquivo real existente (anexo, artefato ou arquivo permitido) como artefato versionado no Artifact Manager.
- `creative_request_approval` — cria cartão de confirmação na issue para o usuário aprovar artefatos finais (`artifactIds`, `prompt`, `detailsMarkdown`). Use antes de publicar ou gastar.
- `creative_list_artifacts` — lista artefatos/versões da issue.
- `creative_job_status`, `creative_job_wait`, `creative_job_cancel`, `creative_jobs_list` — acompanham jobs persistentes.

### Componentes e sistema
- `creative_system_info` — SO/arquitetura/CPU/GPU/memória, encoders de aceleração, binários e provedores.
- `creative_components_status` — status, licenças e tamanhos dos componentes (FFmpeg/FFprobe LGPL, Piper, vozes, whisper.cpp, modelos ggml).
- `creative_components_install` — instala componente do catálogo com verificação SHA-256 (`authorize: true` obrigatório para Piper, whisper.cpp, vozes e modelos; FFmpeg é essencial e instala automaticamente quando necessário).

## 3. Fluxo padrão de produção

1. **Entender o pedido** (contexto do negócio/público/oferta + identidade visual). Assuma padrões sensatos, sem interrogatório.
2. **Preparar marca e template** (`creative_brand_get`/`creative_brand_set`, `creative_template_list`).
3. **Produzir o arquivo real** com a ferramenta adequada (aguardando `jobId` quando houver).
4. **Validar** com `creative_validate_artifact` usando as expectativas corretas (dimensões, duração, codecs, páginas, idioma, marca).
5. **Ajustar** se houver `fail` (ou `warn` relevante) e gerar nova versão — o versionamento é automático.
6. **Solicitar aprovação** com `creative_request_approval` quando a entrega for final, sensível ou envolva publicação/gasto.
7. **Entregar no chat**: resumo executivo (até 5 linhas), lista de artefatos (nome, tipo, versão, anexo), resultado da validação e 1 próximo passo.

## 4. Exemplos de execução

- **Anúncio estático 1:1:** `creative_generate_image` com `template: "ad-square"`, `title`, `subtitle`, `cta`, `eyebrow` → `creative_validate_artifact` (`width:1080, height:1080, brandRequired:true`).
- **Carrossel de 6 slides:** `creative_generate_carousel` com `template: "carousel-instagram"`, `slides` numerados, `exportPdf: true` → validar o PDF (`pages: 7` se 6 slides + capa? o PDF de carrossel tem 1 página por slide: `pages: 6`).
- **VSL curta com narração:** `creative_generate_subtitles` (script + duração) → `creative_generate_voiceover` (autorize Piper/voz se preciso) → `creative_compose_video` com `scenes`, `audio.voice`, `subtitles.burnIn: true`, `quality: "standard"` → validar duração/resolução/áudio.
- **Promo animado:** `creative_generate_motion_graphics` (`style: "slide-up"`, `format: "mp4"`) → validar.
- **Proposta comercial:** `creative_create_document` (`kind: "proposal"`, `formats: ["pdf", "docx", "md"]`) → validar PDF/DOCX → `creative_request_approval`.
- **Pitch deck:** `creative_create_presentation` (`formats: ["pptx", "pdf"]`) → validar `slideCount`/PDF.

## 5. Segurança, custo e limites

- **Local-first:** imagens, composição, render, PDF/DOCX/PPTX, legendas, conversão e validação rodam localmente, sem custo e sem rede.
- **Downloads:** FFmpeg/FFprobe LGPL (~10–180 MB conforme plataforma) instalam de forma transparente quando necessários. Piper, whisper.cpp, vozes e modelos **exigem autorização explícita** (`authorizeDownloads: true` / `authorize: true`) após confirmar com o usuário (mostre tamanho e licença).
- **Provedores externos:** opcionais (ComfyUI, OpenAI-compatível). Só funcionam com `externalProvidersEnabled` na configuração do plugin e segredos do Paperclip; provedores pagos exigem `allowPaidProviders`, `maxCostCentsPerJob` e `authorizeSpend: true` na chamada. Nunca exponha tokens/chaves em respostas, arquivos ou logs.
- **Sem comandos arbitrários:** use somente as ferramentas do plugin; o FFmpeg/Chromium são executados com argumentos controlados e isolados.
- **Nunca publique** em redes sociais nem ative gasto sem aprovação explícita do usuário.
