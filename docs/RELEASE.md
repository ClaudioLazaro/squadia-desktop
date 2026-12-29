# Release e empacotamento

## Visão geral

O instalador precisa levar três coisas além do binário Tauri:

1. `squadia-bundle/` (produto: empresa, agentes, skills, conectores) — declarado em `tauri.conf.json`;
2. o runtime do Paperclip (server `dist` + `ui-dist` + `node_modules` + `packages`) — estagiado por `scripts/prepare-sidecar.mjs`;
3. o runtime do Paperclip compactado em `src-tauri/resources/paperclip-runtime.tar.gz` (~574 MB);
4. o binário do Node.js (`>= 24.11`) — copiado do host de build para `src-tauri/resources/node[.exe]`.

O comando `npm run build` (`scripts/build-release.mjs`) executa o preparo do
sidecar, gera uma configuração de release temporária que inclui os recursos
`../squadia-bundle`, `resources/paperclip-runtime.tar.gz` e `resources/node`, e
chama `tauri build --config`.

Em checkout limpo (CI), `prepare-sidecar.mjs` compila primeiro os pacotes de
workspace que exportam apenas `dist` (`@paperclipai/shared` e
`@paperclipai/plugin-sdk`, via `ensure-build-deps`) antes de buildar UI, server
e os plugins SquadIA; sem isso o `tsc` do server falha em
`Cannot find module '@paperclipai/plugin-sdk'`.

O runtime do plugin inclui `@napi-rs/canvas` (Skia, MIT) além de `sharp` e
`@resvg/resvg-js`; os binários nativos por SO/arch vêm das dependências
opcionais npm do workspace (espelhadas de `paperclip/node_modules/.pnpm` por
`hardlinkOrCopyTree`) — não é necessário instalar Skia/Chromium no sistema.
Blender e ComfyUI **não** são embutidos no instalador: são componentes opcionais
baixados sob demanda pelo gerenciador de componentes do plugin, com SHA-256
verificado e autorização explícita (`components/blender`, `components/comfyui`).
No macOS o componente Blender (.dmg) usa `hdiutil` do sistema para extração.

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

## Pipeline GitHub Actions (`release.yml`)

O workflow `.github/workflows/release.yml` roda em `workflow_dispatch` e em tags `v*`:

| Job | Runner | `SQUADIA_BUNDLE_TARGETS` | Artifact |
| --- | --- | --- | --- |
| Linux x64 | `ubuntu-22.04` | `appimage,deb` | `squadia-linux-x64` |
| macOS arm64 | `macos-15` | `dmg` | `squadia-macos-arm64` |
| macOS x64 | `macos-15-intel` | `dmg` | `squadia-macos-x64` |
| Windows x64 | `windows-latest` | `nsis,msi` | `squadia-windows-x64` |

Cada job instala Node 24, pnpm 9.15.4, Rust estável e dependências do sistema; instala dependências da raiz (`npm ci`) e do Paperclip (`pnpm --dir paperclip install --frozen-lockfile`); executa `node scripts/build-release.mjs`; e envia `src-tauri/target/release/bundle/**` como artifact. Em tags `v*`, o job `release` baixa todos os artifacts, gera `SHA256SUMS.txt` e cria a GitHub Release.

- **Submódulo privado**: configure o secret `SUBMODULE_TOKEN` com um PAT que tenha `Contents: Read` no repositório do fork (`ClaudioLazaro/squadia-paperclip`). O `GITHUB_TOKEN` padrão só lê o repositório atual; sem o secret o checkout do submódulo privado falha. Se o fork for público, o token padrão é suficiente.
- **Assinatura/updater**: os secrets opcionais `TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)`, `SQUADIA_UPDATER_PUBKEY`, `SQUADIA_UPDATER_ENDPOINT` e `APPLE_*` são removidos do ambiente quando vazios; sem eles os artefatos saem sem assinatura e sem updater. Builds macOS sem certificado precisam de liberação do Gatekeeper; Windows sem certificado mostra aviso SmartScreen.
- **Targets por SO**: `scripts/build-release.mjs` define `bundle.targets` por plataforma (`appimage,deb` no Linux, `dmg` no macOS, `msi,nsis` no Windows) e pode ser sobrescrito localmente com `SQUADIA_BUNDLE_TARGETS=... node scripts/build-release.mjs`.
- **Cross-platform**: `paperclip/scripts/prepare-server-ui-dist.mjs` substitui o wrapper bash no script `prepare:ui-dist`; `paperclip/server/scripts/stage-build-assets.mjs` faz as cópias/geração do shim do routines-catalog sem comandos Unix; `scripts/prepare-sidecar.mjs` e `scripts/build-release.mjs` resolvem `pnpm`/Tauri CLI no Windows e incluem `resources/node.exe` no bundle.

## Como o sidecar é estagiado

`prepare-sidecar.mjs` monta um espelho temporário do workspace do Paperclip e o
compacta em `src-tauri/resources/paperclip-runtime.tar.gz`:

- `node_modules/` — layout pnpm (symlinks + `.pnpm`), copiado com hardlinks quando possível;
- `server/` — `dist`, `ui-dist`, `server/node_modules`; `server/provider-assets` (327 MB) é removido;
- `packages/` — fontes dos pacotes do workspace (necessárias ao loader `tsx`); `paperclip-runner/runner` e `provider-assets` são excluídos;
- `skills/` e `skills-releases/` — catálogos de skills embutidas usados pelo import de empresas e pelas rotas de acesso.

Por que não `pnpm deploy`: os pacotes do workspace exportam `./src/*.ts` e o
server compilado resolve módulos vendorizados via `../../../../packages/...`;
o deploy só copia `dist` e quebra esses caminhos.

Por que um `.tar.gz` único: a cópia de recursos do Tauri **ignora symlinks**
(o layout pnpm depende deles) e o empacotamento AppImage roda `linuxdeploy` em
todo ELF dentro dos recursos. O arquivo único preserva symlinks/permissões e
reduz o instalador. No primeiro boot (ou após atualização, quando o marcador
`.squadia-runtime-version` diverge) o shell Rust extrai o arquivo para
`<app_data_dir>/runtime/paperclip` (leva ~30s na primeira execução) e sobe o
servidor a partir dali. Use `--keep-unpacked` em `prepare-sidecar.mjs` para
inspecionar o espelho antes de compactar.

### Poda de runtimes pesados

Sem poda o sidecar passa de 4 GB. `pruneMirror` remove (por padrão):

- pacotes binários de plataforma de agentes que o SquadIA não usa:
  `opencode-<os>-*`, `@github/copilot-<os>-*`;
- binários de plataforma do Claude Agent SDK que não correspondem a
  `platform-arch` do build (e variantes `musl` no Linux);
- executáveis > 20 MB em diretórios `bin/` ou `vendor/` dentro dos wrappers JS
  (`@openai/codex`, `opencode-ai`, `acpx`), mantendo os pacotes JS para os
  imports estáticos do runner.

Use `--keep-heavy-agents` para desativar a poda. O bundle SquadIA usa o runner
nativo com ACPX/Claude (adapter `paperclip_runner`), por isso o runtime Claude
necessário é preservado.

Tamanho de referência (Linux x64): `paperclip-runtime.tar.gz` com ~574 MB +
Node de ~141 MB; o AppImage final fica em torno de ~700 MB. Rodar
`npm run build` em cada sistema operacional gera instaladores nativos para
aquele alvo. Observação: no Windows a extração de symlinks do tar pode exigir
Modo Desenvolvedor/privilegios de symlink (ou empacotar com `node-linker=hoisted`).

## Resolução em runtime (Rust)

`src-tauri/src/paperclip.rs` procura, nesta ordem:

- **Paperclip:** `SQUADIA_PAPERCLIP_DIR` → runtime já extraído em `<app_data_dir>/runtime/paperclip` → extração de `paperclip-runtime.tar.gz` dos recursos → `resource_dir/{paperclip,resources/paperclip,_up_/...}` → caminho de desenvolvimento (somente build debug).
- **Node:** `SQUADIA_NODE_BIN` → `resource_dir/{node,node.exe,resources/node,...}` → `node` no `PATH` (fallback de desenvolvimento).
- **Bundle:** `SQUADIA_BUNDLE_DIR` → recursos → `../squadia-bundle` (dev).

Em release não existe fallback para `pnpm dev`: se o runtime estiver ausente o
app mostra um erro claro em vez de tentar usar ferramentas de desenvolvimento.

A porta loopback do servidor é persistida em `<app_data_dir>/paperclip-server-port`
e reutilizada em reinícios quando disponível (`resolve_server_port` em
`src-tauri/src/paperclip.rs`); só é escolhida uma nova porta livre se a salva
estiver ocupada. Isso mantém a URL dos runners duráveis estável entre reinícios.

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

## Verificação automatizada

`./scripts/e2e-headless.sh` (ou `npm run test:e2e`) sobe o binário de debug sob
Xvfb com diretório de dados isolado e valida healthcheck, token de sessão,
leads/integrações, cifragem em disco, ausência de `.env`, carregamento do
`/squadia` pelo webview, single-instance e shutdown gracioso por `SIGTERM`.
Requer `xvfb-run` e o build de debug (`cargo build --manifest-path src-tauri/Cargo.toml`).

## Checklist de verificação pós-build

0. Primeiro boot extrai o runtime para `<app_data_dir>/runtime/paperclip` com `.squadia-runtime-version`; boots seguintes reaproveitam a extração.
1. App abre na tela de carregamento e navega para `http://127.0.0.1:<porta>/squadia?__squadia_token=...`.
2. A URL perde o parâmetro `__squadia_token` após carregar (a UI limpa).
3. `GET /api/squadia/state` sem header responde 401.
4. `~(app_data_dir)/master.key` existe com permissão `0600`; `squadia-integrations.json` contém `enc:v1:` para os segredos.
5. `GET /api/squadia/diagnostics` mostra `encryptionEnabled: true` e caminhos corretos.
6. Abrir uma segunda instância apenas foca a janela existente (a segunda sai com código 0).
7. Fechar a janela (ou enviar `SIGTERM`) encerra o processo Node filho e o PostgreSQL embutido (sem processos órfãos).
