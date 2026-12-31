# Fork do Paperclip e sincronização com o upstream

`paperclip/` é um fork do Paperclip (`https://github.com/paperclipai/paperclip`) versionado diretamente no monorepo do SquadIA Desktop (sem submódulo desde 2026-12-31). O histórico anterior do fork (até o commit `d507db9c`, incluindo a branch `squadia`) continua disponível em `https://github.com/ClaudioLazaro/squadia-paperclip` apenas para consulta.

## Organização do fork

O branch `squadia` parte do upstream e adiciona, em commits temáticos:

1. `feat(ai): add DeepSeek provider and AI connection routing improvements` — provedores de IA, billing e fast responses (independentes do SquadIA).
2. `feat(squadia): ...` — camada SquadIA:
   - `server/src/routes/squadia.ts` + `server/src/routes/squadia/` (API `/api/squadia`: contexto, integrações, OAuth, leads, campanhas, Instagram, WhatsApp, relatórios, diagnóstico, auditoria, sync de plugin);
   - `ui/src/api/squadia.ts` e `ui/src/pages/squadia/` (shell `/squadia`, Wizard, abas, useSquadia, constants);
   - `packages/plugins/plugin-squadia-stack/` — plugin `squadia.meta-stack` com apps `meta-ads`, `instagram` e `whatsapp` (Cloud API e Evolution);
   - fiação mínima em `server/src/app.ts`, `ui/src/App.tsx`, sidebar/rotas.
3. Commits de marca, tema e experiência:
   - aplicação do `SquadIA-Brand-Kit` (tema, ícones, avatares, splash, páginas da agência);
   - tema claro/escuro com toggle visível e persistência;
   - sidebar com páginas inline (remoção do menu “More”) e pinagem;
   - links externos abertos no navegador padrão via ponte Rust;
   - correções de ícone de agente/overlap no header de tarefas e no chat.
4. Commits de i18n (English · Português · Español):
   - `ui/src/i18n/app/{en,pt-BR,es}.json`, `i18n/squadia-text.ts`, seletor de idioma;
   - `ui/src/i18n/auto/{pt-BR,es}.json` + `i18n/dom-translator.ts` (fallback automático para telas administrativas).
5. Perfil padrão local:
   - `local-board` → **SquadIA** com avatar `/brands/squadia/app-icon.svg` (migração automática em `server/src/index.ts`, helper `user-display-name.ts`, validação de imagem em `packages/shared/src/validators/access.ts` e fallbacks da UI).
6. Correções de runtime/recuperação relevantes ao desktop:
   - porta loopback persistida no launcher Tauri (`src-tauri/src/paperclip.rs`) para runners nativos reconectarem após reinício;
   - suporte a execução nativa durável, recuperação de restart e holds de ownership (código do core, sem bypass).
7. Correções de build multiplataforma para CI (Linux/macOS/Windows):
   - `scripts/prepare-server-ui-dist.mjs` + `server/scripts/stage-build-assets.mjs` substituem comandos de shell Unix no build do servidor;
   - launcher/empacotador (`scripts/prepare-sidecar.mjs`, `scripts/build-release.mjs`) tratam `pnpm`/Tauri CLI no Windows e `resources/node.exe`.

A superfície de patch no core do Paperclip é intencionalmente pequena; a maior parte da lógica vive na camada SquadIA, plugin e UI. Se o Paperclip evoluir para rotas/páginas próprias de plugin, parte da fiação pode migrar para plugin.

## Como atualizar a partir do upstream

O Paperclip agora vive dentro de `paperclip/` no repositório `squadia-desktop`. Para trazer uma atualização do upstream, use um clone temporário do Paperclip em outro diretório, aplique o diff/merge sobre `paperclip/` no branch do Desktop (ex.: `git -C /tmp/paperclip diff <base>..<alvo> | git apply --directory=paperclip -p1`) e resolva os conflitos esperados em fiação, i18n, tema e rotas SquadIA. Depois valide a partir da raiz do Desktop:

```bash
pnpm --dir paperclip install
pnpm --dir paperclip --filter @paperclipai/shared build
pnpm --dir paperclip --filter @paperclipai/ui build
pnpm --dir paperclip --filter @paperclipai/server run build
PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist
pnpm --dir paperclip --filter @paperclipai/server exec vitest run src/__tests__/squadia.test.ts
pnpm --dir paperclip --filter @paperclipai/ui exec vitest run src/api/squadia.test.ts
```

O fork não é mais um checkout git independente neste workspace; não há remotos `origin`/`upstream` dentro de `paperclip/` nem submódulo para atualizar.

## Bundle

- O endpoint `/api/companies/import` do Paperclip importa `COMPANY.md`, `.paperclip.yaml`, `agents/*/AGENTS.md` e `skills/*/SKILL.md` (o seed em `src-tauri/src/seed.rs` envia exatamente esses arquivos). Os arquivos de contexto (`context/*.md`) são copiados para o disco e lidos pelos agentes via `SQUADIA_CONTEXT_DIR`.
- Os antigos `connectors/*.json` e `company-template.json` foram removidos por não serem consumidos pelo import; as integrações são definidas em `server/src/routes/squadia/` e expostas aos agentes por variáveis de ambiente.
- O plugin de conectores `squadia.meta-stack` é instalado automaticamente no boot pelo shell Rust (`ensure_stack_plugin`, a partir de `<paperclip_root>/packages/plugins/plugin-squadia-stack`) e fica `ready`. As credenciais salvas pelo Wizard/Conexões são sincronizadas pelo servidor (`plugin-sync.ts`) como conexões nativas do Paperclip (`POST /api/companies/:id/tools/apps/connect` + `finish` com `access: "all_agents"`): ferramentas de leitura habilitadas e de escrita com "perguntar antes". Atualizações reutilizam a conexão existente via `reconnectConnectionId` (sem duplicar).
- O seed é idempotente e preserva edições do usuário via manifesto de hashes (`.squadia-bundle-manifest.json`): arquivos inalterados são atualizados por versão do app, arquivos editados pelo usuário e `context/*` nunca são sobrescritos.
- As instruções dos agentes e o conteúdo das skills vivem no banco do Paperclip após o primeiro import. Para que mudanças do bundle cheguem a instalações existentes, `seed.rs` compara o hash dos arquivos importáveis (`.squadia-bundle-sync.json`): quando muda, atualiza via API cada agente (match por `role`, depois `name`) com `PUT /api/agents/:id/instructions-bundle/file` e cada skill (match por `slug`) com `PATCH /api/companies/:id/skills/:skillId/files`, usando o conteúdo de `AGENTS.md`/`SKILL.md` do bundle. Agentes e skills novos no bundle são criados via `POST /api/companies/:id/agents` (com instruções e `desiredSkills`) e `POST /api/companies/:id/skills`. Os `PUT`/`PATCH` são idempotentes (conteúdo igual é ignorado). Observação: edições feitas pela UI do Paperclip nessas instruções/skills são sobrescritas quando o bundle muda de hash; para customizações permanentes, edite o bundle no repositório.
- Em runtime os agentes usam o runner nativo (`paperclip_runner` + ACPX/Claude) configurado com AI connection da instância; o `.paperclip.yaml` descreve o import inicial (`claude_local`) e não deve ser usado como fonte do adapter ativo sem testar em instância limpa.
