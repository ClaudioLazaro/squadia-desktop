# Arquitetura de filas persistentes e execução durável

Status: **Fase 8 iniciada** — contrato em `packages/contracts`, adaptador durável SQLite em `packages/queue` com testes de concorrência/lease/outbox; mecanismos legados preservados até migração incremental.

## Mecanismos existentes

- `agent_wakeup_requests` + `heartbeat_runs` + Native Runtime/Recovery (`paperclip/server/src/services/heartbeat/queue.ts`, `native-runtime/*`, `paperclip-runner`).
- `creative_jobs`/`creative_job_events` + `JobQueue`/worker do plugin Creative Engine (recuperação de jobs, timeout, cancelamento cooperativo, retry limitado).
- Livro de operações externas/idempotência da agência (`agency-operations.json` → migrar para banco na Fase 6).
- Recovery/watchdog do Paperclip (leases, checkpoint, holds de segurança).

## Contrato alvo (`packages/queue` + `JobQueue`/`JobExecutor`)

- **Estados padronizados**: `queued`, `scheduled`, `running`, `waiting_dependency`, `waiting_approval`, `retrying`, `paused`, `succeeded`, `failed`, `canceled`, `timed_out`, `dead_letter`, `unknown`; adaptadores mapeiam estados legados sem quebrar a UI/DB existentes.
- **Execução durável**: claim atômico, worker ownership, lease com expiração/renovação/heartbeat, fencing token, prioridades, dependências entre jobs, retry limitado, backoff exponencial com jitter, DLQ, checkpoints, cancelamento cooperativo, timeout por etapa, limite de concorrência por empresa/recurso (via Resource Manager).
- **Recuperação**: crash/restart/suspensão; nunca recuperar job ainda executado por worker saudável (fencing + heartbeat); entrega at-least-once com efeitos idempotentes.
- **Efeitos externos** (campanhas, publicações, mensagens, financeiro): nunca repetir automaticamente operação com resultado incerto; consultar provedor/reconciliar quando possível; preservar aprovações; chave de idempotência; transactional outbox. Ações com aprovação e operações `unknown` continuam bloqueando retry cego.

## Plano

1. Definir contrato/tipos compartilhados e testes de contrato.
2. Implementar adaptador PostgreSQL sobre as tabelas existentes (sem alterar comportamento atual), depois SQLite.
3. Migrar `creative_jobs` e depois wakeups/runs nativos atrás do contrato, mantendo adaptadores legados durante transição.
4. Adicionar testes de concorrência/lease stealing/suspensão/restart/DLQ/outbox e observabilidade local (fila, idade, tentativas, recursos).


## Implementado (2026-12-31)

- Contratos `JobQueue`, `JobLease`, `JobRecord`, `JobExecutor`, `Scheduler` e vocabulário unificado em `packages/contracts/src/index.ts`, incluindo `normalizeLegacyJobState()` (mapeia `pending/in_progress/blocked/awaiting_approval/retry/suspended/completed/cancelled/timeout/exhausted`).
- `packages/queue/src/index.ts` (`SqliteJobQueue` sobre `@squadia/db-sqlite`):
  - tabelas `squadia_jobs`, `squadia_job_dependencies`, `squadia_job_events`, `squadia_outbox` (WAL, índices de claim/running/idempotência parcial);
  - `enqueue` idempotente por `idempotencyKey` (retorna o job existente com payload original; chave vazia rejeitada), estado inicial `waiting_dependency`/`scheduled`/`queued`;
  - `claim` transacional (`BEGIN IMMEDIATE`) com prioridade, `run_after`, FIFO e checagem de dependências; incrementa `attempts` e `fencing_token`, grava lease e evento; `maxConcurrent` opcional por fila+empresa (sem inanir outras empresas);
  - `heartbeat`/`complete`/`fail` validam owner + fencing token; worker zumbi não renova, não completa e não falha (`stale_lease`); `complete` grava `outbox[]` na mesma transação e promove dependentes prontos;
  - `fail` com backoff exponencial + jitter determinístico (`computeBackoffMs`), `dead_letter` ao esgotar `maxAttempts`, `failed` para erro não-retryable;
  - `cancel` cooperativo: jobs em execução recebem `cancelRequested=1` (executor deve consultar `isCancelRequested`/`job.cancelRequested` e encerrar), jobs enfileirados são cancelados imediatamente;
  - `recoverExpired` recupera leases expirados (expiração inclusiva `<= now`) para `retrying` ou `dead_letter`; `events`, `listOutbox`, `markOutboxPublished` e `metrics` para diagnóstico;
- Testes `packages/queue/test/queue.test.ts` (10): idempotência, agendamento/prioridade, fencing/lease stealing, retry/DLQ, dependências, cancelamento, recuperação, limite por empresa, outbox transacional + eventos/métricas.
- `packages/queue/src/worker.ts` (`JobWorker`): trata `UncertainJobOutcomeError`/`outcomeUnknown` com `markUnknown` (estado `unknown`, nunca reenfileira sozinho; reconciliação explícita via `resolveUnknown` → `succeeded`/`failed`/`retry`; `listUnknown` para operadores), ao lado de executa jobs com `ResourceManager` (lease por tipo/empresa antes do handler; indisponível → `fail` retryable `resource_unavailable:<kind>` com backoff), heartbeat de lease periódico (perda de lease → aborta handler e não commita), polling de cancelamento cooperativo (aborta e chama `markCanceled` somente quando solicitado), timeout por job (retryable `job_timeout`), completion/outbox fencing e `drain` limitado; `markCanceled` adicionado ao adaptador.
- Testes `packages/queue/test/worker.test.ts` (5): sucesso/outbox, retry/não-retryable/DLQ, cancelamento cooperativo, orçamento de recursos, timeout/drain limitado.
- **Adaptador PostgreSQL (`packages/queue/src/postgres.ts`):** `PostgresJobQueue` sobre `PostgresDatabaseProvider` com claim atômico `FOR UPDATE OF j SKIP LOCKED`, mesma semântica de prioridade/FIFO, lease/fencing/heartbeat, retry/backoff/DLQ, dependências (`waiting_dependency` → promoção), cancelamento, `markCanceled`, `markUnknown`/`resolveUnknown`/`listUnknown`, `recoverExpired`, outbox transacional com backpressure, eventos e métricas; compatível com `JobWorker`. Testes `packages/queue/test/postgres-queue.test.ts` (3) com PostgreSQL real isolado.
- `packages/queue/src/events.ts`: `SqliteEventBus` (journal SQLite + cursores + assinantes por tipo/`*`, polling opcional com `start/stop` e diagnóstico), **`PostgresEventBus`** (journal PostgreSQL/JSONB + cursores, `PostgresEventBus.open`), e `OutboxDispatcher`/`SqliteOutboxDispatcher` (publica outbox transacional em qualquer `OutboxSource` e marca `published_at`, preservando ordem de inserção); `JobWorker` aceita `telemetry` (`LocalTelemetry`: contadores `worker.jobs.*` e histograma `worker.job.duration_ms`).
- `packages/queue/src/reconciler.ts`: `UnknownJobReconciler` executa reconciliação explícita de jobs `unknown` via `UnknownJobResolver` (decisão `succeeded`/`failed`/`retry` vinda de verificação real no provedor), isola falhas por job, mantém jobs sem decisão parados (nunca retry automático) e registra métricas/logs na `LocalTelemetry`; teste `reconciler.test.ts` (1).
- `packages/queue/src/clock-jump.ts`: `SuspendDetector` compara relógio de parede × monotônico e identifica saltos (suspensão/retomada/ajuste de relógio); `JobWorker` verifica a cada heartbeat, registra `worker.suspend.detected`/`worker.suspend.jump_ms` na telemetria e renova/valida o lease imediatamente. Testes `packages/queue/test/suspend.test.ts` (2).
- Testes `packages/queue/test/events.test.ts` (3): `unknown` + reconciliação, outbox → bus → assinantes uma única vez, telemetria do worker; `postgres-queue.test.ts` (4) cobre fila PG e outbox → `PostgresEventBus` → assinantes.
- Benchmark inicial: `docs/evidence/sqlite-node-benchmark-2026-12-31.json` (2000 jobs: enqueue ~21,2k ops/s; claim+complete ~2,4k ops/s em Node v26.7, Linux x64 — não representa o workload completo).

## Pendências explícitas da Fase 8

- Adaptador PostgreSQL e migração de `creative_jobs`/`agent_wakeup_requests`/`heartbeat_runs`/Native Runtime atrás do contrato (os fluxos atuais continuam usando seus mecanismos existentes; nenhum dado foi migrado).
- Integrar `JobWorker` aos workers reais do Creative Engine/Native Runtime (o worker genérico + ResourceManager já existem e passam testes; os processos atuais ainda não foram migrados para ele).
- `unknown`, reconciler genérico, outbox e EventBus locais já implementados/testados; falta implementar `UnknownJobResolver` específicos para os provedores externos reais e consumir o outbox nos fluxos legados (`creative_jobs`/Native Runtime); timeout por etapa/checkpoint no executor.
- Testes de crash/suspensão reais em processo separado e benchmark PostgreSQL vs SQLite.

- Backpressure de outbox coberto por teste em `queue.test.ts` (10º teste): limite 1 rejeita conclusão com `outbox_backpressure`, mantém job/lease e libera após `markOutboxPublished`.
