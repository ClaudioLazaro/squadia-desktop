---
name: media-use
description: Uso governado de mídia nas produções SquadIA (biblioteca de ativos aprovados, brand kit, Provider Gateway local/remoto, Blender, Three.js, ReaVideo, HyperFrames, licenças e proveniência). Use antes de reutilizar imagem/vídeo/áudio/logo ou antes de gerar/importar mídia para uma composição.
---

# Media Use — mídia aprovada, licenciada e rastreável

Toda mídia usada numa produção SquadIA (imagem, vídeo, áudio, fonte, logo, modelo 3D, HTML/GSAP) deve ser **autorizada, rastreável e compatível com a licença**. Não há obrigatoriedade de nenhum serviço comercial: priorize ativos locais/aprovados e, quando precisar gerar, use o Provider Gateway configurado ou motores locais.

## Ordem de preferência

1. **Ativo aprovado da biblioteca (`creative_assets`)**: registre/upload via `creative_asset_library_*`/rota `/creative/assets`, com `kind`, `tags`, `clientId`, `campaignId`, `license`, `provenance`, `description`. Use somente `status: approved` (ou `draft` quando explicitamente permitido no projeto) e nunca `archived`.
2. **Brand kit oficial do cliente** (`creative_brand_get`/`set`): logos, símbolos, cores e fontes licenciadas. Para materiais da própria SquadIA, use `SquadIA-Brand-Kit/` (nunca recrie o logo).
3. **Ativo original gerado/gravado localmente**: Blender (`creative_blender_render/export`), Skia/Scene Graph (`creative_scene_render`), FFmpeg, Piper/whisper.cpp, HyperFrames (`creative_hyperframes_create/render`).
4. **Provider Gateway** (`creative_provider_capabilities`, `creative_media_generate`, `creative_generate_asset`): use somente provedor configurado e autorizado; provedores pagos exigem `allowPaidProviders`, `maxCostCentsPerJob` e `authorizeSpend: true`. Provedores OpenAI-compatíveis em loopback (ex.: llama.cpp/Ollama) podem operar sem segredo dedicado; trate como locais e registre uso em `creative_provider_usage`.
5. **ReaVideo** (`creative_video_*`): para analisar referência audiovisual autorizada e extrair conhecimento/técnica — não para copiar mídia de terceiros.

## Isolamento e escopo

- Ativos têm escopo `companyId` + `clientId`/`campaignId` opcionais. Um projeto só pode usar ativo do mesmo cliente/campanha (ou de escopo global nulo). Cross-client/cross-campaign é bloqueado (ex.: `hyperframes_cross_client_forbidden`/`hyperframes_cross_campaign_forbidden`).
- Referências ReaVideo também são validadas por escopo e status; não reutilize análise de outro cliente/campanha.
- Não inclua ativos de terceiros sem licença explícita; não use marcas/logos de terceiros sem autorização.

## Licenças e proveniência

- Registre sempre `license` (tipo, titular, uso comercial, atribuição, restrições) e `provenance` (ferramenta, provider, run/job, modelo, prompt quando aplicável).
- Conteúdo gerado por IA/ferramenta local: verifique termos do modelo/ferramenta (ex.: Blender GPL não contamina o render; Qwen Apache-2.0; GSAP Standard no-charge aparece no ZIP HyperFrames).
- Fontes: apenas famílias OFL embarcadas/licenciadas (`assets/fonts`, fontes do componente HyperFrames) ou fontes do cliente com licença comprovada. Nunca embuta fonte proprietária desconhecida.
- Mídia externa (vídeo/música/voz) só entra com autorização do usuário e registro de origem; ReaVideo exige vídeo autorizado.
- Exportações HyperFrames incluem `THIRD_PARTY_NOTICES.md`; preservações de licença fazem parte da entrega.

## Segurança de mídia executável

- HTML/JS/GSAP em HyperFrames passa pelo gate estático: sem CDN/`fetch`/`eval`/Tauri/iframe/storage. Mídia deve ser local e referenciada por caminho relativo (`assets/media/...`) ou data URI permitida.
- Nada de credenciais/tokens em HTML, prompt, arquivo de projeto ou ZIP exportado. Nunca imprima segredos em logs/respostas.
- Downloads pesados (componentes/modelos) exigem autorização explícita; não baixe modelos/pesos por conta própria em produção.

## Checklist antes de compor

- [ ] Ativo aprovado e no escopo certo?
- [ ] Licença/atribuição registrada?
- [ ] Dimensões/proporção e qualidade adequadas (sem upscale artificial mentiroso)?
- [ ] Texto/logo do cliente vêm do brand kit (não recriados)?
- [ ] Provedor pago autorizado e custo dentro do teto?
- [ ] Direitos de referência audiovisual respeitados (técnica, não cópia)?


## GLB/HDRI no Three.js

- Modelos GLB/glTF 2.0 e HDRI `.hdr` equirretangulares entram como ativos locais da biblioteca (`creative_3d_model_import` / `assets` com `assetId`); recursos remotos/externos são rejeitados e o preview roda sem rede (`connect-src 'none'`).
- Preserve proveniência e licença: modelos importados mantêm a licença de origem (confirme direitos antes de uso comercial); o tool registra SHA-256, metadados e limitações de fidelidade Blender ⇄ GLB ⇄ Three.
- GLBs comprimidos (Draco/KTX2) exigem decoders locais WASM e podem não funcionar em preview com CSP estrita; prefira GLB sem compressão no fluxo local.
