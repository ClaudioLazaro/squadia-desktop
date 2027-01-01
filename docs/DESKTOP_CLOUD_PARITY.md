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
- Testes `packages/runtime-profile/test/runtime-profile.test.ts` (4): resolução, defaults, bloqueio de configurações inseguras (incluindo `local_trusted_forbidden_in_self_hosted`), binding de tenant por perfil.
- **Política RBAC (`permissions.ts`):** papéis `owner/admin/operator/viewer`, permissões (`company.read/write`, `components.install`, `approvals.decide`, `operations.execute`, `settings.manage`, `billing.manage`, `members.manage`), `hasPermission`/`assertPermission` com erros `rbac_role_invalid`/`rbac_permission_invalid`/`rbac_permission_denied`; teste `permissions.test.ts` (1).
- **Auth local desktop (`auth.ts`):** `LocalSessionAuthenticationProvider` valida token de sessão com comparação em tempo constante (`timingSafeEqual`), restringe ao perfil desktop e exige empresa resolvida; nunca expõe o token em serialização; teste `auth.test.ts` (1).
- **Middleware de quota no servidor (`runtime-quota.ts`):** montado nas rotas SquadIA após contexto de empresa; no perfil desktop é no-op; em cloud/self-hosted aplica token bucket por empresa (`SQUADIA_RATE_LIMIT_PER_MINUTE`, padrões 600 cloud / 240 self-hosted), retorna 429 com `Retry-After`/`retryAfterMs` e headers `X-RateLimit-*`; testes `runtime-quota.test.ts` (3).
- **Rate limit por empresa (`rate-limit.ts`):** `CompanyRateLimiter` (token bucket por `companyId`, refill contínuo, burst configurável, decisão `allowed/remaining/retryAfterMs`, limite de buckets rastreados com evicção); testes `rate-limit.test.ts` (2) usam policy de 60/min por tenant alinhada a `describeRuntimeProfile("cloud").limits.rateLimitPerMinute`.
- **Adaptadores locais concretos (`adapters.ts`):** `LocalFileStorageProvider` (confinamento de chaves sem `..`/absolutas, escrita atômica temp+rename 0600, SHA-256, delete seguro) e `EnvSecretProvider` (leitura de env com nomes validados, sem expor valores em serialização); `createLocalProfileAdapters` monta storage+secrets para o perfil. Testes `adapters.test.ts` (3).
- Teste de paridade `packages/runtime-profile/test/server-guard-parity.test.ts` compara o pacote compartilhado com o guard de bootstrap do servidor nas fronteiras de segurança (cloud/self-hosted × `local_trusted`, cloud × `embedded-postgres`, desktop permitido, perfil inválido).
- **Guard no bootstrap do servidor (2026-12-31):** `paperclip/server/src/services/squadia/runtime-profile.ts` (`resolveSquadiaRuntimeProfile`/`assertSquadiaRuntimeProfile`) chamado em `paperclip/server/src/index.ts` antes das validações de bind: perfil `cloud` rejeita `local_trusted` e `embedded-postgres`; `self-hosted` rejeita `local_trusted`; valores inválidos falham cedo. Testes `src/__tests__/runtime-profile-guard.test.ts` (3).

## Pendências explícitas da Fase 10

- `resolveRuntimeProfile`/`assertTenantAccess` do pacote compartilhado ainda não são importados pelo servidor (bootstrap usa guard local equivalente); falta aplicar `assertTenantAccess` em todas as rotas privadas e unificar com o pacote quando o workspace pnpm permitir.
- `AuthenticationProvider`, RBAC/permissões por organização, quotas/rate limit efetivos e storage/S3/secret manager adapters reais.
- Testes de isolamento ponta a ponta em banco multiempresa e auditoria de rotas privadas não cobertas.
