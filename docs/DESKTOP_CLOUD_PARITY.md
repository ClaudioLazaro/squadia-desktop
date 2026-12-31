# Paridade Desktop / Self-hosted / Cloud

Status: **Fase 10 iniciada** — pacote `@squadia/runtime-profile` implementado com validação/testes; sem cobrança ou infraestrutura cloud real.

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


## Implementado (2026-12-31)

- `packages/runtime-profile/src/index.ts`:
  - `resolveRuntimeProfile(env)` lê `SQUADIA_RUNTIME_PROFILE` (`desktop` padrão; `self-hosted`; `cloud`) e rejeita valores desconhecidos;
  - `describeRuntimeProfile()` define adaptadores/limites por perfil (Desktop: `local_trusted`, SQLite opt-in, filesystem, keyring, workers locais; Self-hosted: sessão, PostgreSQL, env; Cloud: sessão, PostgreSQL, S3, secret manager, workers distribuídos, multi-tenant, rate limit);
  - todos os perfis compartilham o mesmo bloco `shared` (domínio, agentes, skills, workflows, Creative Engine, contratos, UI, design system);
  - `validateRuntimeProfile()` retorna códigos de violação (ex.: `local_trusted_forbidden_in_cloud`, `cloud_requires_distributed_workers`, `cloud_requires_object_storage`, `cloud_requires_secret_manager`, `cloud_requires_multi_tenant`, `cloud_requires_rate_limit`, `desktop_local_workers_only`);
  - `assertTenantAccess(context, companyId)` exige `companyId`, bloqueia `tenant_company_mismatch`/`tenant_company_required`/`tenant_context_missing_company`, proíbe `local_trusted` em cloud/self-hosted e exige usuário autenticado em cloud.
- Testes `packages/runtime-profile/test/runtime-profile.test.ts` (4): resolução, defaults, bloqueio de configurações inseguras, binding de tenant por perfil.

## Pendências explícitas da Fase 10

- Ligar `resolveRuntimeProfile`/`assertTenantAccess` ao bootstrap do servidor e a todas as rotas privadas (o servidor atual ainda usa `deploymentMode` próprio; a proteção cloud existente de `local_trusted` continua válida e deve coexistir até a unificação).
- `AuthenticationProvider`, RBAC/permissões por organização, quotas/rate limit efetivos e storage/S3/secret manager adapters reais.
- Testes de isolamento ponta a ponta em banco multiempresa e auditoria de rotas privadas não cobertas.
