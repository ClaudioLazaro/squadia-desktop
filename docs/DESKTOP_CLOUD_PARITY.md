# Paridade Desktop / Self-hosted / Cloud

Status: **preparação arquitetural (Fase 10)**; nenhuma cobrança ou infraestrutura cloud será implementada agora.

## Perfis de execução

| Dimensão | Desktop | Self-hosted | Cloud |
|---|---|---|---|
| Shell | Tauri | Web/API | API/web |
| Banco | SQLite (após homologação) ou PostgreSQL embutido (transição) | PostgreSQL | PostgreSQL |
| Arquivos | Filesystem local | Filesystem/object storage | Object storage S3-compatível |
| Segredos | Keyring do SO / cofre local | Secret manager do cliente | Secret manager |
| Execução | Workers locais/opcionais | Workers do host | Workers distribuídos |
| Autenticação | Sessão local/`local_trusted` restrito ao loopback | Auth configurada | Auth multiusuário + RBAC + `TenantContext` obrigatório |
| Isolamento | Uma instância/empresa local | Multiempresa conforme deploy | Multi-tenant com validação por organização |
| Observabilidade | Local, sem telemetria externa automática | Local/exporter opcional | Rate limit, auditoria, quotas, métricas |

## Compartilhamento

Compartilhar domínio (`packages/core`), contratos (`packages/contracts`), agentes/skills (`squadia-bundle`), workflows/filas, Creative Engine, integrações/validações, UI/design system e regras de aprovação. Especializar somente adaptadores de infraestrutura e autenticação.

## Invariantes de segurança

- `local_trusted` nunca pode ser exposto à internet; em perfil cloud é proibido.
- Toda operação privada valida identidade, autorização e vínculo com a empresa/tenant; operações de escrita/efeitos externos preservam aprovação/idempotência/reconciliação.
- Perfis selecionados explicitamente por configuração (`SQUADIA_RUNTIME_PROFILE`), com testes de isolamento multiempresa e de bloqueio de configuração insegura.
