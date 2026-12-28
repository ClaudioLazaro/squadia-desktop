# Fork do Paperclip e sincronização com o upstream

`paperclip/` é um clone raso (`git clone --depth 1`) de
`https://github.com/paperclipai/paperclip` com alterações locais. Ele é um
repositório git próprio — o repositório raiz do SquadIA Desktop o ignora via
`.gitignore`.

## Organização do fork

O branch `squadia` contém dois commits temáticos, separados de propósito:

1. `feat(ai): add DeepSeek provider and AI connection improvements` — mudanças
   em provedores de IA, billing e fast responses (independentes do SquadIA).
2. `feat(squadia): add SquadIA agency API, UI and tests` — camada SquadIA:
   - `server/src/routes/squadia.ts` + `server/src/routes/squadia/` (API `/api/squadia`)
   - `ui/src/api/squadia.ts` (+ teste) e `ui/src/pages/SquadiaAgency.tsx` + `ui/src/pages/squadia/`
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

## Pendências conhecidas do bundle

- `squadia-bundle/connectors/*.json` e `company-template.json` são um catálogo
  declarativo das integrações, mas o endpoint `/api/companies/import` do
  Paperclip não importa conectores nem `context/` — o seed (`src-tauri/src/seed.rs`)
  só envia `COMPANY.md`, `.paperclip.yaml`, `agents/*/AGENTS.md` e
  `skills/*/SKILL.md`. Os arquivos de contexto são copiados para o disco e lidos
  pelos agentes via `SQUADIA_CONTEXT_DIR`. Próximo passo: criar as conexões via
  API de integrações/segredos do Paperclip ou remover os conectores não usados.
- O seed é idempotente e preserva edições do usuário via manifesto de hashes
  (`.squadia-bundle-manifest.json`): arquivos inalterados são atualizados por
  versão do app, arquivos editados pelo usuário e `context/*` nunca são
  sobrescritos.
