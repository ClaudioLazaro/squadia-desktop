# Production Readiness & Agency Experience — Checklist persistente

Atualizado em 2026-12-31. Este documento é a fonte de continuidade entre sessões: cada requisito do prompt de Production Readiness tem estado explícito (**Implementado e validado**, **Parcial**, **Pendente** ou **Bloqueado externo**), com evidência e lacunas objetivas.

## 1. Diagnóstico inicial confirmado no código e nos dados locais

- **Execuções de agentes falhando após raciocínio longo**: logs nativos mostraram `native_provider_terminal_failed` / `acpx_provider_transport_failed` (sidecar exit code 1; stderr redigido pelo runner). SQU-1 (Landing) 5 falhas, SQU-2 (Copywriter) 4, SQU-5 (Diretor) 3, SQU-6 (Copywriter) 3; SQU-3 (Head) e SQU-4 (Dev) concluíram após tentativas. O runner corta após 3 falhas iguais (`fresh_continuation_limit_reached`) e a recuperação entrou em `provider_effect_inventory_unavailable` (hold de segurança). Nenhuma escrita destrutiva no banco foi feita.
- **Runtime padrão ausente**: agentes novos ficavam em `claude_local` sem modelo/conexão mesmo com Resposta rápida da empresa configurada. Corrigido com herança (seção §3).
- **ACPX provider root**: em instalação por workspace, o pacote `@agentclientprotocol/claude-agent-acp` resolvia fora do root permitido e falhava `acpx_runtime_unavailable`. Corrigido em `server/src/services/acpx-provider-root.ts` + startup.
- **Identidade de agentes**: roteamento por nome/role e seed por nome/role podiam colidir (Copywriter/Diretor/Landing compartilham `designer`; Social/SDR compartilham `general`). Corrigido com chave funcional estável e recusa de ambiguidade.
- **Isolamento multiempresa**: dados SquadIA eram arquivos globais, credenciais salvas em escopo de empresa vazavam para `process.env`, erros recentes e throttle do monitor eram globais, o resumo de landing publicado era acessível sem sessão e o site publicado ficava em diretório global por slug. Corrigido (§6).
- **Menus/experiência**: barra lateral SquadIA só em `/squadia`, modo não persistido, home sem aprovações/vendas/atividade, abas sem URL. Corrigido (§12/§13).
- **Aprovação de gasto**: ativação Meta já exigia `approvedCents` e recibo, mas sem registro único versionado nem bloqueio de plugins/ferramentas. Corrigido (§14).
- **Pendências de produto**: faltavam contratos tipados/QA, central de projetos, memória versionada, experimentos controlados, aprovações versionadas, livro de operações/idempotência, atribuição com janela/refunds e diagnóstico de recursos/render. Implementados nas seções abaixo.

## 2. Requisitos por fase

### Fase 1 — P0

| § | Requisito | Estado | Evidência / detalhes |
| --- | --- | --- | --- |
| §3 | Herança de IA (explícita > empresa > padrão; reconciliação; conexão removida/desabilitada; corrida; idempotência; importação; criação/edição/startup) | **Implementado e validado** | `company-default-ai-runtime.ts` (`inspectCompanyDefaultAiRuntime`, `applyCompanyDefaultAiRuntime`, `reconcileCompanyDefaultAiRuntimes` com advisory xact lock por empresa, diagnóstico `companyDefaultAiRuntimeDiagnostic`), rotas de criação/hire/update, importação, fast-response e startup. `company-default-ai-runtime.test.ts`: 9 casos. |
| §4 | Identificação funcional estável (slug, renomes, duplicados, pausados, legado, `reportsTo`) | **Implementado e validado** | `metadata.squadiaAgentKey` gravado/backfill no seed; `reportsTo` por slug → nome único → role única; `agent-routing.ts` usa metadata/urlKey → nome exato único → role única, rejeita ambíguos e informa indisponível. Rust seed: 14 testes; UI routing/journey: 14. |
| §5 | Dependências (ciclos, auto-bloqueio, preservar existentes, add/remove, cancelados, recuperação, idempotência, concorrência, wake) | **Implementado e validado** | Motor Paperclip: relações `blocks`, lock `FOR UPDATE`, sem auto-bloqueio/cross-company/ciclos (`assertNoBlockingCycles`), wake idempotente `issue_blockers_resolved` ciente de ciclo, backstop de recuperação, `issue_blocker_stalled`, `issue_children_completed`, cancelado não resolve. Novo `set_dependencies` aceita `addBlockedByTaskIds`/`removeBlockedByTaskIds` preservando bloqueadores existentes, mantém `blockedByTaskIds` como substituição explícita e rejeita mistura; contratos semânticos regenerados. Testes: authority `creates ordinary children, preserves blockers...` (add/remove/mixed), wakeups unit 9 e rotas 10. |
| §6 | Isolamento multiempresa (credenciais, contexto, leads, campanhas, relatórios, agentes, automações, histórico, caches, migração) | **Implementado e validado** | `company-context.ts` + `storage.ts` (AsyncLocalStorage, arquivos por empresa, OAuth/scheduler/monitor/plugin-sync/webhook por empresa, sem vazamento de env); erros recentes por empresa; migração legada só com empresa única e marcador idempotente; landing leads/events em `creative-engine/companies/<companyId>/`; sites publicados em `landing-published/<companyId>/<slug>` com fallback legado e checagem de dono; resumo protegido por sessão/empresa; `buildPaperclipEnv` injeta `SQUADIA_CONTEXT_DIR` por empresa aos agentes (adapter-utils), com diretório inicializado por empresa. Creative Engine guarda artefatos/assets por empresa e diretórios temporários por job UUID. Testes: `squadia-company-isolation.test.ts` (9), `agency-domain.test.ts` (isolamento + env), `landing-engine.test.ts` (226 plugin). |

### Fase 2 — P0

| § | Requisito | Estado | Evidência / detalhes |
| --- | --- | --- | --- |
| §7 | Jornada orientada por objetivo (10 objetivos, contexto, diagnóstico, estratégia, investimento, prazo, plano, aprovação, delegação, acompanhamento, consolidação, aprovação final, monitoramento) | **Implementado e validado** | `Growth.tsx` Journey com 10 objetivos, oferta/investimento/duração, revisão, criação de projeto vinculado à solicitação do CEO, aprovação final versionada, início após aprovação, acompanhamento de progresso/entregáveis/campanha. Teste de aceite da pizzaria cobre o fluxo completo. |
| §8 | Central de Projetos e Campanhas (visão consolidada, estados, timeline, progresso real, pausar/retomar/cancelar/revisar/duplicar) | **Implementado e validado** | `projects.ts` + `ProjectsTab.tsx`: estados `draft/awaiting_approval/planned/active/paused/in_review/completed/cancelled`, transições validadas com motivo, timeline, progresso real derivado dos entregáveis, duplicação, edição, campanha vinculada com status/orçamento e ativar/pausar aprovado. Testes de domínio/rotas e UI real. |
| §9 | Contratos tipados de entrega entre agentes | **Implementado e validado** | `deliverables.ts` + API `/agency/deliverables` + UI no projeto: 12 tipos (briefing, research, strategy, copy, visual_direction, creative, video, landing, media_plan, tracking, report, recommendation), versão, briefing, conteúdo/artefatos/URLs/campos, contrato, critérios de aceite, `dependsOn`, evidências, histórico de status. Dependências validadas com detecção de ciclo/auto-dependência. |
| §10 | Controle de qualidade de entregáveis (checklists, produzir→validar→corrigir→revalidar→entregar, tentativas/custo, relatório pendente) | **Implementado e validado** | Checklists determinísticos por tipo; `validate` incrementa tentativas e impõe `maxAttempts`/`maxCostCents`; `submit` exige QA aprovado; `approve` exige QA + bloqueadores aprovados e libera dependentes; `request-changes` reabre versão aprovada, propaga impacto direto/transitivo e bloqueia dependentes; `pending-report` objetivo; UI com checklist, evidências e pendências. Testes em `agency-domain` e aceite. |

### Fase 3 — P1

| § | Requisito | Estado | Evidência / detalhes |
| --- | --- | --- | --- |
| §11 | Auditoria UX/UI em app real (claro/escuro, 320–2560px, zoom 200%, Nielsen, WCAG 2.2 AA, teclado etc.) | **Implementado e validado (automatizado)** | `docs/screenshots/production-readiness/ux-audit.json`: 72 casos = 9 larguras (320, 390, 768, 1024, 1280, 1366, 1440, 1920, 2560) × 2 temas × 4 abas; overflow máximo 0; 0 controles sem nome acessível; 0 erros de página/console; modo e sidebar consistentes; zoom 200% proxy (CSS zoom 2 em 1440) sem overflow. O único alvo <24px é o skip-link `sr-only` (expande ao focar). Correções aplicadas durante a auditoria: largura do botão de modo no rodapé, estado vazio sem chamada 400 da Meta em Projetos. Limitação: leitor de tela físico não executado; auditoria automatizada cobre nomes, foco visível (CSS), alvos, overflow e temas. |
| §12 | Modo Agência (padrão) + Modo Avançado persistido | **Implementado e validado** | `Sidebar.tsx`, `DEVICE_STORAGE_KEYS.squadiaUiMode`; Início, Minha agência, Projetos, Campanhas, Materiais, Clientes, Aprovações, Resultados, Configurações e Falar com a agência; Modo Avançado preserva sidebar original; `useSquadia` sincroniza `?tab=`. Testes `device-storage`/typecheck/UI real. |
| §13 | Home: o que a agência está fazendo, aprovações, gasto, clientes, vendas, melhor campanha, próxima ação, dados reais, uma ação principal, zero-state | **Implementado e validado** | `Results` compacto consulta `/agency/approvals` + `/agency/overview`; mostra aprovações pendentes, campanhas ativas, clientes, vendas/receita líquida confirmada, melhor campanha observada só quando comparável, projetos/entregáveis/operações em andamento, ação principal única e estado zero sem Meta. Testes UI e validação real. |
| §14 | Central de Aprovações (tipos, prévia/objetivo/responsável/impacto/custo/prazo/versão/diff, decisões, comentários, backend valida versão/condições, mudança invalida, agentes não burlam) | **Implementado e validado** | `approvals.ts` + `ApprovalsTab.tsx`: tipos strategy/budget/creative/video/landing/publication/campaign_activation/spend_change/automation/deliverable; versão, fingerprint canônico, condições, prévia, custo/prazo, comentários/decisões, comparação A/B, invalidação por nova versão/mudança; consumo único valida condições exatas; UI permite aprovar/ajustes/rejeitar/cancelar/invalidar/comentar/comparar. Endpoints de ativação/orçamento Meta, publicação/agendamento Instagram e WhatsApp exigem `approvalId` e fingerprint; criar nova versão ou alterar orçamento/status invalida aprovações abertas; `plugin-squadia-stack` bloqueia efeitos externos diretos e o sync expõe apenas ferramentas de leitura aos agentes; `creative_engine` não publica campanhas/anúncios. Testes `agency-domain`/`agency-routes`/`squadia.test` e aceite. |

### Fase 4 — P1

| § | Requisito | Estado | Evidência / detalhes |
| --- | --- | --- | --- |
| §15 | Execução de campanhas (Meta, Instagram, WhatsApp, Google Ads, GA4, Landing, CRM; idempotência/reconciliação/recuperação; estados reais) | **Implementado e validado para os provedores suportados** | Meta: criação pausada idempotente, verificação de conta/orçamento/anúncios + recibo antes de ativar, orçamento, pausa por regras aprovadas; Instagram: publicação/agendamento/cancelamento; WhatsApp Cloud/Evolution: envio; Google Ads/GA4: leitura/relatórios; Landing pública: intake; CRM: webhook/encaminhamentos. Livro `agency-operations.json` com idempotência/replay, estados `requested/confirmed/failed/unknown/reconciled`, reconciliação Meta, agendamentos com até 3 tentativas e backoff (60s/5min/30min). Estados indisponíveis/sem configuração são exibidos como tal. Testes em `squadia.test`, `agency-routes` e aceite. |
| §16 | Atribuição/conversão determinística (cadeia, UTMs, first/last touch, janela, dedupe, offline, vendas confirmadas/cancelamentos/reembolsos, receita atribuída, origem desconhecida, moeda/período/fuso) | **Implementado e validado** | `performance.ts`: modelo first/last touch com janela configurável (1–180 dias), timestamps de touchpoints, coorte por fuso da conta, campanha/anúncio/variante, vendas confirmadas excluem `voidedAt`/`canceledAt`, receita bruta/líquida com `refundedCents`, contagem de reembolsos/canceladas, `unmatched`/`unknownOrigin` (leadIds e totalmente sem origem), moeda BRL e período. API `/meta/performance` aceita `touchModel`/`attributionWindowDays`; UI Resultados expõe seletores e resumo. Testes `growth.test` (9) + `agency-domain` + aceite. |
| §17 | Comparação e experimentos (A/B com hipótese/controle/variante/métrica/amostra/período/parada/distribuição; observacional vs controlado; recomendação com evidência/risco/confiança) | **Implementado e validado** | `experiments.ts` + `ExperimentsPanel.tsx`: hipótese, 2–8 variantes, exatamente um controle, pesos somam 100%, métrica (taxa de venda/qualificação/receita por contato), amostra mínima, dias mínimo/máximo, confiança e lift mínimo; avaliação determinística com teste z (proporção) ou aproximação normal (contínuo), decisão `collecting/winner/no_difference/inconclusive`, recomendação com evidência/risco/confiança; nunca declara vencedor sem amostra/tempo mínimos; conclusão só com resultado válido. Comparação observacional de campanhas mantém exigência de ≥5 vendas/dados completos e avisos. Testes `agency-domain` e aceite. |

### Fase 5 — P1

| § | Requisito | Estado | Evidência / detalhes |
| --- | --- | --- | --- |
| §18 | Memória persistente isolada por empresa (tipos, versionamento/rastreabilidade, correção, exclusão, consulta antes de produzir, nunca cruzar empresas) | **Implementado e validado** | `memory.ts` + `MemoryPanel.tsx` + `/agency/memory`: 15 tipos, versão/histórico com ator e ação, correção com concorrência otimista (`expectedVersion`), restauração de versão, exclusão com auditoria, arquivamento, busca/filtro, isolamento por empresa via storage scope; gera `context/memory.md` por empresa (espelhado no legado só em empresa única) e inclui no bundle orientação obrigatória para consultar antes de produzir. Testes `agency-domain` (versão/restore/delete/digest/isolamento) e aceite. |

### Fase 6 — P1

| § | Requisito | Estado | Evidência / detalhes |
| --- | --- | --- | --- |
| §19 | Recuperação e continuidade (crash/restart/internet/credencial/queda/rate limit/render/tarefa/disco/upgrade; checkpoints duráveis; não marcar externo sem confirmação) | **Implementado e validado** | Runs duráveis/retomada/holds do Paperclip; operações idempotentes com `unknown` para falhas ambíguas e reconciliação Meta/manual; agendamentos com retry/backoff e recuperação de operação confirmada; diagnóstico de memória/disco/escrita; coleções gravadas atomicamente; limites de tentativas/custo em QA; plugin/worker recuperam jobs; reconexão OAuth/expiração sinalizada. Documentado em `docs/HYBRID_ARCHITECTURE.md`. Sem fila offline enquanto app fechado (limitação explícita). |
| §20 | Arquitetura híbrida opcional preservando local-first (webhooks, landing, leads, monitoramento, sync, automações, alertas; claro o que exige app aberto; sem infra paga) | **Implementado e validado** | Local-first mantido; `GET /api/squadia/system/capabilities` lista modo, telemetria externa inexistente/consentimento, operações que exigem app aberto e encaminhamentos opcionais; `docs/HYBRID_ARCHITECTURE.md` documenta hospedagem externa opcional da landing (adaptadores existentes), webhooks/CRM/analytics e limitações; nenhuma infraestrutura paga ou dependência externa obrigatória adicionada. |

### Fase 7 — Qualidade e lançamento

| § | Requisito | Estado | Evidência / detalhes |
| --- | --- | --- | --- |
| §21 | Testes abrangentes (unit/integração/contrato/componente/e2e/a11y/visual/persistência/isolamento/migração/credenciais/concorrência/idempotência/dependências/permissões/aprovações) + typecheck/lint/build/packaging | **Implementado e validado (Linux); empacotamento macOS/Windows bloqueado externo** | Suítes executadas: server/UI typecheck; builds UI/server/plugins/adapter-utils; Vitest server 69 + landing-public 6 + dependency 19 + authority; UI 23; Rust 29; root `npm test` 10; runner semantic 48; creative plugin 226; meta-stack 8; `check:semantic-contracts`; app real com audit 72 casos e 0 erros. Cobertura inclui persistência, isolamento, migração legada, credenciais em env, concorrência de runtime IA, idempotência/replay, dependências incrementais, permissões de aprovação/plugin, QA, experimentos e aceite dos 23 passos. Não executados: instaladores assinados/macOS/Windows (sem host), suíte completa do monorepo Paperclip (gigante) e leitor de tela físico. |
| §22 | Cenário de aceite pizzaria (R$ 1.500 / 30 dias, 23 passos, sem conhecimento técnico, mocks/contas de teste, sem gasto real) | **Implementado e validado** | `server/src/__tests__/squadia-pizzaria-acceptance.test.ts` executa os 23 passos via API real com Meta mockada: setup do negócio, estratégia, projeto, QA, aprovação do plano, execução, 6 entregáveis com dependências, pedido de ajuste com impacto, revalidação/aprovação, campanha pausada, rastreamento, orçamento/aprovação, ativação simulada, 16 leads, 13 vendas com reembolso, performance determinística, comparação, experimento com vencedor, recomendação com risco/confiança, otimização simulada aprovada, relatório executivo, memória e overview/diagnóstico. Nenhuma chamada real de gasto. |
| §23 | Observabilidade/diagnóstico local (execução, duração, falhas, bloqueios, custos, recursos, falhas de integração, render, artefatos, sync; logs estruturados, correlação por projeto, remoção de dados sensíveis; sem telemetria externa) | **Implementado e validado** | `/diagnostics` por empresa: execuções (últimas 200, status/falhas/duração), recursos (RSS/heap/disco livre/total/escrita), operações (requested/unknown/failed), Creative Engine (jobs render sucesso/falha/duração, artefatos/bytes/review, custos de provider/production runs, jobs recentes com `projectId`), contagens de agência, erros recentes isolados por empresa e auditoria; UI DiagnosticsCard exibe e permite reconciliar operações incertas. Sem telemetria externa; erros de provedor redigem tokens. Testes de aceite/isolamento + validação no app real. |
| §24 | Entregáveis finais (diagnóstico, severidades, features, decisões, migrações, evidências, screenshots, riscos, docs, commits, branches, PRs, gitlink, ordem de merge, checklist) | **Implementado e validado** | Este documento, `AGENCIA_FLUXO.md`, `HYBRID_ARCHITECTURE.md`, `HANDOFF.md`, screenshots e `ux-audit.json`; commits organizados nas branches `feat/p0-reliability` (Paperclip) e `feat/production-readiness` (desktop); PRs atualizados; `git merge-tree` sem conflitos. |

## 3. Decisões de arquitetura

1. **Herança de IA derivada**: marcador `companyDefaultAiRuntime` distingue herdado de explícito; diagnóstico em metadata sem alterar harness quando conexão falha; reconciliação com advisory lock por empresa.
2. **Identidade funcional = slug do bundle** em `metadata.squadiaAgentKey`; nome/role só como fallback não ambíguo.
3. **Contexto de empresa por AsyncLocalStorage** nos arquivos SquadIA; migração legada só com empresa única; diretório de contexto por empresa injetado no env dos agentes (`buildPaperclipEnv`).
4. **Domínio da agência em coleções JSON atômicas por empresa** (`agency-projects`, `agency-deliverables`, `agency-approvals`, `agency-memory`, `agency-experiments`, `agency-operations`) sob o mesmo storage scope, sem novas tabelas nem migrações SQL destrutivas.
5. **Aprovação como cápsula de condições canônica**: `fingerprint` sobre tipo/recurso/condições; consumo único; nova versão/mudança invalida; efeitos externos só pelos endpoints com `approvalId`; plugins de efeito externo bloqueados; sync de conectores expõe somente leitura aos agentes.
6. **Dependências incrementais explícitas**: `addBlockedByTaskIds`/`removeBlockedByTaskIds` preservam bloqueadores; substituição total só via `blockedByTaskIds`; nunca misturar.
7. **Idempotência e incerteza**: livro de operações distingue falha definitiva de resultado incerto (`unknown`) e nunca reporta externo como concluído sem confirmação/reconciliação.
8. **QA determinístico e experimentos com critérios prévios**: nenhum vencedor antes de amostra/tempo; nenhum entregável aprovado sem checklist e bloqueadores.
9. **Sem novas dependências, sem mudanças em `.github/workflows/`, sem CI/CD, sem releases, sem gasto real, sem dados fictícios de produção.**

## 4. Migrações e dados

- **Banco**: nenhuma migração SQL nova (tabelas Paperclip já têm `companyId`; plugin criativo usa schema existente).
- **Arquivos**: dados SquadIA em `squadia/companies/<companyId>/`; `.legacy-migration-v1` para cópia única/idempotente; landing leads/events em `creative-engine/companies/<companyId>/landing-{leads,events}`; sites publicados em `creative-engine/landing-published/<companyId>/<slug>` com leitura de fallback do layout legado; coleções da agência e `context/memory.md` no diretório da empresa.
- **Metadata de agentes**: `squadiaAgentKey`, `companyDefaultAiRuntime`, `companyDefaultAiRuntimeDiagnostic`.
- **Contratos de ferramenta**: `semantic-tool-contracts.json`, `semantic-action-catalog.json`, `protocol/manifest.json` e fixture regenerados para `set_dependencies`.

## 5. Evidências de teste e validação

- Typecheck: `pnpm --filter @paperclipai/server typecheck`, `pnpm --filter @paperclipai/ui typecheck`, plugin criativo e plugin stack — passaram.
- Builds: UI (`@paperclipai/ui build`), `prepare:ui-dist`, server build, adapter-utils build, plugin criativo build, plugin stack build, `cargo build` — passaram.
- Server Vitest: `agency-domain.test.ts` 12, `agency-routes.test.ts` 3, `squadia-pizzaria-acceptance.test.ts` 1, `squadia.test.ts` 26, `squadia-company-isolation.test.ts` 9, `company-default-ai-runtime.test.ts` 9, `growth.test.ts` 9, `landing-public.test.ts` 6 — **75 passaram** (execuções combinadas 69 + 6 + isolamento atualizado).
- Dependências: `issue-dependency-wakeups.test.ts` 9, `issue-dependency-wakeups-routes.test.ts` 10, authority `creates ordinary children...` com add/remove/mixed — passaram.
- Runner: `semantic-tools.test.ts` + `capability-mock-control-plane-adapter.test.ts` — 48 passaram; `check:semantic-contracts` passou.
- Plugins: criativo 226 testes; stack 8 testes.
- UI Vitest: `agency-journey`, `agent-routing`, `device-storage`, `AgentAvatar` — 23 passaram.
- Root: `npm test` — 10 passaram; `npm run test:rust` — 29 passaram.
- App real reiniciado na porta 40939 e validado via Puppeteer:
  - `ux-audit.json`: 72 casos (9 larguras × 2 temas × 4 abas), `maxOverflow: 0`, 0 overflow, 0 sem nome acessível, 0 erros de página/console, tema escuro aplicado, sidebar presente, `zoom200` sem overflow.
  - Novas abas (`projetos`, `aprovacoes`, `agencia`, `resultados`) renderizam estado vazio correto, sem erros.
  - Endpoints reais: `/agency/overview`, `/system/capabilities`, `/diagnostics` com recursos, operações e métricas criativas respondendo.
  - Screenshots em `docs/screenshots/production-readiness/`: home (claro/escuro, 320/390/768/1440/1920), Minha agência, Projetos, Aprovações, modo avançado, memória, mobile.

## 6. Riscos e pendências explícitas

1. **Falha de transporte ACPX em raciocínio longo** (fora do código SquadIA): causa raiz no sidecar/provedor continua sob investigação externa; holds de segurança do runner permanecem intencionais.
2. **Plataformas**: instaladores assinados macOS/Windows não executam neste host Linux; validação de packaging limitada a build debug Linux + testes/builds de produção do server/UI/plugins. CI/CD e releases não foram alterados por instrução.
3. **Leitor de tela físico**: auditoria automatizada cobre nomes/alvos/overflow/temas/foco; teste manual com NVDA/VoiceOver em macOS/Windows fica para QA humano nesses sistemas.
4. **Híbrido opcional**: não há fila offline persistente enquanto o app está fechado; arquitetura e o que exige app aberto estão documentados em `docs/HYBRID_ARCHITECTURE.md`.
5. **Provedores**: Google Ads/GA4/CRM seguem leitura/encaminhamento quando aplicável; fluxos completos de execução paga existem para Meta/Instagram/WhatsApp, sempre atrás de aprovação; provedores não configurados são exibidos como indisponíveis.

## 7. Branches, PRs e ordem de merge

> **Nota histórica (2026-12-31):** este registro descreve os PRs anteriores à consolidação monorepo; atualmente shell desktop, bundle e Paperclip (`paperclip/`) vivem todos no repositório `squadia-desktop`, sem submódulo.

- **Paperclip** (`paperclip/`, base `squadia`): branch `feat/p0-reliability` (commits de runtime IA, isolamento, agência/UX, diagnósticos, domínio da agência/QA/aprovações/memória/experimentos/operações, dependências incrementais, attestação de contexto por empresa).
- **Desktop** (`squadia-desktop/`, base `main`): branch `feat/production-readiness` (seed estável, gitlink Paperclip, docs/checklist, screenshots/evidências).
- **PRs atuais**: Paperclip https://github.com/ClaudioLazaro/squadia-paperclip/pull/26 (`feat/agency-experience-p1` → `squadia`); Desktop https://github.com/ClaudioLazaro/squadia-desktop/pull/4 (`feat/agency-experience-p1` → `main`). Os PRs anteriores (#25 e #3) foram mergeados e permanecem como base histórica.
- **Ordem de merge**: primeiro PR #26 do Paperclip; depois PR #4 do desktop (gitlink apontando para `ddc9f2e0`). `git merge-tree --write-tree` contra `origin/squadia` e `origin/main` sem conflitos.
