# Segurança — SquadIA Desktop

## Modelo de ameaça

O app roda um servidor Paperclip local ligado apenas em `127.0.0.1` numa porta
loopback persistida em `app_data_dir/paperclip-server-port` (reutilizada entre reinícios para permitir a reconexão de runners nativos) e exibe a UI dessa origem dentro do webview Tauri. Os ativos sensíveis são:

- tokens das integrações (Meta, WhatsApp, Google Ads, GA4, CRM) em `squadia-integrations.json`;
- o arquivo `.env` da instância Paperclip (espelho opcional);
- a chave mestra de cifragem (`master.key`);
- a chave do webhook público de leads;
- as ações de efeito financeiro/externo (ativar campanha, alterar orçamento, publicar no Instagram, enviar WhatsApp).

## Controles implementados

### 1. Token de sessão por execução

- No boot, o shell Rust gera 48 caracteres hexadecimais aleatórios (`getrandom`)
  e os passa ao servidor via `SQUADIA_SESSION_TOKEN`.
- A janela navega para `/squadia?__squadia_token=<token>`; a UI captura o token,
  guarda em `sessionStorage`, remove-o da URL (`history.replaceState`) e passa a
  enviá-lo no header `x-squadia-token` em todas as chamadas `/api/squadia/*`.
- O middleware do router (`server/src/routes/squadia/index.ts`) rejeita com 401
  qualquer requisição sem o token (comparação em tempo constante).
- Caminhos públicos: callbacks OAuth (protegidos por `state` de uso único e PKCE)
  e o webhook de leads (protegido pela chave compartilhada `webhooks.leadKey`).

### 2. Cifragem de segredos em repouso

- O shell Rust obtém a chave mestra (32 bytes, 64 hex) nesta ordem:
  `SQUADIA_MASTER_KEY` (env) → `master.key` existente → keyring do SO
  (`com.squadia.desktop` / `squadia-master-key-v1`: Keychain no macOS,
  Credential Manager no Windows, Secret Service no Linux) → chave nova gravada
  no keyring do SO. Se o keyring não estiver disponível (ex.: Linux headless ou
  keyring bloqueado), cria `master.key` com permissão `0600` no diretório de
  dados do app. `SQUADIA_DISABLE_KEYRING=1` força o modo arquivo.
- A chave resolvida é injetada no servidor via `SQUADIA_MASTER_KEY`.
- O servidor cifra todos os campos secretos de `squadia-integrations.json`
  com AES-256-GCM (`enc:v1:<iv>:<tag>:<ciphertext>`), escrevendo o arquivo com
  modo `0600` de forma atômica (tmp + rename).
- Sem a chave mestra os valores cifrados são decriptados como vazios (nunca
  expostos); o diagnóstico (`/api/squadia/diagnostics`) mostra se a cifragem está ativa.
- A API nunca devolve segredos: apenas flags `*HasToken`, `*HasKey`, etc.

### 2.1. Variáveis de ambiente para os agentes (sem `.env` em texto plano)

- Na criação do router, `syncProcessEnvFromIntegrations()` carrega as integrações
  persistidas e popula `process.env` apenas em memória; os processos de agentes
  filhos do Paperclip herdam essas variáveis.
- O espelho legado `.env` da instância Paperclip **não é mais gravado por padrão**.
  Ele só é escrito se `SQUADIA_SYNC_ENV=1` for definido explicitamente.

### 2.2. Plugin de conectores e cofre do Paperclip

- Ao salvar Meta/Instagram/WhatsApp no Wizard/Conexões, o servidor sincroniza
  os dados para conexões nativas do Paperclip via API local — o segredo
  (access token / API key) é gravado no cofre de segredos do Paperclip
  (`credentialValues`), não em `settings`, e as settings carregam apenas IDs
  (conta de anúncios, Instagram ID, Phone Number ID, WABA ID, URL/instância).
- A conexão é instalada com grant `organization` para todos os agentes
  (`access: "all_agents"`): ferramentas de leitura ficam habilitadas e
  ferramentas de escrita (criar/ativar campanha, orçamento, publicar, enviar
  mensagem) ficam como "perguntar antes" (aprovação). Re-sincronizações
  reutilizam a conexão existente (`reconnectConnectionId`) e renovam o segredo.
- O plugin roda como worker de plugin do Paperclip (código confiável local) e
  apenas chama as APIs oficiais (Graph API v21.0 / Evolution API) com a
  credencial resolvida pelo host para cada conexão.

### 3. OAuth com renovação automática

- Google Ads e GA4: OAuth 2.0 Authorization Code + PKCE, `access_type=offline`,
  refresh token armazenado de forma cifrada. Access tokens expirados são
  renovados automaticamente antes da chamada (janela de 60s) e também após um
  401 do provedor.
- Meta: OAuth com troca por token de longa duração; renovação automática via
  `fb_exchange_token` quando `metaAppId`/`metaAppSecret` estão configurados.
- Tokens antigos/estáticos continuam suportados para retrocompatibilidade; o
  Windows/macOS/Linux recebem um aviso quando não há refresh token.

### 4. Validação e robustez das integrações

- Todos os corpos de requisição são validados com Zod (tamanhos máximos, enums).
- URLs fornecidas pelo usuário (`evolutionUrl`, `webhookUrl`, `imageUrl`, OAuth)
  precisam ser `http(s)` absolutas.
- `fetchJson` aplica timeout (15s), normaliza erros para status HTTP coerentes
  (401/429/502/504) e faz retry limitado: GETs em 429/5xx/erro de rede (máx. 2),
  mutações apenas em 429 com `Retry-After`, para não duplicar envios/criações.
- Headers nunca são logados; tokens não aparecem em logs nem em respostas.

### 5. Trilha de auditoria e diagnóstico

- Toda mutação (salvar contexto/integração, testar conexão, criar/ativar/orçar
  campanha, publicar/agendar Instagram, enviar WhatsApp, criar/atualizar lead,
  gerar relatório, OAuth) gera uma linha JSON em `squadia-audit.log` (sem segredos),
  com rotação em 1 MB.
- `GET /api/squadia/diagnostics` expõe versão, uptime, caminhos, cifragem,
  contadores, últimos erros (ring buffer em memória) e últimas 15 entradas de auditoria.

### 6. Webview Tauri

- CSP restritiva definida em `src-tauri/tauri.conf.json` (scripts apenas da
  própria origem e inline; conexões restritas a loopback + HTTPS).
- `tauri-plugin-single-instance` impede duas instâncias sobre o mesmo banco.
- O runtime do Paperclip é distribuído como `paperclip-runtime.tar.gz` e extraído para `<app_data_dir>/runtime/paperclip` no primeiro boot.
- Fechar a janela ou receber `SIGINT`/`SIGTERM`/`SIGHUP` encerra o processo Node filho (e o PostgreSQL embutido) de forma limpa.
- Links externos no webview passam por um script de inicialização que intercepta cliques/`window.open` e invoca o comando Rust `open_external_url`; apenas URLs `http(s)`, `mailto:` e `tel:` são abertas no navegador padrão do sistema (`xdg-open`/`open`/`rundll32`). URLs locais (`127.0.0.1`, `localhost`, `tauri.localhost`) e `about:blank` permanecem no webview. O endpoint legado `POST /api/squadia/system/open-url` (protegido pelo token de sessão) também valida `http(s)`.
- **IPC remoto mínimo (Master Reset)**: como a UI é servida por `http://127.0.0.1:<porta>`, o webview só recebe permissão para os comandos nativos via capability dedicada `remote-local-ipc` (`local: false`, `remote.urls: ["http://127.0.0.1:*"]`, permissões apenas `allow-open-external-url` e `allow-master-reset`; sem `core:default`/updater). `build.rs` restringe os comandos de app com `AppManifest::commands`; a capability local `default` mantém `core:default`/`updater:default` para a página empacotada. O comando `master_reset` exige a frase exata `RESETAR TUDO` (comparação exata após `trim`), grava um marker 0600 em `app_data_dir` e só apaga no boot seguinte uma allowlist fixa de dados/caches do app — nunca caminhos arbitrários — preservando porta persistida, chave mestra, `.env` da instância, runtime do runner e componentes baixados (salvo opt-in explícito `removeComponents`). Em falha de remoção o marker é mantido e o app não inicia com dados parcialmente limpos; a operação é irreversível e exige confirmação digitada na UI.
- `tauri-plugin-updater` registrado; artefatos de atualização só são gerados
  quando o pubkey/endpoint são fornecidos no build (ver `docs/RELEASE.md`).

### 7. Creative Engine (produção de artefatos)

- **Capability mínima no core**: plugins só anexam arquivos com `issue.attachments.write`; o host valida empresa/issue/visibilidade, tipo permitido, limites de tamanho (100 MB geral / 200 MB vídeo), sanitiza SVG e grava no storage do Paperclip, registrando atividade.
- **Origens de arquivo restritas**: `filePath` só é aceito dentro do diretório de dados do Creative Engine ou de `SQUADIA_CREATIVE_ALLOWED_ROOTS`; anexos e artefatos são resolvidos por id com escopo de empresa. Caminhos fora dos diretórios autorizados retornam `path_not_allowed`.
- **Processos isolados**: FFmpeg, Piper, whisper.cpp e Chromium rodam via `spawn` sem shell, com allowlist do catálogo, ambiente mínimo (sem segredos herdados), timeout/abort e saída limitada. HTML é renderizado com JavaScript desativado, DNS externo bloqueado e perfil temporário; SVG é sanitizado antes do Resvg.
- **Downloads verificados**: somente HTTPS; SHA-256 e tamanho são comparados antes de extrair; arquivos compactados têm proteção contra path traversal e limites de entradas/tamanho. FFmpeg distribuído é build LGPL (sem componentes GPL); Piper/whisper/vozes/modelos exigem autorização explícita. Nenhum segredo é gravado em logs, config ou artefatos.
- **Provedores externos opcionais**: desativados por padrão (`externalProvidersEnabled`); credenciais apenas como `secret_ref` resolvido em tempo de chamada; provedores pagos exigem `allowPaidProviders`, `maxCostCentsPerJob` e `authorizeSpend: true`; chamadas e custos estimados ficam registrados em `creative_provider_usage`. Isso vale também para geração/edição de assets com IA (`creative_generate_asset`, `creative_edit_asset`) e revisão multimodal/OCR (`kind: "vision"` / `openaiVisionModel`). Sem provedor de visão configurado, a revisão declara `multimodal`/`ocr` como `unavailable` e não faz chamadas externas.
- **Fontes licenciadas embarcadas**: fontes OFL 1.1 (Inter, Poppins, DM Serif Display, Bebas Neue) são distribuídas em `assets/fonts/` e copiadas para `dist/fonts/` no build, com textos de licença; não dependem de fontes do sistema e são lidas apenas do pacote do plugin (`SQUADIA_CREATIVE_FONTS_DIR` opcional).
- **Scene Graph e SVG**: conteúdo de cenas é estruturado; SVG inline em camadas `vector`/`svg` e logos são sanitizados (sem scripts, `foreignObject`, handlers inline ou URLs externas) antes do Resvg; cenas não buscam URLs remotas — imagens precisam ser anexos/artefatos/arquivos autorizados/data URI. Renderização é bloqueada com erros críticos de layout (overflow/corte/sobreposição/contraste/imagem ausente/distorção) salvo `allowLayoutErrors: true` para depuração.
- **Local-first honesto**: `provider: "local"` em assets gera apenas fundos/padrões procedurais (sem IA generativa); upscale/outpaint local marca `generative: false`; nenhuma chamada externa é feita sem provedor configurado e autorizado.
- **Aprovação e publicação**: nenhuma ferramenta publica em redes ou ativa gasto; entregas finais podem criar cartão `request_confirmation` na issue via `creative_request_approval`.

- **Creative Studio / Biblioteca (fb28)**: documentos `squadia.studio.v1` e OTIO são validados/limitados no worker e nas rotas da UI (`routes-studio.ts`): schema, dimensões, camadas ≤ 250, duração, documento ≤ 4 MB, remoção de chaves de protótipo, render apenas de fontes OFL embarcadas e mídia resolvida por `assetId`/`artifactId`/`attachmentId`/`filePath` autorizado/data URL (URLs remotas em OTIO não são baixadas implicitamente). Rotas `/api/squadia/creative/*` usam o `sessionTokenGuard` e filtram sempre por `companyId`; o download de conteúdo de ativos/artefatos valida a empresa antes de servir o arquivo. Ativos da biblioteca são escopados por empresa/cliente/campanha; proveniência é sanitizada e limitada.
- **Gateway multimodal (fb28)**: provedores externos só com `externalProvidersEnabled`; credenciais via `ctx.secrets.resolve` (nunca em logs/artefatos); custos exigem `allowPaidProviders`, `maxCentsPerJob` e `authorizeSpend=true`; respostas de mídia são baixadas apenas de URLs retornadas pelo próprio provedor, com timeout/limite; conteúdo gerado é salvo como rascunho (`draft`) com licença `provider-terms` até aprovação humana.
- **Blender/ComfyUI (fb28)**: componentes opcionais exigem autorização explícita (`authorize=true`), HTTPS e SHA-256/tamanho fixados. Blender roda em workspace isolado sob `<dataDir>/jobs` com ativos copiados para `inputs/` e JSON sem caminhos/IDs do host, script Python embutido sem `eval`, `--factory-startup --disable-autoexec -noaudio --python-exit-code 1`, sem shell, ambiente mínimo, timeout e saída limitada. ComfyUI gerenciado instala runtime Python via `uv` + commit fixo verificado, roda em `127.0.0.1` em porta livre e é encerrado com o engine; modelos/checkpoints não são baixados automaticamente. `.dmg` do Blender só é extraído no macOS via `hdiutil`.
- **Landing Pages (fb28)**: código gerado é HTML/CSS/JS estático validado por scanner próprio (`scanLandingSecurity`/`assertLandingSecurity`) que rejeita `<script>`, `<iframe>`, `<object>/<embed>`, handlers inline `on*`, `javascript:`, `data:text/html`, `<base>`, `srcdoc`, APIs Tauri (`__TAURI__`), APIs Node/processo e URLs CSS externas; o runtime JS usa `textContent`/DOM APIs (sem `eval`, `new Function` ou `innerHTML` com dados não confiáveis) e a calculadora usa parser aritmético recursivo próprio. O preview (`/api/squadia/creative/landing/projects/:id/view/:companyId/...`) roda em CSP estrita (`connect-src 'none'`, `form-action 'none'`, `frame-src 'none'`, `object-src 'none'`, `base-uri 'none'`), injeta assets da Asset Library somente após validar empresa/cliente/campanha/status, usa cookie `squadia_landing_preview` HttpOnly/SameSite=Strict com path restrito e aceita o cookie no `sessionTokenGuard` apenas para `/creative/landing/projects/`. Sites publicados localmente são servidos por rotas públicas registradas antes do guard, a partir de `<creativeDataDir>/landing-published/<slug>/`, com allowlist de extensões/nomes (`index.html`, `styles.css`, `app.js`, `assets-data.js`, `assets/**`), defesa de path traversal e sem servir `site.json`/`landing.json`; CSP do site restringe `connect-src`/`form-action` a `'self'`. Leads exigem consentimento explícito (LGPD), descartam honeypot silenciosamente, aplicam rate limit por site+IP e limites de corpo/campos, gravam em arquivo 0600 e no CRM local, e encaminham para webhooks/CRM/CDP somente com URLs http(s) validadas, sem credenciais na URL, sem redirecionamentos e bloqueando hosts de metadata/link-local (loopback permitido para integrações locais). Eventos usam allowlist e removem chaves de PII (`email`, `phone`, `name`, `message`, `cpf`, `cnpj`, segredos). Publicação externa (Cloudflare Pages, Vercel, Netlify, S3-compatível, servidor próprio) exige sempre `authorize: true` explícito; credenciais são resolvidas por referências do cofre (`tokenRef`, `accessKeyIdRef`, `secretAccessKeyRef`, `sessionTokenRef`, `webhookSecretRef`) ou fornecidas na chamada, nunca são retornadas em respostas/artefatos/logs e não há provedor obrigatório (adaptador padrão é local). Adaptadores externos foram verificados contra servidor HTTP de teste, não contra contas reais.
- **Pipeline de qualidade (fb28)**: não aprova por validade técnica; exige score ≥ limiar e zero falhas críticas, bloqueia fotorrealismo sem revisão multimodal/OCR disponível, respeita limites de tentativas/custo/tempo e só entrega ao Artifact Manager (`pending_approval`) após o gate.

## Recomendações futuras

- Avaliar assinatura/verificação dos recursos empacotados no updater.
- Opcionalmente usar o cofre de segredos do Paperclip (`company_secrets`) como
  provedor adicional para agentes, substituindo as variáveis de ambiente herdadas.
