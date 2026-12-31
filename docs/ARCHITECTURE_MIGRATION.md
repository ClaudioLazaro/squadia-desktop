# Roteiro de migração arquitetural

Ordem de prioridade: P0 estabilidade/integridade → P1 performance/instalador/modularização → P2 persistência/filas/Creative Engine → P3 perfis SaaS/self-hosted.

| Fase | Escopo | Dependências | Rollback/segurança |
|---|---|---|---|
| 0 | Baseline real, inventário de dependências, docs | nenhuma | somente leitura |
| 1 | Lote de eventos não críticos, backpressure, cleanup sem loop, retenção configurável, Resource Manager, cancelamento/orphan, polling | correções P0 atuais | flags/limites conservadores; eventos críticos intactos |
| 2 | Runtime bundle/allowlist/manifesto, extração atômica/rollback, otimização Rust | Fase 0 inventário | flag `mirror|bundle`; manter espelho como fallback até paridade |
| 3 | Component Manager por packs, download retomável/offline/upgrade atômico | Fase 2 (runtime compatível) | manter `creative_components_*` e endpoints atuais |
| 4 | `packages/contracts`, `packages/core`, `observability`, workspace pnpm gradual | Fases 1–3 | não mover arquivos do Paperclip por estética; scripts atuais preservados |
| 5 | Adaptador de compatibilidade Paperclip, extração de domínio SquadIA, marca/config | Fase 4 | shims de re-export; nunca renomear IDs/schemas/envs |
| 6 | Repositórios transacionais SquadIA em PostgreSQL + importador JSON idempotente | Fase 4/5 | dual-read, backup, quarentena; sem migração destrutiva |
| 7 | Adaptador SQLite + auditoria PG + ferramenta PG→SQLite + contratos compartilhados | Fase 6 | Postgres continua padrão/fallback; remoção do embedded-postgres só após equivalência |
| 8 | `JobQueue`/`JobExecutor` unificado sobre mecanismos existentes; lease/fencing/outbox/DLQ | Fases 4/6/7 | adaptadores legados; efeitos externos com reconciliação |
| 9 | Extração modular do Creative Engine + lazy loading + Render Manager | Fases 1/4 | preservar 109 tools/contratos/qualidade com testes por engine |
| 10 | Perfis Desktop/Self-hosted/Cloud, auth/RBAC/TenantContext, storage/secret providers | Fases 4/7/8 | bloquear `local_trusted` em cloud; sem infra/cobrança real |

## Critérios de avanço

Cada fase só avança com testes aplicáveis verdes, regressão verificada, benchmark comparado à baseline, documentação atualizada, commits locais e verificação de conflitos com `main`. Bloqueios (ex.: SQLite, Windows/macOS) são registrados em `docs/MIGRATION_PROGRESS.md` e atividades independentes seguem.
