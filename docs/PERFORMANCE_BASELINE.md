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
