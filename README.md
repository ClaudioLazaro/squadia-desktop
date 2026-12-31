# SquadIA Desktop

Aplicativo desktop nativo do **SquadIA** — uma agência de IA completa que roda localmente no seu computador. Construído com **Tauri v2**, empacota um fork do **[Paperclip](https://github.com/paperclipai/paperclip)** como servidor/UI embutidos, com banco PostgreSQL embutido, 10 agentes especialistas, 42 skills, produção multimídia local-first (Creative Engine) e Landing Page Intelligence & Website Builder e integrações nativas com Meta Ads, Instagram, WhatsApp, Google Ads, GA4 e CRM.

Antes da distribuição, siga a [validação de lançamento](docs/VALIDACAO_AGENCIA.md).

Consulte o [guia de campanhas, atribuição e limites](docs/CAMPANHAS.md) antes de autorizar mídia paga.

O usuário abre o app e cai diretamente na jornada guiada **`/squadia`** (assistente, Início, Minha agência, Campanhas, Clientes, Resultados, Configurações e acesso a Materiais) e continua com 100% do Paperclip (Chat, Tasks, Agents, Skills, Routines, Inbox, Artifacts e plugins) na mesma janela.

- Repositório do app: `https://github.com/ClaudioLazaro/squadia-desktop`
- Fork do Paperclip (submódulo `paperclip/`, branch `squadia`): `https://github.com/ClaudioLazaro/squadia-paperclip`
- Handoff técnico/LLM: [`docs/HANDOFF.md`](docs/HANDOFF.md) · [`AGENTS.md`](AGENTS.md)

## Funcionalidades

### Plataforma
- **App desktop Tauri v2**: janela única, splash localizado, single-instance, bandeja/fechamento limpo e servidor local em `127.0.0.1` com porta loopback persistida entre reinícios.
- **Paperclip embutido**: chat com agentes, tasks/locks de execução, agentes, skills, routines, inbox, artifacts, approvals, custos, auditoria, plugins e AI connections.
- **Runtime nativo confiável**: o servidor é executado via Node.js (embutido no instalador), com PostgreSQL embutido (`54329`) e dados em `app_data_dir`.
- **Links externos no navegador padrão**: cliques em links `http(s)`, `mailto:` e `tel:` saem do webview e abrem no navegador do sistema; URLs locais permanecem no app.
- **Ciclo de vida seguro**: shutdown gracioso encerra servidor, agente e PostgreSQL; runners duráveis reconectam na mesma porta após reinício do controller.
- **Master Reset (Configurações → Master Reset)**: restaura o app ao estado de fábrica com confirmação digitada (`RESETAR TUDO`), apagando banco, artefatos, histórico, integrações, caches e armazenamento local; reinicia e recria automaticamente a empresa SquadIA, os 10 agentes, as skills e os plugins. Opcionalmente remove também os componentes baixados (Blender/FFmpeg/HyperFrames/ReaVideo); porta, chave mestra, runtime do runner e `.env` da instância são preservados.

### SquadIA (`/squadia` e `/api/squadia/*`)
- **Wizard em 3 passos** para configurar negócio, público, oferta e integrações sem conhecimento técnico.
- **Abas**: Hoje (visão da agência), Campanhas (Meta/Instagram/Google), WhatsApp (Cloud API + Evolution API), Conexões (OAuth Meta/Google, CRM, diagnóstico), Relatórios e Leads/CRM.
- **Plugin de conectores `squadia.meta-stack`**: apps nativos `meta-ads`, `instagram` e `whatsapp` disponíveis aos agentes via gateway de ferramentas; leitura liberada, escrita com aprovação "perguntar antes".
- **Plugin Creative Studio & Advanced Media Engine `squadia.creative-engine`** (109 ferramentas `creative_*`, versão 0.3.0): estúdio em camadas operável por agentes e pela página **`/studio`** (Konva em tempo real; render Skia `@napi-rs/canvas` e vídeo FFmpeg), timeline e OpenTimelineIO, biblioteca de ativos versionada por empresa/cliente/campanha com aprovação, proveniência e licenças (reuso em produções), gateway multimodal sem acoplamento a fornecedores (OpenAI, Google Gemini/Nano Banana/Omni/Veo, fal.ai, Replicate, Runway, ComfyUI, Canva Connect, Penpot) com operações de imagem/vídeo/edição/segmentação e controle de custo, Blender headless estruturado (instalação sob autorização), ComfyUI local gerenciado e **HyperFrames** (composição audiovisual programática HTML/CSS/JS/GSAP com runtime gerenciado Node 22.19 + Chromium headless + FFmpeg, 9 ferramentas `creative_hyperframes_*`, aba **Motion HTML** no Studio, preview embarcado com CSP, edição incremental, render/validate/snapshot/timeline/OTIO/export editável e isolamento de código executável), pipeline de produção com revisão visual real (determinística + scene graph + OCR/multimodal quando configurado), refinamento limitado por tentativas/custo/tempo e entrega aprovada no Artifact Manager. Preserva direção de arte por segmento, scene graph, assets, revisão 0–100, storyboard/timeline, áudio (Piper/whisper.cpp), documentos, apresentações, render/conversão e fontes OFL embarcadas. Inclui **Landing Page Intelligence & Website Builder (10 ferramentas `creative_landing_page_*`, aba Landing Pages)**: estratégia, arquétipos com direção de arte própria, copy/CRO/SEO/acessibilidade WCAG 2.2 AA, frontend leve HTML/CSS/JS, motion web, palco 3D interativo, auditoria real em Chromium headless, otimização, versões, A/B, exportação (ZIP/HTML/React/Astro/JSON), publicação local ou externa autorizada, aba **Landing Pages** em **Artifacts** (mesma barra e grade de tiles/listas, com prévias reais dos renders) e abertura no navegador padrão.
- **Sincronização Wizard → Paperclip**: salvar integrações cria/atualiza conexões nativas do Paperclip com segredo no cofre; o plugin recebe somente o necessário.
- **Agenda e relatórios**: posts do Instagram agendados, snapshots de relatórios (Meta Ads + GA4) e webhook público de captação de leads.
- **Auditoria e diagnóstico**: `/api/squadia/diagnostics` e trilha JSONL sem segredos.

### Agentes e skills (bundle `squadia-bundle/`)

| Agente | Papel | Foco |
| --- | --- | --- |
| **CEO / Estrategista** | `ceo` | Estratégia, setup do negócio, diagnóstico de oferta, visão executiva e delegação aos especialistas |
| **Copywriter / Copy Lead** | `designer` | Copy de oferta, anúncios, conteúdo, VSL, landing copy e conversa |
| **Diretor Criativo** | `designer` | Identidade visual, criativos, VSL visual, vídeo/motion/3D e artefatos |
| **Landing Page Agent** | `designer` | Landing pages profissionais orientadas à conversão: estratégia, direção de arte web própria, CRO, SEO, acessibilidade, frontend, motion, 3D, auditoria, exportação e publicação |
| **Head de Aquisição** | `cmo` | Tráfego pago, ângulos/hipóteses, plano de mídia, campanhas Meta/Instagram/Google e leitura de performance |
| **Social Media** | `general` | Conteúdo orgânico, calendário editorial, legendas, publicação/agendamento Instagram, comunidade e métricas sociais |
| **Pesquisador / Analista de Mercado** | `researcher` | Pesquisa de mercado, concorrência, público e tendências com fontes |
| **SDR / Comercial** | `general` | Propostas, objeções, follow-up e automação de WhatsApp |
| **Especialista de Operação / CS** | `pm` | Onboarding, cronograma 30 dias, relatórios e retenção |
| **Dev / Automações** | `engineer` | Integrações Meta/WhatsApp/Google/GA4/CRM, webhooks, APIs, automações n8n/Make e diagnóstico técnico seguro |

**42 skills do bundle**: base de negócio/marketing (`setup-negocio`, `diagnostico-oferta`, `copy-oferta`, `social-media`, `dev-automacoes`, `gestao-campanhas-meta`, `copy-anuncios`, `roteiro-conteudo`, `roteiro-vsl`, `criativos-anuncios`, `identidade-visual`, `artefatos-entregaveis`, `producao-multimidia`, `pesquisa-mercado`, `proposta-comercial`, `contorno-objecoes`, `follow-up-whatsapp`, `automacao-whatsapp`, `onboarding-cliente`, `relatorio-resultados`), mídia/3D/HyperFrames (`hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `threejs-3d-artist`, `threejs-motion-designer`, `threejs-product-visualization`, `threejs-cinematography`, `threejs-lighting-materials`, `threejs-creative-direction`, `media-use`, `reverse-any-video`, `style-sampling`) e landing pages (`landing-page-designer`, `web-creative-director`, `ux-ui-designer`, `conversion-copywriter`, `cro-specialist`, `seo-specialist`, `frontend-creative-developer`, `motion-web-designer`, `accessibility-reviewer`, `visual-quality-reviewer`).

A skill `producao-multimidia` conecta as skills de criativo/documento às ferramentas do Creative Engine (incluindo Creative Studio, biblioteca de ativos, gateway multimodal, Blender, pipeline de qualidade e recomendação de motor): os agentes geram o arquivo final, aguardam jobs longos (`creative_job_wait`), validam (`creative_validate_artifact` + revisão visual) e só então entregam — não param em roteiro/prompt quando o artefato foi pedido.

**Delegação obrigatória**: o CEO não produz entregáveis de especialista — ele decide, prioriza e cria uma tarefa atribuída ao responsável (ex.: Copywriter para copy de oferta/anúncios/conteúdo/VSL/conversa; Diretor Criativo para criativos visuais/vídeo/motion/identidade visual; Landing Page Agent para landing pages/sites de conversão; Head de Aquisição para tráfego pago/campanhas/performance; Social Media para conteúdo orgânico/calendário/Instagram/comunidade; Pesquisador para pesquisa; SDR/Comercial para propostas e WhatsApp; Operação/CS para onboarding e relatórios; Dev / Automações para integrações, webhooks, CRM e automações). Em conversa (Chat mode), a tarefa é top-level, sem `parentId` da conversa e sem blocker, com briefing autossuficiente. O especialista executa diretamente a tarefa delegada, produz/valida e anexa o arquivo final na própria tarefa; especialistas também podem delegar entre si via subtarefas (ou tarefa top-level quando a origem for Chat mode).

Os agentes leem `context/business.md`, `context/audience.md` e `context/offers.md`, adaptam a linguagem ao perfil implícito do usuário (leigo, operador ou técnico) e seguem a regra global de simplicidade, objetividade e fundamento (ver `squadia-bundle/COMPANY.md`).

**Fluxo da agência**: [`docs/AGENCIA_FLUXO.md`](docs/AGENCIA_FLUXO.md) descreve os 10 especialistas, as regras de propriedade (copy × visual × página × mídia × social × dev), a delegação por nome exato e o roteamento da UI (`TodayTab` → `agent-routing.ts` → chat `/chats/:urlKey`).

### Creative Engine e produção de artefatos

- **Ferramentas reais, sem dependências manuais**: imagens e carrosséis (SVG + Resvg + Sharp), vídeo/motion/subtítulos (FFmpeg), narração (Piper TTS), transcrição (whisper.cpp), documentos (PDF/DOCX/MD/HTML via pdf-lib/docx), apresentações (PPTX via pptxgenjs) e render HTML/SVG (Chromium do sistema opcional para HTML; SVG/PDF nativos sem Chromium).
- **Brand kit por empresa e templates parametrizados** (`creative_brand_get/set`, `creative_template_*`); validação técnica e visual (dimensões, proporção, duração, codecs, FPS, páginas, estrutura OOXML/PDF, placeholders, idioma, cores da marca, contraste, frame não vazio).
- **Artifact Manager**: todo arquivo final é copiado, versionado e anexado à issue via `issues.createAttachment` (nova capability `issue.attachments.write` no fork do Paperclip), criando automaticamente o work product `artifact`; aprovações usam `request_confirmation` na issue.
- **Confiabilidade**: fila persistente em PostgreSQL do plugin (`creative_jobs`/`creative_job_events`) com concorrência, progresso, timeout, cancelamento e recuperação após reinício; processos executados sem shell, com allowlist, ambiente mínimo e isolamento.
- **Distribuição multiplataforma**: Linux/Windows/macOS x64/arm64. O FFmpeg/FFprobe **LGPL** (sem GPL) é instalado automaticamente pelo gerenciador de componentes na primeira necessidade (com SHA-256 fixado); Piper, whisper.cpp, vozes e modelos ggml são baixados sob demanda **com autorização explícita** do usuário (`authorizeDownloads`/`authorize=true`). Provedores externos opcionais (ComfyUI, OpenAI-compatível) usam segredos do Paperclip (`secret_ref`), limites de chamadas/custo por job e `authorizeSpend`; nenhum provedor é obrigatório.
- **Landing Page Intelligence & Website Builder (fb28)**: [`docs/LANDING_PAGE_STUDIO.md`](docs/LANDING_PAGE_STUDIO.md) descreve o Landing Page Engine (schema `squadia.landing.v1`, 7 arquétipos com direção de arte própria, 10 ferramentas `creative_landing_page_*`, preview CSP-estrita, auditoria em Chromium real, otimização, formulários/leads/UTMs/webhooks/SDR, A/B, exportação ZIP/HTML/React/Astro/JSON, publicação local e adaptadores externos autorizados, agente `landing-page` e 10 skills) e as evidências reais dos 7 casos demonstrativos.
- **Creative Studio (fb28)**: [`docs/CREATIVE_STUDIO.md`](docs/CREATIVE_STUDIO.md) descreve a avaliação tecnológica (Skia, Konva, FFmpeg, Blender, ComfyUI, OpenTimelineIO; Revideo/MLT/Fabric não adotados), o modelo `squadia.studio.v1`, a biblioteca de ativos, o gateway multimodal, o pipeline de qualidade, hardware/capacidades e isolamento/segurança.
- **Documentação técnica do plugin**: [`paperclip/packages/plugins/plugin-squadia-creative-engine/README.md`](paperclip/packages/plugins/plugin-squadia-creative-engine/README.md) e licenças em `THIRD_PARTY_NOTICES.md`.
- **Referência audiovisual nativa — ReaVideo (fb28)**: [`docs/REAVIDEO_INTEGRATION.md`](docs/REAVIDEO_INTEGRATION.md) descreve a integração como componente opcional gerenciado (Apache-2.0, Python 3.12 via `uv`, dependências/pesos ONNX com SHA-256; ~720 MB): análise local e multimodal via Provider Gateway, `VIDEO.md`/`breakdown.json`/storyboard/keyframes/relatório, 8 ferramentas (`creative_video_analyze`, `creative_video_decompose`, `creative_storyboard_extract`, `creative_camera_analyze`, `creative_audio_separate`, `creative_video_reference_import`, `creative_video_plan`, `creative_video_compare`), produção original guiada por `referenceAnalysisId`, comparação/revisão audiovisual e jornada AI-first em `/studio` → “Referência audiovisual”.
- **3D em tempo real — Three.js × HyperFrames e Creative Studio (fb28)**: [`docs/THREEJS_INTEGRATION.md`](docs/THREEJS_INTEGRATION.md) descreve a camada 3D compartilhada (Three.js 0.188.0 MIT local, sem CDN; 12 ferramentas `creative_3d_*`, total 109 tools), o esquema versionado `squadia.3d.scene.v1`, a composição HTML/CSS/GSAP + canvas WebGL2 sincronizado por seek determinístico, o viewport interativo da aba **3D** no Studio, render de vídeo/still 4K, benchmark, consistência preview × render, importação GLB do Blender e export ZIP/GLB.
- **Composição programática — HyperFrames (fb28)**: [`docs/HYPERFRAMES_INTEGRATION.md`](docs/HYPERFRAMES_INTEGRATION.md) descreve o componente opcional gerenciado (~650 MB; Node 22.19.0, pacotes HyperFrames 0.10.82, GSAP 3.15.0 local, Chromium headless-shell 158.0.8127.107, registry curado em commit fixo; 5 plataformas, sem Windows ARM64 por ausência do navegador oficial), as 9 ferramentas `creative_hyperframes_*`, a aba **Motion HTML** em `/studio`, o sandbox estático + CSP/rede restrita, a orquestração multi-engine, a orientação pelo ReaVideo, o ciclo de qualidade com consistência preview × render, a edição incremental via SDK, o export editável e os limites de OTIO.

### Identidade visual, tema e idiomas
- **SquadIA Brand Kit** (`SquadIA-Brand-Kit/`, copiado para `paperclip/ui/public/brands/squadia/`, `squadia-bundle/brand/SquadIA-Brand-Kit/` e ícones Tauri): tema dark-first (`#0B101C`), superfícies, gradiente Cyan → Blue → Violet, logos, ícones do app e dos agentes.
- **Tema claro/escuro/sistema** com toggle visível na sidebar e preferência persistida; padrão escuro.
- **Três idiomas**: English, Português (pt-BR) e Español, com seletor no menu da conta e preferência persistida (`paperclip.locale`).
  - Textos do app: `paperclip/ui/src/i18n/app/{en,pt-BR,es}.json` + `i18n/squadia-text.ts`.
  - Fallback automático para telas administrativas do Paperclip: `paperclip/ui/src/i18n/auto/{pt-BR,es}.json` aplicado por `i18n/dom-translator.ts` em texto/placeholder/title/aria-label.
- **Perfil padrão do workspace local**: usuário `local-board` renomeado para **SquadIA**, com avatar no logo do app (`/brands/squadia/app-icon.svg`), migrado automaticamente na inicialização.
- **Sidebar enxuta**: todas as páginas do workspace ficam inline na sidebar (o menu "More" foi removido), com pinagem e itens recolhíveis.

## Arquitetura

```text
squadia-desktop/                          # repo principal (este)
├── paperclip/                            # submódulo: fork SquadIA do Paperclip (branch `squadia`)
│   ├── server/src/routes/squadia/        # API nativa /api/squadia (core, providers, oauth, storage, plugin-sync, scheduler)
│   ├── server/src/routes/squadia.ts      # re-export do router
│   ├── server/src/realtime/runner-prp-ws.ts # websocket do runner durável (usa a porta local)
│   ├── packages/plugins/plugin-squadia-stack/ # plugin de conectores Meta/Instagram/WhatsApp
│   ├── packages/plugins/plugin-squadia-creative-engine/ # plugin Creative Engine (mídia, docs, validação, fila, componentes)
│   ├── ui/src/api/squadia.ts             # cliente HTTP + x-squadia-token
│   ├── ui/src/pages/squadia/             # SquadiaAgency, Wizard, abas, DiagnosticsCard, useSquadia
│   ├── ui/src/i18n/                      # i18n do app, textos SquadIA, dicionários automáticos, DOM translator
│   ├── ui/src/squadia-brand.css          # tema da marca (dark/light)
│   └── ui/src/main.tsx                   # instala o DOM translator antes do render
├── squadia-bundle/                       # produto: COMPANY.md, .paperclip.yaml, 10 agentes, 42 skills, context/, brand/
├── src-tauri/src/
│   ├── lib.rs                            # janela, single-instance, navegação externa, setup do servidor
│   ├── paperclip.rs                      # resolução de runtime, porta persistida, spawn/stop do servidor
│   ├── seed.rs                           # import/sync idempotente do bundle + plugin stack
│   └── main.rs
├── frontend/index.html                   # splash localizado (pt/en/es) enquanto o servidor sobe
├── scripts/
│   ├── prepare-sidecar.mjs               # empacota runtime Paperclip + Node no instalador
│   ├── build-release.mjs                 # gera instaladores Tauri
│   └── e2e-headless.sh                   # smoke test headless (Xvfb)
├── docs/
│   ├── HANDOFF.md                        # handoff técnico e para LLMs
│   ├── SECURITY.md                       # modelo de segurança e controles
│   ├── RELEASE.md                        # empacotamento, updater e assinatura
│   └── UPSTREAM.md                       # fork do Paperclip e sincronização com upstream
├── SquadIA-Brand-Kit/                    # fonte oficial da identidade visual
├── AGENTS.md                             # instruções rápidas para agentes LLM
└── .github/workflows/ci.yml              # CI (scripts + testes Rust)
```

### Fluxo de execução

1. O shell Rust resolve `app_data_dir`, chave mestra (keyring do SO ou `master.key` 0600), runtime Paperclip (extraído de `paperclip-runtime.tar.gz` em release ou checkout local em dev) e Node.js.
2. Escolhe a porta loopback: reutiliza a salva em `app_data_dir/paperclip-server-port` quando disponível; senão aloca uma livre e persiste.
3. Sobe o servidor Paperclip (`HOST=127.0.0.1`, `PORT`, `PAPERCLIP_DEPLOYMENT_MODE=local_trusted`, `PAPERCLIP_HOME`, `SQUADIA_MASTER_KEY`, `SQUADIA_SESSION_TOKEN`).
4. Aguarda `/api/health`, importa/sincroniza o bundle SquadIA (idempotente, por hash/manifesto) e instala/ativa os plugins `squadia.creative-engine` e `squadia.meta-stack`; o sync cria a configuração da empresa e a conexão que libera as ferramentas para todos os agentes.
5. Navega o webview para `/squadia?__squadia_token=...`; a UI remove o token da URL e o usa em `x-squadia-token` nas chamadas `/api/squadia/*`.

## Começando

### Pré-requisitos
- Node.js ≥ 24.11
- pnpm ≥ 9
- Rust estável + dependências do Tauri v2 (Linux: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libssl-dev`, etc.)
- `xvfb-run` para o teste e2e headless

### Clone e setup

```bash
git clone --recurse-submodules https://github.com/ClaudioLazaro/squadia-desktop.git
cd squadia-desktop

npm install                       # CLI do Tauri
npm run prepare:paperclip         # pnpm install no Paperclip + build da UI/server
npm run dev                       # tauri dev (ou ./src-tauri/target/debug/squadia-desktop)
```

Se o clone foi feito sem submódulos:

```bash
git submodule update --init --recursive
```

### Build de release

```bash
npm run build     # estagia sidecar (Paperclip + Node) e gera instaladores Tauri
npm run build:all # prepara o Paperclip antes do build
```

Sem variáveis de updater o build gera apenas instaladores nativos. Empacotamento, assinatura e updater: [`docs/RELEASE.md`](docs/RELEASE.md).

### Pipeline de releases (GitHub Actions)

O workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) gera instaladores em paralelo para:

| Alvo | Runner | Instaladores |
| --- | --- | --- |
| Linux x64 | `ubuntu-22.04` | AppImage + `.deb` |
| macOS arm64 | `macos-15` | `.dmg` |
| macOS x64 | `macos-15-intel` | `.dmg` |
| Windows x64 | `windows-latest` | `.msi` + NSIS `.exe` |

- **Manual**: Actions → *Build Installers* → Run workflow; os instaladores ficam nos artifacts `squadia-linux-x64`, `squadia-macos-arm64`, `squadia-macos-x64`, `squadia-windows-x64`.
- **Release**: publicar uma tag `v*` (`git tag v1.0.0 && git push origin v1.0.0`) cria automaticamente uma GitHub Release com os instaladores, `.sig`/updater (se configurados) e `SHA256SUMS.txt`.
- **Submódulo privado**: adicione o secret de repositório `SUBMODULE_TOKEN` (PAT com `Contents: Read` no `squadia-paperclip`) para o checkout do fork; sem ele o job não consegue clonar o submódulo privado.
- **Assinatura/updater (opcional)**: secrets `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `SQUADIA_UPDATER_PUBKEY`, `SQUADIA_UPDATER_ENDPOINT` e, no macOS, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`. Sem eles os builds saem sem assinatura/updater.

### Comandos úteis

| Comando | O que faz |
| --- | --- |
| `npm test` | testes dos scripts de empacotamento (`node --test`) |
| `npm run test:rust` | testes do shell Rust (`cargo test --lib`) |
| `npm run test:e2e` | boot headless com Xvfb: health, token, cifragem, `/squadia`, single-instance, shutdown |
| `pnpm --dir paperclip --filter @paperclipai/server build` | compila server (`server/dist`) |
| `pnpm --dir paperclip --filter @paperclipai/ui build` | compila UI (`ui/dist`) |
| `PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist` | copia `ui/dist` → `server/ui-dist` (servido em runtime) |
| `pnpm --dir paperclip --filter @paperclipai/shared build` | compila validadores/tipos compartilhados |

> **Importante ao alterar a UI**: o servidor serve `paperclip/server/ui-dist`, não `ui/dist`. Rode o build da UI e depois `prepare:ui-dist` antes de reiniciar o app.

## Dados locais (`app_data_dir`)

- **Linux:** `~/.local/share/com.squadia.desktop/`
- **macOS:** `~/Library/Application Support/com.squadia.desktop/`
- **Windows:** `%APPDATA%\com.squadia.desktop\`

Arquivos/pastas relevantes:
- `paperclip-server-port` — última porta loopback usada; **não apague** (garante reconexão de runners nativos após reinício).
- `master.key` — fallback da chave mestra quando não há keyring (permissão `0600`).
- `squadia-integrations.json` — integrações locais com segredos cifrados (`enc:v1:`), sem tokens em texto plano.
- `squadia-context.json`, `squadia-leads.json`, `squadia-instagram-schedules.json`, `squadia-reports.json`, `squadia-audit.log`.
- `.squadia-bundle-manifest.json` / `.squadia-bundle-sync.json` — hashes para atualização segura do bundle e sincronização com o banco.
- `runtime/paperclip/` — runtime extraído no primeiro boot/release.
- `paperclip/` — instância Paperclip: banco PostgreSQL embutido (`paperclip/instances/squadia/db`, porta `54329`), empresas, agentes, skills, plugins, logs de runs (`data/run-logs/`) e sessões duráveis do runner (`runtime/paperclip-runner/`).
- `creative-engine/` — dados do Creative Engine: `components/` (Blender, FFmpeg, HyperFrames, ReaVideo e demais componentes baixados), `artifacts/`, `assets/`, `jobs/`, `studio/`, `brands/`, `tmp/`, `landing-published/` (sites locais), `landing-leads/` e `landing-events/` (dados 0600), e `demo-landing-pages/` (evidências dos 7 casos).
- `localstorage/`, `CacheStorage/`, `WebKitCache/`, `databases/`, `serviceworkers/`, `cookies/`, `storage/` — armazenamento e caches do webview (sessões locais, preferências e caches offline).

## Segurança (resumo)

- Sessão `/api/squadia/*` protegida por token aleatório por execução (`x-squadia-token`).
- Segredos cifrados em repouso com AES-256-GCM; chave mestra no keyring do SO ou `master.key` 0600; API nunca devolve segredos.
- Integrações expostas aos agentes apenas em memória (`process.env`); `.env` em texto plano não é mais gravado por padrão.
- Plugin de conectores usa o cofre de segredos do Paperclip; escrita exige aprovação "perguntar antes".
- CSP restritiva no webview Tauri; links externos abertos no navegador do sistema via comando Rust.
- Landing pages: preview em CSP-estrita (`connect-src 'none'`/`form-action 'none'`), código gerado sem `eval`/`innerHTML`/APIs Tauri, sites públicos locais com allowlist de arquivos, leads com consentimento LGPD/honeypot/rate limit/PII mínima e publicação externa somente com autorização explícita e credenciais por referência de segredo.
- IPC nativo a partir da UI local (`http://127.0.0.1:*`) limitado por capability aos comandos `open_external_url` e `master_reset`; o Master Reset exige a frase exata digitada e só remove caminhos de uma allowlist.
- Detalhes completos: [`docs/SECURITY.md`](docs/SECURITY.md).

## Resolução de problemas

### A UI não reflete a alteração
Rode o build da UI + cópia para `server/ui-dist` (tabela acima) e reinicie o app.

### Tarefa presa em “Working” / `native_execution_ownership_unverified`
O Paperclip mantém um hold de segurança quando um reinício do controller interrompe um run nativo e não consegue provar que o runner antigo parou. O launcher agora reutiliza a mesma porta (`paperclip-server-port`) para permitir a reconexão/adopção do runner; se o processo do runner já morreu, é necessária recuperação explícita. Runbook passo a passo em [`docs/HANDOFF.md`](docs/HANDOFF.md#recuperação-de-run-nativo-preso).

### Tradução parcial
Textos dinâmicos de servidor/agentes e mensagens montadas em runtime permanecem no idioma de origem. Para novos textos da UI, adicione chaves em `i18n/app/{en,pt-BR,es}.json` e mantenha paridade (teste `i18n/app-locales.test.ts`); textos SquadIA vão em `i18n/squadia-text.ts`.

### Master Reset (app como novo)
Abra **Configurações → Master Reset**, digite exatamente `RESETAR TUDO` e clique em **Executar Master Reset**. O app encerra o servidor local, reinicia, aplica a limpeza antes de abrir a janela e recria banco, empresa SquadIA, 7 agentes, skills e plugins no boot seguinte. A operação é irreversível; a opção “Remover também os componentes baixados” apaga também Blender/FFmpeg/HyperFrames/ReaVideo (caso contrário eles são mantidos e reutilizados). Para limpeza manual em desenvolvimento, pare o app e remova apenas caminhos específicos de `~/.local/share/com.squadia.desktop/` — nunca sem backup se quiser preservar dados.

## Limitações conhecidas

- Dicionários automáticos de tradução (`i18n/auto/*.json`) são gerados por máquina e podem precisar de revisão; conteúdo de editor/agentes não é traduzido.
- O bundle usa papéis/instruções em português; o idioma do app não altera o idioma das respostas dos agentes.
- Empacotamento e assinatura devem ser executados no sistema operacional alvo (AppImage/deb, dmg, msi/nsis). No Windows, extração de symlinks do tar pode exigir Modo Desenvolvedor.
- Updater requer chave pública/endpoint e chave de assinatura fornecidos no build.
- O runtime Paperclip dentro do sidecar é podado (agentes pesados não usados são removidos); detalhes em [`docs/RELEASE.md`](docs/RELEASE.md).

## Documentação

- [`docs/PRODUCTION_READINESS.md`](docs/PRODUCTION_READINESS.md) — checklist de prontidão de produção, decisões, evidências e riscos.
- [`docs/HYBRID_ARCHITECTURE.md`](docs/HYBRID_ARCHITECTURE.md) — arquitetura local-first/híbrida opcional e continuidade.
- [`docs/AGENCIA_FLUXO.md`](docs/AGENCIA_FLUXO.md) — fluxo da agência, aprovadores, contratos, QA, memória e experimentos.

- [`docs/HANDOFF.md`](docs/HANDOFF.md) — handoff completo para engenheiros e LLMs: mapa de código, comandos, invariantes, runbooks e checklist.
- [`AGENTS.md`](AGENTS.md) — instruções curtas para agentes de IA trabalhando no repositório.
- [`docs/SECURITY.md`](docs/SECURITY.md) — modelo de segurança, cifragem, OAuth, auditoria e webview.
- [`docs/RELEASE.md`](docs/RELEASE.md) — empacotamento do sidecar, updater e assinatura.
- [`docs/UPSTREAM.md`](docs/UPSTREAM.md) — fork do Paperclip, commits e sincronização com upstream.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — fluxo de contribuição e convenções.
