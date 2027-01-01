# Arquitetura SquadIA

Atualizado em 2026-12-31. Fonte de verdade do alvo arquitetural e das fronteiras; progresso executável em `docs/MIGRATION_PROGRESS.md`.

## Visão

Monólito modular local-first com três perfis de distribuição (Desktop, Self-hosted, Cloud) compartilhando o mesmo núcleo de negócio, agentes, skills, Creative Engine, contratos e UI. Desktop é a prioridade e não exige infraestrutura externa obrigatória (salvo provedores escolhidos pelo usuário).

## Módulos alvo

```text
squadia/
├── apps/{desktop,web,server,worker}       # adaptadores de entrada/saída (Tauri, Express, workers)
├── packages/
│   ├── contracts/                         # portas orientadas a casos de uso
│   ├── core/                              # regras de domínio SquadIA (sem Tauri/Express/DB/Paperclip)
│   ├── agents/ skills/ workflows/
│   ├── creative-engine/                   # motores + jobs + component manager
│   ├── integrations/
│   ├── queue/ storage/ database-sqlite/ database-postgres/
│   ├── component-manager/ resource-manager/ observability/ security/
├── engines/paperclip/                     # motor atual encapsulado por adaptador de compatibilidade
├── tooling/packaging/                     # allowlist, manifesto, build de runtime
└── docs/
```

A estrutura é referência; a migração é incremental e preserva caminhos/comandos atuais.

## Decisões arquiteturais

1. **Contratos explícitos por caso de uso** em `packages/contracts`: `AgentRuntime`, `AgentExecutor`, `WorkflowEngine`, `JobQueue`, `JobExecutor`, `Scheduler`, `DatabaseProvider`, `UnitOfWork`, `StorageProvider`, `SecretProvider`, `AIProvider`, `MediaProvider`, `ComponentManager`, `ResourceManager`, `AuthenticationProvider`, `TenantContext`, `EventBus`. Sem abstrações vazias: cada contrato tem adaptador real e teste de contrato.
2. **Resource Manager compartilhado** (`packages/resource-manager`): detecta CPU/RAM/disco/GPU quando disponível, calcula limites conservadores por perfil (`conservative|balanced|performance`), aplica lease/semáforo por tipo (`agent`, `creative`, `render`, `audio`, `download`) e expõe diagnóstico. Integrado primeiro ao worker do Creative Engine (`JobQueue`/`Engine`); próximo: execuções de agentes e instalações de componentes.
3. **Persistência**: PostgreSQL é adaptador padrão até a Fase 7; SQLite entra atrás de `DatabaseProvider`/`UnitOfWork` com equivalências semânticas (lock table/fencing, JSON1, EventBus/outbox, journal transacional). Domínio SquadIA sai de JSON/filesystem para repositórios transacionais na Fase 6, com importador idempotente e quarentena de JSON corrompido.
4. **Runtime durável**: eventos críticos (P0, terminais, aprovações, checkpoints, accounting/usage, outbox) nunca são compactados/descartados; apenas progresso de streaming antigo é elegível a retenção explícita (desligada por padrão). Fila unificada na Fase 8 com lease/fencing/retry/backoff/DLQ/outbox; efeitos externos incertos nunca são repetidos automaticamente.
5. **Empacotamento**: substituir gradualmente o espelho do workspace por bundle esbuild + allowlist + manifesto SHA-256 + extração atômica/rollback no shell Rust; `tsx` fora do boot de produção quando compatível; componentes multimídia opcionais por Component Manager (catálogo atual de `components.ts` preservado).
6. **Independência progressiva do Paperclip**: adaptador de compatibilidade e extração do domínio SquadIA para `packages/core`; manter identificadores persistidos, schemas, migrations, envs, plugins, protocolos e licenças/atribuições; sem renomeação global.
7. **Segurança e perfis**: `SQUADIA_RUNTIME_PROFILE` (`desktop|self-hosted|cloud`); cloud bloqueia `local_trusted` e exige identidade/autorização/TenantContext; sem cobrança/infra cloud nesta fase.

## Invariantes

- Nunca commitar/segmentar segredos; nunca alterar dados do usuário sem backup/autorização; migrações reversíveis.
- Core boota sem componentes opcionais; nenhuma dependência opcional impede o boot.
- Cancelamento/cleanup são limitados e fail-closed; watchdog não cria loops infinitos de retry.
- Não declarar tarefa concluída sem entregável validado; sem progresso/percentual fictício.


## Inventário implementado no monorepo (2026-12-31)

| Pacote/script | Conteúdo | Testes |
| --- | --- | --- |
| `packages/resource-manager` | `ResourceManager`, limites por perfil, leases FIFO; integrado ao `JobQueue` do Creative Engine | `test/resource-manager.test.ts` |
| `packages/contracts` | Portas de caso de uso + `normalizeLegacyJobState` | `test/contracts.test.ts` |
| `packages/core` | Regras de domínio SquadIA puras (tenant, aprovação one-way, operações/idempotência); consumido por `packages/db-sqlite` | `test/core.test.ts` |
| `packages/observability` | `LocalTelemetry` (contadores/gauges/histogramas P50/P95/P99) + redaction | `test/observability.test.ts` |
| `packages/runtime-profile` | Perfis `desktop/self-hosted/cloud`, validação e `assertTenantAccess` | `test/runtime-profile.test.ts` |
| `packages/db-sqlite` | Provider SQLite (`node:sqlite`), UoW, migrations, journal, leases com fencing, repositório por empresa, importador JSON legado, repositório agência v1 | `test/db-sqlite.test.ts`, `test/agency-repository.test.ts`, `test/contract.test.ts` |
| `packages/db-postgres` | Provider PostgreSQL, migrations, journal JSONB, leases `SELECT FOR UPDATE` + fencing, `PostgresAgencyRepository` (executor pg injetado) | `test/postgres.test.ts`, `test/agency-repository.test.ts` (embedded-postgres real) |
| `packages/queue` | `SqliteJobQueue` + `JobWorker` + `SqliteEventBus`/outbox (lease/fencing/retry/DLQ/deps/unknown/outbox/telemetria) | `test/queue.test.ts`, `test/worker.test.ts`, `test/events.test.ts` |
| `scripts/packaging/runtime-manifest.mjs` | Manifesto SHA-256/allowlist | `scripts/runtime-manifest.test.mjs` |
| `scripts/audit-pg-features.mjs` | Auditoria PG somente leitura | `scripts/audit-pg-features.test.mjs` |
| `scripts/sqlite-benchmark.mjs` | Micro-benchmark SQLite/fila | evidência JSON |
| `paperclip/.../component-packs.ts` | Packs lógicos + status via `engine.componentsStatus().packs` | `tests/component-packs.test.ts` |

Comandos: `npm test` (scripts), `npm run test:architecture` (pacotes acima), `npm run audit:pg`, `npm run benchmark:sqlite`. O restante das fases está detalhado em `docs/MIGRATION_PROGRESS.md`.
