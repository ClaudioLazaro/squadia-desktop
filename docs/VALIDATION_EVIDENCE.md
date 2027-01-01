# Evidências de validação — Evolução arquitetural SquadIA

Atualizado em 2027-01-01 (pós PR #51).

## Como reproduzir
```bash
npm test                       # scripts de packaging/CLI/auditoria (22 testes)
npm run test:architecture      # pacotes @squadia/*, SQLite/PG reais, queue, reconciler, RBAC, adapters (73 testes)
cargo test --manifest-path src-tauri/Cargo.toml --lib   # shell Rust (34 testes)
npm run test:rust
cargo test --manifest-path src-tauri/Cargo.toml --lib paperclip::tests  # 10 testes runtime/manifesto/bundle
cd paperclip/packages/plugins/plugin-squadia-creative-engine && pnpm exec vitest run  # 47 arquivos / 263 testes
cd paperclip/server && pnpm exec vitest run src/__tests__/runtime-quota.test.ts src/__tests__/components-storage.test.ts
```
Builds: `pnpm --dir paperclip --filter @paperclipai/ui build` + `PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist` + `pnpm --dir paperclip --filter @paperclipai/server build` + plugin build.

## Evidências persistidas
- `docs/evidence/baseline-2026-12-31.json` — baseline Linux x64 (app aberto; métricas não medidas explicitamente nulas).
- `docs/evidence/pg-feature-audit-2026-12-31.json` — auditoria somente leitura de recursos PostgreSQL (17.177 hits; 8.702 produção).
- `docs/evidence/sqlite-node-benchmark-2026-12-31.json` — benchmark `node:sqlite` + fila (2.000 ops, Node v26.7).
- `docs/evidence/sqlite-node-benchmark-node24-2027-01-01.json` — benchmark `node:sqlite` + fila no Node v24.15.0 (2.000 ops).
- `docs/evidence/packaged-runtime-boot-node24-2027-01-01.json` — boot do runtime empacotado (modo bundle, Node v24.15.0, sem tsx, symlinks `@squadia/*` internos, healthcheck OK em 7,3 s).
- `docs/evidence/baseline-closed-2027-01-01.json` — captura com app fechado (0 processos SquadIA/Postgres do app; runtime archive 661,3 MB; Node 117,2 MB).
- `docs/evidence/startup-isolated-node24-2027-01-01.json` — runtime bundle isolado Node v24.15.0: startup frio 6,43 s, subsequente 3,85 s, RSS/CPU em repouso e carga leve.
- `squadia-pizzaria-acceptance.test.ts` — jornada E2E de 28 passos com dados isolados (negócio com Meta/fetch **simulados**, espelho SQLite, crash/restart, multiempresa, export/restore e instalação limpa/upgrade legado); nenhuma chamada real/paga.
- Testes PostgreSQL reais isolados via `embedded-postgres` em diretório/porta temporários: provider contract, `PostgresAgencyRepository`, `PostgresJobQueue`, `PostgresEventBus`, migração PG→SQLite. Testes PG pulam explicitamente em Windows/root/ausência do pacote (registrado).
- Testes de integridade/manifesto/bundle Rust em `src-tauri/src/paperclip.rs`; testes de packaging em `scripts/*.test.mjs`.
- Validação simulada (sintética) ≠ validação real: nenhuma chamada paga/campanha real foi executada; nenhuma plataforma Windows/macOS/ARM64/GPU dedicada foi homologada neste host.

## Bloqueios externos / limitações honestas
- Sem Windows/macOS/ARM64/GPU dedicada neste host; smoke multiplataforma, GPU/VRAM e instaladores não podem ser homologados aqui (benchmark Linux com app fechado e runtime bundle isolado foram medidos no PR #59).
- Node 24 empacotado validado em Linux x64 usando Node v24.15.0 (benchmark `node:sqlite`, 9 testes de repositório/backup/export e boot real do runtime empacotado); Windows/macOS seguem pendentes por ausência de host.
- Baseline com app fechado/em repouso não medida para não interromper instâncias do usuário fora de janela autorizada; dados atuais são com app aberto.

## Cobertura atual (resumo)
- 22 testes root (`npm test`), 81 de arquitetura (`npm run test:architecture`), 34 Rust lib, 265 plugin (47 arquivos), testes de servidor executados nesta rodada (SquadIA/RBAC/bridge/reconciler/runtime/agente/outbox/multiempresa/28 passos); UI/servidor/plugin builds concluídos.
- Fases 0, 1 (parcial), 2 (parcial), 3 (implementado no escopo UI/offline/lifecycle), 4–10 (parciais) conforme `docs/EXECUTION_BACKLOG.md`.
