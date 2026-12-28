# Segurança — SquadIA Desktop

## Modelo de ameaça

O app roda um servidor Paperclip local ligado apenas em `127.0.0.1` numa porta
livre e exibe a UI dessa origem dentro do webview Tauri. Os ativos sensíveis são:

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

- O shell Rust cria `master.key` (32 bytes, 64 hex) com permissão `0600` no
  diretório de dados do app e o injeta via `SQUADIA_MASTER_KEY`
  (sobrescrevível por variável de ambiente para testes/CI).
- O servidor cifra todos os campos secretos de `squadia-integrations.json`
  com AES-256-GCM (`enc:v1:<iv>:<tag>:<ciphertext>`), escrevendo o arquivo com
  modo `0600` de forma atômica (tmp + rename).
- Sem a chave mestra os valores cifrados são decriptados como vazios (nunca
  expostos); o diagnóstico (`/api/squadia/diagnostics`) mostra se a cifragem está ativa.
- A API nunca devolve segredos: apenas flags `*HasToken`, `*HasKey`, etc.

> Limitação conhecida: o espelho `.env` da instância Paperclip (`SQUADIA_SYNC_ENV`,
> ativo por padrão por compatibilidade com os agentes) contém os valores em texto
> plano com permissão `0600`. Defina `SQUADIA_SYNC_ENV=0` para desativá-lo quando
> os agentes não precisarem das variáveis.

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
- O endpoint `POST /api/squadia/system/open-url` (protegido pelo token de sessão)
  só abre URLs `http(s)` no navegador do sistema.
- `tauri-plugin-updater` registrado; artefatos de atualização só são gerados
  quando o pubkey/endpoint são fornecidos no build (ver `docs/RELEASE.md`).

## Recomendações futuras

- Migrar `master.key` para o keyring nativo do SO (Keychain/DPAPI/Secret Service)
  via `keyring` crate ou `tauri-plugin-stronghold`.
- Integrar os conectores do bundle ao sistema de segredos nativo do Paperclip em
  vez do espelho `.env`.
- Avaliar assinatura/verificação dos recursos empacotados no updater.
