# Progresso da migração arquitetural

Atualizado em 2026-12-31. Fonte de continuidade entre sessões.

## Matriz de fases

| Fase | Status | Evidências | Pendências |
|---|---|---|---|
| 0 — Baseline/discovery | **Concluída** (Linux x64, app aberto) | `docs/evidence/baseline-2026-12-31.json`; `scripts/benchmark-baseline.mjs`; `docs/PERFORMANCE_BASELINE.md`; `docs/DEPENDENCY_AUDIT.md` | repetir em app fechado/data dir limpo e em Windows/macOS/ARM64 |
| 1 — Estabilidade/performance P0 | **Em andamento** | coalescência ACPX + projeções mínimas; cleanup sem loop de drains; **persistência em lote transacional** já existente no caminho durável (`appendHeartbeatRunEventBatch` + pipeline, testes); `packages/resource-manager` + `JobQueue`/Creative Engine (orçamento `download`) + **execuções de agentes do servidor** (`AgentResourceBudget`/lease `agent` no `executeRunAttempt` com liberação garantida, telemetria e diagnóstico); retenção segura configurável; **cancelamento mata árvore de processos** + **reaper** no `Engine.dispose` (testes 3); **detecção de suspensão/clock-jump** (`SuspendDetector` + heartbeat do worker, testes 2); **backpressure de outbox** (`maxOutboxPending` SQLite/PG); **redução de polling** no `JobQueue.wait` (notificações por atualização com fallback limitado; teste de tempo) | benchmark antes/depois em repouso com app fechado |
| 2 — Empacotamento enxuto | **Quase concluída** | manifesto SHA-256/allowlist + opt-in `SQUADIA_RUNTIME_MANIFEST=1`; verificação de manifesto e swap atômico/rollback em `paperclip.rs`; **`bundle` como modo padrão** (`SQUADIA_RUNTIME_PACKAGING=mirror|bundle`); `pruneBundleMirror` remove `server/src`, `server/scripts`, source maps e **`tsx`/store/symlinks**; Rust inicia `dist-runtime/index.mjs` e tem fallback seguro para `dist/index.js` sem loader tsx (dev via pnpm só em debug); **runtime empacotado real validado em Linux x64 com Node v24.15.0**: archive 661 MB, extração 2,7 GB, symlinks `@squadia/*` resolvidos dentro do pacote, healthcheck OK em 7,3 s; `docs/PACKAGING_STRATEGY.md` | smoke macOS/Windows (sem host — bloqueio externo), medição de perfis Rust release em ambiente dedicado e manifesto em arquivo de release real |
| 3 — Component Manager | **Parcial** | base `components.ts` + `component-packs.ts` (11 packs; testes 2) + `component-download.ts` (Range/`.part`/fallback/416/SHA; testes 4) + **pacote offline** (`installComponentFromOfflinePackage`/`offlineArchivePath`/`offlineFiles`, `authorize=true` obrigatório no tool; testes 4) + **ciclo de vida atômico** (testes 3) + **uso de armazenamento** (`storageUsage`, exposto em `componentsStatus().storage`, ignora `.staging`; teste 1) + **offline por mapa URL→arquivo** (`createOfflineFetch`, `offlineUrls`, testes 2) + **`offlinePlan(componentId)`** (teste 1) + **UI/API de armazenamento** (`/creative/components` retorna `storage` via `measureComponentsStorage`; card no Creative Studio exibe componentes/soma em disco e ações **Atualizar** (reinstala/atualiza pelo SHA do catálogo) e **Desinstalar** por componente (exige autorização marcada, reusa job `action=uninstall` e recarrega storage); rota de instalação aceita `offlineArchivePath`/`offlineFiles`/`offlineUrls` exigindo `authorize=true`; teste unitário server) | (Fase 3 sem pendências de UI; melhorias futuras: progresso detalhado por download/verificação) |
| 4 — Modularização/contratos | **Quase concluída** | `packages/contracts` (+ contrato de banco/domínio compartilhado), `packages/observability`, `packages/runtime-profile`, `packages/core` (schema/regras agência), `packages/db-sqlite`, `packages/db-postgres`, `packages/queue` (`SqliteJobQueue`/`PostgresJobQueue`/`JobWorker`/EventBus); extrações no plugin (`component-packs`, `component-download`, `resource-kind`, `engine-utils`, `hyperframes-helpers`); **workspace pnpm unificado** (`../packages/*` no workspace do Paperclip + `@squadia/*: workspace:*` no servidor); **servidor importa diretamente `@squadia/*`**: `runtime-profile` (guard/validação de perfil), `CompanyRateLimiter` na quota, `@squadia/core` (idempotência/tenant), `@squadia/contracts` (`TenantContext`), `@squadia/observability` (`LocalTelemetry` em quota/operações/HTTP + `/api/squadia/diagnostics`); espelho de runtime estagia pacotes raiz e bundle empacota `@squadia/*`; 73 testes no `npm run test:architecture` | validar `node:sqlite` (P1-08) e migrar repositórios/filas restantes (P0-08/P1-07/P1-04) |
| 5 — Independência Paperclip | **Parcial** | `packages/core` com regras/schema de domínio SquadIA (tenant, aprovação one-way, operações/idempotência) consumido por `AgencyRepository` SQLite/PG; **`PaperclipEngineAdapter` formal** (`paperclip-adapter.ts`) implementa o contrato framework-free `EngineHostPort` (`@squadia/contracts`) e é o único ponto de acesso ao `PluginContext`; domínio do Creative Engine não importa o SDK (teste de fronteira); nenhuma renomeação/schema/env alterado | migrar módulos `routes/squadia` (JSON) para os repositórios com shims de re-export; auditoria de marca/atribuições |
| 6 — Persistência transacional | **Concluída** | `SqliteRecordRepository` + `importLegacyJsonFile` + `AgencyRepository` SQLite/PostgreSQL (`@squadia/core` schema + contrato comum 3+3 testes) + backup/verify/restore SQLite (2 testes) + **ferramenta PG→SQLite agência** (dry-run/checksum/rollback/guard) + **export/import lógico JSON por empresa** (checksum/atômico/transacional/não destrutivo) + **dual-read/dual-write no servidor** (`agency-repository-bridge.ts`: leads, projetos, aprovações, memória, operações, **deliverables e experimentos** espelhados em `AgencyRepository`/`SqliteRecordRepository`; importação legada por checksum não destrutiva; fallback de leitura; migration 002 `data` refletida nos exportadores/migrador) | — |
| 7 — SQLite Desktop | **Concluída (escopo migração)** | adaptadores SQLite/PostgreSQL + contrato compartilhado; ferramenta PG→SQLite agência (dry-run/checksums/rollback/guarda); auditoria PG; benchmark SQLite (Node 26 e 24); **servidor usando repositórios SQLite em dual-read/write** (leads/projetos/aprovações/memória/operações + deliverables/experimentos); `PostgresRecordRepository` com paridade; Node 24 empacotado validado; `embedded-postgres` mantido como fallback | equivalências SQL específicas de fluxos fora da agência permanecem no Paperclip; `embedded-postgres` só sai após validação ampliada em produção |
| 8 — Filas persistentes | **Parcial** | `packages/contracts` + `packages/queue`: `SqliteJobQueue` + **`PostgresJobQueue`** (`SKIP LOCKED`, fencing, retry/DLQ, deps, cancel, unknown, outbox/backpressure; testes 4 com PG real), `JobWorker` (ResourceManager, timeout, cancel, telemetria, suspend), `UnknownJobReconciler`, `SqliteEventBus`/`PostgresEventBus`/`OutboxDispatcher`, `SuspendDetector`; adaptador de contrato no plugin (`job-contract.ts`/`listContractRecords`, testes 3); **resolver real de provedor para operações `unknown` do servidor** (`operation-reconcilers.ts`: Meta Graph API por id/nome único, ligado a `/agency/operations/:id/reconcile`; testes 6); **outbox/EventBus integrados ao fluxo real de webhooks de landing** (`landing-webhook-outbox.ts`: jobs duráveis SQLite, retry via scheduler/`JobWorker`, evento transacional `landing.webhook.delivered` → `OutboxDispatcher` → `SqliteEventBus` → auditoria/telemetria; testes 3); `claimById` no `SqliteJobQueue`; **`creative_jobs` migrado para o `JobWorker` compartilhado** via `CreativeWorkerQueue` (paridade de status/erro/timeout/cancelamento/leases; `WorkerQueue` genérico + `jobTimeoutMsForJob` + checagem pós-handler); **wakeups/runs nativos projetados no contrato unificado** (`run-contract.ts`, `runs.contractStates` no diagnóstico) mantendo as tabelas duráveis do Paperclip como autoridade única (sem duplicar efeitos); testes 10+5+3+2+4+1; benchmark | resolver para provedores adicionais quando houver consulta segura |
| 9 — Creative Engine modular | **Parcial (avançada)** | `component-packs.ts`, `component-download.ts`, `resource-kind.ts`, `engine-utils.ts` (testes 2) e `hyperframes-helpers.ts` (testes 2) extraídos; `process-runner.ts` com limpeza de árvore/reaper; **`RenderManager`** integrado ao engine/JobQueue (leases por tipo, tracking/diagnóstico de jobs ativos, acquire abortável; testes 2); Resource Manager no engine; **subsistema Landing extraído para `landing-engine.ts` com carregamento dinâmico** (`engine.ts` 14.832 → 12.870 linhas; 109 tools preservadas; testes de decomposição + 265 plugin) | extrair próximos grupos (Three/HyperFrames/ReaVideo) com lazy loading e medir memória/startup |
| 10 — Perfis SaaS/self-hosted | **Concluída (adapters cloud/auth multiempresa)** | `packages/runtime-profile` (testes 4) + guard de bootstrap no servidor (testes 3) + middleware existente de vínculo/ator por empresa + **teste de paridade pacote × guard do servidor** + **adaptadores locais** (`LocalFileStorageProvider`/`EnvSecretProvider`, testes 3) + **rate limiter por empresa** (`CompanyRateLimiter`, testes 2) + **middleware de quota aplicado nas rotas SquadIA** (`runtime-quota.ts`, testes 3) + **`LocalSessionAuthenticationProvider`** desktop (teste 1) + **política RBAC** (`permissions.ts`: owner/admin/operator/viewer × permissões, teste 1) + **RBAC aplicado às rotas privadas do SquadIA** (`rbac.ts` + testes 4) + **assinador AWS SigV4, `S3StorageProvider`, `AwsSecretsManagerProvider`, `SignedSessionAuthenticationProvider` (HS256/tenant/papel), `createProfileAdapters` e `profile-adapters.ts` no servidor**; `company-context` valida `x-squadia-session` em cloud/self-hosted e RBAC usa papel do token; **testes multiempresa ponta a ponta** (isolamento JSON+SQLite, RBAC, quota, sessão assinada, adapters sem vazamento) | hardening de auth OIDC/SSO real externo quando houver provedor; smoke cloud real é externo |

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

1. Fase 2: habilitar `bundle-runtime.mjs` atrás de flag `SQUADIA_RUNTIME_PACKAGING=bundle`, medir tamanho/startup contra o espelho e gerar/validar manifesto em arquivo de release real; benchmark de perfis Rust.
2. Fase 3/9: UI dedicada de componentes/armazenamento; CLI/empacotador offline; extrair próximos grupos do `engine.ts` com lazy loading e medir memória/startup.
3. Fase 5/6/7: migrar `routes/squadia/storage.ts` e módulos JSON para os repositórios (`AgencyRepository` SQLite/PG) com dual-read e shims; criar `PaperclipEngineAdapter`; substituir equivalências SQL restantes e validar `node:sqlite` no Node 24 empacotado.
4. Fase 1/8/10: migrar `creative_jobs`/wakeups/runs nativos para `JobWorker` e consumir outbox/EventBus nos fluxos legados; integrar Resource Manager a agentes no servidor; RBAC/quotas por rota e testes multiempresa; baseline com app fechado.


## Checkpoint 2027-01-01 (pós PRs #34–#43)

- **Branch/base:** `main` em `d1164f34` (todos os PRs da missão mesclados até #43).
- **Última entrega:** prune de `server/src/scripts/maps` no modo bundle (#43) e consolidação do backlog em `docs/EXECUTION_BACKLOG.md` + evidências em `docs/VALIDATION_EVIDENCE.md`.
- **Em andamento:** integração vertical dos pacotes compartilhados no servidor (workspace/unificação) e RBAC/quota nas rotas.
- **Próxima ação concreta:** unificar build/workspace para imports `@squadia/*` no servidor; conectar `ResourceManager` a agentes; aplicar RBAC; migrar `storage.ts`/`agency-store.ts` com dual-read.
- **Comandos de validação:** `npm test` (21), `npm run test:architecture` (73), `cargo test --lib` (33), suíte completa do plugin (259), builds UI/server/plugin.
- **Testes pendentes:** smoke multiplataforma, métricas Windows/macOS/ARM64/GPU/disco/suspensão (benchmark Linux com app fechado, jornada E2E de 28 passos e Node 24 empacotado concluídos nos PRs #51/#56/#59).
- **Bloqueios conhecidos:** Windows/macOS/ARM64/GPU e Node 24 empacotado ausentes neste host (BLOCKED_EXTERNAL); demais itens executáveis em `docs/EXECUTION_BACKLOG.md` como PENDING.

## Checkpoint 2027-01-01 (pós PR #57)

- **Última entrega:** P1-04 — execução de `creative_jobs` via `JobWorker` compartilhado com paridade legada e projeção contratual de wakeups/runs nativos no diagnóstico; 268 testes do plugin.
- **Próxima ação:** P1-07 (deliverables/experimentos no repositório) e P1-03 (benchmark app fechado local; multiplataforma externo).

## Checkpoint 2027-01-01 (pós PR #58)

- **Última entrega:** P1-07 — deliverables/experimentos espelhados no repositório genérico (`SqliteRecordRepository`) e paridade `PostgresRecordRepository`; todos os módulos JSON da agência operando via repositórios; Node 24 validado; arquitetura 82 testes.
- **Próxima ação:** P1-03 (benchmark local app fechado; bloqueio multiplataforma permanece); P1-02 smoke macOS/Windows permanece bloqueio externo.



## Checkpoint 2027-01-01 (pós PR #59)

- **Última entrega:** P1-03 — benchmark real com app fechado + startup frio/subsequente, RSS/CPU em repouso/carga e tamanhos do runtime empacotado em Linux x64/Node v24.15.0; metas avaliadas honestamente em `docs/PERFORMANCE_BASELINE.md`.
- **Próxima ação:** aprovação de merge dos PRs #46–#59; após merge, sincronizar `main` e reexecutar validação completa. Bloqueios externos restantes: macOS/Windows (P1-02/P1-03) e GPU/suspensão.

## Checkpoint 2027-01-01 (missão de finalização — branch `fix/queue-integrity-fencing-p0`)

- **Commits:** `dbe0e736` (fila/fencing/lease/timeout), `3ec1f97e`
  (agência: SQLite canônico, corrupção/tombstones/idempotência/migração),
  `f380feb` (homologação sintética de 10 agentes) + otimização de empacotamento
  e documentação de avaliação SQLite.
- **Testes executados:** `npm test` 23; `npm run test:architecture` 92; plugin
  50 arquivos/283 testes; servidor: agency-bridge/domain/routes/28 passos,
  agency-integrity 6, agent-execution-e2e 2, SQL tests validam migração 006 e
  novas queries; typecheck do plugin e do servidor OK.
- **Decisões:** SQLite passa a ser fonte de verdade do domínio agência
  (leads/projetos/aprovações/memória/operações/deliverables/experimentos/
  schedules) com export JSON verificado; migração completa do núcleo Paperclip
  para SQLite foi avaliada e documentada como inviável neste ciclo
  (`docs/SQLITE_DESKTOP_ASSESSMENT.md`), mantendo PostgreSQL embutido estável.
- **Limitações remanescentes:** P1-11 (filas em campanhas/mensagens/agentes
  via contrato unificado) parcial; P1-12 instalador 471,2 MB (meta <100 MB não
  atingida); P1-13 RSS ~1,9–2,1 GB (meta <300 MB não atingida); P1-14
  decomposição completa do engine (Landing extraído); P1-15 auditoria UX
  completa; P1-17 homologação nativa empacotada multiplataforma/GUI completa.
