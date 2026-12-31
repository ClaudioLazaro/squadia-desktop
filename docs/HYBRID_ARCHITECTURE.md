# Arquitetura híbrida opcional e continuidade local-first

Atualizado em 2026-12-31.

## Princípio

O SquadIA Desktop continua **local-first**: o aplicativo Tauri sobe o servidor Paperclip + PostgreSQL embutido em `127.0.0.1`, guarda dados em `~/.local/share/com.squadia.desktop/` (ou equivalente por sistema) e não envia telemetria externa. Nenhuma infraestrutura paga ou serviço obrigatório foi adicionado.

A arquitetura híbrida é **opcional por encaminhamento**, não por dependência: integrações externas continuam sendo chamadas diretamente pelos provedores configurados pelo usuário (Meta, Google, WhatsApp, CRM), com efeitos externos protegidos por aprovação e livro de operações.

## O que funciona com o app aberto

`GET /api/squadia/system/capabilities` expõe a lista canônica. Hoje exigem o aplicativo aberto:

- **Scheduler local** (`POST /instagram/schedules/run-due` e timer interno): publica posts agendados e faz retentativas com backoff (60s, 5min, 30min; até 3 tentativas) enquanto o app está aberto.
- **Monitoramento Meta** (`monitor.ts`): a cada 5 minutos por empresa pausa campanhas que excederem os limites aprovados e gera o relatório semanal opcional.
- **Landing pages publicadas localmente** (`/api/squadia/creative/landing/sites/:slug/...`): servem a página estática, recebem leads/eventos e encaminham webhooks configurados.
- **Webhook de captura de leads** (`/api/squadia/webhooks/lead?key=...`): grava no CRM local da empresa identificada pela chave.
- **Callbacks OAuth** (`/oauth/google/callback`, `/oauth/meta/callback`) e chamadas diretas aos provedores.
- **Reconciliação de operações incertas** (`/agency/operations/:id/reconcile`).

Se o app for fechado, páginas publicadas localmente, webhooks e agendamentos param; nada é marcado como concluído sem confirmação do provedor.

## O que pode ficar fora do app (opcional, sem infra paga)

- **Hospedagem da landing**: exportar o ZIP/HTML/React/Astro pelo Landing Page Studio e publicar em Cloudflare Pages, Vercel, Netlify, S3 compatível ou servidor próprio (adaptadores existem em `landing-publish.ts`). Nesse modo o formulário pode encaminhar para o webhook local quando o app estiver aberto ou para outro CRM/automação escolhido pelo usuário.
- **Automações e alertas**: os campos de webhook de formulário, CRM e analytics da landing, o webhook de lead e o webhook de CRM podem apontar para n8n/Make/Zapier ou outro serviço contratado pelo usuário. O SquadIA não provisiona nem exige esses serviços.
- **Monitoramento/sincronização de métricas**: o app já consulta Meta/GA4/WhatsApp/Google Ads sob demanda e no scheduler local; um agendador externo pode chamar os endpoints protegidos pelo token de sessão somente se o usuário decidir expor o servidor local por VPN/túnel privado — fora do escopo padrão e não recomendado sem TLS/autenticação adicional.

## Recuperação e continuidade

- **Execuções de agentes**: o Paperclip mantém runs duráveis, retomada/continuação, avaliação de efeitos antes de repetir e holds de segurança; o diagnóstico local mostra total, falhas/interrupções, duração média e última execução por empresa.
- **Operações externas**: criação de campanha, ativação/pausa, orçamento, publicação, agendamento e WhatsApp passam pelo livro `agency-operations.json` com chave de idempotência. Resultado confirmado é reutilizado sem repetir a chamada; falha ambígua (timeout/rede/5xx) fica como `unknown` e **não** é exibida como concluída. `POST /agency/operations/:id/reconcile` consulta a Meta quando aplicável ou registra o resultado confirmado pelo operador.
- **Agendamentos**: falha de publicação fica como `erro`, com tentativas e próximo horário registrados; retentativa automática respeita backoff; operação `unknown` bloqueia nova tentativa até reconciliação.
- **Credenciais expiradas**: status de integração e diagnóstico registram falhas; reconexão OAuth é manual e preserva os dados da empresa.
- **Disco/recursos**: `GET /api/squadia/diagnostics` expõe memória do processo, espaço livre/total do disco, permissão de escrita no diretório de dados e métricas de jobs/artefatos do Creative Engine.
- **Crash/restart**: coleções da agência são gravadas atomicamente (`tmp` + rename) e relidas no início; jobs do Creative Engine têm recuperação própria no worker; runs nativos seguem o mecanismo do Paperclip.

## Limitações explícitas

- Não há fila offline persistente para executar efeitos externos enquanto o app está fechado; o usuário deve reabrir o app ou usar um agendador externo opcional.
- Rate limits de provedores são tratados com retry limitado para GET/HEAD e HTTP 429 em mutações; não há backoff distribuído nem throttling global entre empresas.
- Publicação de landing em provedor externo depende das credenciais e limites do provedor escolhido; o SquadIA não faz gasto nem contrata infraestrutura.
