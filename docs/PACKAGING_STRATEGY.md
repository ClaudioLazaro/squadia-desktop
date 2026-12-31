# Estratégia de empacotamento e instalador enxuto

Status: **planejado para a Fase 2**; mantém o caminho atual funcionando até haver paridade comprovada.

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
5. **Fallback seguro**: flag `SQUADIA_RUNTIME_PACKAGING=mirror|bundle` (padrão inicial `mirror`; migrar para `bundle` somente após smoke multiplataforma).

## Validação

- `npm test` (scripts de empacotamento, incluir testes do manifesto/allowlist).
- Medir tamanho compactado/descompactado, tempo de extração, primeira inicialização e subsequente, RSS e contagem de processos; registrar antes/depois em `docs/MIGRATION_PROGRESS.md`.
- Testar boot sem rede, componentes opcionais ausentes, runtime corrompido (rollback) e reutilização de runtime válido.
- Verificar licenças/THIRD_PARTY_NOTICES de tudo que permanecer no bundle.
