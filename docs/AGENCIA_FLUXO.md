# Fluxo da Agência SquadIA (10 especialistas)

A agência combina **estratégia, copy, criação visual, landing pages, tráfego, social media, pesquisa, vendas, operação/CS e bastidor técnico**. Todos os agentes leem `context/business.md`, `context/audience.md` e `context/offers.md`, adaptam a linguagem ao perfil implícito do usuário e produzem arquivos reais via Creative Engine/Artifact Manager quando há entregável.

## Equipe

| Agente (nome exato) | Slug | Papel | Domínio |
| --- | --- | --- | --- |
| CEO / Estrategista | `ceo-estrategista` | `ceo` | Estratégia, setup, diagnóstico de oferta, orçamento e delegação; não produz entregável de especialista |
| Copywriter / Copy Lead | `copywriter` | `designer` | Copy de oferta, anúncios, conteúdo, VSL, landing copy e conversa |
| Diretor Criativo | `diretor-criativo` | `designer` | Identidade visual, criativos, direção visual de VSL/vídeo/motion/3D |
| Landing Page Agent | `landing-page` | `designer` | Landing pages: estratégia, direção de arte web, CRO/SEO, acessibilidade, frontend, 3D, auditoria, export/publish, A/B |
| Head de Aquisição | `head-aquisicao` | `cmo` | Tráfego pago, ângulos/hipóteses, plano de mídia, campanhas Meta/Instagram/Google, performance |
| Social Media | `social-media` | `general` | Conteúdo orgânico, calendário editorial, legendas/roteiros, publicação/agendamento Instagram, comunidade e métricas |
| Pesquisador / Analista de Mercado | `pesquisador` | `researcher` | Pesquisa de mercado, concorrência, público e tendências com fontes |
| SDR / Comercial | `sdr-comercial` | `general` | Propostas, objeções, follow-up e automação de WhatsApp comercial |
| Especialista de Operação / CS | `especialista-operacao-cs` | `pm` | Onboarding, cronograma 30 dias, relatórios executivos e retenção |
| Dev / Automações | `dev-automacoes` | `engineer` | Integrações Meta/WhatsApp/Google/GA4/CRM, webhooks, APIs, automações n8n/Make e diagnóstico técnico seguro |

Novas skills: `copy-oferta`, `social-media`, `dev-automacoes` (total 42 skills no bundle). Skills existentes foi redistribuída: `copy-anuncios` e `roteiro-conteudo` saíram do Head de Aquisição; `roteiro-vsl`/`roteiro-conteudo` saíram do Diretor Criativo — copy agora é do Copywriter e o Diretor executa a direção visual.

## Fluxo de delegação

1. O usuário fala com o **CEO / Estrategista** (ou pede diretamente a um especialista).
2. O CEO cria **uma tarefa por especialista responsável**, com briefing autossuficiente, entregáveis e critérios de aceite; em Chat mode a tarefa é top-level, sem `parentId` da conversa e sem blocker.
3. O especialista pode criar **subtarefas** para outro especialista (ex.: Copywriter → Diretor Criativo para arte; Social Media → Copywriter para roteiro; Head → Dev para integração; Landing → Copywriter/Social/Dev) usando o **nome exato** do agente em `GET /api/companies/:id/agents`.
4. O especialista executa, valida e anexa o arquivo final na própria tarefa; o CEO acompanha e cobra o resultado sem produzir no lugar dele.
5. Em pedidos compostos (ex.: campanha completa), o CEO reutiliza o mesmo identificador de demanda nas tarefas de Head, Copywriter, Diretor, Landing, Social Media e Dev.

### Regras de propriedade

- **Copy** (`copy-oferta`, `copy-anuncios`, `roteiro-conteudo`, `roteiro-vsl`, `conversion-copywriter`, `contorno-objecoes`) → Copywriter; Diretor executa a parte visual; Landing implementa a página; Social publica; SDR envia no WhatsApp; Head opera mídia paga.
- **Visual/vídeo/motion/marca** → Diretor Criativo (não gera copy final; pede ao Copywriter).
- **Página/landing** → Landing Page Agent (pede copy ao Copywriter e DNS/hospedagem/integrações ao Dev quando necessário).
- **Mídia paga e performance** → Head de Aquisição; nunca ativa gasto sem aprovação do cliente na UI.
- **Conteúdo orgânico/Instagram/comunidade** → Social Media; nunca publica/agenda sem confirmação explícita.
- **Integrações, webhooks, CRM, automações** → Dev / Automações; nunca imprime segredos, nunca altera produção sem autorização explícita.
- **Vendas/WhatsApp** → SDR / Comercial; **relatórios/onboarding** → Operação/CS.

## Dependências entre tarefas

Todos os 10 agentes seguem a mesma regra quando uma tarefa depende do resultado de outra tarefa de outro agente:

1. Registrar a dependência na tarefa dependente com `blockedByIssueIds` (API) ou `set_dependencies` (`blockedByTaskIds`, runner nativo), preservando bloqueadores existentes, e deixar a tarefa `blocked`. Comentário, promessa ou `parentId` de subtarefa não cria bloqueio real.
2. Encerrar o turno sem polling; o Paperclip envia o wake `issue_blockers_resolved` ao responsável quando todos os bloqueadores ficam `done` e finalizados; só então o agente lê os artefatos/comentários da tarefa concluída e continua.
3. Bloqueador `cancelled` não resolve a dependência e precisa ser removido/substituído; com vários bloqueadores, aguardar todos.

## UI da agência

- **Modo Agência (padrão)** e **Modo Avançado** ficam no rodapé da barra lateral (`Sidebar.tsx` + `DEVICE_STORAGE_KEYS.squadiaUiMode`). A preferência é persistida por dispositivo; o Modo Agência expõe Início, Minha agência, Projetos (`?tab=projetos`), Campanhas, Materiais, Clientes, Aprovações (`?tab=aprovacoes`), Resultados, Configurações e Falar com a agência. O Modo Avançado preserva toda a navegação original do Paperclip (agentes, skills, plugins, rotinas, diagnósticos etc.).
- **Início** (`Growth.tsx` compacto) mostra aprovações pendentes reais (via API de approvals da empresa), campanhas ativas, clientes, vendas confirmadas/receita e melhor campanha observada quando os dados permitem comparação; há sempre uma ação principal por contexto (configurar negócio, revisar aprovações, ver contatos ou planejar campanha) e estado zero útil sem conta Meta.
- **Abas sincronizadas com a URL** (`?tab=hoje|agencia|campanhas|whatsapp|resultados|conexoes`): os links da barra lateral e o seletor interno compartilham o mesmo estado sem remontar o controller.
- **Minha agência → Seu Time de Especialistas** (`TodayTab` + `constants.ts`) lista os 10 especialistas com ícones do brand kit (`agents/copywriting`, `trafego`, `engenharia`, etc.; padrão `/brands/squadia/app-icon.svg` para novos).
- **Identidade funcional estável**: o bundle grava `metadata.squadiaAgentKey` (slug do arquivo `agents/<slug>/AGENTS.md`) e o seed (`src-tauri/src/seed.rs`) resolve agentes existentes por chave estável → nome exato único → role única (nunca quando a role é ambígua). `reportsTo` é reconciliado pelo slug do gestor, com fallback por nome único e role única. `agent-routing.ts` usa a mesma precedência (metadata/urlKey → nome exato único → role única), ignora duplicatas ambíguas e reporta agente pausado/indisponível em vez de rotear silenciosamente para outro especialista.
- Playbooks rápidos cobrem: Diagnosticar Oferta, Copy de Oferta, Criar Anúncios, Roteiros de Reels, Roteiro de VSL, Criativos da Campanha, Landing Page, Calendário Social Media, Automação/Integração, Pesquisa de Mercado, Proposta Comercial, Follow-up WhatsApp e Relatório Mensal.
- **Jornada por objetivo (`Growth.tsx` — Journey)**: 10 objetivos de negócio; plano com oferta, investimento, duração e revisão; cria projeto rastreado (`/api/squadia/agency/projects`) vinculado à solicitação do CEO; envia o plano para aprovação final versionada; após aprovação o projeto vai para `planned` e o usuário inicia a execução; acompanha progresso dos entregáveis, linha do tempo, campanha e resultados. A criação de campanha na Meta continua separada, sempre pausada e sem gasto.
- **Central de Projetos e Campanhas (`ProjectsTab.tsx`)**: lista consolidada com estado real, progresso derivado dos entregáveis, linha do tempo, campanha vinculada (status/orçamento e ativar/pausar com aprovação), ações aprovar/iniciar/pausar/retomar/revisar/concluir/cancelar/duplicar e detalhe de entregáveis/experimentos/aprovações.
- **Contratos tipados e QA (`deliverables.ts`, `routes-agency.ts`)**: tipos briefing, pesquisa, estratégia, copy, direção visual, criativo, vídeo, landing, plano de mídia, rastreamento, relatório e recomendação; cada entregável tem versão, briefing, critérios de aceite, dependências reais (`dependsOn`), evidências, checklist determinístico por tipo, limite de tentativas/custo, histórico de status e relatório objetivo de pendências. Ciclo `validate → submit → approve`; `request-changes` reabre versão aprovada e bloqueia dependentes diretos/transitivos; aprovar bloqueador libera dependentes quando todos estão aprovados.
- **Central de Aprovações (`ApprovalsTab.tsx`, `approvals.ts`)**: aprovações versionadas com tipo, objetivo, responsável, impacto, custo, prazo, prévia, condições, fingerprint, comentários/decisões, comparação A/B e invalidação por nova versão/mudança. Ativar campanha ou alterar orçamento, publicar/agendar Instagram e enviar WhatsApp exigem `approvalId` aprovado com condições exatas e consumo único; o fingerprint é validado contra o payload/orçamento atual. Ferramentas de conector (`plugin-squadia-stack`) não executam efeitos externos diretos (bloqueadas com orientação para a Central de Aprovações) e o sync expõe aos agentes apenas ferramentas de leitura.
- **Resultados, atribuição e experimentos (`performance.ts`, `ExperimentsPanel.tsx`)**: comparação por campanha/anúncio/variante com dados completos; modelo de atribuição primeiro/último toque com janela configurável; receita bruta/líquida, reembolsos e vendas canceladas; origem desconhecida; experimentos controlados com hipótese, controle, variante, pesos somando 100%, amostra mínima, dias mínimos/máximos, confiança e lift mínimo, teste estatístico determinístico e recomendação com evidência/risco/confiança (sem declarar vencedor antes dos critérios).
- **Memória da agência (`MemoryPanel.tsx`, `memory.ts`)**: entradas versionadas por tipo (identidade, posicionamento, público, oferta, tom, materiais aprovados/rejeitados, correções, campanhas, criativos, estratégias, resultados, experimentos) com histórico, restauração, correção e exclusão; gera `context/memory.md` por empresa (espelhado no legado só em instalação de empresa única) para leitura pelos agentes.
- **Operações externas e continuidade (`operations.ts`, `scheduler.ts`)**: livro de operações com chave de idempotência, replay confirmado sem repetir chamada, estado `unknown` para falhas ambíguas (nunca reportado como concluído), reconciliação Meta/manual, retry com backoff para agendamentos e diagnóstico local de recursos/disk/custos/render/artefatos. Arquitetura híbrida e o que exige app aberto em `docs/HYBRID_ARCHITECTURE.md`.

## Testes e verificação

```bash
cd paperclip
pnpm exec vitest run ui/src/pages/squadia/agency-journey.test.tsx ui/src/pages/squadia/agent-routing.test.ts ui/src/components/AgentAvatar.test.tsx ui/src/lib/device-storage.test.ts
pnpm exec vitest run server/src/__tests__/company-default-ai-runtime.test.ts server/src/__tests__/squadia-company-isolation.test.ts
pnpm exec vitest run server/src/__tests__/squadia.test.ts server/src/routes/squadia/growth.test.ts
pnpm --filter @paperclipai/ui typecheck
pnpm --filter @paperclipai/ui build
PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --filter @paperclipai/server run prepare:ui-dist
pnpm --filter @paperclipai/server build
cd .. && cargo test --manifest-path src-tauri/Cargo.toml --lib seed
```

Capturas e checklist completo: [`docs/PRODUCTION_READINESS.md`](PRODUCTION_READINESS.md) e `docs/screenshots/production-readiness/`.

No boot do app, `src-tauri/src/seed.rs` sincroniza o bundle: cria as novas skills e os novos agentes, atualiza instruções/skills dos existentes e mantém os ícones do kit via `AgentAvatar.tsx`. Ao adicionar novos agentes, atualize `squadia-bundle/agents/<slug>/AGENTS.md`, skills em `squadia-bundle/skills/`, `.paperclip.yaml`, `COMPANY.md`, `constants.ts`, `squadia-text.ts` e os mapeamentos/testes de ícone.

## Harness / Runtime padrão (Resposta rápida)

Quando um agente não tem Harness/Runtime configurado (adapter Claude padrão, modelo padrão `claude-opus-5-5` ou vazio, sem `runtimeConfig.aiConnection` e sem credenciais de provedor em `env`), ele herda automaticamente a conexão compartilhada e o modelo definidos em **Configurações → Conexões → Resposta rápida** (ex.: `Company DeepSeek` / `deepseek-flash`), recebendo o binding `shared` da empresa.

- Implementação: `paperclip/server/src/services/company-default-ai-runtime.ts` (`resolveCompanyDefaultAiRuntime`, `applyCompanyDefaultAiRuntime`, `reconcileCompanyDefaultAiRuntimes`). Só considera grant `organization` ativo, conexão `ai` saudável/ativa com `method: api_key`, instalação `company` da conexão e modelo definido na resposta rápida; o harness precisa ser compatível com a conexão (claude_local/paperclip_runner acpx claude para DeepSeek/OpenRouter etc.).
- A herança roda na criação/hire de agentes (`normalizeCreatedAgentRuntimeConfig` em `routes/agents.ts`), na importação de empresa (`company-portability.ts`), ao salvar a resposta rápida (`PUT /api/companies/:companyId/fast-response`) e no startup (`server/src/index.ts`).
- Agentes que herdam recebem o marcador `metadata.companyDefaultAiRuntime`; se a configuração da resposta rápida mudar, eles acompanham a nova conexão/modelo. Agentes com modelo, `env` de provedor ou `aiConnection` explícitos nunca são sobrescritos, e edições posteriores no agente encerram o acompanhamento.
- Precedência: (1) configuração explícita do agente, (2) herança da empresa, (3) harness/modelo padrão compatível da plataforma. A herança também é aplicada ao editar um agente que ficou sem runtime configurado; a importação de empresa respeita configuração explícita do manifesto.
- A reconciliação roda em transação com advisory lock por empresa (`squadia-company-default-ai:<companyId>`), é idempotente e cobre toda empresa com linha em `company_fast_responses`, inclusive desabilitada. Quando a conexão/grant some, é desabilitado, expira, fica sem instalação ou incompatível, os agentes que seguem o marcador recebem `metadata.companyDefaultAiRuntimeDiagnostic` com código e mensagem legíveis; ao recuperar, o diagnóstico é limpo automaticamente. Agentes explícitos não recebem diagnóstico por conexão alheia.

## Isolamento multiempresa SquadIA

- O middleware `squadiaCompanyContextMiddleware` resolve a empresa por `x-squadia-company-id` (header), query `companyId` ou corpo, valida existência e, quando há ator Paperclip, aplica `assertCompanyAccess`. Com múltiplas empresas, a ausência de empresa explícita retorna 400; com uma única empresa, seleciona automaticamente.
- Dados JSON/contexto/leads/agendamentos/relatórios/auditoria/erros recentes ficam em `<dataDir>/squadia/companies/<companyId>/` via `AsyncLocalStorage`; credenciais salvas em escopo de empresa nunca são copiadas para `process.env` global. OAuth carrega `companyId` no estado; scheduler, plugin sync, monitor e webhooks operam por empresa.
- Migração legada só ocorre quando existe exatamente uma empresa, com marcador `.legacy-migration-v1` e cópia atômica. Com múltiplas empresas, dados legados ambíguos não são atribuídos a ninguém.
- Landing pages publicadas gravam leads/eventos ricos em `creative-engine/companies/<companyId>/landing-{leads,events}` com cópia lazy do legado por site; o resumo `/creative/landing/sites/:slug/summary` exige sessão, respeita a empresa ativa e não é servido pelo handler público de arquivos estáticos.
- Diagnóstico do app (`/diagnostics`) retorna erros recentes e resumo das últimas 200 execuções de agentes (total, concluídas, falhas/interrupções, duração média, última execução) apenas da empresa ativa; nenhuma telemetria é enviada para fora.
