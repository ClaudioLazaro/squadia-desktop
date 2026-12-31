# Migração de persistência e SQLite no Desktop

Status: **planejamento/contratos (Fases 6–7)**. PostgreSQL permanece o adaptador padrão até paridade comprovada; nenhuma migração destrutiva será executada sem backup/validação.

## Inventário inicial

- Cerca de **3.996 ocorrências** de recursos específicos de PostgreSQL em `paperclip/server/src`, `paperclip/packages/db/src` e plugin Creative Engine.
- Categorias a inventariar por script (`scripts/audit-pg-features.mjs` a criar): JSONB/operadores JSON, UUID/casts, `SELECT ... FOR UPDATE`, advisory locks, `LISTEN/NOTIFY`/`pg_notify`, `pg_current_xact_id`, `pg_xact_status`, schemas de plugin, migrations SQL, `ON CONFLICT`, CTEs de escrita, `LIMIT ... FOR UPDATE SKIP LOCKED`, tipos de intervalo/timestamp e `embedded-postgres`.
- Domínio SquadIA em JSON/filesystem: `paperclip/server/src/routes/squadia/{storage.ts,agency-store.ts,operations.ts,approvals.ts,scheduler.ts,company-context.ts,projects.ts,deliverables.ts,experiments.ts,memory.ts,landing-lead-store.ts}`.

## Estratégia

1. **Contratos**: `DatabaseProvider`, `UnitOfWork`, repositórios tipados e `TenantContext` em `packages/contracts`; adaptador PostgreSQL preserva o comportamento atual.
2. **Domínio SquadIA primeiro**: criar schema/migrations com `company_id`, FKs, índices e constraints para empresas, clientes/leads, projetos, campanhas, entregáveis, aprovações, experimentos, operações externas, agendamentos, métricas, conversões, histórico e memória; importador idempotente de JSON legado; JSON corrompido nunca sobrescreve dado válido (quarentena + diagnóstico); mídia/documentos ficam em filesystem/object storage com metadados no banco; idempotência nunca é descartada por limite de quantidade.
3. **Adaptador SQLite** (opt-in Desktop):
   - decidir `node:sqlite` vs `better-sqlite3` com benchmark/compatibilidade de distribuição (Node 24+; sem runtime extra se `node:sqlite` atender);
   - WAL, `foreign_keys=ON`, `busy_timeout`, fila de escrita/transações curtas;
   - JSONB → JSON1/colunas JSON com validação na aplicação;
   - UUID gerado na aplicação (texto/Blob);
   - `FOR UPDATE`/advisory locks → lock table/fencing + transação `BEGIN IMMEDIATE`/serialização de escrita;
   - `LISTEN/NOTIFY` → EventBus local + tabela de eventos/cursor (polling curto ou notificação in-process);
   - `pg_current_xact_id`/`pg_xact_status` → journal/outbox transacional com estado de commit;
   - schemas de plugin → tabelas prefixadas/namespace lógico e migrations por dialeto.
4. **Ferramenta de migração PG→SQLite**: exportar/importar com contagens por tabela, validações de relacionamento/checksum, relatório e backup/rollback; nunca remover Postgres antes de equivalência funcional/operacional.
5. **Remoção do Postgres embutido do instalador Desktop** somente após testes de contrato compartilhados, jornada completa, restart/crash, concorrência e migração/rollback passarem; self-hosted/cloud continuam em PostgreSQL.

## Riscos/bloqueios

- Volume de SQL específico de PG pode exigir adaptação ampla de plugins/migrations; se SQLite causar regressão relevante, manter Postgres no Desktop e documentar evidências.
- Garantias de lease/ownership/recovery não podem ser substituídas por mecanismos em memória.
