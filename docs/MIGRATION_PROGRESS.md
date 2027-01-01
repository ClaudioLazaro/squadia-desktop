# Progresso da migração arquitetural

Atualizado em 2026-12-31. Fonte de continuidade entre sessões.

## Matriz de fases

| Fase | Status | Evidências | Pendências |
|---|---|---|---|
| 0 — Baseline/discovery | **Concluída** (Linux x64, app aberto) | `docs/evidence/baseline-2026-12-31.json`; `scripts/benchmark-baseline.mjs`; `docs/PERFORMANCE_BASELINE.md`; `docs/DEPENDENCY_AUDIT.md` | repetir em app fechado/data dir limpo e em Windows/macOS/ARM64 |
| 1 — Estabilidade/performance P0 | **Em andamento** | coalescência ACPX + projeções mínimas; cleanup sem loop de drains; **persistência em lote transacional** já existente no caminho durável (`appendHeartbeatRunEventBatch` + `pipelinedEventTypes`/`#commitStreamingEvents` em `paperclip-control-plane-port.ts`, testes `heartbeat-run-event-atomic-append.test.ts`); `packages/resource-manager` + `JobQueue`/Creative Engine (orçamento `download` para componentes); retenção segura configurável; **cancelamento mata árvore de processos** + **reaper** no `Engine.dispose` (testes 3) | backpressure/limites adicionais de outbox; suspensão/clock-jump; redução de polling; integrar Resource Manager a execuções de agentes no servidor; benchmark antes/depois |
| 2 — Empacotamento enxuto | **Parcial** | `scripts/packaging/runtime-manifest.mjs` + testes (2); integração opt-in `SQUADIA_RUNTIME_MANIFEST=1` em `prepare-sidecar.mjs`; verificação de manifesto SHA-256/symlink e swap atômico com rollback em `paperclip.rs` + testes Rust (2 novos, 8 em `paperclip::tests`); `docs/PACKAGING_STRATEGY.md` | trocar caminho padrão para bundle esbuild/remover `tsx`, benchmark de tamanho/startup/perfis Rust, validar manifesto no arquivo de release real |
| 3 — Component Manager | **Parcial** | base `components.ts` + `component-packs.ts` (11 packs; testes 2) + `component-download.ts` (Range/`.part`/fallback/416/SHA; testes 4) + **pacote offline** (`installComponentFromOfflinePackage`/`offlineArchivePath`/`offlineFiles`, `authorize=true` obrigatório no tool; testes 4) + **ciclo de vida atômico**: detecção de upgrade por SHA do catálogo, limpeza do diretório anterior só após `saveState`, uninstall move para trash + rollback se DB falhar (`component_uninstall_failed`); testes 3 (`components-lifecycle.test.ts`) | pacote offline para runtimes orquestrados (comfyui/reavideo/hyperframes), UI de componentes/armazenamento |
| 4 — Modularização/contratos | **Parcial** | `packages/contracts` (portas + estados unificados), `packages/observability`, `packages/runtime-profile`, `packages/db-sqlite`, `packages/queue` (+`JobWorker`); extração `component-packs.ts`, `component-download.ts`, `resource-kind.ts` do plugin; testes 30 no `npm run test:architecture` | `packages/core` (domínio SquadIA), unificação de workspace pnpm/lockfile, integrar telemetria/perfil ao servidor |
| 5 — Independência Paperclip | **Iniciada** | `packages/core` criado com regras de domínio SquadIA puras (tenant, aprovação one-way, operações/idempotência) consumidas por adaptador real (`AgencyRepository`); nenhuma renomeação/schema/env alterado | criar `PaperclipEngineAdapter` real e migrar módulos `routes/squadia` para `packages/core` com shims de re-export; auditoria de marca/atribuições |
| 6 — Persistência transacional | **Parcial** | `SqliteRecordRepository` + `importLegacyJsonFile` (testes 4) + **`AgencyRepository` SQLite** com migração versionada (leads/projects/approvals/operations/memory, isolamento por empresa, aprovação one-way, idempotência persistente sem evicção, replay de resposta, `unknown`; testes 3) | repositórios/tabelas de domínio no PostgreSQL, dual-read, backup/export/import e migração dos módulos `storage.ts`/`agency-store.ts` etc. para os repositórios |
| 7 — SQLite Desktop | **Parcial** | adaptador `packages/db-sqlite` (`node:sqlite`, WAL, UoW, migrations, journal, leases fencing, repositório); **adaptador `packages/db-postgres`** (provider/transação/migrations, journal JSONB, leases `FOR UPDATE`/fencing); **suíte de contrato compartilhada PG/SQLite** (4 testes em cada, PG real via embedded-postgres isolado); auditoria PG (`docs/evidence/pg-feature-audit-2026-12-31.json`); benchmark SQLite (`docs/evidence/sqlite-node-benchmark-2026-12-31.json`); testes totais 47 | equivalências específicas dos demais fluxos (arrays/intervalos/schemas CTEs/migrations por dialeto), ferramenta PG→SQLite com checksums/rollback, `AgencyRepository` PG, validação em Node 24 empacotado, manter `embedded-postgres` |
| 8 — Filas persistentes | **Parcial** | `packages/contracts` + `packages/queue`: `SqliteJobQueue` + `JobWorker` (claim atômico, lease/fencing/heartbeat, retry/backoff/jitter, DLQ, dependências, cancelamento cooperativo, recovery, limite por empresa, outbox transacional, timeout, ResourceManager lease, `markUnknown`/`resolveUnknown`/`listUnknown`), `SqliteEventBus` + `SqliteOutboxDispatcher` (journal/cursores/polling), telemetria `LocalTelemetry` no worker; testes 9+5+3; benchmark | adaptador PostgreSQL, migrar `creative_jobs`/wakeups/runs nativos para `JobWorker`/contrato sem duplicar efeitos, ligar reconciliação a provedores reais e consumir outbox/EventBus nos fluxos legados |
| 9 — Creative Engine modular | **Parcial** | `component-packs.ts`, `component-download.ts`, `resource-kind.ts` e `engine-utils.ts` extraídos (helpers escalares/artefatos/brand com testes 2); `process-runner.ts` com limpeza de árvore/reaper; Resource Manager no engine/JobQueue (incluindo `download`); demais módulos especializados já separados | reduzir `engine.ts` (~14,8 mil linhas) extraindo motores por grupo, lazy loading e Render Manager com testes de regressão/medição de memória |
| 10 — Perfis SaaS/self-hosted | **Parcial** | `packages/runtime-profile` (testes 4) + **guard de bootstrap no servidor** (`services/squadia/runtime-profile.ts`, chamado em `index.ts`, testes 3: bloqueia `local_trusted` em cloud/self-hosted e `embedded-postgres` em cloud) | aplicar `assertTenantAccess`/RBAC/quotas em rotas privadas, `AuthenticationProvider`/adapters storage/S3/secret manager reais, unificar guard local com pacote compartilhado, testes ponta a ponta multiempresa |

## Decisões registradas

- Monorepo único sem submódulo (já mesclado); `paperclip/` é diretório versionado.
- Correções P0 de streaming/coalescência e projeções mínimas preservadas.
- Resource Manager começa compartilhado em `packages/resource-manager` e integra o Creative Engine sem alterar contratos de tools/jobs.
- Retenção de eventos é opt-in (`SQUADIA_RUN_EVENT_RETENTION_DAYS > 0`, dry-run por padrão); nunca apaga eventos críticos/auditoria/usage.
- Cleanup pós-falha para imediatamente quando `providerExitUnconfirmed=true`, evitando 48 drains repetidos.
- PostgreSQL permanece padrão até a Fase 7; nenhuma migração destrutiva foi executada.
- Métricas não medidas estão explicitamente como `null`/“não medido” na baseline.

## Riscos e bloqueios

- Sem Windows/macOS/ARM64/GPU dedicada neste host: validação multiplataforma e GPU/VRAM ficam pendentes.
- Runtime `.tar.gz`/Node não estagiados neste host; tamanho atual do instalador vem de referência documental + bundle dirs locais (medir na Fase 2).
- SQLite exigirá adaptação ampla de SQL PostgreSQL/plugins; se houver regressão relevante, manter Postgres no Desktop.
- Arquivar/importar JSON corrompido e migrações exigem backup/validação antes de qualquer produção.

## Decisões desta rodada (2026-12-31)

- `node:sqlite` escolhido como base do adaptador SQLite por já estar disponível no Node 26.7 local e no Node 24 do workflow de release, sem addon nativo; validação no boot empacotado fica como gate antes de qualquer promoção a padrão Desktop.
- SQLite/queue entregues como **opt-in e isolados em `packages/`**; nada no executável atual foi trocado de banco/fila. PostgreSQL e mecanismos legados seguem operacionais.
- Manifesto de runtime é opt-in (`SQUADIA_RUNTIME_MANIFEST=1`) para não alterar o pipeline de release atual; allowlist/manifesto já cobertos por testes.
- Component packs são uma camada de apresentação/planejamento sobre `components.ts`; downloads continuam exigindo autorização explícita e SHA-256 do catálogo.
- Contratos de fila/persistência/perfil não substituem fluxos existentes até haver adaptador + migração + testes de jornada; nenhum mock foi apresentado como funcionalidade real.

## Próxima ação executável

1. Concluir Fase 1: batch transacional de eventos não críticos no `NativeRunCoordinatorStore`/control plane, integração do Resource Manager a execuções de agentes/instalações, cancelamento/reaper/suspensão e baseline com app fechado.
2. Fase 2: habilitar `bundle-runtime.mjs` atrás de flag e medir tamanho/startup contra o espelho; gerar manifesto no pipeline de release (sem alterar workflow, via script de build) e validar em arquivo real.
3. Fase 3: UI de componentes/armazenamento e upgrade/desinstalação atômica; Fase 5/6: criar `PaperclipEngineAdapter` e começar extração do domínio SquadIA para `packages/core` com shims; em paralelo implementar `DatabaseProvider` PostgreSQL e importar as coleções legadas.
4. Fase 8/9/10: adaptador PostgreSQL da fila e migração de `creative_jobs` para `JobWorker`; extrair o primeiro grupo de motores do `engine.ts` com lazy loading; wiring do `RuntimeProfile`/`TenantContext` no servidor.
