# SquadIA Desktop

Aplicativo desktop nativo **único** do **SquadIA** construído **diretamente dentro do [Paperclip](https://github.com/paperclipai/paperclip)** e empacotado com **Tauri v2**.

O usuário abre o app, cai diretamente na jornada guiada **`/squadia`** (Wizard em 3 passos para leigos + Central de Campanhas Meta/Instagram/Google, WhatsApp Cloud API/Evolution, Leads/CRM, Relatórios, Agendamento de posts e Conexões com OAuth) e continua com **100% do Paperclip maduro** (Chat, Tasks, Agents, Skills, Routines, Inbox e **+100 Plugins** em `/apps`) na mesma janela.

## Arquitetura

```text
squadia-desktop/
├── paperclip/                              # Fork local do Paperclip (git próprio, branch `squadia`)
│   └── packages/plugins/plugin-squadia-stack/  # Plugin de conectores: Meta Ads, Instagram, WhatsApp
│                                               #   (apps nativos do Paperclip; tools via gateway)
│   ├── server/src/routes/squadia.ts        # Entrada da API nativa /api/squadia (re-export)
│   └── server/src/routes/squadia/          # Módulos: types, storage, errors, providers, oauth,
│   │                                       #   routes-core, routes-marketing, scheduler, schemas, index
│   ├── ui/src/api/squadia.ts               # Cliente HTTP + token de sessão + tipos
│   └── ui/src/pages/SquadiaAgency.tsx      # Re-export da página
│       └── ui/src/pages/squadia/           # Shell, Wizard, abas (Today/Campaigns/WhatsApp/Connections),
│                                           #   DiagnosticsCard, useSquadia, constants
├── squadia-bundle/                         # Produto: COMPANY.md, .paperclip.yaml, 6 agentes, 16 skills, context/
├── src-tauri/                              # Shell Tauri v2 (Rust): porta livre, seed versionado, single-instance,
│                                           #   chave mestra, token de sessão, resolução de sidecar
├── scripts/
│   ├── prepare-sidecar.mjs                 # Estagia runtime Paperclip + Node para o instalador
│   └── build-release.mjs                   # Build de instaladores com recursos embarcados/updater
├── frontend/index.html                     # Tela leve de carregamento enquanto o servidor local sobe
├── docs/                                   # SECURITY.md, RELEASE.md, UPSTREAM.md
└── .github/workflows/ci.yml                # CI (scripts + testes Rust)
```

## Identidade visual (SquadIA Brand Kit)

A identidade oficial da marca fica em `SquadIA-Brand-Kit/` (logos, símbolo, ícones do app, ícones dos agentes, tokens e mockup) e é aplicada em:

- **Shell desktop**: splash em `frontend/index.html`, ícones do Tauri em `src-tauri/icons/` e cor de fundo da janela (`#0B101C`).
- **UI web (`paperclip/ui`)**: tema dark-first em `ui/src/squadia-brand.css` (Night `#0B101C`, Surface `#141D2D`, Panel `#1B293A`, gradiente Cyan `#59E4EA` → Blue `#5C94F2` → Violet `#A36AF1`, Inter), favicons/metadados em `ui/index.html` e `ui/public/`, assets em `ui/public/brands/squadia/`.
- **Agentes e páginas da agência**: ícones dos especialistas em `AgentAvatar` e nas páginas `ui/src/pages/squadia/*`.
- **Agentes de IA**: cópia do kit em `squadia-bundle/brand/SquadIA-Brand-Kit/`, referenciada pela skill `identidade-visual` e pelo Diretor Criativo para materiais da própria SquadIA.

## Idiomas (English · Português · Español)

O usuário escolhe o idioma no menu da conta (canto inferior esquerdo → **Idioma / Language**) ou em Configurações. A preferência fica salva em `localStorage` (`paperclip.locale`) e é aplicada na hora, sem recarregar; `pt`, `pt-BR`, `es-*` e `en-*` são normalizados para `pt-BR`, `es` e `en`.

- **Textos da interface**: `paperclip/ui/src/i18n/app/{en,pt-BR,es}.json` (navegação, conta, tema, chat, tarefas, etc.) — validação de paridade em `i18n/app-locales.test.ts`.
- **Jornada SquadIA**: `paperclip/ui/src/i18n/squadia-text.ts` cobre Agência SquadIA, abas Hoje/Campanhas/WhatsApp/Conexões, Wizard e Diagnóstico nos três idiomas (com interpolação `{var}`).
- **Splash**: `frontend/index.html` detecta o idioma do sistema (`navigator.language`) e traduz mensagens de status.
- **Fallback automático (telas administrativas do Paperclip)**: `paperclip/ui/src/i18n/auto/{pt-BR,es}.json` (~6.6 mil textos estáticos traduzidos em lote via Google Translate, revisáveis) aplicados por `i18n/dom-translator.ts` em nós de texto e atributos `placeholder`/`title`/`aria-label`, sem tocar em conteúdo de editor/código/agentes. Textos já traduzidos pelos hooks explícitos são preservados.
- **Fora do escopo**: mensagens geradas pelo servidor/agentes (conteúdo de conversas, erros de API) e textos dinâmicos montados em runtime (contagens, datas) permanecem no idioma de origem.

## Funcionalidades da camada SquadIA (`/api/squadia`)

- **Contexto do negócio**: `squadia-context.json` é a fonte da verdade; `business.md`, `audience.md` e `offers.md` são derivados para os agentes. Instalações antigas só com markdown continuam sendo lidas.
- **Integrações**: Meta Ads/Instagram, WhatsApp Cloud API + Evolution API, Google Ads, GA4 e CRM (Webhook/HubSpot/RD Station), com teste de conexão por provedor.
- **Plugin de conectores (`squadia.meta-stack`)**: Meta Ads, Instagram e WhatsApp também são expostos como conectores nativos do Paperclip (apps `meta-ads`, `instagram`, `whatsapp`), com ferramentas para os agentes via gateway de ferramentas (leitura liberada; escrita com aprovação "perguntar antes"). O Wizard e a aba Conexões continuam sendo a fonte da configuração: ao salvar, o servidor cria/atualiza as conexões do Paperclip automaticamente (segredo no cofre, settings de conta/IDs, acesso para todos os agentes).
- **OAuth**: Google (PKCE, refresh automático de access token) e Meta (token de longa duração + renovação).
- **Meta Ads**: listar/criar campanhas (sempre `PAUSED`), ativar/pausar, orçamento diário, insights por período.
- **Instagram**: publicar post, agendar posts (publicados pelo scheduler em background) e cancelar agendamentos.
- **WhatsApp**: enviar texto/template, listar templates aprovados, presets de follow-up.
- **Leads/CRM**: cadastro manual, atualização de status e webhook público de captação (`POST /api/squadia/webhooks/lead?key=...`).
- **Relatórios**: geração de snapshot com Meta Ads + GA4 e histórico.
- **Diagnóstico e auditoria**: `/diagnostics` (versão, caminhos, cifragem, contadores, erros) e `/audit` (trilha JSONL de mutações).

## Segurança em resumo

- Token de sessão por execução (`x-squadia-token`) protege todas as rotas `/api/squadia/*` (exceto callbacks OAuth e webhook de leads, com validação própria).
- Segredos são cifrados em repouso (AES-256-GCM) com chave mestra guardada no keyring do SO (fallback: `master.key` 0600).
- Integrações são disponibilizadas aos agentes apenas em memória (`process.env`); `.env` em texto plano não é mais gravado por padrão (`SQUADIA_SYNC_ENV=1` reativa o espelho legado).
- CSP restritiva no webview, validação Zod de payloads, URLs `http(s)` validadas, retry limitado e erros de provedor mapeados (401/429/502/504).
- Detalhes e limitações em [docs/SECURITY.md](docs/SECURITY.md).

## Instalação, Build e Execução

```bash
cd squadia-desktop

# 1. Instalar a CLI do Tauri v2
npm install

# 2. Instalar dependências e compilar o Paperclip (UI + Server com módulo SquadIA)
npm run prepare:paperclip

# 3. Rodar em modo desenvolvimento
npm run dev            # equivale a `tauri dev`

# 4. Gerar o instalador final (.AppImage/.deb, .dmg, .msi/.exe)
npm run build          # estagia o sidecar (Paperclip + Node) e roda `tauri build`
```

Requisitos de desenvolvimento: Node.js ≥ 24.11, pnpm ≥ 9, Rust estável e as dependências de sistema do Tauri v2.

Veja [docs/RELEASE.md](docs/RELEASE.md) para empacotamento, poda do sidecar, updater e assinatura.

## Testes

```bash
npm test                                   # scripts de empacotamento (node --test)
npm run test:rust                          # shell Rust (cargo test --lib)
pnpm --dir paperclip --filter @paperclipai/server exec vitest run src/__tests__/squadia.test.ts
pnpm --dir paperclip --filter @paperclipai/ui exec vitest run src/api/squadia.test.ts
npm run test:e2e                           # boot headless (Xvfb): token, cifragem, single-instance, shutdown
```

## Onde ficam os dados (`app_data_dir`)

- **Linux:** `~/.local/share/com.squadia.desktop/`
- **macOS:** `~/Library/Application Support/com.squadia.desktop/`
- **Windows:** `%APPDATA%\com.squadia.desktop\`

Dentro dessa pasta ficam:

- keyring do SO — chave mestra (32 bytes) usada para cifrar segredos (em ambientes sem keyring, `master.key` 0600 no diretório de dados);
- `squadia-integrations.json` — credenciais locais da stack (segredos cifrados com `enc:v1:`); em memória são expostas aos agentes via `process.env`;
- `squadia-context.json` — contexto do negócio em JSON;
- `squadia-bundle/context/` — arquivos `business.md`, `audience.md` e `offers.md` derivados;
- `squadia-leads.json`, `squadia-instagram-schedules.json`, `squadia-reports.json` — dados da agência;
- `squadia-audit.log` — trilha de auditoria (JSONL, rotação em 1 MB);
- `.squadia-bundle-manifest.json` — hashes dos arquivos do bundle para atualização segura sem sobrescrever edições do usuário;
- `.squadia-bundle-sync.json` — hash do último conteúdo sincronizado com o banco do Paperclip (agentes/skills); quando o bundle muda, as instruções dos agentes e skills são atualizadas via API no próximo boot;
- `runtime/paperclip/` — runtime do Paperclip extraído de `paperclip-runtime.tar.gz` no primeiro boot (e após atualizações);
- `paperclip/` — banco de dados embutido, agentes, skills, plugins e logs;
- `.squadia-seeded-v1` — marcador de primeiro boot.

## Limitações conhecidas

- O bundle não traz conectores próprios (arquivos legados removidos): as integrações vivem na API `/api/squadia` e nas variáveis de ambiente herdadas pelos agentes; o catálogo nativo de conexões do Paperclip continua disponível em `/apps`.
- A poda de runtimes no sidecar remove os agentes OpenCode/Codex/Copilot (não usados pelo bundle, que usa `claude_local`).
