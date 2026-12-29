# Contribuindo com o SquadIA Desktop

## Estrutura de repositórios

- **Raiz (`squadia-desktop/`)**: shell Tauri (Rust), scripts de empacotamento, bundle de produto e docs. Git próprio, branch `main`. Remoto: `https://github.com/ClaudioLazaro/squadia-desktop`.
- **`paperclip/`**: submódulo git — fork SquadIA do Paperclip (`https://github.com/ClaudioLazaro/squadia-paperclip`, branch `squadia`). Alterações da API/UI SquadIA, plugin, tema, i18n e correções do core entram aqui. Veja [docs/UPSTREAM.md](docs/UPSTREAM.md).
- **Guia de handoff e regras para LLMs**: [docs/HANDOFF.md](docs/HANDOFF.md) e [AGENTS.md](AGENTS.md).

## Fluxo de trabalho

1. Atualize os submódulos (`git submodule update --init --recursive`) e verifique `git status` nos dois repositórios.
2. Crie uma branch a partir de `main` (raiz) e/ou de `squadia` (fork).
3. Faça mudanças pequenas e verificáveis.
4. Rode as verificações afetadas:

```bash
# Raiz
npm test
npm run test:rust            # cargo test --manifest-path src-tauri/Cargo.toml --lib

# Fork (Paperclip/SquadIA)
pnpm --dir paperclip --filter @paperclipai/server exec vitest run src/__tests__/squadia.test.ts
pnpm --dir paperclip --filter @paperclipai/ui exec vitest run src/api/squadia.test.ts
pnpm --dir paperclip --filter @paperclipai/ui typecheck
```

5. Se alterou `packages/shared` do Paperclip, compile-o primeiro:

```bash
pnpm --dir paperclip --filter @paperclipai/shared build
```

6. Se alterou a UI do Paperclip, rebuilde `ui/dist` **e** copie para `server/ui-dist` (é o que o servidor serve):

```bash
pnpm --dir paperclip --filter @paperclipai/ui build
PAPERCLIP_RELEASE_REUSE_UI_DIST=1 pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist
```

7. Se alterou o servidor:

```bash
pnpm --dir paperclip --filter @paperclipai/server build
```

8. Se alterou o bundle, o seed ou o shell Rust, valide o sidecar com
   `node scripts/prepare-sidecar.mjs --skip-build` e, se possível, rode o e2e
   headless (`npm run test:e2e`) com o app fechado.

9. Commits: se mudou `paperclip/`, faça commit dentro do submódulo primeiro e
   depois commit no repo raiz (o raiz registra o novo gitlink do submódulo).

## Convenções

- Commits no padrão Conventional Commits (`feat(squadia): ...`, `fix(ui): ...`).
- No fork, mantenha commits temáticos: mudanças de IA/provedores separadas das mudanças SquadIA.
- Nunca commite segredos, `master.key`, `.env`, `src-tauri/resources/`, `src-tauri/target/` ou o arquivo local `paperclip-server-port`.
- Em releases/wizard, nunca imprima tokens ou conteúdo de chaves; use apenas flags booleanas de diagnóstico.
- Novas rotas `/api/squadia/*` devem validar entrada com Zod, registrar auditoria quando mutarem estado e mapear erros via `SquadiaError`/`sendError`.
- Novos campos secretos em `IntegrationsConfig` devem ser adicionados a `SECRET_SLOTS` em `storage.ts` para cifragem automática e, se precisarem chegar aos agentes, a `collectEnvPairs` (populado em memória no boot do router).
- Textos de UI novos devem entrar nos três idiomas (`en`, `pt-BR`, `es`) conforme `docs/HANDOFF.md` (não adicione chaves soltas nos ~40 locales do Paperclip).

## Documentação

- [README.md](README.md) — visão do produto, arquitetura e primeiros passos.
- [docs/HANDOFF.md](docs/HANDOFF.md) — handoff completo (engenharia e LLMs).
- [AGENTS.md](AGENTS.md) — guia curto para agentes de IA.
- [docs/SECURITY.md](docs/SECURITY.md) — modelo de segurança e controles.
- [docs/RELEASE.md](docs/RELEASE.md) — empacotamento, sidecar, updater e assinatura.
- [docs/UPSTREAM.md](docs/UPSTREAM.md) — fork do Paperclip e como atualizar do upstream.
