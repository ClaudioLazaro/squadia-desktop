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

- **Minha agência → Seu Time de Especialistas** (`TodayTab` + `constants.ts`) lista os 10 especialistas com ícones do brand kit (`agents/copywriting`, `trafego`, `engenharia`, etc.; padrão `/brands/squadia/app-icon.svg` para novos).
- **Pedir** e **Pedidos rápidos** resolvem o agente pelo **nome exato** (`agent-routing.ts`: nome normalizado → `urlKey` → role única), evitando a ambiguidade de `designer`/`general`; o botão **Chat** abre `/chats/:urlKey` do especialista.
- Playbooks rápidos cobrem: Diagnosticar Oferta, Copy de Oferta, Criar Anúncios, Roteiros de Reels, Roteiro de VSL, Criativos da Campanha, Landing Page, Calendário Social Media, Automação/Integração, Pesquisa de Mercado, Proposta Comercial, Follow-up WhatsApp e Relatório Mensal.

## Testes e verificação

```bash
cd paperclip
pnpm exec vitest run ui/src/pages/squadia/agency-journey.test.tsx ui/src/pages/squadia/agent-routing.test.ts ui/src/components/AgentAvatar.test.tsx
pnpm --filter @paperclipai/ui typecheck
pnpm --filter @paperclipai/ui build
```

No boot do app, `src-tauri/src/seed.rs` sincroniza o bundle: cria as novas skills e os novos agentes, atualiza instruções/skills dos existentes e mantém os ícones do kit via `AgentAvatar.tsx`. Ao adicionar novos agentes, atualize `squadia-bundle/agents/<slug>/AGENTS.md`, skills em `squadia-bundle/skills/`, `.paperclip.yaml`, `COMPANY.md`, `constants.ts`, `squadia-text.ts` e os mapeamentos/testes de ícone.

## Harness / Runtime padrão (Resposta rápida)

Quando um agente não tem Harness/Runtime configurado (adapter Claude padrão, modelo padrão `claude-opus-5-5` ou vazio, sem `runtimeConfig.aiConnection` e sem credenciais de provedor em `env`), ele herda automaticamente a conexão compartilhada e o modelo definidos em **Configurações → Conexões → Resposta rápida** (ex.: `Company DeepSeek` / `deepseek-flash`), recebendo o binding `shared` da empresa.

- Implementação: `paperclip/server/src/services/company-default-ai-runtime.ts` (`resolveCompanyDefaultAiRuntime`, `applyCompanyDefaultAiRuntime`, `reconcileCompanyDefaultAiRuntimes`). Só considera grant `organization` ativo, conexão `ai` saudável/ativa com `method: api_key`, instalação `company` da conexão e modelo definido na resposta rápida; o harness precisa ser compatível com a conexão (claude_local/paperclip_runner acpx claude para DeepSeek/OpenRouter etc.).
- A herança roda na criação/hire de agentes (`normalizeCreatedAgentRuntimeConfig` em `routes/agents.ts`), na importação de empresa (`company-portability.ts`), ao salvar a resposta rápida (`PUT /api/companies/:companyId/fast-response`) e no startup (`server/src/index.ts`).
- Agentes que herdam recebem o marcador `metadata.companyDefaultAiRuntime`; se a configuração da resposta rápida mudar, eles acompanham a nova conexão/modelo. Agentes com modelo, `env` de provedor ou `aiConnection` explícitos nunca são sobrescritos, e edições posteriores no agente encerram o acompanhamento.
