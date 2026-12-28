# Contribuindo com o SquadIA Desktop

## Estrutura de repositórios

- **Raiz (`squadia-desktop/`)**: shell Tauri (Rust), scripts de empacotamento, bundle de produto e docs. Git próprio.
- **`paperclip/`**: fork do Paperclip (git próprio, branch `squadia`). Alterações da API/UI SquadIA entram aqui. Veja [docs/UPSTREAM.md](docs/UPSTREAM.md).

## Fluxo de trabalho

1. Crie uma branch a partir de `main` (raiz) e/ou de `squadia` (fork).
2. Faça mudanças pequenas e verificáveis.
3. Rode as verificações afetadas:

```bash
# Raiz
npm test
npm run test:rust

# Fork (camada SquadIA)
pnpm --dir paperclip --filter @paperclipai/server exec vitest run src/__tests__/squadia.test.ts
pnpm --dir paperclip --filter @paperclipai/ui exec vitest run src/api/squadia.test.ts
(cd paperclip/server && ./node_modules/.bin/tsc --noEmit -p tsconfig.build.json)
```

4. Se alterou a UI do Paperclip, rebuilde `ui/dist` + `server/ui-dist`:

```bash
pnpm --dir paperclip --filter @paperclipai/server run prepare:ui-dist
(cd paperclip/server && ./node_modules/.bin/tsc -p tsconfig.build.json)
```

5. Se alterou o bundle, o seed ou o shell Rust, valide o sidecar com
   `node scripts/prepare-sidecar.mjs --skip-build` e, se possível, suba o
   servidor estagiado manualmente (ver `docs/RELEASE.md`).

## Convenções

- Commits no padrão Conventional Commits (`feat(squadia): ...`, `fix(oauth): ...`).
- No fork, mantenha commits temáticos: mudanças de IA/provedores separadas das mudanças SquadIA.
- Nunca commite segredos, `master.key`, `.env`, `src-tauri/resources/` ou `src-tauri/target/`.
- Novas rotas `/api/squadia/*` devem validar entrada com Zod, registrar auditoria quando mutarem estado e mapear erros via `SquadiaError`/`sendError`.
- Novos campos secretos em `IntegrationsConfig` devem ser adicionados a `SECRET_SLOTS` em `storage.ts` para cifragem automática e, se precisarem chegar aos agentes, a `collectEnvPairs` (populado em memória no boot do router).

## Documentação

- [docs/SECURITY.md](docs/SECURITY.md) — modelo de segurança e controles.
- [docs/RELEASE.md](docs/RELEASE.md) — empacotamento, sidecar, updater e assinatura.
- [docs/UPSTREAM.md](docs/UPSTREAM.md) — fork do Paperclip e como atualizar do upstream.
