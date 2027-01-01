# Avaliação técnica — SQLite como padrão do Desktop

Data: 2027-01-01. Escopo: atender à seção 10 da missão de finalização
(“Desktop com SQLite embarcado como padrão; SaaS/self-hosted com PostgreSQL”).

## Resultado executivo

**Migração completa do núcleo Paperclip para SQLite: inviável neste ciclo.**
O caminho estável do Desktop continua sendo PostgreSQL embutido (`embedded-postgres`
na porta 54329) com os fluxos de domínio SquadIA já migrados para SQLite
transacional (`agency-repository.sqlite`). A decisão é baseada em evidência
mensurável no código, não em preferência:

- `scripts/audit-pg-features.mjs` (2027-01-01, `docs/evidence/pg-feature-audit-2027-01-01.json`):
  - **4.092 arquivos de produção**, **8.712 ocorrências** de constructos específicos de PostgreSQL
    (fora 8.477 ocorrências em 3.022 arquivos de teste).
  - `jsonb` 3.646 · `uuid` 2.091 · `returning` 7.738 · `interval` 439 · `arrays` 387 ·
    `for_update` 374 · `advisory_lock` 293 · `listen_notify` 91 · `serial` 84 ·
    `ilike` 123 · `regex` 72 · `on_conflict` 91 · `create_schema` 16 · `xact_id` 27.
  - Raízes: `paperclip/server/src` 13.961 hits; `paperclip/packages/db/src` 3.109;
    plugin Creative Engine 119.
- **586 migrations SQL** e **383 tabelas Drizzle** no schema do Paperclip;
  extensões `pg_trgm` e `fuzzystrmatch`; schemas por plugin
  (`plugin_<slug>_<sha10>`); apenas em `heartbeat`/`issues` há 27 usos de
  `FOR UPDATE`/`SKIP LOCKED`/advisory locks/`LISTEN/NOTIFY`/`pg_notify`.
- Fluxos críticos (runs nativos, wakeups, leases de execução, recuperação de
  runners, aprovações, custo/ledger, eventos, busca, plugins) dependem de
  semântica de transação/locking/JSONB que não é equivalente em SQLite sem
  reescrita completa e uma segunda suíte de migrações por dialeto.

## O que foi efetivamente migrado para SQLite (fonte de verdade)

| Fluxo | Armazenamento canônico | JSON restante | Evidência |
|---|---|---|---|
| Leads/CRM | `agency_leads` (AgencyRepository SQLite) | export verificado | `agency-integrity.test.ts`, `agency-repository-bridge.test.ts` |
| Projetos/campanhas internas | `agency_projects` | export verificado | idem |
| Aprovações | `agency_approvals` | export verificado | idem |
| Memória da agência | `agency_memory` | export verificado | idem |
| Operações idempotentes | `agency_operations` (chave única, sem evicção) | export verificado | teste com 1005+ operações |
| Deliverables/experimentos | `squadia_records` (SqliteRecordRepository) | export verificado | bridge tests + integridade |
| Agendamentos de publicação | `squadia_records` (`schedules`) | export verificado | `storage.ts`/`scheduler.ts` |
| Fila de jobs do Creative Engine | `creative_jobs` no banco do plugin (PostgreSQL embutido) | — | migração 006 + fencing/lease |
| Webhooks de landing | fila SQLite por empresa + EventBus/outbox | — | `landing-webhook-outbox.test.ts` |

Regras aplicadas no domínio agência:
- SQLite é a **fonte de verdade** em `dual`/`sqlite`; `SQUADIA_AGENCY_REPOSITORY=off`
  mantém explicitamente o modo legado somente JSON para interoperabilidade.
- Toda mutação é transacional (`BEGIN IMMEDIATE`), com tombstones para impedir
  ressurreição de registros excluídos e checksum/verificação antes do commit do
  export JSON.
- JSON corrompido faz fail-closed (nunca vira coleção vazia nem é sobrescrito);
  `repairAgencyJsonExport` preserva o arquivo como `.corrupt-<timestamp>` e
  regenera pelo SQLite.
- Migração PG→SQLite do domínio agência valida checksum **antes do commit**,
  faz rollback integral em divergência e usa ledger versionado/retomável.

## Fluxos que permanecem em PostgreSQL no Desktop (e por quê)

1. **Núcleo Paperclip** (`companies`, `agents`, `issues`, `heartbeat_runs`,
   `activity_log`, custos, eventos, plugins, autenticação): 586 migrations e
   uso intensivo de JSONB, constraints, locks e schemas de plugin. Reescrever
   isso para SQLite exigiria um dialeto SQL paralelo para todo o servidor
   (8.712 hits de produção) e revalidar centenas de fluxos transacionais.
2. **Banco de plugins** (`plugin_squadia_creative_55108a1ae6.*`): o Plugin SDK
   expõe SQL PostgreSQL com validação própria (`plugin-database.ts`); o
   Creative Engine e seu `creative_jobs` (mesmo após fencing/lease) continuam
   nesse banco. Portar o Plugin SDK para SQLite é pré-requisito e não foi
   feito.
3. **Runners nativos e recuperação de runs**: `heartbeat_runs`, leases,
   `FOR UPDATE SKIP LOCKED`, advisory locks e `LISTEN/NOTIFY` sustentam a
   exclusividade de execução e recuperação após crash; uma versão SQLite
   exigiria substituir esses mecanismos por tabelas de lock/fencing e EventBus
   local em todos os pontos, com testes de concorrência multiprocesso.
4. **Backup/restauração do banco principal**: o PostgreSQL embutido já possui
   fluxo de backup/restore e dados existentes dos usuários; removê-lo agora
   exigiria migração completa, reversível e homologada de todos os dados
   existentes (não apenas da agência).

## Consequência prática

- O Desktop **continua funcional e estável** com PostgreSQL embutido; os
  fluxos de negócio da agência já usam SQLite transacional como fonte de
  verdade, reduzindo a dependência de JSON sem colocar em risco os dados
  existentes.
- A remoção do `embedded-postgres` do instalador permanece condicionada a uma
  reescrita dedicada do núcleo Paperclip/Plugin SDK ou a uma decisão de
  produto para trocar o fork por um servidor com persistência SQLite nativa.
- Não foi feita nenhuma migração destrutiva e nenhum dado foi apagado.

## Evidências

- `docs/evidence/pg-feature-audit-2027-01-01.json`
- `docs/SQLITE_MIGRATION.md`
- `paperclip/server/src/__tests__/agency-integrity.test.ts` (5 testes)
- `paperclip/server/src/__tests__/agency-repository-bridge.test.ts` (5 testes)
- `packages/db-postgres/test/migrate-to-sqlite.test.ts`
- `packages/db-sqlite/test/agency-*.test.ts`, `backup.test.ts`
- `npm run test:architecture` (92 testes)
