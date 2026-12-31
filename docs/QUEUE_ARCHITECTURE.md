# Arquitetura de filas persistentes e execução durável

Status: **Fase 8 planejada**; mecanismos existentes inventariados e preservados até migração atrás de contrato.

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
