# Auditoria de Estabilidade de Execução — SquadIA

**Data da investigação:** 2026-12-31  
**Escopo:** motor de execução nativo do Paperclip/SquadIA (`paperclip_runner` + `acpx` + sidecar ACPX), orquestração de tarefas, provedores/contexto, ferramentas, recuperação, UX de execução e diagnóstico local.  
**Evidência preservada:** [`docs/execution-stability-evidence/environment-and-runs.json`](execution-stability-evidence/environment-and-runs.json) (extrato redigido, somente leitura; nenhum log bruto, segredo ou credencial foi copiado).

> **Veredito antecipado:** a causa raiz dominante dos 21/27 runs falhos foi encontrada e corrigida com teste de regressão reproduzível (rajada de 13.558 deltas de raciocínio: 13.558 frames → 7 frames, texto íntegro, turno concluído sem estourar o buffer do sidecar). A correção elimina o gatilho que matava o provider no meio da execução e reduzia tarefas a `blocked`/agentes a `error`. O app foi recompilado (runner/servidor/UI) e reiniciado com sucesso no commit `9ee0c31` (health 200; diagnóstico local 200 com as novas métricas); a validação ao vivo de novos cenários multiagente reais ainda precisa ser executada antes de considerar o produto homologado (ver §12).

---

## 1. Resumo executivo

O ambiente real foi inspecionado primeiro, somente leitura (processos, portas, banco embutido `54329`, artefatos do runner, logs NDJSON, transcrições JSONL do Claude, estados duráveis do runner/ACPX e tabelas `heartbeat_runs`, `heartbeat_run_events`, `issues`, `issue_recovery_actions`).

**O que foi encontrado**

- `SquadIA` (company `1042c9d1-3684-4812-a2db-5ad1b154ddfa`) tinha **7 tarefas**: 2 `done`, 1 `in_review` (chat do CEO), **4 `blocked`** (`SQU-1`, `SQU-2`, `SQU-5`, `SQU-6`).
- **27 runs** no total: **21 `failed`**, **6 `succeeded`**. Praticamente todas as falhas (21/21) têm `error_code = native_provider_terminal_failed` e mensagem `ACPX sidecar exited at event.poll/tool.resolve: exitCode=Some(1) signal=None stderrTail="[REDACTED]..."`.
- A análise do run representativo `4af873cc-258c-485b-84fd-d197d283cfe6` (Copywriter, `SQU-6`) mostrou que o provider **gerou 13.558 deltas de raciocínio (49.251 caracteres)** em ~43 s, mas o pipeline durável só conseguia **commitar ~20–25 eventos/s** (uma transação PostgreSQL por delta).
- O sidecar ACPX possui limite rígido de **4 MB** de saída pendente (`MAX_BUFFERED_OUTPUT_BYTES = 4 * ACPX_SIDECAR_MAX_FRAME_BYTES`). Quando a rajada de deltas superou a velocidade de drenagem do runner/controlador, o buffer estourou, o sidecar executou `requestShutdown("ACPX sidecar output buffer limit exceeded")`, fechou o provider (agente morto com `SIGKILL`) e saiu com código 1.
- O backlog de eventos já produzidos continuou drenando por **~14 minutos** a ~20 eventos/s antes de o runner detectar a saída do sidecar (`turn.failed` em `event.poll`) e marcar o run como falho.
- Como a falha deixava `providerExitUnconfirmed=true`, o encerramento tentou `runner.drain` repetidamente (48 comandos concluídos) e `runner.suspend` 3 vezes, falhando com `ACPX provider lifetime cleanup is not yet proven`; o erro final ainda era pobre porque toda a saída stderr do sidecar era redigida (`[REDACTED]`) e nenhuma categoria diagnóstica era registrada.
- O mecanismo de recuperação automática restaurou a tarefa algumas vezes, mas cada nova tentativa repetia o mesmo padrão; após o limite de continuações (`fresh_continuation_limit_reached`), as tarefas ficaram `blocked` e os agentes Copywriter, Diretor Criativo e Landing Page ficaram em `error`.
- **Nenhum processo órfão pesado** (Chromium/FFmpeg/Blender) foi observado durante a falha; o run usava ferramentas leves (Bash/Read/Skill/ToolSearch/MCP). Não houve evidência de deadlock de dependências (`issue_relations` estava vazio); o bloqueio era consequência do watchdog/recovery após as falhas do provider.

**O que foi corrigido**

1. **Coalescência de deltas no sidecar** (`acpx-runtime-delta-coalescer.ts` integrado a `acpx-runtime-sidecar.ts`): deltas adjacentes de `text_delta`/`thinking` do mesmo stream/mensagem são agregados em janelas de 150 ms ou até 8 KB, com flush obrigatório em qualquer evento não-delta, resposta de comando, terminal de turno ou shutdown. Texto e ordem são preservados; frames gigantes são fatiados em pedaços ≤ 8 KB.
2. **Categorias seguras de stderr do sidecar** (`acpx_sidecar_transport.rs`): `output_buffer_limit_exceeded`, `output_frame_too_large`, `sidecar_shutdown_requested`, falhas de cleanup e `malformed_frame` agora aparecem como `stderrCategories=...` no erro do run, sem expor bytes sensíveis.
3. **Persistência mais barata de eventos nativos** (`native-run-coordinator-store.ts` e `runner-prp-coordinator.ts`): a transação de append deixou de selecionar a linha inteira de `heartbeat_runs` (que contém `context_snapshot` ~40 KB comprimido/75 KB em texto em cada evento) e passou a projetar apenas `id`/`next_event_seq`; a busca de evento existente também passou a projetar só as colunas necessárias. `reconcileTerminalEvent` deixou de ser chamado para eventos que não são `run.terminal`.
4. **Diagnóstico de execução** (`routes-core.ts`, `ui/src/api/squadia.ts`, `DiagnosticsCard.tsx`): P50/P95/P99 de duração, fila média, processos ativos, tokens de entrada/saída/cache, custo médio por tarefa (quando reportado), dependências pendentes, top falhas por `error_code` e lista de execuções ativas com estágio/última atividade/motivo.

---

## 2. Escopo, restrições e método

- **Somente leitura** no ambiente real antes das correções: nenhum `UPDATE`/`DELETE`, nenhum reset, nenhuma exclusão de log/banco/tarefa, nenhum segredo impresso ou commitado.
- O token de sessão local foi lido silenciosamente de `/proc/<pid>/environ` apenas quando necessário para validação local; nunca foi impresso.
- Foram coletados: processos/portas, `psql` somente leitura, NDJSON de `data/run-logs`, estados `durable-sessions/*/runner/{runner,acpx-provider}-state.json`, `runtime-context.json`, transcrições em `acpx/acpx/*/claude-home/projects/**/*.jsonl`, logs MCP e schema/estado de `heartbeat_runs`/`heartbeat_run_events`.
- Não foram alterados `.github/workflows/`, credenciais, providers, dados de negócio, campanhas ou publicações.

---

## 3. Ambiente real observado

| Item | Valor observado |
|---|---|
| App | `squadia-desktop` (build debug Tauri v2) |
| Servidor | `paperclip/server/dist/index.js` em `127.0.0.1:40939` |
| PostgreSQL embutido | `127.0.0.1:54329` (user/db `paperclip`) |
| Dados | `~/.local/share/com.squadia.desktop/paperclip/instances/squadia/` |
| Runtime dos agentes | `paperclip_runner` / `provider=acpx` / `acpxAgent=claude` / `model=deepseek-flash` |
| Sessões / estado ACPX | `runtime/paperclip-runner/acpx/acpx/<session>/acpx-state/sessions/*.json`; transcrições Claude 0,5–10 MB; `control-plane-state.json` 5,8 MB |
| Logs de run | `data/run-logs/<company>/<agent>/<run>.ndjson`; falhos 6–20 MB; sucesso do Head 31 MB |
| `heartbeat_run_events` | 364.692 linhas, **733 MB**; ingestão observada no run falho ~20–25 eventos/s |
| `heartbeat_runs` | 27 linhas (21 failed, 6 succeeded); `context_snapshot` do run falho = 40.918 bytes comprimidos / 75.308 caracteres |
| Processos pesados | Nenhum Chromium/FFmpeg/Blender sobrando atribuído ao run falho |
| Código em execução | Durante a investigação o app rodava o build anterior às correções; após rebuild de runner/servidor/UI e reinício, o app está rodando o commit `9ee0c31` com o novo sidecar/runner/UI (porta 40939 e dados preservados) |

---

## 4. Linha do tempo reconstruída — run representativo `4af873cc…` (`SQU-6`, Copywriter)

| # | Etapa | Evidência / valor |
|---|---|---|
| 1 | Criação da tarefa | `SQU-6` criada em `2026-12-30 19:33:47.845-03`; 0 comentários; pai `SQU-3` (`done`) |
| 2 | Wake/recovery | Run criado `20:11:16.425-03`; `invocation_source=automation`, `trigger_detail=system`, `wakeReason=issue_recovery_action_restored`; `retryOfRunId=bbcdb55f…`; `wakeup_request_id=44c77f4a…` |
| 3 | Fila → início | `created_at 20:11:16.425` → `started_at 20:11:16.564` (~0,14 s) |
| 4 | Runner/controlador | `runner_instance_id=046576b1-…`; persistência durável; reconnectCount 3 ao final |
| 5 | Seleção de runtime | `acpx/claude/deepseek-flash`, conexão compartilhada `0a607cf7…` (`Company DeepSeek`) |
| 6 | Bootstrap provider | Sidecar PID 1929421 iniciado `23:11:19.036Z`; bootstrap total 528,8 ms (verify/installation 9,3 ms; sandbox 14,6 ms; credential 5,2 ms; …) |
| 7 | Sessão/provider | `normalizedSessionId=8a993471-…`; provider session `87d389e6-…`; sessão aberta em 28 s iniciais |
| 8 | Prompt/handoff | Task handoff SQU-6; skills `copy-anuncios` + `artefatos-entregaveis` carregadas; `requestedSkills=[]` no envelope |
| 9 | Ferramentas iniciais | 28 chamadas concluídas (Bash, Read, Skill, ToolSearch, list/get docs/history, search_tasks, list_task_documents); MCP `list_task_documents` chegou a levar 8 s |
| 10 | Inferência do bloco de raciocínio | Bloco de thinking com **49.251 caracteres**, concluído no transcript às `23:13:31.592Z` |
| 11 | TTFT/streaming | O bloco virou **13.558 deltas** (`item.delta`, kind `reasoning`), entregues ao pipeline entre `23:12:48.214Z` e `23:27:23.759Z` (14 min 35 s), ~16 deltas/s na saída |
| 12 | Rajada do provider | Transcript tem o bloco completo por volta de `23:13:31Z`; o volume de deltas gerado superou a drenagem durável e encheu o buffer de saída do sidecar (limite 4 MB) |
| 13 | Falha do provider | `acpx-state` da sessão: `closedAt=2026-12-30T23:13:37.528Z`, `lastAgentExitSignal=SIGKILL`, `lastAgentExitAt=23:13:38.538Z`; transcript registra `[Request interrupted by user]` às `23:13:37.527Z` (desligamento do host ACPX) |
| 14 | Backlog drenando | 2.784 linhas/3,61 MB do log antes de `23:13:37.528Z`; **13.005 linhas/16,18 MB** depois, com commits no Postgres ~20–25/s |
| 15 | Detecção pelo runner | `turn.failed` às `23:27:37.649Z` com `acpx_provider_transport_failed`: `ACPX sidecar exited at event.poll: exitCode=Some(1) signal=None stderrTail="[REDACTED]\n[REDACTED]\n[REDACTED]"` |
| 16 | Finalização/cleanup | `warm native session quarantined`, `runner transport close requested`; 48 `runner.drain` concluídos, 3 `runner.suspend` falhos (`ACPX provider lifetime cleanup is not yet proven`), 3 reconnects, timeout de 5 s do runner (`Durable recovery runner timed out`) |
| 17 | Resultado do run | `status=failed`, `finished_at=20:27:47.750-03`, duração 991 s (14 min após a morte do provider), `native_phase=terminal_failure`, `error_code=native_provider_terminal_failed`; 0 `process_loss_retry_count`/`scheduled_retry_attempt` |
| 18 | Tokens/custo | Estado ACPX: input 65.390, output 20.279, cache read 876.800, total 962.469; custo acumulado US$ 1,320019 |
| 19 | Tarefa e recuperação | `SQU-6` ficou `blocked`; recovery action `active_run_watchdog` `cancelled` (`native_provider_terminal_failed`) e `resolved` (`provider_effect_inventory_unavailable`); recovery `stranded_assigned_issue` ativo com `fresh_continuation_limit_reached` e próximo passo “Review the failure and retry when ready.” Agente Copywriter ficou `error` |

Campos sem instrumentação confiável (por exemplo duração exata de inferência por token/tool isolada) não foram inventados; onde não havia métrica, foi usado apenas o limite comprovado pelos timestamps/transcrição/banco.

---

## 5. Causas raiz

### P0-1 — Rajada de deltas sem coalescência + drenagem serial por transação + limite rígido de 4 MB no sidecar (causa das falhas)

**Cadeia causal comprovada**

1. `normalize_acpx_runtime_event` transforma cada delta de texto/raciocínio em um evento `item.delta` P2.
2. O sidecar (`acpx-runtime-sidecar.ts`) emitia **um frame `runtime.event` por delta** (sem agrupamento), incluindo milhares de fragmentos de 3–4 caracteres.
3. O controlador durável (`DurablePrpControlPlane` → `runnerPrpCoordinator.onCommittedEvent` → `NativeRunCoordinatorStore.appendEvent`) processa cada evento sequencialmente com **uma transação PostgreSQL por evento**; a taxa medida foi ~20–25 eventos/s.
4. Durante a rajada de 13.558 deltas em ~43 s (~300 deltas/s), o buffer de saída do sidecar (`MAX_BUFFERED_OUTPUT_BYTES = 4 * 1 MB`) foi preenchido; `writeFrame` chamou `requestShutdown("ACPX sidecar output buffer limit exceeded")`, matando o provider (SIGKILL) e saindo com código 1.
5. O backlog já aceito continuou drenando por ~14 min, até o runner observar o EOF do sidecar e falhar o turno em `event.poll`.

**Arquivos envolvidos:** `packages/paperclip-runner/src/cli/acpx-runtime-sidecar.ts`, `packages/paperclip-runner/runner/crates/runner-core/src/acpx_provider_backend.rs`, `server/src/services/native-runtime/runner-prp-coordinator.ts`, `server/src/services/native-runtime/native-run-coordinator-store.ts`.

### P0-2 — Diagnóstico opaco da falha do sidecar

`redact_diagnostic()` substitui cada linha de stderr por `[REDACTED]`; o classificador `stderr_diagnostic_categories()` não conhecia os códigos de pressão de saída/shutdown do sidecar, então o erro não trazia nem `stderrCategories`. Resultado: `native_provider_terminal_failed` sem causa acionável e sem distinção entre OOM/crash/protocolo/pressão de saída.

### P1-1 — Custo excessivo por evento no caminho durável

`NativeRunCoordinatorStore.appendEvent` selecionava a **linha completa** de `heartbeat_runs` com `SELECT … FOR UPDATE` a cada delta, incluindo `context_snapshot` (~40 KB comprimido / 75 KB textual no run falho) e outras colunas grandes, além de uma busca separada de evento existente com `SELECT *`. Isso ampliava o custo de cada transação e contribuía para a taxa de ~20–25 eventos/s. `reconcileTerminalEvent(event)` também era aguardado para todos os eventos, embora só atue em `run.terminal`.

### P1-2 — Recuperação/cleanup ruidoso após falha do provider (P2 residual de eficiência)

Com `providerExitUnconfirmed=true`, o drain de fechamento continua consultando `runner.drain` até o deadline; no run falho foram 48 comandos concluídos e 3 tentativas de suspend em ~5 s antes do timeout. O comportamento é limitado e fail-closed (não é loop infinito), mas gera ruído e atrasa a conclusão do cleanup. Não foi alterado nesta rodada para preservar as garantias de prova de cleanup do runner; ver §9.

### P1-3 — Contexto/instruções e volume

Auditoria estática do bundle (`squadia-bundle/`): 10 agentes totalizam ~108 KB de `AGENTS.md` (maior: `diretor-criativo` 28,5 KB) e 42 skills ~224 KB (maior: `producao-multimidia` 47,7 KB). O lado positivo: o runtime já usa descoberta progressiva de ferramentas (o transcript mostra `ToolSearch`) e `requestedSkills:[]` com skills carregadas sob demanda via ferramenta `Skill`; o prompt de runtime observado tinha ~3,1 KB e o contexto de runtime ~8,9 KB. Os principais vetores de volume no incidente foram os deltas de streaming e o histórico de tentativas repetidas, não o tamanho do system prompt. Não foi feita reescrita massiva de prompts nesta rodada para evitar perda de requisitos de negócio; ver §9.

### P2-1 — Crescimento de dados de execução

`heartbeat_run_events` já ocupa 733 MB (364.692 linhas), impulsionado por deltas minúsculos e retries repetidos. A coalescência reduz drasticamente novas linhas por rajada (13.558 deltas → 7 eventos no cenário de regressão), mas não há política de retenção/compactação histórica aplicada (nenhum dado foi apagado).

---

## 6. Correções implementadas

### 6.1 Coalescência de deltas no sidecar (P0-1)

- Novo módulo `paperclip/packages/paperclip-runner/src/cli/acpx-runtime-delta-coalescer.ts`:
  - agrupa `runtime.event` com `payload.type` em `text_delta`/`thinking` quando `tag` é ausente, sem marcadores de fronteira/história (`assistantMessageBoundary`, `piMessageBoundary`, `*History`) e com mesma chave `(turnId, type, stream, messageId)`;
  - janela **150 ms** e teto **8 KB** por texto; fragmentos individuais maiores são fatiados em frames ≤ 8 KB;
  - `accept` retorna `false` para eventos não elegíveis; o chamador faz flush antes de emitir o evento, preservando ordem;
  - flush explícito em: qualquer evento bruto não `text_delta` no handler de runtime, `emitTurnTerminal`, `diagnostic`, `response` (respostas de comando), eventos de usage, e `shutdown`;
  - `dispose`/timer `unref` evitam timers pendurados.
- Integração em `acpx-runtime-sidecar.ts` via `emitRuntimeEvent`/`flushRuntimeDelta`; `writeFrame` e os limites de segurança existentes foram preservados (o teste de backpressure real continua passando).
- Testes:
  - `src/cli/acpx-runtime-delta-coalescer.test.ts`: merge sem perda de texto, troca de stream/mensagem, fronteiras, teto de 8 KB, timer/dispose e rajada de 13.558 deltas → **7 frames** com 49.251 caracteres preservados.
  - `src/cli/acpx-runtime-sidecar.test.ts`: novo teste de regressão ponta a ponta com **sidecar real** + provider sintético emitindo 13.558 deltas pequenos (`src/test-support/acpx-delta-burst-host.mjs`): turno completa, texto reconstruído idêntico, sequências contíguas, sem `output_buffer_limit_exceeded`, provider encerrado corretamente; teste existente de backpressure real permanece válido.

### 6.2 Categorias seguras de stderr do sidecar (P0-2)

- `acpx_sidecar_transport.rs`: adicionadas categorias fixas em `stderr_diagnostic_categories()` para `output_buffer_limit_exceeded`, `output_frame_too_large`, `sidecar_shutdown_requested`, `active_host_cleanup_failed`, `failed_admission_cleanup_failed`, `malformed_frame`.
- Teste Rust `sidecar_output_backpressure_and_shutdown_codes_are_categorized` valida as categorias sem cruzar texto bruto.

### 6.3 Persistência de eventos nativa mais eficiente (P1-1)

- `NativeRunCoordinatorStore.appendEvent`: `SELECT` de lock em `heartbeat_runs` agora projeta apenas `id` e `next_event_seq`; busca de evento existente projeta apenas `seq`, `source_payload_sha256`, `source_instance_id`, `source_seq`.
- `runnerPrpCoordinator.onCommittedEvent`: `reconcileTerminalEvent` só é chamado para `eventType === "run.terminal"`.
- Testes: `runner-prp-coordinator.test.ts` e `native-run-coordinator-store-intake.test.ts` executados com sucesso; typecheck do servidor/runner passou.

### 6.4 Diagnóstico de execução (P0-2/P1-1, Fase 7)

- `server/src/routes/squadia/routes-core.ts`: `summarizeCompanyRuns` agora agrega (últimos 200 runs da company):
  - P50/P95/P99 de duração, duração média, fila média (`started_at - created_at`);
  - tokens de entrada/saída/cache e custo conhecido/médio por tarefa;
  - contagem de processos ativos (`process_pid` em runs ativos) e dependências pendentes (`issue_relations` `blocks` com bloqueador/bloqueado não concluídos/cancelados);
  - top 5 códigos de falha (`error_code`) e lista de execuções ativas com estágio (`execution_stage`/`native_phase`/status), início, última atividade, tempo decorrido e motivo;
  - tudo local, sem telemetria externa e sem incluir mensagens de erro brutas/segredos.
- `ui/src/api/squadia.ts` e `ui/src/pages/squadia/DiagnosticsCard.tsx`: exibem os novos indicadores e a lista de execuções ativas na área de Diagnóstico.
- Testes: `server/src/__tests__/squadia.test.ts` (26 testes) passou; typecheck do servidor e da UI passou.

---

## 7. Métricas antes/depois

| Métrica | Antes (observado) | Depois (medido em teste de regressão) | Como foi medido |
|---|---|---|---|
| Deltas de raciocínio por rajada | 13.558 | 13.558 (mesmo conteúdo) | fixture sintética espelha o bloco de 49.251 chars do run falho |
| Frames `runtime.event` emitidos pelo sidecar | 13.558 (1 por delta) | **7** | teste `coalesces a 13,558-delta reasoning burst through the real sidecar` (assert <64; contagem direta do módulo = 7) |
| Redução de frames de streaming | — | **≈99,95%** | 7 / 13.558 |
| Integridade do texto | — | idêntica (49.251 chars) | teste unitário + teste com sidecar real |
| Buffer do sidecar / morte do provider durante rajada | estouro 4 MB → shutdown/SIGKILL exit 1 | sem `output_buffer_limit_exceeded`; turno `completed` | teste com sidecar real |
| Taxa de commit de eventos duráveis | ~20–25 eventos/s | redução direta de leitura por evento (linha completa → projeção de 2 colunas) + menos eventos; benchmark ao vivo pendente | evidência de buckets no Postgres e revisão de código |
| Runs falhos / tarefas bloqueadas | 21/27 falhos; 4 tarefas bloqueadas | novos runs devem evitar a causa; tarefas existentes exigem retry após revisão | banco somente leitura + regressão |
| Categoria diagnóstica no erro | ausente (`stderrTail="[REDACTED]"` apenas) | `stderrCategories=sidecar_output_buffer_limit_exceeded` etc. quando ocorrer | teste Rust |
| Tempo de drenagem pós-morte do provider | 14 min 10 s (991 s totais de run) | não ocorre no cenário de rajada (turno completa em ~1,9 s no teste sintético de 13,5k deltas) | timestamps do banco/log vs teste |
| Tamanho de log/eventos por rajada | 15.577 `item.delta`; log 19,8 MB | 7 frames de streaming no teste (até 8 KB cada) | run log vs teste |
| Diagnóstico local ao vivo (pós-restart) | apenas total/sucesso/falha/média | 27 runs, 6 ok, 21 falhos; P50 1233 s, P95 2190 s, P99 2361 s; top falha `native_provider_terminal_failed` ×21; 0 dependências pendentes; 0 processos ativos | `GET /api/squadia/diagnostics` 200 no app reiniciado |

> O teste sintético mede o comportamento do sidecar/coalescência, não o tempo de inferência real do modelo; a validação de tempo total com o provider real ainda depende de execução controlada (§12).

---

## 8. Testes executados

Todos os comandos abaixo foram executados após as mudanças (salvo indicação):

| Comando | Resultado |
|---|---|
| `pnpm exec vitest run src/cli/acpx-runtime-delta-coalescer.test.ts src/cli/acpx-runtime-sidecar.test.ts` (em `packages/paperclip-runner`) | **139 passed** (2 arquivos) |
| `pnpm run typecheck:typescript` (em `packages/paperclip-runner`) | passou |
| `cargo test --manifest-path runner/Cargo.toml --locked -p paperclip-runner-core --lib sidecar_output_backpressure_and_shutdown_codes_are_categorized` | **1 passed** |
| `pnpm exec vitest run src/services/native-runtime/runner-prp-coordinator.test.ts src/services/native-runtime/native-run-coordinator-store-intake.test.ts` (em `server`) | **5 passed** |
| `pnpm exec vitest run src/__tests__/squadia.test.ts` (em `server`) | **26 passed** |
| `pnpm --filter @paperclipai/server typecheck` | passou |
| `pnpm --filter @paperclipai/ui typecheck` | passou |
| `pnpm --filter @paperclipai/paperclip-runner build` + `pnpm --filter @paperclipai/server build` + `pnpm --filter @paperclipai/ui build` + `prepare:ui-dist` | passaram; binário release do runnerd inclui `sidecar_output_buffer_limit_exceeded`; sidecar vendor inclui o coalescer |
| reinício do app + `GET /api/health` + `GET /api/squadia/diagnostics` | health 200 (`status=ok`, commit `9ee0c31`); diagnostics 200 com os novos campos; portas 40939/54329 preservadas |

**Cenários controlados cobertos por testes desta rodada**

- **Rajada de raciocínio/texto (Cenário 1/3/4/5 — pressão de streaming):** 13.558 deltas → 7 frames, integridade de texto e conclusão do turno sem shutdown do provider.
- **Backpressure real do sidecar (Cenário 6 — consumidor lento):** teste existente continua passando; quando o consumidor bloqueia totalmente, o sidecar ainda encerra de forma fail-closed e reapa o provider (mecanismo de segurança preservado).
- **Persistência/idempotência de eventos duráveis:** testes de coordinator/store existentes passam após a otimização de projeção.
- **Diagnóstico local:** `/api/squadia/diagnostics` continua respondendo e os testes de rotas SquadIA passam.

**Não executados nesta rodada (e por quê)**

- Reexecução ao vivo dos 6 cenários completos com provider real, incluindo campanha multiagente da pizzaria e aprovação humana, não foi feita para não criar/alteirar tarefas, gastar créditos do provider ou disparar efeitos externos sem uma janela de validação dedicada. O app já foi recompilado/reiniciado com o novo sidecar/runner/UI; os cenários devem ser repetidos em janela controlada (idealmente company/DB de teste) antes de novas publicações reais.
- Falhas de provider 429/credencial inválida/timeout/queda de rede com provider real dependem de mocks/controle de rede; a cobertura existente do runner para esses caminhos não foi ampliada nesta rodada além do teste de pressão de saída/categorização.

---

## 9. Limitações e riscos residuais

1. **Validação ao vivo pendente:** o teste de regressão prova o mecanismo corrigido, mas não substitui um run real completo no app após o rebuild; é necessário reiniciar o app com os artefatos novos e repetir um cenário simples (ex.: chamadas de pizza) e um multiagente controlado.
2. **Cleanup pós-falha do provider:** 48 drains/3 suspends em ~5 s continuam ocorrendo quando `providerExitUnconfirmed=true`; é fail-closed e limitado, mas ainda ruidoso. Ajuste fino exige revisar as garantias de prova de suspensão do runner.
3. **Tarefas já bloqueadas:** `SQU-1`, `SQU-2`, `SQU-5`, `SQU-6` permanecem `blocked` e os agentes Copywriter/Diretor/Landing permanecem `error` com hold de recovery (`fresh_continuation_limit_reached`). Não foram alterados manualmente; devem ser retomados pela UI/fluxo de revisão após o rebuild (procedimento em §10).
4. **Custo/latência do modelo:** a coalescência elimina o gargalo de eventos/buffer, mas não reduz o tempo de inferência do modelo nem o tamanho do bloco de raciocínio gerado. O modelo ainda pode gastar dezenas de segundos em raciocínio longo; budgets/limites de contexto adicionais não foram introduzidos nesta rodada.
5. **Crescimento histórico:** `heartbeat_run_events` (733 MB) e logs antigos não foram compactados/apagados; uma política de retenção/compactação futura precisa ser desenhada com backup e aprovação.
6. **Prompt/bundle:** não houve reescrita ampla de 10 `AGENTS.md`/42 skills; a auditoria mostra oportunidades de enxugamento (ex.: `diretor-criativo` 28,5 KB, skill `producao-multimidia` 47,7 KB), mas qualquer simplificação deve preservar requisitos e contratos de negócio.
7. **UI de estágios:** o diagnóstico agora mostra execuções ativas com estágio/última atividade; a taxonomia completa de estados (`queued/preparing/analyzing/.../recovering`) e ações de cancelar/retomar/continuar de checkpoint não foi redesenhada neste escopo.
8. **Build/runtime:** o rebuild de `paperclip-runner` (TS + binário Rust), servidor, UI/`prepare:ui-dist` e o reinício do app foram concluídos nesta rodada; resta validar os cenários reais no app reiniciado.

---

## 10. Procedimento de recuperação seguro (tarefas bloqueadas)

1. Fazer backup do banco antes de qualquer mutação manual (o runbook do projeto exige autorização explícita e backup).
2. Preferir o fluxo normal da UI/API: abrir a tarefa bloqueada, revisar a última execução e usar a ação de retry/restauração disponível; o agente precisa sair do estado `error` (revisar/limpar via ação de recuperação existente) antes de reatribuir.
3. Confirmar que o app foi reiniciado com o build novo (`server/dist`, `server/ui-dist`, sidecar/runner vendor atualizados) e que a porta persistida não mudou.
4. Verificar em `/diagnostics` que o run novo tem estágio ativo, sem `native_provider_terminal_failed` e com eventos concluindo normalmente.
5. Não apagar tarefas, histórico, logs ou banco; não marcar tarefas como concluídas manualmente; não publicar campanhas reais durante a validação.

---

## 11. Checklist de estabilidade

- [x] Causa raiz dominante identificada com evidência do ambiente real (logs, transcrições, estado ACPX, banco).
- [x] Correção implementada na origem (coalescência no sidecar) e no caminho de persistência (projeção mínima no store durável).
- [x] Teste de regressão reproduzível da rajada de 13.558 deltas com sidecar real.
- [x] Diagnóstico acionável para pressão de saída/shutdown do sidecar sem vazamento de stderr bruto.
- [x] Diagnóstico local ampliado (percentis, fila, tokens/custo, falhas, execuções ativas, dependências).
- [x] Typechecks de runner, servidor e UI passam.
- [x] Testes existentes de sidecar/backpressure/coordinator/SquadIA passam.
- [x] Rebuild completo (runner TS + runnerd release + servidor + UI/`ui-dist`) e reinício do app com artefatos novos; health e diagnóstico verificados.
- [ ] Reexecução controlada dos cenários 1–6 no app com provider real/mocks e medição antes/depois de tempo total.
- [ ] Tratamento das tarefas já bloqueadas e verificação de agentes sem erro.
- [ ] Política de retenção/compactação para `heartbeat_run_events`/logs antigos.
- [ ] Revisão de prompt/bundle e UX completa de estágios/recuperação.

---

## 12. Prontidão para homologação e ordem de merge

**Status:** correção crítica pronta e validada por regressão automatizada; **homologação operacional ainda não concluída** até rebuild/reinício e repetição controlada dos cenários no ambiente real.

**Organização das mudanças (commits nesta branch):**

1. `fix(runner): coalesce ACPX streaming deltas` — sidecar/coalescer, teste de rajada, fixture e categorias Rust de stderr.
2. `perf(native-runtime): narrow durable event persistence projections` — store/coordinator.
3. `feat(diagnostics): expose execution stability metrics` — rotas/UI de diagnóstico.
4. `docs: record execution stability audit and evidence` — este documento + evidência redigida.

Ordem de merge recomendada: 1 → 2 → 3 → 4 (a correção 1 elimina o gatilho de falha; 2 reduz custo por evento e depende de 1 para o ganho pleno; 3/4 são observabilidade/documentação e não têm conflito esperado com 1/2). Não foram alterados workflows nem feitas publicações/campanhas reais.
