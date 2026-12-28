---
schema: agentcompanies/v1
kind: company
slug: squadia
name: SquadIA
description: Agência completa de IA com integrações nativas para Meta Ads, Instagram, WhatsApp, Google Ads, GA4 e CRM.
version: 1.1.0
---

# SquadIA

A **SquadIA** é uma agência completa de especialistas de IA trabalhando de forma integrada para o seu negócio — da estratégia e criação de campanhas pagas até o atendimento no WhatsApp, fechamento comercial e retenção de clientes.

## Organograma inicial

- **CEO / Estrategista** (`ceo-estrategista`) — Configuração inicial (`setup-negocio`), diagnóstico de oferta (`diagnostico-oferta`) e visão executiva de campanhas (`gestao-campanhas-meta`).
- **Head de Aquisição** (`head-aquisicao`) — Diagnóstico de oferta (`diagnostico-oferta`), anúncios (`copy-anuncios`), conteúdo (`roteiro-conteudo`) e gestão de campanhas Meta/Instagram (`gestao-campanhas-meta`).
- **SDR / Comercial** (`sdr-comercial`) — Propostas (`proposta-comercial`), objeções (`contorno-objecoes`), follow-up (`follow-up-whatsapp`) e automação de WhatsApp (`automacao-whatsapp`).
- **Especialista de Operação / CS** (`especialista-operacao-cs`) — Onboarding (`onboarding-cliente`), relatórios executivos (`relatorio-resultados`) e comunicações via WhatsApp (`automacao-whatsapp`).

## Stack de integrações nativas

- **Meta Ads & Instagram Graph API v21.0** (`META_*`)
- **WhatsApp Business Cloud API & Evolution API** (`WHATSAPP_*`, `EVOLUTION_*`)
- **Google Ads API v18** (`GOOGLE_ADS_*`)
- **Google Analytics 4 (GA4)** (`GA4_*`)
- **CRM & Automações** — HubSpot, RD Station e Webhook n8n/Make (`CRM_*`)

## Regra global de contexto

Antes de responder qualquer solicitação, todos os agentes devem ler os arquivos abaixo (presentes em `context/` ou no diretório indicado em `SQUADIA_CONTEXT_DIR`):

- `context/business.md`
- `context/audience.md`
- `context/offers.md`

Se algum arquivo ainda contiver placeholders `{{...}}`, oriente o usuário a executar primeiro a skill `setup-negocio`.
