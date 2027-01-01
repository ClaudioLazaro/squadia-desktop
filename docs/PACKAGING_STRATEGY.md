# Estratégia de empacotamento e instalador enxuto

Status: **Fase 2 quase concluída** — modo `bundle` é o padrão (boot sem `tsx`, mirror como fallback explícito), com boot empacotado validado em Linux x64 com Node v24.15.0; smoke macOS/Windows permanece bloqueio externo.

## Problema atual

`scripts/prepare-sidecar.mjs` copia um espelho do workspace Paperclip (`node_modules` pnpm completo, `server`, `packages` fontes, `skills`, `skills-releases`) para `src-tauri/resources/paperclip-runtime.tar.gz`; o servidor roda via `tsx` em produção e o shell Rust extrai o tar no primeiro boot. Referência documentada: runtime ~574 MB + Node ~141 MB + AppImage ~700 MB.

## Arquitetura alvo

1. **Runtime de produção pré-compilado**: usar `paperclip/server/scripts/bundle-runtime.mjs` (esbuild + splitting + metafile) para server/plugins; carregar apenas módulos nativos/assets/workers/arquivos dinâmicos comprovadamente necessários. Eliminar `tsx` do boot normal quando o bundle cobrir todos os pontos de entrada.
2. **Allowlist + manifesto versionado** (`scripts/packaging/runtime-manifest.mjs` a criar):
   - `schema`, `runtimeVersion`, `platform`, `arch`, `builtAt`, `nodeVersion`, `files[]` com caminho relativo, tamanho e SHA-256, `entrypoints`;
   - permitir binários por SO/arch (incluindo `sharp`/`canvas`/`resvg`/`embedded-postgres` enquanto necessários);
   - manifesto embutido no `.tar.gz` e verificado na extração.
3. **Extração atômica e rollback** em `src-tauri/src/paperclip.rs`:
   - extrair para diretório temporário com validação de manifesto/hash;
   - trocar diretório por rename atômico e gravar marcador de runtime (`versão + digest`); em falha manter runtime anterior;
   - reutilizar runtime existente quando marcador/digest conferirem; nunca apagar dados do usuário.
4. **Otimização Rust**: comparar `opt-level`, `lto`, `strip`, `codegen-units` em perfil release medindo tamanho do binário/startup; não comprometer performance.
5. **Fallback seguro**: flag `SQUADIA_RUNTIME_PACKAGING=mirror|bundle` — **padrão `bundle`**; Rust prefere `dist-runtime/index.mjs`, cai para `dist/index.js` em Node puro (sem `tsx`) e `mirror` permanece disponível como opt-in.

## Validação

- `npm test` (scripts de empacotamento, incluir testes do manifesto/allowlist).
- Medir tamanho compactado/descompactado, tempo de extração, primeira inicialização e subsequente, RSS e contagem de processos; registrar antes/depois em `docs/MIGRATION_PROGRESS.md`.
- Testar boot sem rede, componentes opcionais ausentes, runtime corrompido (rollback) e reutilização de runtime válido.
- Verificar licenças/THIRD_PARTY_NOTICES de tudo que permanecer no bundle.


## Implementado nesta etapa (2026-12-31)

- `scripts/packaging/runtime-manifest.mjs`: schema versionado `squadia.runtime-manifest.v1`, allowlist de runtime (`RUNTIME_ALLOWLIST`), classificação de exclusões de desenvolvimento/agentes pesados, geração determinística de manifesto (caminho relativo, tipo, tamanho, SHA-256 para arquivos, alvo para symlinks), escrita de `runtime-manifest.json` e `verifyRuntimeManifest` com rejeição de caminhos inseguros (`..`, absolutos) e detecção de divergência/tamanho/hash/symlink ausente.
- Integração **opt-in** em `scripts/prepare-sidecar.mjs`: com `SQUADIA_RUNTIME_MANIFEST=1`, o manifesto é escrito dentro do diretório estagiado antes de `packRuntime` (exclui devDependencies conhecidas) e passa a viagem dentro do `.tar.gz`. Sem a variável, o comportamento de release atual permanece idêntico.
- Testes: `scripts/runtime-manifest.test.mjs` (2 testes: geração/verificação/tamper e rejeição de caminho inseguro + exclusões).

## Pendências explícitas da Fase 2

- **Promoção a padrão (2027-01-01):** `bundle` é o modo padrão; `tsx` removido do espelho empacotado (`pruneBundleMirror`: `server/node_modules/tsx`, `node_modules/.pnpm/tsx@*`, symlinks pendentes); `server_command` não usa mais loader `tsx` em produção (fallback `dist/index.js` em Node puro); runtime empacotado real (661 MB compactado, 2,7 GB extraído) extraído e iniciado com Node v24.15.0 — healthcheck OK em 7,3 s (evidência `docs/evidence/packaged-runtime-boot-node24-2027-01-01.json`). Validação macOS/Windows permanece pendente por ausência de host.
- ~~Flag `SQUADIA_RUNTIME_PACKAGING=mirror|bundle`~~ **implementada**: `bundle` executa `build:runtime` (esbuild/splitting) no `prepare-sidecar.mjs` e o shell Rust (`paperclip.rs`) prefere `server/dist-runtime/index.mjs` quando presente; validação de manifesto/extração aceita qualquer um dos dois entrypoints e mantém swap atômico/rollback. Testes de seleção de modo e preferência de entrypoint no Rust. `pruneBundleMirror` remove no modo bundle `server/src`, `server/scripts` e source maps de `server/dist`/`dist-runtime` (preservando entrypoints/assets/migrations; teste unitário). Ainda falta: remover `tsx` do boot normal/pacote, validar smoke Linux/macOS/Windows e tornar bundle o padrão após paridade.
- ~~Verificar o manifesto no shell Rust e implementar extração atômica com staging + rename + rollback~~ **implementado nesta etapa**: `verify_runtime_manifest` valida schema `squadia.runtime-manifest.v1`, caminhos relativos sem `..`, tamanho, SHA-256 (`sha2` já presente no lockfile como dependência direta justificada) e symlinks quando `runtime-manifest.json` existe no arquivo (arquivos antigos sem manifesto continuam aceitos); `activate_runtime_directory` faz swap com backup `paperclip.previous-<pid>` e restaura o runtime anterior em falha; testes Rust `verifies_runtime_manifest_and_rejects_tampered_files` e `activate_runtime_directory_swaps_and_restores_previous_runtime`.
- Medir tamanho compactado/descompactado, tempo de extração/primeira inicialização e perfis Rust `lto/strip/codegen-units` em ambiente de release (não medido neste host).

## Otimização de bundle (2027-01-01 — missão de finalização)

Inventário real antes/depois (`scripts/runtime-inventory.mjs`):
`docs/evidence/runtime-inventory-before-2027-01-01.json` e
`docs/evidence/runtime-inventory-after-2027-01-01.json`.

- **Antes:** 693.422.663 bytes (~661,3 MB) compactado; 2.518.046.293 bytes
  (~2,52 GB) extraídos; 131.702 arquivos. Incluía 309,6 MB de source maps,
  395,4 MB de declarações `.d.ts`/`.tsbuildinfo`, 132,2 MB de binários musl e
  ~216 MB de ferramentas de build (`typescript`, `esbuild`, `rolldown`,
  `lightningcss`, hooks de teste etc.) dentro de `node_modules`/`packages`.
- **Depois:** **494.126.619 bytes (~471,2 MB) compactado (−28,7% / −190 MB)**;
  **1.563.695.813 bytes (~1,56 GB) extraído (−37,9%)**; 68.963 arquivos.
  `sourceMapsBytes=0`, `typeDeclarationsBytes=0`.
- `pruneMirror` agora remove binários nativos de outra plataforma/arquitetura
  e builds musl em Linux glibc, além de pacotes dev/type-only do store pnpm.
- `pruneBundleMirror` remove `.map`, `.d.ts`/`.d.mts`/`.d.cts`, `.tsbuildinfo`
  de todo o espelho (inclusive `node_modules`/`packages`, não só `server/dist`),
  `server/provider-assets`, `node_modules/.cache` e entradas dev do store.
- Testes: `npm test` (23) inclui casos de prune de mapas/types em node_modules e
  plugins, binários musl/outra arquitetura e pacotes dev.

### Por que a meta <100 MB ainda não é atingida

Itens funcionais que dominam o runtime restante (extraído): CLI Claude Agent SDK
`claude` 326,4 MB (necessário para o adapter default `claude_local`),
`ffmpeg`+`ffprobe` 147,1 MB (Creative Engine vídeo/áudio), `paperclip-runnerd`
duplicado em `server/dist/vendor` e `packages/paperclip-runner` (2×40,8 MB),
`canvas`/`sharp` nativos ~50 MB, `embedded-postgres` ~59 MB, `node` externo
117,2 MB e `mermaid` runtime 13 MB. Atingir <100 MB exigiria transformar esses
binários em componentes opcionais baixados sob demanda (o que conflita com
“sem dependência manual/download oculto”) ou remover funcionalidades — não foi
feito. A redução conquistada preserva todos os entrypoints e funcionalidades.

### Instaladores finais (2027-01-01)

- AppImage Linux x64: **618,73 MiB** (antes 722,5 MiB); deb: **522,77 MiB**
  (antes 626,8 MiB); Node empacotado v24.15.0 (117,2 MiB).
- `pruneBundleMirror` também remove `.env`, `.env.*`, `.npmrc` de
  `node_modules` (evita segredos/placeholders de pacotes no runtime) e
  `walkArtifacts` cobre todo o espelho.
- Homologação headless do AppImage empacotado: **PASS** (ver
  `docs/VALIDATION_EVIDENCE.md` e
  `docs/evidence/packaged-runtime-boot-node24-2027-01-01-after-prune.json`).
