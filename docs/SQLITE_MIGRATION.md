# Migração de persistência e SQLite no Desktop

Status: **Fases 6–7 iniciadas** — auditoria PG gerada, adaptador SQLite (`node:sqlite`) implementado atrás de contrato, importador JSON legado com quarentena; PostgreSQL continua adaptador padrão no app e nenhuma migração destrutiva foi executada.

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


## Evidência de auditoria (2026-12-31)

Script: `scripts/audit-pg-features.mjs` (`npm run audit:pg`), somente leitura, saída `docs/evidence/pg-feature-audit-2026-12-31.json`.

- 7.082 arquivos escaneados; 17.177 hits classificados (8.702 em produção / 4.072 arquivos de produção; 8.475 em testes / 3.010 arquivos de teste — os testes têm muitos hits e não representam custo de migração de runtime).
- Por categoria (total incluindo testes): `returning` 7.736; `jsonb` 3.645; `uuid` 2.090; `dollar_quote` 1.669; `interval` 439; `arrays` 387; `for_update` 374; `advisory_lock` 293; `listen_notify` 90; `on_conflict` 86; `serial` 84; `regex` 72; `ilike` 123; `xact_id` 27; `create_schema` 16; `skip_locked` 14; `pg_dump_copy` 32.
- Raízes: `paperclip/server/src` 13.953 hits; `paperclip/packages/db/src` 3.109; plugin Creative Engine 115.
- Metodologia: regex por linha, interseção de padrões (um `select ... for update skip locked` conta em duas categorias); inclui SQL em migrations/testes e templates; não distingue SQL executado em runtime de código morto. Próximo passo útil é filtrar pelos módulos efetivamente carregados no Desktop e pelas migrations aplicadas a dados do usuário.

## Implementado (2026-12-31)

- `packages/contracts`: `DatabaseProvider`, `UnitOfWork`, `TenantContext` e demais portas.
- `packages/db-sqlite` (driver `node:sqlite`, sem addon nativo):
  - `SqliteDatabaseProvider`: WAL, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`, `transaction()` serializado com `BEGIN IMMEDIATE`/rollback e fila de escrita, `migrate()` transacional/idempotente com `_squadia_migrations`, `execSync` para migrations multi-statement;
  - `SqliteRecordRepository`: tabela `squadia_records` com PK composta `(collection, company_id, id)` para isolamento real entre empresas (mesmo `id` pode existir em empresas diferentes sem colisão/cross-tenant);
  - `SqliteEventJournal`: journal append-only com cursor (`seq`) para substituir `LISTEN/NOTIFY`;
  - `SqliteLeaseTable`: lock table com `fencing_token` monotônico, `acquire/renew/release/isCurrent` para substituir advisory locks/`FOR UPDATE` em locks simples;
  - `importLegacyJsonFile`: importador idempotente por checksum SHA-256, nunca apaga/edita o arquivo original; JSON inválido, raiz inválida, IDs inseguros (`../`, barras) ou falha transacional são copiados para quarentena e não sobrescrevem dados válidos; import alterado re-importa; inalterado é `skipped`.
- Decisão `node:sqlite` vs `better-sqlite3`: `node:sqlite` já existe no Node usado no build local (v26.7.0 validado) e o workflow de release usa Node 24 (sem alteração de workflow); evita addon nativo e runtime extra. Validação obrigatória em boot empacotado (Node 24) antes de promover; `better-sqlite3` permanece alternativa se houver bloqueio de distribuição.
- Benchmark: `scripts/sqlite-benchmark.mjs` → `docs/evidence/sqlite-node-benchmark-2026-12-31.json`: 2.000 inserts em transação 7,44 ms (~268,9k ops/s); 2.000 enqueues 94,51 ms (~21,2k ops/s); 2.000 claim+complete 838,19 ms (~2,4k ops/s). Medido em Linux x64 Node v26.7.0; não é benchmark do workload Desktop completo.
- Testes `packages/db-sqlite/test/db-sqlite.test.ts` (4): migrations/rollback, isolamento/rollback do repositório, journal/leases/fencing, importador legado/quarentena.
- **Export/import lógico por empresa (`agency-export.ts`):** `squadia.agency.company-export.v1` com tabelas completas da empresa, checksum SHA-256 canônico, escrita atômica que recusa sobrescrever destino (`export_destination_exists`), importação transacional que valida schema/checksum/vínculo de empresa, recusa empresa destino já preenchida (`target_not_empty:<tabela>`), verifica checksum pós-inserção antes do commit e preserva outras empresas; teste `test/agency-export.test.ts` (1) cobre export/import entre bancos, isolamento, overwrite e adulterações.
- **CLI operacional de export/import por empresa:** `scripts/agency-export-sqlite.mjs` (`npm run agency:export -- --sqlite <db> --company <id> --out <json>` / `npm run agency:import -- --sqlite <db> --in <json>`), sem sobrescrever export existente nem empresa preenchida; teste ponta a ponta `scripts/agency-export-sqlite.test.mjs`.
- **Backup/verificação/restauração segura (`backup.ts`):** `createSqliteBackup` usa `VACUUM INTO` (snapshot consistente, nunca sobrescreve destino), calcula SHA-256 e valida `PRAGMA integrity_check`; `inspectSqliteFile` retorna integridade/tamanho/hash/tabelas; `restoreSqliteBackup` valida origem/checksum, copia apenas para destino inexistente e revalida integridade (remove destino em falha). Testes `test/backup.test.ts` (2): snapshot/restore do domínio agência, recusa de overwrite/checksum inválido/backup corrompido.
- **Ferramenta PG→SQLite do domínio agência (2026-12-31):** `packages/db-postgres/src/migrate-to-sqlite.ts` + CLI `scripts/migrate-agency-pg-to-sqlite.mjs` (`npm run migrate:agency:pg-to-sqlite`): leitura somente-leitura do PostgreSQL (`SQUADIA_PG_URL` via env, nunca impressa), dry-run por padrão (contagens/checksums SHA-256 canônicos por tabela e total, sem escrever), `--apply --sqlite <path>` transacional no destino, recusa destino com linhas (`target_not_empty:<tabela>`), valida checksum pós-migração e faz rollback completo em falha; teste `packages/db-postgres/test/migrate-to-sqlite.test.ts` com PostgreSQL real isolado (dry-run, apply/checksum, guarda não destrutiva, rollback por trigger e retry).
- **Domínio agência em ambos os adaptadores (2026-12-31):** schema `001_agency_core` e tipos/regras movidos para `packages/core/src/agency-schema.ts`; `PostgresAgencyRepository` implementa a mesma interface `AgencyRepositoryLike` com `FOR UPDATE` em aprovações/operações e `ON CONFLICT`/`RETURNING`; suíte `packages/contracts/test/agency-repository-contract.ts` executada contra SQLite e PostgreSQL real isolado (3 testes cada): isolamento de tenant em leads/projetos/memória, aprovação one-way e idempotência persistente/replay/`unknown`. Testes PG pulam em Windows/root/ausência do pacote.
- **Domínio agência v1 em SQLite:** `packages/db-sqlite/src/agency-repository.ts` com migração versionada `001_agency_core` e tabelas `agency_leads`, `agency_projects`, `agency_approvals`, `agency_operations`, `agency_memory` (PK/índices por `company_id`): projetos/leads/memória isolados por empresa e persistentes entre reaberturas; aprovações com transição única `pending → approved|rejected` e conflito em re-decisão; operações externas com chave de idempotência persistente (sem evicção por quantidade/TTL), conflito em hash diferente, replay de resposta concluída e estado `unknown` sem `finished_at`. Testes `test/agency-repository.test.ts` (3).

## Pendências explícitas da Fase 6/7

- Migrar `storage.ts`/`agency-store.ts` e módulos de domínio SquadIA para repositórios transacionais (o fallback PostgreSQL-first ainda não foi implementado; o importador genérico cobre arquivos de coleção, não o schema inteiro de produção).
- **Adaptador PostgreSQL + suíte de contrato compartilhada (2026-12-31):** `packages/db-postgres` (`PostgresDatabaseProvider` com `query`/`transaction`/`migrate`, `PostgresEventJournal` com `JSONB`/`BIGSERIAL`, `PostgresLeaseTable` com `SELECT ... FOR UPDATE` + fencing token) e `packages/contracts/test/database-contract.ts` executada contra SQLite (`packages/db-sqlite/test/contract.test.ts`) e PostgreSQL real isolado via `embedded-postgres` em diretório/porta temporários (`packages/db-postgres/test/postgres.test.ts`, 4 testes cada): migrations transacionais/idempotentes, rollback de transação, journal por cursor com isolamento de empresa, lease/fencing com takeover. Testes PG pulam explicitamente em Windows/root/sem pacote. `npm run test:architecture`: 47 testes passando (inclui PG real local).
- Equivalências específicas de cada módulo (JSONB/JSON1, `ON CONFLICT`, `RETURNING`, arrays, intervals, CTEs de escrita, schemas de plugin, migrations por dialeto) nos demais fluxos; ferramenta PG→SQLite com contagens/checksums/rollback; `AgencyRepository` ainda só SQLite (adaptador PG do domínio pendente).
- Remoção do `embedded-postgres` do instalador Desktop não está autorizada nesta etapa; exige paridade funcional/operacional e jornada completa em data dir limpo.
