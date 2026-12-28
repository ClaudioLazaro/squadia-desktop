# Fork do Paperclip e sincronização com o upstream

`paperclip/` é um clone raso (`git clone --depth 1`) de
`https://github.com/paperclipai/paperclip` com alterações locais. Ele é um
repositório git próprio — o repositório raiz do SquadIA Desktop o ignora via
`.gitignore`.

## Organização do fork

O branch `squadia` contém dois commits temáticos, separados de propósito:

1. `feat(ai): add DeepSeek provider and AI connection improvements` — mudanças
   em provedores de IA, billing e fast responses (independentes do SquadIA).
2. `feat(squadia): add SquadIA agency API, UI, plugin and tests` — camada SquadIA:
   - `server/src/routes/squadia.ts` + `server/src/routes/squadia/` (API `/api/squadia`)
   - `ui/src/api/squadia.ts` (+ teste) e `ui/src/pages/SquadiaAgency.tsx` + `ui/src/pages/squadia/`
   - `packages/plugins/plugin-squadia-stack/` — plugin de conectores do Paperclip
     (`squadia.meta-stack`) com os apps `meta-ads`, `instagram` e `whatsapp`
     (métodos `cloud_api` e `evolution`)
   - fiação mínima: `server/src/app.ts` (monta `/api/squadia`), `ui/src/App.tsx`
     (rota `squadia`), `ui/src/components/Sidebar.tsx`,
     `ui/src/components/CoordinatorSidebar.tsx`, `ui/src/lib/company-routes.ts`
   - `.github/workflows/squadia-ci.yml`

Superfície de patch no core do Paperclip é intencionalmente pequena: 5 arquivos
existentes modificados (+8 linhas no total). Se o Paperclip ganhar um sistema
de plugins com rotas/páginas próprias, migrar a camada SquadIA para um plugin
elimina esse patch.

## Como atualizar a partir do upstream

```bash
cd paperclip
git fetch origin master --depth=1
git checkout squadia
git rebase FETCH_HEAD
# resolver conflitos (esperados apenas nos 5 arquivos de fiação)
pnpm install
pnpm --filter @paperclipai/server exec vitest run src/__tests__/squadia.test.ts
pnpm --filter @paperclipai/ui exec vitest run src/api/squadia.test.ts
pnpm --filter @paperclipai/server run build
pnpm --filter @paperclipai/server run prepare:ui-dist
```

Como o clone é raso, para trazer histórico mais antigo use
`git fetch --unshallow` (se necessário) ou continue com `--depth 1`.

## Bundle

- O endpoint `/api/companies/import` do Paperclip importa `COMPANY.md`,
  `.paperclip.yaml`, `agents/*/AGENTS.md` e `skills/*/SKILL.md` (o seed em
  `src-tauri/src/seed.rs` envia exatamente esses arquivos). Os arquivos de
  contexto (`context/*.md`) são copiados para o disco e lidos pelos agentes via
  `SQUADIA_CONTEXT_DIR`.
- Os antigos `connectors/*.json` e `company-template.json` foram removidos por
  não serem consumidos pelo import; as integrações são definidas em
  `server/src/routes/squadia/` e expostas aos agentes por variáveis de ambiente.
- O plugin de conectores `squadia.meta-stack` é instalado automaticamente no
  boot pelo shell Rust (`ensure_stack_plugin`, a partir de
  `<paperclip_root>/packages/plugins/plugin-squadia-stack`) e fica `ready`.
  As credenciais salvas pelo Wizard/Conexões são sincronizadas pelo servidor
  (`plugin-sync.ts`) como conexões nativas do Paperclip
  (`POST /api/companies/:id/tools/apps/connect` + `finish` com `access:
  "all_agents"`): ferramentas de leitura habilitadas e de escrita com
  "perguntar antes". Atualizações reutilizam a conexão existente via
  `reconnectConnectionId` (sem duplicar).
- O seed é idempotente e preserva edições do usuário via manifesto de hashes
  (`.squadia-bundle-manifest.json`): arquivos inalterados são atualizados por
  versão do app, arquivos editados pelo usuário e `context/*` nunca são
  sobrescritos.
- As instruções dos agentes e o conteúdo das skills vivem no banco do Paperclip
  após o primeiro import. Para que mudanças do bundle cheguem a instalações
  existentes, `seed.rs` compara o hash dos arquivos importáveis
  (`.squadia-bundle-sync.json`): quando muda, atualiza via API cada agente
  (match por `role`, depois `name`) com `PUT /api/agents/:id/instructions-bundle/file`
  e cada skill (match por `slug`) com `PATCH /api/companies/:id/skills/:skillId/files`,
  usando o conteúdo de `AGENTS.md`/`SKILL.md` do bundle. Agentes e skills novos
  no bundle são criados via `POST /api/companies/:id/agents` (com instruções e
  `desiredSkills`) e `POST /api/companies/:id/skills`. Os `PUT`/`PATCH` são
  idempotentes (conteúdo igual é ignorado). Observação: edições feitas pela UI
  do Paperclip nessas instruções/skills são sobrescritas quando o bundle muda de
  hash; para customizações permanentes, edite o bundle no repositório.
