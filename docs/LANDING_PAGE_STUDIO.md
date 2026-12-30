# Landing Page Intelligence & Website Builder (fb28)

Capacidade nativa do **SquadIA Desktop** para criar, editar, otimizar, exportar e publicar landing pages profissionais e orientadas à conversão, operada por agentes de IA e pela interface **Creative Studio → Landing Pages** (`/studio?tab=landing`).

A implementação **reutiliza a arquitetura existente** em vez de duplicá-la:

- **Plugin `squadia.creative-engine`** — projetos e versões no Creative Studio (`creative_studio_projects`/`creative_studio_versions`, `kind: "landing"`), fila persistente de jobs, Artifact Manager, Asset Library, Brand Kit, Creative Memory, Provider Gateway (visão multimodal opcional), componentes gerenciados e runtime Three.js local.
- **Chromium headless do componente HyperFrames** (`puppeteer-core` + `chrome-headless-shell`) para auditoria, screenshots e PDF reais. Nenhum binário novo é baixado para o Landing Engine.
- **Servidor Paperclip/SquadIA** — rotas autenticadas em `routes-studio.ts` (preview CSP-estrita, jobs e leitura de projetos) e rotas públicas em `landing-public.ts` (sites publicados localmente, leads e eventos).
- **Bundle `squadia-bundle/`** — novo agente `landing-page` e 10 skills especializadas, reaproveitando `identidade-visual`, `criativos-anuncios`, `artefatos-entregaveis`, `producao-multimidia`, `media-use`, `style-sampling` e `threejs-creative-direction`.

Nenhuma dependência npm nova foi adicionada (o BLAKE3 exigido pelo upload direto do Cloudflare Pages foi implementado em TypeScript puro e verificado contra `@noble/hashes`; o ZIP usa `fflate`, já presente). Nenhum serviço externo é obrigatório: o adaptador de publicação padrão é local e todo o ciclo funciona offline, exceto o envio de leads para webhooks configurados pelo cliente e publicações externas autorizadas.

## 1. Arquitetura

| Camada | Arquivo(s) | Responsabilidade |
| --- | --- | --- |
| Domínio / estratégia | `paperclip/packages/plugins/plugin-squadia-creative-engine/src/landing.ts` | Schema `squadia.landing.v1`, briefing → estratégia (objetivo, público/persona, proposta de valor, diferenciais, posicionamento, objeções, jornada, canal, identidade, referências), 7+ arquétipos com direções de arte distintas, conteúdo e copy, formulários, integrações, SEO, A/B, assets originais (planos SVG), edição incremental, parser de instruções em linguagem natural, guarda de claims, scanner de segurança e análise de referências. |
| Renderização | `src/landing-render.ts` | HTML5 semântico, CSS por arquétipo com tokens e fontes OFL locais (`@font-face`), JS vanilla CSP-safe (sem `eval`/`new Function`/`innerHTML`), formulários multi-etapas com consentimento/honeypot/UTMs/eventos, abas, filtros de cardápio, calculadora com parser aritmético seguro, A/B, 3D Three.js local, export React/Vite e Astro. |
| Qualidade | `src/landing-quality.ts` | Auditoria estática (SEO, acessibilidade, performance, conversão, conteúdo anti-slop, segurança, formulários, marca), script de métricas de navegador real (DOM, overflow, contraste WCAG, alvos de toque, imagens, peso, console), análise determinística de screenshots por pixels, testes funcionais de formulário em modo prévia, otimizador determinístico (auditar → corrigir → reavaliar) e relatório consolidado `squadia.landing.audit.v1`. |
| Exportação / publicação | `src/landing-publish.ts` | ZIP estático, HTML único, projeto React/Vite, projeto Astro, JSON canônico; adaptadores Cloudflare Pages (upload direto com BLAKE3 + manifest), Vercel v13, Netlify (ZIP), S3-compatível (SigV4), servidor próprio (ZIP via POST) e publicação local. |
| Orquestração | `src/engine.ts` (+ `studio.ts`, `constants.ts`, `worker.ts`, `manifest.ts`) | 10 tools `creative_landing_page_*`, jobs `landing.*`, geração e biblioteca de ativos, cena Three.js do palco 3D, sessões Chromium, registro de artefatos, distribuição/metadados no Studio. |
| API Paperclip | `server/src/routes/squadia/routes-studio.ts`, `landing-public.ts`, `index.ts` | Rotas de criação/edição/auditoria/otimização/render/export/publicação/A-B/referência, preview CSP-estrita com injeção de assets e cookie de preview, e rotas públicas de site publicado, leads e eventos (registradas antes do `sessionTokenGuard`). |
| UI | `ui/src/pages/squadia/LandingStudio.tsx`, `CreativeStudio.tsx`, `api/squadia.ts`, `i18n/squadia-text.ts`, `components/artifacts/LandingPagesArtifactsView.tsx`, `lib/open-external.ts` | Aba **Landing Pages** no Creative Studio: criação por linguagem natural, preview responsivo, editor de seções/tema/SEO/integrações, edição por IA, qualidade, versões/rollback/comparação, A/B, exportação e publicação; aba **Landing Pages** na barra de filtros de **Artifacts** e abertura no navegador padrão. |
| Componentes | `src/components.ts` | Readoção de runtime HyperFrames preservado em disco (ex.: após Master Reset, arquivos mantidos sem estado no banco) sem novo download, verificando binários e versões dos pacotes. |

### Modelo de dados

O documento-fonte é `squadia.landing.v1` (armazenado em `metadata.landing.document` do projeto de Studio `kind: "landing"`):

- `archetype`, `brandName`, `language`, `theme` (paleta, fontes, raios, densidade, movimento, dark), `artDirection` (id, nome, mood, layout, tipografia, movimento, imagética, plataformas de referência, política de originalidade), `strategy` (objetivo, campanha, público, persona, produto, oferta, proposta de valor, posicionamento, diferenciais, objeções, jornada, conversão, narrativa, arquitetura de informação, princípios de CRO, referências, premissas), `sections` (tipo/variante/props), `forms`, `integrations`, `abTests`, `seo`, `assets`, `settings`, `scene3d` (opcional), `contact` (opcional), `sourceHash`.
- `metadata.landing` guarda `schema: squadia.landing.project.v1`, `document`, `files {index.html, styles.css, app.js}`, `sourceHash`, `previewMode`, `publication`, `lastAudit`, `lastRender`.
- Cada mutação (criar, editar, rollback, A/B, otimização) cria uma **nova versão** no histórico do Creative Studio; auditoria/render/publicação atualizam apenas metadados.

### Os 7 arquétipos (direções de arte próprias)

| Arquétipo | Direção de arte | Arquitetura e conversão |
| --- | --- | --- |
| `saas` | **Swiss Product Grid** | Grid suíço, mock de produto em HTML/CSS, abas de demonstração, calculadora de retrabalho, planos com toggle mensal/anual e formulário de demonstração. |
| `restaurant` | **Editorial Fire & Paper** | Capa editorial full-bleed, tipografia serifada gigante, marquee de ingredientes, cardápio por categorias com filtro, prato assinatura, reserva no herói e pedido por WhatsApp. |
| `launch` | **Cinematic Product Reveal** | Palco noturno, tipografia condensada gigante, especificações numeradas, oferta da primeira edição e lista de espera sem cobrança. |
| `lead-capture` | **Calm Clinical Editorial** | Split com formulário multi-etapas sempre à vista, blocos calmos em creme/verde, objeções, etapas do atendimento, formulário de agendamento e WhatsApp. |
| `agency` | **Neo-editorial Brutalist** | Masthead tipográfico em cartaz, ticker de disciplinas, estudos autorais (declarados como conceitos, sem clientes inventados), índice de serviços, processo e formulário de contato. |
| `digital-product` | **Long-form Literary Sales** | Carta de vendas editorial com capa de livro, comparação antes/depois, módulos em acordeão, para quem é/não é, oferta única e garantia. |
| `three-d` | **Industrial Gallery** | Palco 3D interativo (Three.js local) com troca de acabamentos em tempo real, ficha técnica, decisões de projeto em contraste e reserva do primeiro lote. |
| `custom` | Direção livre | Usa briefing/conteúdo fornecidos com base em `lead-capture` e liberdade de edição. |

O motor **não usa um design system único**: paleta, tipografia, raios, densidade, movimento, variantes de seção, ordem, imagens e CTAs são definidos por arquétipo + briefing + marca. A auditoria anti-slop mede gradientes, superfícies arredondadas/sombreadas, variedade estrutural e clichês.

Para restaurantes, use brief.restaurantGoal (booking, delivery, events) ou descreva o objetivo. A página varia a imagem de capa, a ordem, o CTA e o formulário. Forneça fotos em assets com role hero, cardápio em brief.content.menu.categories e endereço e horários em brief.contact. brief.sectionOrder pode ordenar as seções independentemente de sectionOverrides.

## 2. Ferramentas nativas (10)

| Tool | Job | Descrição |
| --- | --- | --- |
| `creative_landing_page_create` | `landing.create` | Cria a página a partir de prompt/briefing, arquétipo, marca, ativos e referência; gera ativos visuais originais (PNG) na Asset Library, cria cena Three.js para `three-d`, versiona no Studio e salva estratégia na Creative Memory. |
| `creative_landing_page_edit` | `landing.edit` | Edição incremental por operações estruturadas (`update_section`, `set_section_prop`, `set_cta`, `set_theme`, `set_seo`, `set_integrations`, `set_form`, `reorder_sections`, `move_section`, `add_section`, `remove_section`, `set_animations`, `set_ab_variant`, `style_adjustment`, `set_scene3d`) ou instrução em linguagem natural; `rollbackVersion` restaura uma versão como nova versão. Seções não citadas permanecem intactas. |
| `creative_landing_page_preview` | `landing.preview` | Preview verificável em sandbox CSP-estrita (desktop/tablet/mobile), com screenshot real opcional e metadados atualizados. |
| `creative_landing_page_render` | `landing.render` | Screenshots reais full-page (desktop/tablet/mobile) em Chromium headless, folha de contato, PDF opcional, registro de artefatos e thumbnail do projeto. |
| `creative_landing_page_audit` | `landing.audit` | Auditoria estática + Chromium real: SEO, acessibilidade WCAG 2.2 AA, contraste, overflow, responsividade, formulários (teste funcional em modo prévia), segurança, anti-slop, marca, performance, revisão multimodal opcional (`authorizeSpend: true` + provedor de visão). |
| `creative_landing_page_optimize` | `landing.optimize` | Ciclo audit → correção determinística → reavaliação (1–5 ciclos) com nova versão quando há mudanças; correções de SEO, contraste de tokens, CTAs genéricos, rótulos/consentimento, alt, clichês/placeholders e CTA fixo. Nunca inventa provas. |
| `creative_landing_page_export` | `landing.export` | `zip` (site estático autocontido com `landing.json`, README e NOTICE), `html` (arquivo único com CSS/JS/fontes/imagens/runtime inline), `react` (projeto Vite), `astro` (projeto Astro), `json` (documento canônico). |
| `creative_landing_page_publish` | `landing.publish` | Publicação local (padrão, sem credenciais, com endpoints de leads/eventos e distribuição ao SDR) ou provedores externos com `authorize: true` explícito e credenciais por referência de segredo. Sem autorização retorna plano (`published:false`, `authorizationRequired:true`) sem enviar nada. |
| `creative_landing_page_ab_test` | `landing.ab-test` | `create`/`list`/`evaluate`: variante B por headline/CTA/tema/ops/instrução, atribuição determinística no cliente, envio de `variant` em leads/eventos e avaliação estatística (teste z de duas proporções) apenas com resultados reais. |
| `creative_landing_page_analyze_reference` | `landing.analyze-reference` | Analisa imagem (pixels/paleta/contraste), HTML (estrutura, headings, cores, scripts externos) e traços declarados; visão multimodal opcional; produz princípios + política de originalidade (nunca copiar) e salva na Creative Memory. |

Todas seguem os contratos existentes do plugin: fila persistente, isolamento por empresa/cliente/campanha, Artifact Manager, permissões e execução por worker.

## 3. Segurança

- **Código gerado isolado**: HTML/CSS/JS estático sem `eval`, `new Function`, `innerHTML` com dados não confiáveis, tags `<script>` em conteúdo editável, `<iframe>`, handlers inline `on*`, `javascript:`, `data:text/html`, referências a APIs Tauri (`__TAURI__`), Node/processo ou CSS externo. O scanner (`scanLandingSecurity`/`assertLandingSecurity`) roda na normalização, persistência e materialização; violações são rejeitadas.
- **Preview CSP-estrita**: `default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`. O HTML de preview recebe os assets da biblioteca injetados pelo servidor a partir de `metadata.landing.document.assets` (com checagem de empresa/cliente/campanha e status), e o cookie `squadia_landing_preview` (HttpOnly/SameSite=Strict, path `/api/squadia/creative/landing`) só é aceito nas rotas de preview. Formulários operam em modo de prévia (validam e mostram sucesso sem rede).
- **Site publicado local**: rotas públicas ficam fora do `sessionTokenGuard` apenas para `/creative/landing/sites/:slug/...`; servem somente arquivos allowlistados (`index.html`, `styles.css`, `app.js`, `assets-data.js`, `assets/**` com extensões permitidas) de `<creativeDataDir>/landing-published/<slug>`, com proteção de path traversal; `site.json` e `landing.json` nunca são servidos publicamente. CSP do site: `connect-src 'self'; form-action 'self'; frame-ancestors 'self'; base-uri 'none'; object-src 'none'`.
- **Publicação externa**: sempre exige `authorize: true`; credenciais são resolvidas por `tokenRef`/`accessKeyIdRef`/`secretAccessKeyRef`/`sessionTokenRef`/`webhookSecretRef` via `host.resolveSecret` (cofre do Paperclip) ou direto no chamado, nunca retornadas/logadas/gravadas em artefatos. URLs de webhook são validadas (http/https, sem credenciais na URL, bloqueio de metadata/link-local) e sem redirecionamentos.
- **Isolamento**: projetos, ativos e memória respeitam empresa/cliente/campanha; ativos de outro cliente/campanha ou arquivados são rejeitados.
- **Dependências**: nenhuma dependência npm nova; React/Astro exportados usam versões fixadas apenas como projeto-fonte opcional; o site principal não exige Node, framework ou CDN.

## 4. Leads, conversão e privacidade

Ao republicar localmente, cada formulário usa a rota do próprio site. O servidor lê a configuração de cada formulário em site.json, aplica assignSdr e encaminha ao webhook correspondente e aos destinos globais sem duplicar URLs idênticas. Republicar sites antigos para ativar as regras por formulário. Envios com o mesmo submissionId no mesmo site e formulário não repetem a distribuição enquanto o registro estiver retido. Uma falha após a gravação pode exigir reconciliação manual das entregas.

Na publicação externa, o plano lista missingDestinations. A execução autorizada exige endpoint HTTPS ou número de WhatsApp válido para cada formulário renderizado. A validação é de configuração, sem envio de dados ao destino. Teste a entrega com o domínio final antes da campanha. O WhatsApp abre uma conversa e o visitante precisa concluir o envio.

No adaptador `local`, o site publicado envia para `/api/squadia/creative/landing/sites/<slug>/leads` e `/events`:

- **Consentimento explícito obrigatório** (`consent: true`), com aviso de privacidade no formulário; sem consentimento → HTTP 400.
- **Honeypot** (`_gotcha`, `website`, `hp`) descartado silenciosamente (HTTP 200, `discarded: true`, nada é gravado nem encaminhado).
- **Rate limit** por site+IP em memória (leads: 8/min; eventos: 120/min), limite de corpo (32 KB lead, 8 KB evento), validação e limites de campos.
- **UTMs/atribuição** (`utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `gclid`, `fbclid`, first/last touch) e variante A/B capturados no cliente e persistidos.
- **Armazenamento**: lead rico em `<creativeDataDir>/landing-leads/<slug>.json.sqlite` (SQLite por site, importação única do JSON anterior preservado, modo `0600`, máx. 2000/site) + lead no CRM local (`squadia-leads.json`, origem `landing:<slug>`, visível em Leads/CRM e auditado) + distribuição ao SDR criando uma issue atribuída ao agente de vendas/SDR da empresa (ex.: `SDR / Comercial`) via `issueService`.
- **Encaminhamento**: `webhookUrl`, `crmWebhookUrl` e `cdpWebhookUrl` recebem `{event:"landing.lead", site, lead}` com timeout de 6 s, sem redirect e sem ler/logar o corpo da resposta; falhas ficam registradas no lead sem perder o lead. `analyticsWebhookUrl` recebe eventos.
- **Eventos**: allowlist (`page_view`, `cta_click`, `form_start`, `form_step`, `lead_submit`, `form_error`, `tab_click`, `menu_filter`, `whatsapp_click`, `three_ready`, `three_finish_change` etc.), propriedades sanitizadas (chaves de PII como `email`/`phone`/`name`/`message`/`cpf`/`cnpj` são removidas; strings limitadas a 200 chars), gravação JSONL em `<creativeDataDir>/landing-events/<slug>.jsonl` com rotação limitada.
- **Conteúdo**: a guarda de claims e a auditoria impedem depoimentos, clientes, certificações, métricas ou resultados inventados; só entram provas fornecidas/verificadas.

## 5. Auditoria, otimização e evidências

Ciclo automatizado:

1. **Estático** (`auditLandingStatic`): SEO (title/description/OG/canonical/JSON-LD/lang/robots), acessibilidade (skip link, labels/aria, alt, landmarks, reduced motion, foco visível, alvos ≥ 48 px, tabindex, ARIA, `rel=noopener`), performance (orçamento de CSS/JS, sem recursos externos, lazy/prioridade, dimensões, subset de fontes), conversão (CTA específico/repetido, objeções, reversão de risco, sem urgência falsa, canal), conteúdo anti-slop/placeholder/claims, segurança (scanner de artefatos), formulários (consentimento, privacidade, honeypot, etapas), marca/contraste de tokens.
2. **Chromium headless real** (`buildBrowserAuditChecks`): desktop 1440×900, tablet 834×1112 e mobile 390×844; mede título/descrição, H1, headings, overflow horizontal, imagens quebradas (com rolagem automática para carregar lazy), links vazios, alvos de toque < 24 px, contraste WCAG AA computado (texto/fundo efetivos), superfícies arredondadas/sombreadas/gradientes, DOM, peso transferido, tempos, erros de console/requisições falhas e CTA acima da dobra.
3. **Formulário funcional**: em modo prévia, preenche etapas, valida, marca consentimento e verifica o painel de sucesso sem enviar dados reais.
4. **Visual**: análise determinística de pixels (média, desvio, cores dominantes, cobertura de marca, não-branco); **revisão multimodal opcional** via Provider Gateway somente com provedor de visão configurado e `authorizeSpend: true`, retornando scores JSON.
5. **Relatório** `squadia.landing.audit.v1`: scores ponderados por categoria (0–100), falhas críticas, checks, browser, visual, screenshots, formTest, limitações e tooling. O limiar padrão é 85 e falhas críticas reprovam.
6. **Otimização**: corrige apenas itens determinísticos e reavalia; nunca inventa provas nem reescreve arquitetura sem instrução. Para decisões criativas, o agente usa `creative_landing_page_edit`.

Limitações declaradas com honestidade:

- O binário **Lighthouse** e **axe-core** não estão instalados; as verificações nativas cobrem SEO, performance, contraste, acessibilidade WCAG 2.2 AA, DOM e formulários no Chromium real, sem reproduzir os relatórios dessas ferramentas.
- A revisão multimodal só ocorre com provedor configurado + autorização de gasto; sem isso, usa-se análise determinística de pixels/DOM.
- A auditoria/render usam `?variant=a` para ser determinísticos; a variante B é verificada via preview/publicação com `?variant=b`.

## 6. Exportação e publicação

- **Formatos**: `zip` (raiz com `index.html`, `styles.css`, `app.js`, `assets-data.js`, `landing.json`, `README.md`, `NOTICE.txt`, `assets/**` incluindo fontes OFL e runtime Three.js quando usado), `html` (arquivo único, data URIs para imagens/fontes), `react` (Vite + React 18 + `src/App.tsx` que injeta o corpo semântico e carrega `public/app.js`/`styles.css`), `astro` (`src/pages/index.astro` com `set:html` e arquivos em `public/`), `json` canônico.
- **Publicação local** (padrão): materializa o site em `<creativeDataDir>/landing-published/<slug>/` e grava `site.json` com endpoints de leads/eventos e metadados (sem segredos). URLs retornadas: `/api/squadia/creative/landing/sites/<slug>/`.
- **Provedores externos** (todos exigem `authorize: true` e nunca são obrigatórios):
  - **Cloudflare Pages** — upload direto: `upload-token` → `/pages/assets/check-missing` → `/pages/assets/upload` (`{key:hash, value:base64, metadata:{contentType}, base64:true}`) → `/pages/assets/upsert-hashes` → `deployments` multipart com campo `manifest`; hash por arquivo = BLAKE3(`base64(bytes)+extensão`).slice(0,32).
  - **Vercel** — `POST /v13/deployments` com arquivos inline (`encoding: base64|utf-8`) e `target: production`.
  - **Netlify** — `POST /api/v1/sites/:siteId/deploys` com ZIP.
  - **S3-compatível** (S3/MinIO/R2) — PUT por arquivo assinado com AWS SigV4 (`x-amz-content-sha256`), suporte a prefixo, endpoint e URL pública.
  - **Servidor próprio** — POST do ZIP para `endpoint` com `Authorization: Bearer` opcional e cabeçalhos `X-SquadIA-*`.

Os adaptadores externos foram verificados contra um servidor HTTP local de teste (sequência de requisições, autenticação, multipart/manifest, ZIP, SigV4), **não** contra contas reais de nuvem; para publicar de verdade, informe as credenciais por referência de segredo e marque a autorização explícita.

## 7. Landing Page Studio (`/studio?tab=landing`)

- **Criar com IA**: prompt livre, arquétipo/direção, nome, objetivo, logo/imagem principal da biblioteca, referência visual (análise de princípios).
- **Projetos**: lista de landing pages com versão e data; abrir recarrega o projeto e o preview.
- **Preview real**: iframe CSP-estrita com viewports desktop/tablet/mobile, seletor de variante A/B, **Abrir no navegador** (navegador padrão do sistema), atualizar preview.
- **Conteúdo**: editar hero (eyebrow, headline, subheadline, CTA, âncora), lista de seções com reordenar/subir/descer/remover/adicionar, edição de campos de texto por seção.
- **Marca**: paleta (color pickers + tokens), fontes de título/corpo, movimento, tema claro/escuro.
- **Formulário e SEO**: title, meta description, canonical; WhatsApp, checkout, endpoints de lead/eventos, webhooks (geral/CRM/CDP/analytics); rótulos de formulário (submit/sucesso).
- **Editar com IA**: instrução em linguagem natural (ex.: “troque o título para…”, “cor primária #…”, “remova a seção faq”, “mova planos para cima”).
- **Qualidade**: botões Auditar / Otimizar / Renderizar; exibe scores por categoria, falhas críticas, otimizações aplicadas e screenshots com download.
- **Versões**: histórico, comparação campo a campo com a versão atual (headline, CTA, cores, fontes, SEO, seções) e restauração.
- **Teste A/B**: criar/atualizar variante B (headline/CTA), listar testes, informar resultados reais observados (visitantes/conversões por variante) e avaliar significância.
- **Exportar e publicar**: escolher formato e baixar o artefato; publicar localmente ou configurar provedor externo com referências de segredo e confirmação explícita de autorização; exibe URL publicada e endpoints.

### Artifacts e abertura no navegador padrão

- A página **Artifacts** (`paperclip/ui/src/pages/Artifacts.tsx`) ganhou a aba **Landing Pages** na mesma barra de filtros das abas existentes (`Tasks`, `All files`, `Images`, `Videos`, `Documents`, `Text`, `Files`; `ui/src/components/artifacts/v1/ArtifactsV1Filters.tsx`), em `?kind=landing&groupBy=none`. O conteúdo usa os mesmos tiles/listas do Artifacts V1 (`ArtifactTileGrid`, `ArtifactTile`, `ArtifactFront`, `ArtifactList`, `ArtifactRow`) nos layouts grade, compacto e lista, com busca client-side por nome/marca/arquétipo/status/score.
- A aba é alimentada pela rota autenticada `GET /api/squadia/creative/landing/projects?companyId=...` em `routes-studio.ts` (`ui/src/components/artifacts/LandingPagesArtifactsView.tsx`), exibindo nome, versão, status de publicação e score de auditoria; cada item tem ações **Open in browser** (Abrir no navegador) e **Open in Studio** (ícones no layout compacto).
- **Prévias reais**: cada tile/linha carrega a miniatura do render da página (`thumbnailArtifactId`) via `GET /api/squadia/creative/artifacts/:id/thumbnail?companyId=...&size=640` (recorte 4:3 do topo da página em WebP, cache em memória por empresa/artefato/tamanho e limite de 2 resizes simultâneos com `sharp`); sem thumbnail, o fallback é uma folha com o título da página, nunca o ícone genérico branco de URL. No layout lista a miniatura aparece no slot de 40px do `ArtifactRow`.
- Páginas publicadas abrem a URL pública (`openUrl` local/externo); páginas ainda não publicadas abrem o preview autenticado com o token de sessão quando disponível.
- Tanto na aba de Artifacts quanto no **Landing Page Studio** (botão **Abrir no navegador**, links de publicação e URL do resultado de publicação), a abertura usa `openUrlInDefaultBrowser` (`ui/src/lib/open-external.ts`) → `POST /api/squadia/system/open-url` (shell `xdg-open`/`open`/`cmd /c start`), em vez de uma nova aba/janela do webview. URLs relativas são resolvidas contra a origem local; o fallback `window.open` só é usado se o endpoint falhar. No Studio, **Abrir no navegador** abre o preview atual da página no navegador padrão (URL local autenticada com o token da sessão, a mesma usada no iframe); os links de publicação e o resultado da publicação abrem a URL pública/externa escolhida.

## 8. Agente e skills

- **Agente** `landing-page` (“Landing Page Agent — Landing Page Designer & Web Creative Director”, reportsTo `diretor-criativo`) em `squadia-bundle/agents/landing-page/AGENTS.md`.
- **10 skills** em `squadia-bundle/skills/`: `landing-page-designer`, `web-creative-director`, `ux-ui-designer`, `conversion-copywriter`, `cro-specialist`, `seo-specialist`, `frontend-creative-developer`, `motion-web-designer`, `accessibility-reviewer`, `visual-quality-reviewer`.
- Roteamento atualizado em `COMPANY.md`, `.paperclip.yaml`, CEO e Diretor Criativo: pedidos de landing page são delegados ao `landing-page`, que executa diretamente com as 10 tools e colabora com Copywriter (copy/headlines), Head de Aquisição (ângulos/UTMs), Social Media (divulgação), Dev / Automações (DNS/hospedagem/webhooks), SDR (leads), Operação/CS (relatórios) e Pesquisador (mercado). Ver `docs/AGENCIA_FLUXO.md`.
- A correção de sincronização do bundle (`seed.rs`) passou a casar agentes por **nome** antes de role e só usar role como fallback quando ele é único no bundle, evitando que dois agentes com role `designer` (Diretor Criativo e Landing Page Agent) se sobrescrevam.

## 9. Demonstração real (7 casos)

Evidências duráveis em `~/.local/share/com.squadia.desktop/creative-engine/demo-landing-pages/`:

- `manifest.json` — projetos, versões, sourceHash, auditorias, render, exportações e publicação de cada caso.
- `screens/<case>/` — screenshots reais desktop/tablet/mobile, folha de contato e relatório de auditoria JSON.
- `exports/<case>/` — cópias dos artefatos ZIP estático, React, Astro e JSON.
- `ui/landing-studio.png` e `ui/landing-studio-project.png` — Landing Page Studio com projetos e preview do projeto aberto.
- `ui/artifacts-landing-tab.png`, `ui/artifacts-landing-tab-list.png` e `ui/landing-studio-open-browser.png` — aba **Landing Pages** em Artifacts (grade e lista) e botão **Abrir no navegador** no Studio; `ui/artifacts-open-browser-check.json` registra a verificação real em Chromium headless de que a aba existe na barra, os 7 tiles carregam miniaturas WebP reais (640×480, blob) e as listas exibem miniaturas, os tiles/listas disparam `POST /api/squadia/system/open-url` com a URL pública absoluta da página e o Studio abre o preview no navegador padrão.
- `functional-checks.json` — checagens HTTP/funcionais (sites 200, CSP, assets, `site.json` 404, consentimento 400, honeypot descartado, lead real com UTM+variant, CRM + SDR issue, webhooks reais recebidos, eventos com PII removida, conteúdo dos ZIPs, preview CSP e injeção de assets).
- `browser-checks.json` — A/B variante B aplicada no site publicado, palco 3D com WebGL real e troca de acabamento mudando o material, e UI do Studio carregando projetos e preview.
- `benchmark.json` — matriz de singularidade estrutural.

Casos (todos auditados com Chromium headless real; scores finais por categoria em `benchmark.json`):

| Caso | Arquétipo | Marca | Direção de arte | Score final |
| --- | --- | --- | --- | --- |
| SaaS | `saas` | NuvemFlow | Swiss Product Grid | 100 |
| Restaurante / delivery | `restaurant` | Casa do Fogo | Editorial Fire & Paper | 100 |
| Lançamento de produto | `launch` | Aurora One | Cinematic Product Reveal | 100 |
| Captação de leads | `lead-capture` | Clínica Horizonte | Calm Clinical Editorial | 100 |
| Agência / marketing | `agency` | Ateliê Pulso | Neo-editorial Brutalist | 100 |
| Venda de produto digital | `digital-product` | Caderno de Bolso / Método Foco | Long-form Literary Sales | 100 (segurança 95 por aviso de endpoint de leads antes da publicação) |
| Experiência 3D interativa | `three-d` | Lumen One | Industrial Gallery | 100 |

Singularidade medida: 7 direções de arte, 7 assinaturas de seções, 7 paletas, 7 CTAs primários, 7 configurações de formulário e 7 planos de assets distintos; 6 stacks tipográficas (Clínica Horizonte e Caderno de Bolso compartilham DM Serif Display + Inter, mas diferem em paleta, layout, narrativa e componentes). Todos os sites publicados localmente respondem 200 com CSP, servem CSS/JS/assets, retornam 404 para `site.json` e tiveram `sourceHash` publicado igual ao da versão atual.

Para reproduzir/verificar: `curl http://127.0.0.1:<porta>/api/squadia/creative/landing/sites/<slug>/` (público) ou abra `/studio?tab=landing` no app.

## 10. Testes e build

```bash
# Plugin
pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine typecheck
pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine test
pnpm --dir paperclip --filter @paperclipai/plugin-squadia-creative-engine build

# Servidor (unit test das rotas públicas)
cd paperclip && pnpm exec vitest run server/src/__tests__/landing-public.test.ts
cd paperclip && pnpm exec vitest run ui/src/pages/Artifacts.stability.test.tsx
pnpm --dir paperclip --filter @paperclipai/server typecheck
pnpm --dir paperclip --filter @paperclipai/server build

# UI
pnpm --dir paperclip --filter @paperclipai/ui typecheck
pnpm --dir paperclip --filter @paperclipai/ui build
PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist

# Shell / bundle
npm test
npm run test:rust
```

Suítes do plugin cobrem: os 7 arquétipos e sua distinção estrutural, renderização semântica/segura/3D, edição incremental e parser de instruções, A/B, análise de referências, auditoria estática e otimizador, BLAKE3/SigV4/ZIP e os 5 adaptadores externos contra servidor stub, integração completa no `CreativeEngine` (criar, editar, rollback, exportar, publicar local, A/B, preview, auditoria) e adoção de runtime HyperFrames preservado.
