# Production Readiness & Agency Experience — Checklist persistente

Atualizado em 2026-12-30. Este documento é a fonte de continuidade entre sessões: cada requisito do prompt de Production Readiness tem estado explícito (**Implementado/validado**, **Parcial**, **Pendente** ou **Bloqueado externo**), com evidência e lacunas objetivas. “Implementado” sem teste/validação executada aparece como **Parcial**.

## 1. Diagnóstico inicial confirmado no código e nos dados locais

- **Execuções de agentes falhando após raciocínio longo**: logs nativos mostraram `native_provider_terminal_failed` / `acpx_provider_transport_failed` (sidecar exit code 1; stderr redigido pelo runner). SQU-1 (Landing) 5 falhas, SQU-2 (Copywriter) 4, SQU-5 (Diretor) 3, SQU-6 (Copywriter) 3; SQU-3 (Head) e SQU-4 (Dev) concluíram após tentativas. O runner corta após 3 falhas iguais (`fresh_continuation_limit_reached`) e a recuperação entrou em `provider_effect_inventory_unavailable` (hold de segurança). Nenhuma escrita destrutiva no banco foi feita.
- **Runtime padrão ausente**: agentes novos ficavam em `claude_local` sem modelo/conexão mesmo com Resposta rápida da empresa configurada. Corrigido com herança (seção §3 abaixo).
- **ACPX provider root**: em instalação por workspace, o pacote `@agentclientprotocol/claude-agent-acp` resolvia fora do root permitido e falhava `acpx_runtime_unavailable`. Corrigido em `server/src/services/acpx-provider-root.ts` + startup.
- **Identidade de agentes**: roteamento por nome/role e seed por nome/role podiam colidir (Copywriter/Diretor/Landing compartilham `designer`; Social/SDR compartilham `general`). Corrigido com chave funcional estável e recusa de ambiguidade.
- **Isolamento multiempresa**: dados SquadIA eram arquivos globais no diretório da instância, credenciais salvas em escopo de empresa vazavam para `process.env`, erros recentes e throttle do monitor eram globais, e o resumo de landing publicado ficava acessível sem sessão. Corrigido (seção §6).
- **Menus/experiência**: a barra lateral SquadIA só aparecia em `/squadia`, o modo não era persistido, a home não mostrava aprovações nem vendas confirmadas, e as abas não sincronizavam com URL. Corrigido (seções §12/§13).
- **Aprovação de gasto**: ativação de campanha Meta já exige confirmação de orçamento (`approvedCents`) e recibo de preparação compatível com conta/anúncios na Meta (`verifyActivation`), mas não existe ainda vínculo com um registro único de aprovação versionado do Paperclip para todo efeito externo (§14 parcial).

## 2. Requisitos por fase

### Fase 1 — P0

| § | Requisito | Estado | Evidência / lacuna |
| --- | --- | --- | --- |
| §3 | Herança de IA (precedência explícita > empresa > padrão; sem sobrescrever explícita; reconciliação; conexão removida/desabilitada; corrida; idempotência; importação; criação/edição/startup) | **Implementado e validado** | `server/src/services/company-default-ai-runtime.ts` (`inspectCompanyDefaultAiRuntime`, `applyCompanyDefaultAiRuntime`, `reconcileCompanyDefaultAiRuntimes` com advisory lock transacional por empresa e diagnóstico `companyDefaultAiRuntimeDiagnostic`), rotas de criação/hire/update (`server/src/routes/agents.ts`), importação (`server/src/services/company-portability.ts`), fast-response e startup. Testes: `server/src/__tests__/company-default-ai-runtime.test.ts` (9 casos: unconfigured, aplicação, incompatível, backfill/mudança/explícito, grant inativa, novo agente, diagnóstico/recovery, concorrência, PATCH sem runtime). |
| §4 | Identificação funcional estável (IDs por slug, renomes, duplicados, pausados, legado, `reportsTo`) | **Implementado e validado** | `metadata.squadiaAgentKey` gravado pelo seed; backfill em agentes existentes; `reportsTo` por slug → nome único → role única; `agent-routing.ts` usa metadata/urlKey → nome exato único → role única, rejeita ambíguos e informa indisponível. Testes Rust `cargo test --manifest-path src-tauri/Cargo.toml --lib seed` (14) e UI `agent-routing.test.ts` + `agency-journey.test.tsx` (14). Limite conhecido: manifestos exportados por portabilidade ainda não persistem `squadiaAgentKey` explicitamente; instalações antigas recebem backfill no próximo sync do bundle. |
| §5 | Orquestração de dependências (ciclos, auto-bloqueio, bloqueadores existentes, cancelados, recuperação, idempotência, concorrência, wake) | **Implementado na plataforma; auditoria validada (Parcial em UX da ferramenta)** | Motor Paperclip `blockedByIssueIds`/relações `blocks` com lock `FOR UPDATE`, rejeição de auto-bloqueio/cross-company/ciclos (`assertNoBlockingCycles`), wake idempotente `issue_blockers_resolved` com state key ciente de ciclo, backstop de recuperação, `issue_blocker_stalled`, `issue_children_completed`, bloqueador cancelado não resolve. Testes existentes: `issue-dependency-wakeups.test.ts`, `issue-dependency-wakeups-routes.test.ts`, `heartbeat-dependency-*.test.ts`, `issues-service.test.ts`. Lacuna: `set_dependencies` do runner nativo continua sendo substituição completa da lista (instrução exige preservar); não foi adicionada API add/remove nem validação de “entregável validado” no nível do motor. |
| §6 | Isolamento multiempresa (credenciais, contexto, leads, campanhas, relatórios, agentes, automações, histórico, caches, migração segura) | **Implementado e validado para a camada SquadIA; Parcial em artefatos do Creative Engine** | `company-context.ts` + `storage.ts` (AsyncLocalStorage, arquivos por empresa, OAuth com companyId, scheduler/monitor/plugin-sync/webhook por empresa, sem vazamento de env), landing lead/event por empresa, resumo protegido e com checagem de dono, erros recentes por empresa, migração legada só com empresa única e marcador idempotente. Testes: `server/src/__tests__/squadia-company-isolation.test.ts` (9). Limitações: diretório de dados do plugin Creative Engine e sites publicados (`creative-engine/landing-published/<slug>`) continuam globais por slug; agentes em múltiplas empresas ainda leem `SQUADIA_CONTEXT_DIR` do processo (o espelhamento de contexto só ocorre em instalação de empresa única). Tabelas Paperclip já têm `companyId` e autorização por empresa. |

### Fase 2 — P0

| § | Requisito | Estado | Evidência / lacuna |
| --- | --- | --- | --- |
| §7 | Jornada orientada por objetivo (10 objetivos, contexto, diagnóstico, estratégia, investimento, prazo, plano, aprovação, delegação, acompanhamento, consolidação, aprovação final, monitoramento) | **Parcial** | Wizard coleta negócio/oferta/público; `Journey` oferece 6 objetivos práticos, limite/dias, revisão explícita antes de “Solicitar proposta à agência” (CEO), acompanhamento do status da issue e revisão de materiais; criação de campanha só pausada. Faltam os 10 objetivos completos, consolidação final e aprovação final estruturada. |
| §8 | Central de Projetos e Campanhas (visão consolidada, estados, timeline, progresso real, pausar/retomar/cancelar/revisar/duplicar) | **Parcial** | Existem Projetos/Issues do Paperclip (`/projects`), campanhas Meta com pausar/ativar/orçamento e histórico de auditoria; sidebar do Modo Agência aponta para Projetos. Não há página consolidada específica da agência com timeline/progresso real/duplicar. |
| §9 | Contratos tipados de entrega entre agentes | **Pendente** | Não foi criado schema/armazenamento tipado de entregáveis (briefing, pesquisa, estratégia, copy, direção visual, criativos, vídeos, landing, plano de mídia, rastreamento, relatórios, recomendações) com dependências e impacto de rejeição. Hoje o fluxo usa issues, comentários, artefatos e dependências nativas. |
| §10 | Controle de qualidade de entregáveis (checklists, produzir→validar→corrigir→revalidar→entregar, tentativas/custo, relatório pendente) | **Parcial** | Creative Engine tem auditoria de landing (`landing-quality.ts`), validações de 3D/HyperFrames e artefatos; não há orquestração fechada de QA por tipo de entregável com limites de tentativas/custo e relatório de pendências no fluxo da agência. |

### Fase 3 — P1

| § | Requisito | Estado | Evidência / lacuna |
| --- | --- | --- | --- |
| §11 | Auditoria UX/UI completa em app real (claro/escuro, 320–2560px, zoom 200%, Nielsen, WCAG 2.2 AA, teclado etc.) | **Parcial** | CSS responsivo da agência (`agency.css`, container queries, tabelas viram cartões <720px, alvos ≥40px, foco visível) e testes de jornada; nesta rodada foram geradas capturas do app em execução (ver seção 5) em larguras desktop e mobile em claro/escuro. Auditoria formal item a item (leitores de tela, zoom 200%, matriz completa 9 larguras) permanece pendente. |
| §12 | Modo Agência (padrão, Início, Minha agência, Projetos, Campanhas, Materiais, Clientes, Aprovações, Resultados, Configurações) + Modo Avançado persistido | **Implementado e validado** | `Sidebar.tsx` com `SquadiaAgencySidebar`, alternância persistida em `DEVICE_STORAGE_KEYS.squadiaUiMode`, links para todas as áreas; Modo Avançado mantém sidebar original completa; `useSquadia.ts` sincroniza `?tab=` com o estado sem remontar; testes `device-storage.test.ts` + typecheck UI. |
| §13 | Home: o que a agência está fazendo, aprovações pendentes, gasto, clientes, vendas, melhor campanha, próxima ação, dados reais, uma ação principal, estado zero útil | **Implementado (núcleo) e validado** | `Results` compacto consulta aprovações pendentes reais da empresa, mostra campanhas ativas, clientes, vendas confirmadas/receita confirmada e melhor campanha observada só quando a comparação é válida; ação principal prioriza configurar negócio → revisar aprovações → ver contatos → planejar campanha; estado zero sem Meta. Testes de jornada cobrem ausência de gasto fictício e próximo passo. Lacuna: “o que a agência está fazendo” resume-se a campanhas ativas/aprovações, sem lista de execuções em andamento na home. |
| §14 | Central de Aprovações (estratégias, orçamentos, criativos, vídeos, landing, publicações, ativação, gastos, automações; prévia/objetivo/responsável/impacto/custo/prazo/versão/diff; aprovar/solicitar ajustes/rejeitar/comparar/comentar; backend valida versão e condições; mudança invalida aprovação; agentes não burlam) | **Parcial** | Link “Aprovações” no Modo Agência e página nativa do Paperclip com aprovar/rejeitar/solicitar ajustes/comentários e detalhes; ativação de campanha Meta valida orçamento exato e recibo da Meta; agendamento/publicação Instagram exigem ação explícita. Faltam: modelo único/versionado de aprovação com diff e invalidação automática ao mudar versão, bloqueio backend de todas as APIs/ferramentas de efeito externo sem aprovação registrada, e prévia rica por tipo. |

### Fase 4 — P1

| § | Requisito | Estado | Evidência / lacuna |
| --- | --- | --- | --- |
| §15 | Execução de campanhas (Meta, Instagram, Google Ads, WhatsApp, GA4, Landing, CRM; fluxos completos; idempotência/reconciliação/recuperação; estados reais; não apresentar indisponível como funcional) | **Parcial** | Meta: criação pausada, verificação de orçamento/recibo/conta/anúncios antes de ativar, orçamento, pausa por regras aprovadas (`monitor.ts` com throttle por empresa); Instagram: publicação/agendamento/cancelamento; WhatsApp/Google/GA4/CRM: envio/consulta/teste de conexão; Landing pública com intake. Não há reconciliação/idempotência completa multi-provedor nem fluxos completos para todos os objetivos. |
| §16 | Inteligência de atribuição/conversão determinística (Company→...→Venda, UTMs, dedupe, first/last-touch, janela, conversões offline, vendas confirmadas/cancelamentos/reembolsos, receita atribuída, origem desconhecida, moeda/período/fuso, métricas por código) | **Implementado (núcleo) e validado** | `server/src/routes/squadia/performance.ts`: período por fuso da conta, coorte de leads, correspondência por campanha/anúncio, vendas confirmadas excluem `voidedAt`, receita em centavos, `unmatched`/`missing`, ROAS/CPA apenas com dados completos; UI Resultados separa contatos de conversas e compras reportadas. Testes `growth.test.ts` (9): separação compras/conversas/leads, origem/valor/reversão sem duplicar, fuso e não atribuídos, centavos fracionados, paginação segura, campanha pausada/ativação, preparação parcial, moeda, pausa/relatório. Lacunas: janela configurável first/last-touch e reembolso além de “venda anulada” não são modelados explicitamente. |
| §17 | Comparação e experimentos (A/B com hipótese/controle/variante/métrica/amostra/período/parada/distribuição; observacional vs controlado; recomendação com evidência/risco/confiança) | **Parcial** | Resultados compara campanhas/anúncios por objetivo, exige ≥5 vendas e dados completos, avisa quando não comparável, mostra variantes por página/variante com contatos/vendas/conversão e só sugere “maior retorno observado” com ressalva de teste. Não existe módulo de experimento controlado (alocação/amostra/estatística). |

### Fase 5 — P1

| § | Requisito | Estado | Evidência / lacuna |
| --- | --- | --- | --- |
| §18 | Memória persistente isolada por empresa (identidade, posicionamento, público, ofertas, tom, materiais aprovados/rejeitados, correções, campanhas, melhores criativos, estratégias, resultados, experimentos; versionamento/rastreabilidade/correção/exclusão; consulta antes de produzir; nunca cruzar empresas) | **Pendente** | Contexto de negócio (`business.md`, `audience.md`, `offers.md`) já é isolado por empresa e alimenta os agentes, mas ainda não há store versionado de memória com correções/exclusão e consulta obrigatória antes de produzir. |

### Fase 6 — P1

| § | Requisito | Estado | Evidência / lacuna |
| --- | --- | --- | --- |
| §19 | Recuperação e continuidade (crash/restart/internet/credencial/queda/rate limit/render/tarefa/disk/upgrade; checkpoints duráveis; não marcar operação externa sem confirmação) | **Parcial** | Paperclip mantém runs duráveis, retomada/continuação, holds de segurança, recuperação de dependências; monitor/scheduler por empresa; campanha só é ativada após verificação na Meta; OAuth/expiração sinalizada. Não há fila offline/híbrida completa nem tratamento dedicado a disco cheio/rate-limit por provedor. |
| §20 | Arquitetura híbrida opcional preservando local-first (webhooks, landing, captura de leads, monitoramento, sync métricas, automações, alertas; claro o que exige app aberto; sem infra paga) | **Parcial** | Tudo roda local-first; landing pública e webhook de lead funcionam enquanto o app está aberto; scheduler local e monitor local; documentação de limitações operacionais ainda precisa detalhar quais fluxos exigem o app aberto. Não há componente hospedado opcional. |

### Fase 7 — Qualidade e lançamento

| § | Requisito | Estado | Evidência / lacuna |
| --- | --- | --- | --- |
| §21 | Testes abrangentes (unit/integração/contrato/componente/e2e/a11y/visual/persistência/isolamento/migração/segurança de credenciais/concorrência/idempotência/dependências/permissões/aprovações financeiras) + typecheck/lint/build + empacotamento | **Parcial** | Nesta rodada: testes P0 (AI runtime 9, isolamento 9, SquadIA core 26, growth 9, UI routing/journey/device 17, Rust seed 14), typecheck server/UI, builds server/UI e execução real do app com capturas. Não foram executados: suíte completa do repositório, testes e2e de empacotamento Tauri, auditoria a11y formal, regressão visual automatizada, contrato de todos os endpoints. |
| §22 | Cenário de aceite pizzaria (R$ 1.500 / 30 dias, 23 passos, sem conhecimento técnico, mocks/contas de teste, sem gasto real) | **Pendente/Parcial** | O wizard e o plano já aceitam oferta, orçamento, duração e revisão sem jargão; há dados de teste locais. O roteiro completo de 23 passos com conta simulada e evidências de todas as transições não foi executado. |
| §23 | Observabilidade/diagnóstico local (execução, duração, falhas, bloqueios, custos, recursos, falhas de integração, render, artefatos, sync; logs estruturados, correlação por projeto, remoção de dados sensíveis; sem telemetria externa) | **Parcial** | `/diagnostics` agora inclui resumo por empresa das últimas 200 execuções (status, duração média, falhas) + erros recentes isolados por empresa + auditoria; nenhuma telemetria externa. Custos detalhados, uso de recursos, tempos de render/artefato e correlação por projeto ficam no Paperclip/plugin e não foram consolidados aqui. |
| §24 | Entregáveis finais (diagnóstico, severidades, features, decisões, migrações, evidências, screenshots, riscos, docs, commits, branches, PRs, gitlink, ordem de merge, checklist) | **Implementado** | Este documento, `AGENCIA_FLUXO.md` atualizado, commits organizados nas branches `feat/p0-reliability` (Paperclip) e `feat/production-readiness` (desktop), PRs e atualização de gitlink (ver seção 5). |

## 3. Decisões de arquitetura

1. **Herança de IA é derivada, não copiada cegamente**: o marcador `companyDefaultAiRuntime` registra a origem herdada; configuração explícita (modelo, env de provedor ou `aiConnection`) encerra a herança. Diagnósticos ficam em metadata do agente, sem alterar seu harness/modelo quando a conexão some.
2. **Reconciliação serializada por empresa** via advisory xact lock dentro de transação, para evitar corrida entre startup, salvamento de Resposta rápida e criação/edição de agentes.
3. **Identidade funcional = slug do bundle**, persistida em `metadata.squadiaAgentKey`; nome e role são apenas compatibilidade e nunca resolvem quando ambíguos.
4. **Contexto de empresa por AsyncLocalStorage** nos arquivos SquadIA, sem migração destrutiva: empresa única copia legado com marcador; múltiplas empresas não atribuem dados ambíguos.
5. **Diagnóstico por empresa** também para erros em memória e throttle do monitor, evitando vazamento e inanição entre empresas.
6. **Modo Agência é apresentação, não remoção de capacidade**: o Modo Avançado reaproveita a sidebar original do Paperclip; preferência fica em storage de dispositivo.
7. **Sem novas dependências, sem mudanças em `.github/workflows/`, sem CI/CD, sem releases, sem gasto real, sem dados fictícios de produção.**

## 4. Migrações e dados

- **Banco**: nenhuma migração SQL nova nesta rodada (tabelas Paperclip já têm `companyId`).
- **Arquivos**: `squadia/companies/<companyId>/` para dados SquadIA; cópia lazy de legado apenas com empresa única (`.legacy-migration-v1`); landing leads/events em `creative-engine/companies/<companyId>/landing-{leads,events}` com cópia lazy do arquivo legado do slug; erros/diagnósticos em memória por empresa.
- **Metadata de agentes**: `squadiaAgentKey` (seed) e `companyDefaultAiRuntime` / `companyDefaultAiRuntimeDiagnostic` (runtime). Sem alteração de schema.

## 5. Evidências de teste e validação

- `pnpm --dir paperclip --filter @paperclipai/server typecheck` — passou.
- `pnpm --dir paperclip --filter @paperclipai/ui typecheck` — passou.
- `pnpm --dir paperclip exec vitest run server/src/__tests__/company-default-ai-runtime.test.ts --reporter=dot` — 9 passaram.
- `pnpm --dir paperclip exec vitest run server/src/__tests__/squadia-company-isolation.test.ts --reporter=dot` — 9 passaram.
- `pnpm --dir paperclip exec vitest run server/src/__tests__/squadia.test.ts --reporter=dot` — 26 passaram.
- `pnpm --dir paperclip exec vitest run server/src/routes/squadia/growth.test.ts --reporter=dot` — 9 passaram.
- `pnpm --dir paperclip --filter @paperclipai/ui exec vitest run src/lib/device-storage.test.ts src/pages/squadia/agency-journey.test.tsx src/pages/squadia/agent-routing.test.ts --reporter=dot` — 17 passaram.
- `cargo test --manifest-path src-tauri/Cargo.toml --lib seed` — 14 passaram.
- Dependências: `issue-dependency-wakeups.test.ts` — 9 passaram; `issue-dependency-wakeups-routes.test.ts` — 10 passaram (ciclos, wake idempotente, bloqueadores cancelados, reset terminal, cadeia QA, atribuição de wake).
- Builds: `pnpm --filter @paperclipai/ui build`, `PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --filter @paperclipai/server run prepare:ui-dist`, `pnpm --filter @paperclipai/server build` e `cargo build --manifest-path src-tauri/Cargo.toml` concluíram com sucesso.
- App real (`./src-tauri/target/debug/squadia-desktop`, porta 40939) revalidado via Puppeteer em `docs/screenshots/production-readiness/`:
  - `01-home-1440-light.png`, `05-home-1440-dark.png`, `06-home-{320,390,768}.png`: estado zero da home com métricas reais (aprovações 0, campanhas —, clientes 0, vendas 0) e ação principal “Configurar meu negócio”, sem overflow horizontal (`scrollWidth - innerWidth = 0`) em 320/390/768/1440.
  - `02-minha-agencia-1440-light.png`: 10 cartões de especialistas; clique em “Minha agência” na barra lateral atualizou `?tab=agencia` sem remontar.
  - `03-aprovacoes-1440-light.png`: rota `/approvals/pending` acessível pelo Modo Agência com sidebar consistente.
  - `04-modo-avancado-1440-light.png`: sidebar original do Paperclip preservada; alternância persiste em `squadia.ui.mode=advanced` após reload e o botão “Modo agência” fica visível no rodapé (corrigido overflow de largura que o ocultava).
  - `ui-validation.json`: 0 erros de página e 0 erros de console nas rotas verificadas.
- Limitação: não foram executados empacotamento Tauri em macOS/Windows, suíte completa nem auditoria formal de acessibilidade; capturas não cobrem 1024/1280/1366/1920/2560 nem zoom 200%.

## 6. Riscos e pendências priorizadas

1. **P0**: Isolar diretório de dados do plugin Creative Engine e sites publicados por empresa; definir estratégia de contexto por empresa para agentes em execuções multiempresa; endereçar falhas de transporte ACPX em raciocínios longos (investigação de causa raiz no sidecar/provider) — fora do escopo de código do SquadIA.
2. **P1**: Implementar memória versionada por empresa (§18), contratos tipados de entrega (§9), aprovação versionada única com invalidação e bloqueio backend (§14), central consolidada de projetos/campanhas (§8), QA de entregáveis (§10), experimentos controlados (§17).
3. **P1**: Fechar cobertura de testes e2e/a11y/visual/empacotamento e roteiro de aceite da pizzaria (§21/§22); consolidar custos/recursos/render na observabilidade (§23).
4. **Operacional**: multiempresa com agentes que leem `SQUADIA_CONTEXT_DIR` exige decisão de arquitetura (prompt do runner ou diretório por empresa); monitor ainda depende do app aberto; rates/limites de provedores externos não têm retry/backoff dedicado no SquadIA.

## 7. Branches, PRs e ordem de merge

- **Paperclip** (`paperclip/`, base `squadia`): branch `feat/p0-reliability` com commits:
  1. `fix(agents): harden inherited AI runtime diagnostics and precedence`
  2. `feat(squadia): isolate company data, diagnostics and landing intake`
  3. `feat(agency): stable specialist routing, agency mode and real home metrics`
  4. `feat(squadia): add company-scoped execution metrics to diagnostics`
- **Desktop** (`squadia-desktop/`, base `main`): branch `feat/production-readiness` com commits:
  1. `fix(seed): preserve stable agent identity and reporting lines`
  2. atualização do gitlink do Paperclip + documentação.
- **PRs abertos**:
  - Paperclip: https://github.com/ClaudioLazaro/squadia-paperclip/pull/25 (`feat/p0-reliability` → `squadia`)
  - Desktop: https://github.com/ClaudioLazaro/squadia-desktop/pull/3 (`feat/production-readiness` → `main`)
- **Ordem de merge**: primeiro o PR do Paperclip (base `squadia`), depois o PR do desktop (base `main`) que aponta para o novo commit do submódulo. Não fazer squash que perca a atualização do gitlink. `git merge-tree --write-tree` contra `origin/squadia` e `origin/main` retornou sucesso (sem conflitos).
