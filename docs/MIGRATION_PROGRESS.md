# Progresso da migração arquitetural

Atualizado em 2026-12-31. Fonte de continuidade entre sessões.

## Matriz de fases

| Fase | Status | Evidências | Pendências |
|---|---|---|---|
| 0 — Baseline/discovery | **Concluída** (Linux x64, app aberto) | `docs/evidence/baseline-2026-12-31.json`; `scripts/benchmark-baseline.mjs`; `docs/PERFORMANCE_BASELINE.md`; `docs/DEPENDENCY_AUDIT.md` | repetir em app fechado/data dir limpo e em Windows/macOS/ARM64 |
| 1 — Estabilidade/performance P0 | **Em andamento** | coalescência ACPX + projeções mínimas (já mescladas); cleanup sem loop de drains (`runnerd-codex-transport.ts`); `packages/resource-manager` + integração `JobQueue`/Creative Engine; retenção segura configurável de eventos não críticos (`non-critical-event-retention.ts`); testes 4+8+4 | persistência em lote de eventos não críticos; backpressure/limites adicionais; cancelamento/orphan/suspensão; redução de polling; integrar Resource Manager a agentes/instalações; benchmark antes/depois |
| 2 — Empacotamento enxuto | Planejada | `docs/PACKAGING_STRATEGY.md`; `bundle-runtime.mjs` existente | allowlist/manifesto/rollback, remover `tsx` de produção, benchmark de perfis Rust |
| 3 — Component Manager | Planejada (base existente em `components.ts`) | catálogo/instalação/SHA já existentes | packs, retomada/offline/upgrade atômico, UI e testes |
| 4 — Modularização/contratos | Iniciada | `packages/resource-manager` criado; plano de contratos em `ARCHITECTURE.md` | `packages/contracts`, `packages/core`, `observability`, unificação pnpm |
| 5 — Independência Paperclip | Planejada | `PaperclipEngineAdapter` proposto | extração de domínio SquadIA, shims, auditoria de marca/atribuições |
| 6 — Persistência transacional | Planejada | inventário de `storage.ts`/`agency-store.ts` | repositórios/tabelas/migração JSON com quarentena |
| 7 — SQLite Desktop | Planejada | inventário inicial ~3.996 refs PG em `SQLITE_MIGRATION.md` | auditoria detalhada, adaptador, contratos PG/SQLite, ferramenta migração/rollback |
| 8 — Filas persistentes | Planejada | `QUEUE_ARCHITECTURE.md` | contrato, adaptadores, testes de concorrência/lease/outbox |
| 9 — Creative Engine modular | Planejada | `engine.ts` ~798 KB; módulos já separados | extrair motores, lazy loading, Render Manager |
| 10 — Perfis SaaS/self-hosted | Planejada | `DESKTOP_CLOUD_PARITY.md` | `RuntimeProfile`, auth/RBAC/TenantContext, bloqueio `local_trusted` cloud |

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

## Próxima ação executável

1. Concluir Fase 1: implementar batch transacional de eventos não críticos no caminho durável (`NativeRunCoordinatorStore`/control plane), integrar Resource Manager a execuções de agentes/instalações, adicionar cancelamento/reaper/suspensão e testes de regressão; repetir baseline com app fechado para medir startup/RSS/CPU em repouso.
2. Iniciar Fase 2: criar `scripts/packaging/runtime-manifest.mjs` + allowlist com base no metafile do esbuild e comparar tamanho/startup do runtime bundle contra o espelho atual.
