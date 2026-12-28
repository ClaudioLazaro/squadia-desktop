# Release e empacotamento

## Visão geral

O instalador precisa levar três coisas além do binário Tauri:

1. `squadia-bundle/` (produto: empresa, agentes, skills, conectores) — declarado em `tauri.conf.json`;
2. o runtime do Paperclip (server `dist` + `ui-dist` + `node_modules` + `packages`) — estagiado por `scripts/prepare-sidecar.mjs`;
3. o binário do Node.js (`>= 24.11`) — copiado do host de build para `src-tauri/resources/node[.exe]`.

O comando `npm run build` (`scripts/build-release.mjs`) executa o preparo do
sidecar, gera uma configuração de release temporária que inclui os recursos
`../squadia-bundle`, `resources/paperclip` e `resources/node`, e chama
`tauri build --config`.

## Comandos

```bash
# Build completo (UI + server + sidecar + instaladores)
npm run build

# Reaproveitar dist já existente do Paperclip (mais rápido)
node scripts/prepare-sidecar.mjs --skip-build

# Apenas estagiar o sidecar (sem chamar o Tauri)
npm run prepare:sidecar

# Testar o sidecar estagiado sem abrir o app
cd src-tauri/resources/paperclip/server
../../node --import ./node_modules/tsx/dist/loader.mjs dist/index.js
```

## Como o sidecar é estagiado

`prepare-sidecar.mjs` cria um espelho do workspace do Paperclip em
`src-tauri/resources/paperclip`:

- `node_modules/` — layout pnpm (symlinks + `.pnpm`), copiado com hardlinks quando possível;
- `server/` — `dist`, `ui-dist`, `server/node_modules`; `server/provider-assets` (327 MB) é removido;
- `packages/` — fontes dos pacotes do workspace (necessárias ao loader `tsx`); `paperclip-runner/runner` e `provider-assets` são excluídos.

Por que não `pnpm deploy`: os pacotes do workspace exportam `./src/*.ts` e o
server compilado resolve módulos vendorizados via `../../../../packages/...`;
o deploy só copia `dist` e quebra esses caminhos.

### Poda de runtimes pesados

Sem poda o sidecar passa de 4 GB. `pruneMirror` remove (por padrão):

- pacotes binários de plataforma de agentes que o SquadIA não usa:
  `opencode-<os>-*`, `@github/copilot-<os>-*`;
- binários de plataforma do Claude Agent SDK que não correspondem a
  `platform-arch` do build (e variantes `musl` no Linux);
- executáveis > 20 MB em diretórios `bin/` ou `vendor/` dentro dos wrappers JS
  (`@openai/codex`, `opencode-ai`, `acpx`), mantendo os pacotes JS para os
  imports estáticos do runner.

Use `--keep-heavy-agents` para desativar a poda. O bundle SquadIA usa apenas o
adapter `claude_local`, por isso o runtime Claude do host é preservado.

Tamanho de referência (Linux x64): ~2,2 GB estagiados; o instalador comprime
isso (esperado ~0,8–1,0 GB). Rodar `npm run build` em cada sistema operacional
gera instaladores nativos para aquele alvo.

## Resolução em runtime (Rust)

`src-tauri/src/paperclip.rs` procura, nesta ordem:

- **Paperclip:** `SQUADIA_PAPERCLIP_DIR` → `resource_dir/{paperclip,resources/paperclip,_up_/...}` → caminho de desenvolvimento (somente build debug).
- **Node:** `SQUADIA_NODE_BIN` → `resource_dir/{node,node.exe,resources/node,...}` → `node` no `PATH` (fallback de desenvolvimento).
- **Bundle:** `SQUADIA_BUNDLE_DIR` → recursos → `../squadia-bundle` (dev).

Em release não existe fallback para `pnpm dev`: se o runtime estiver ausente o
app mostra um erro claro em vez de tentar usar ferramentas de desenvolvimento.

## Auto-update

O plugin `tauri-plugin-updater` está registrado. Para gerar artefatos de
atualização e configurar o endpoint, exporte antes do build:

```bash
npx tauri signer generate -w ~/.tauri/squadia.key   # gera pubkey/private key
export SQUADIA_UPDATER_PUBKEY="<conteúdo do .key.pub>"
export SQUADIA_UPDATER_ENDPOINT="https://exemplo.com/updates/latest.json"
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/squadia.key)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="..."
npm run build
```

Sem essas variáveis o build segue normalmente, apenas sem `createUpdaterArtifacts`
e sem configuração de endpoint.

## Assinatura de código

- **macOS:** `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` (notarização).
- **Windows:** certificado Authenticode via `certificateThumbprint`, `digestAlgorithm`, `timestampUrl` em `bundle.windows` ou `TAURI_SIGNING_PRIVATE_KEY` para o updater.

Esses segredos ficam no CI (nunca no repositório).

## Checklist de verificação pós-build

1. App abre na tela de carregamento e navega para `http://127.0.0.1:<porta>/squadia?__squadia_token=...`.
2. A URL perde o parâmetro `__squadia_token` após carregar (a UI limpa).
3. `GET /api/squadia/state` sem header responde 401.
4. `~(app_data_dir)/master.key` existe com permissão `0600`; `squadia-integrations.json` contém `enc:v1:` para os segredos.
5. `GET /api/squadia/diagnostics` mostra `encryptionEnabled: true` e caminhos corretos.
6. Abrir uma segunda instância apenas foca a janela existente.
7. Fechar a janela encerra o processo Node filho (sem processos órfãos).
