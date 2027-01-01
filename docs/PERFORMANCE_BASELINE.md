# Baseline de performance — 2026-12-31

Captura: `docs/evidence/baseline-2026-12-31.json` (script `scripts/benchmark-baseline.mjs`, somente leitura). Host Linux x64, app aberto durante a captura — **não é uma medição de repouso**.

## Números observados

| Métrica | Valor observado | Observação |
|---|---|---|
| Workspace `paperclip/` | 11928.6 MiB | inclui `node_modules`/builds locais (não vai para o instalador) |
| `paperclip/node_modules` | 3849.5 MiB | store pnpm local 3849.4 MiB |
| `server/provider-assets` | 326.5 MiB | assets Copilot; removidos do espelho atual |
| Binário debug Tauri | 283.5 MiB | build debug |
| Bundles locais existentes | AppImage 1792.9 MiB · deb 1990.0 MiB | diretórios de saída presentes no host; não são uma medição limpa de instalador |
| Runtime `.tar.gz` / Node estagiado | não presentes neste host | referência documentada em `docs/RELEASE.md`: runtime ~574 MB + Node ~141 MB; medir após `prepare-sidecar` |
| Dados da instância | 7818.8 MiB | `creative-engine` 3798.3 MiB, `paperclip` 2915.1 MiB, `localstorage` 968.1 MiB |
| Processos correspondentes (snapshot) | 97 | inclui filhos de Postgres/WebKit/workers; RSS somado bruto 2657.6 MiB, CPU somado 7.9% |
| Postgres: runs / eventos | 30 runs · 413982 eventos | `heartbeat_run_events` 831.0 MiB; `heartbeat_runs` 4.1 MiB |
| Logs de run referenciados | 65.5 MiB | soma de `log_bytes` em `heartbeat_runs` |
| Dependências do servidor | 77 deps + 20 devDeps | ponto de partida do inventário da Fase 2 |
| Latência/fila/tokens por tarefa | ver `docs/EXECUTION_STABILITY_AUDIT.md` | diagnóstico local expõe P50/P95/P99, fila, tokens e custo; coleta no app reiniciado já registrada na auditoria |

## O que não pôde ser medido nesta captura

- Inicialização fria e subsequente (requer execução controlada em diretório de dados isolado; não executada para não interferir no app aberto).
- RSS/CPU em repouso após 30 s sem UI (o app estava aberto; o snapshot é de atividade).
- Tamanho do runtime compactado/descompactado e espaço pós-instalação (runtime não estagiado neste host).
- Windows, macOS, ARM64, GPU/VRAM sob carga, disco cheio, suspensão/retomada (host Linux x64; não executado).
- Benchmark antes/depois de perfis Rust release (Fase 2).

## Metas iniciais (aspiracionais, sujeitas a medição)

- Instalador Core < 100 MB (objetivo futuro < 50 MB).
- Inicialização subsequente < 5 s; RAM em repouso < 300 MB; CPU em repouso < 2%.
- Zero dependências manuais obrigatórias no Desktop; zero perda de tarefas persistidas; zero duplicação de efeitos externos.
- Cada fase deve repetir este script e registrar o delta em `docs/MIGRATION_PROGRESS.md`.


## Captura complementar — app fechado e runtime isolado (2027-01-01)

Evidências: `docs/evidence/baseline-closed-2027-01-01.json` e `docs/evidence/startup-isolated-node24-2027-01-01.json`.
Host Linux x64, Node v24.15.0 (binário `src-tauri/resources/node`), runtime empacotado modo `bundle` extraído (661,3 MB compactado / 2,7 GB extraído), dados em diretório temporário isolado.

| Métrica | Valor observado | Observação |
|---|---|---|
| Processos SquadIA/Postgres do app (captura com app fechado) | 0 correspondências | `matchedProcessCount=0`, `appClosed=true` |
| Startup frio (runtime bundle + Postgres embutido, data dir novo) | 6,43 s até `/api/health` ok | inclui inicialização/migração do Postgres embutido |
| Startup subsequente (mesmo data dir) | 3,85 s até `/api/health` ok | meta < 5 s atingida neste host |
| RSS em repouso (soma por processo da árvore, após 15 s) | 2.072,7 MB (frio) / 1.890,1 MB (morno) | soma de RSS por processo (superestima páginas compartilhadas; não é PSS) |
| CPU em repouso (delta real de `/proc` em 5 s) | 0,0% (frio) / 0,2% (morno) | antes era medida com `ps` acumulado; agora delta |
| Carga leve (50 GET `/api/health` sequenciais) | avg 89,0 ms · p95 125,8 ms · máx 141,1 ms · 50/50 ok | RSS após carga 2.102,6 MB |
| Runtime compactado / extraído | 661,3 MB / ~2,7 GB | modo `bundle`, sem `tsx` |
| Node empacotado | 117,2 MB | v24.15.0 |
| Bundles locais presentes | AppImage 1,8 GiB · deb 2,0 GiB (diretórios) | builds locais existentes, não é medição limpa de instalador |
| Dados da instância local do usuário | 13,1 GB | inclui artefatos/criativos e banco; não entra no instalador |

### Metas avaliadas honestamente

- Inicialização subsequente < 5 s: **atingida** (3,85 s, runtime bundle isolado; UI Tauri não incluída).
- RAM em repouso < 300 MB: **não atingida** para o runtime completo (servidor Node + pool Postgres embutido somam ~1,9–2,1 GB de RSS somado; medir PSS e revisar pool/embutido é trabalho futuro).
- CPU em repouso < 2%: **atingida** (0–0,2% em delta real após 15 s).
- Instalador Core < 100 MB: **não atingida** (runtime bundle 661 MB + Node 117 MB).
- Windows/macOS/ARM64, GPU/VRAM, disco cheio e suspensão/retomada seguem **não medidos** (sem host) — bloqueio externo registrado.

### Atualização de empacotamento (2027-01-01, pós-otimização de prune)

- Runtime compactado: **471,2 MB** (antes 661,3 MB, −190,1 MB / −28,7%).
- Runtime extraído: **1,56 GB** (antes ~2,52 GB, −37,9%); source maps e
  declarações de tipo eliminados (0 bytes).
- Inventário: `docs/evidence/runtime-inventory-before-2027-01-01.json` e
  `docs/evidence/runtime-inventory-after-2027-01-01.json` via
  `npm run runtime:inventory`.
- Metas de instalador <100 MB e RAM <300 MB continuam **não atingidas**:
  o CLI Claude Agent SDK (326 MB extraído), ffmpeg/ffprobe (147 MB),
  runnerd duplicado (82 MB), embedded-postgres (~59 MB) e Node (117 MB)
  dominam o tamanho; o runtime completo Node+Postgres+WebView permanece
  ~1,9–2,1 GB RSS somado. Ver `docs/SQLITE_DESKTOP_ASSESSMENT.md` para o
  bloqueio técnico de remover PostgreSQL embutido.
