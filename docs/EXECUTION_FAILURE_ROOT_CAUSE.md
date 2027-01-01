# INCIDENTE P0 — FALHA DE EXECUÇÃO DE AGENTES SQUADIA

Data da investigação: 2027-01-01 (horário local de America/Sao_Paulo).
Escopo: incidente em que as tarefas **SQU-1, SQU-5 e SQU-6** ficaram em `blocked`, sem execução ativa, após tentativas automáticas falharem com “limite de saída do componente de execução”.

> Este documento registra somente metadados estruturais e categorias seguras de erro. Nenhum raciocínio de modelo, conteúdo de mensagem, texto de ferramenta, credencial, token, header de autenticação ou configuração pessoal completa foi copiado para cá.

## 1. Resumo executivo

A causa raiz dominante foi uma **combinação de artefato antigo carregado em produção local e incompatibilidade do coalescedor de deltas com o formato real do ACPX**:

1. As execuções das tarefas afetadas rodaram com um sidecar ACPX compilado **antes** da existência do coalescedor de deltas no artefato executável. A fonte já tinha o coalescedor desde 2026-12-31 15:03, mas o build do pacote só foi atualizado em 2027-01-01 12:49 e o vendor do servidor em 13:10; a última falha foi às 12:47:54 e o app só foi reiniciado com o build novo às 13:31. A cópia empacotada de 2026-12-28 confirmava `coalescer=0`.
2. Mesmo no build novo, o coalescedor rejeitava o formato real de `text_delta` emitido pelo `acpx@0.22.0`: o campo `tag` vem preenchido (`agent_thought_chunk` / `agent_message_chunk`) e a verificação `record.tag !== null` descartava todos os deltas como não-coalescíveis. O teste de rajada existente usava um host sintético **sem `tag`**, então passava sem cobrir o evento real.
3. O fluxo de saída do sidecar não aplicava backpressure antes de atingir o limite rígido: `writeFrame` verificava `process.stdout.writableLength + bytes > 4 MB` e, ao exceder, escrevia `output_buffer_limit_exceeded` e chamava `requestShutdown`, derrubando o processo provider (`exitCode=Some(1)`). Sem coalescência real, uma rajada longa de raciocínio gerava milhares de frames individuais (~1 KB cada no evento persistido) até estourar o buffer.
4. Existiam ainda dois limites ocultos de 4 KiB que truncariam silenciosamente deltas coalescidos de 8 KB: `redact_text()` em `durable/state.rs` (4096 bytes) usado dentro de `bounded_text()` no `provider_events.rs`, e `sanitize_value()` no outbox durável, que aplicava o mesmo teto de preview a todo `item.delta`.
5. Em paralelo, o harness Codex carregava **plugins remotos pessoais da conta** para dentro do `codex-home` isolado do agente, incluindo o plugin `created-by-me-remote/plane-deliverydata`, cujo MCP `plane` aponta para um servidor HTTP externo. Esse MCP falhou com 503 no run do CEO, mas não foi a causa das falhas de SQU-1/5/6 (que usam ACPX/Claude); o run do CEO concluiu normalmente.

Nenhuma tarefa original foi reativada, nenhum banco foi alterado e nenhum gasto externo foi realizado durante a investigação/correção.

## 2. Linha do tempo forense (proveniência dos artefatos)

| Momento | Evidência |
|---|---|
| 2026-12-28 00:09 | Cópia empacotada em `src-tauri/target/release/resources/.../acpx-runtime-sidecar.cjs` tem `coalescer=0` e `output_buffer_limit_exceeded` presente. |
| 2026-12-31 15:03 | Fonte `paperclip-runner/src/cli/acpx-runtime-delta-coalescer.ts` e `acpx-runtime-sidecar.ts` (com coalescer) tem mtime desta data. |
| 2027-01-01 11:06–12:47 | Runs de SQU-1/5/6 falham repetidamente com `ACPX sidecar exited at event.poll: exitCode=Some(1) signal=None stderrCategories=sidecar_output_buffer_limit_exceeded,sidecar_shutdown_requested`. |
| 2027-01-01 12:47:54 | Última falha ACPX antes do rebuild (`8a7a7017`, SQU-5; `e7d3bfa6`, SQU-1; `f12e7c8a`, SQU-6 encerrou 12:40:55). |
| 2027-01-01 12:49:07 | `paperclip/packages/paperclip-runner/dist/cli/acpx-runtime-sidecar.js/.cjs` são recompilados (já com coalescer no bundle). |
| 2027-01-01 13:03–13:05 | Config do CEO muda de `acpx/claude/deepseek-flash` para `codex/gpt-6.1-sol`; `~/.codex/config.toml` (pessoal) é reescrito pelo próprio Codex/ambiente com `[projects]` e `[tui]`, sem `mcp_servers` (mtime 13:03; não foi alterado por esta investigação). |
| 2027-01-01 13:10:25 | `paperclip/server/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.cjs` é atualizado (mtime). |
| 2027-01-01 13:31:58 | App local reiniciado com o servidor novo (`/tmp/squadia-dev.log`), já fora da janela de falhas. |

**Conclusão de proveniência:** os runs que falharam usaram sidecar antigo (sem coalescer); o binário reconstruído depois ainda continha o bug de `tag` descrito na seção 3.

## 3. Evidência forense das execuções afetadas

Fonte: PostgreSQL embutido `127.0.0.1:54329` (db/user `paperclip`), leitura somente; logs NDJSON de execução em `~/.local/share/com.squadia.desktop/paperclip/instances/squadia/data/run-logs/`.

### 3.1 Identidade de harness/provider

- Tarefas afetadas (`issues`): todas `status=blocked`, `execution_run_id`/`checkout_run_id` vazios.
  - **SQU-1** `23f87ba9-c4e0-48c8-8eae-5a2daf481f5a` — Landing Page Agent `f2492a97-5b47-4ec4-9407-04223e1a13a9`.
  - **SQU-5** `ef37b218-aa64-4ff8-94bb-e149482794b0` — Diretor Criativo `f1036f64-8236-4fe6-b4be-be4c9486e0ee`.
  - **SQU-6** `45c3e25e-274e-40c7-a654-70b969a80248` — Copywriter / Copy Lead `18543538-f1da-4b0e-9bf2-c4a8e70c5f71`.
- Agentes afetados: `adapter_type=paperclip_runner`, config `provider=acpx`, `acpxAgent=claude`, `model=deepseek-flash`, `acpxPermissionMode=approve-all`; status `error` com o mesmo `error_reason` de categoria de stderr.
- Harness dos afetados: **ACPX runtime**, `driver_kind=acpx_runtime`, `driver_version=phase6-v1`, `runtime_mode=native`; sidecar Node `acpx-runtime-sidecar.cjs` (versão antiga nos runs falhos); provider CLI Claude via `acpx@0.22.0`.
- CEO `62031dca-1172-426b-94b4-3dde4e383560`: runs bem-sucedidos em harness diferente — `c5260d2f` (11:31–11:33, `acpx_runtime`) e `e0dfdc11` (13:06–13:07, **`driver_kind=codex_app_server`**, `provider=codex`, `model=gpt-6.1-sol`, assinatura `subscription_included`, `inputTokens=122696`, `outputTokens=1593`). O CEO não usa o mesmo harness ACPX/Claude das tarefas afetadas.

### 3.2 Últimas execuções por tarefa

| Tarefa | Run ID | Início → fim | Duração | Eventos `item.delta` | Payload acumulado | Maior payload de evento | Contexto máximo reportado | Última ferramenta concluída | Último delta persistido |
|---|---|---|---|---|---|---|---|---|---|
| SQU-6 | `f12e7c8a-a63e-4ba6-a665-2fa6e0be348b` | 12:18:55 → 12:40:55 | 22m00s | 14.430 | — | — | 52.245 tokens | `Bash` (12:37:01) | 12:40:45 |
| SQU-5 | `8a7a7017-cee7-4d96-8d13-5c0cbccd4145` | 12:24:48 → 12:47:54 | 23m06s | 14.334 | ~14,8 MB (`avg ~1.08 KB/evento`, `max 1.077 B`) | 1.077 B | 74.449 tokens | `Bash` (12:37:36) | 12:47:44.546 |
| SQU-1 | `e7d3bfa6-d066-45f9-aeac-1a63aec6fc46` | 12:22:43 → 12:55:24 | 32m40s | 18.133 | — | — | 100.052 tokens | `Bash` (12:47:46) | 12:55:14 |

Todos terminaram com:
- `error_code=native_provider_terminal_failed`, `native_phase=terminal_failure`;
- `exit_code`/`signal` vazios no run (o exit 1 é do **sidecar** provider, não do run);
- `error`: `ACPX sidecar exited at event.poll: exitCode=Some(1) signal=None stderrCategories=sidecar_output_buffer_limit_exceeded,sidecar_shutdown_requested stderrTail="[REDACTED]..."`;
- `continuation_attempt=0`, `process_loss_retry_count=0`, `usage_json` sem tokens reportados (`accountingReceiptUnavailable=true`; o provider foi morto antes do terminal de usage).

O run representativo `8a7a7017` persistiu 14.467 envelopes `paperclip.prp.event` no log NDJSON (~14,7 MB; ~10,3 eventos/s em 23 min; pico persistido de 26–99 deltas/s por segundo). Os frames finais em excesso não chegaram a ser persistidos porque o sidecar foi encerrado pelo limite de saída.

### 3.3 Eventos e recovery

- Por execução houve 4–51 eventos de usage (`item.completed kind=usage`), 21–26 eventos de ferramenta, dezenas de `tool.execution.progressed`, 2 `turn.failed` e um evento `error` final.
- `issue_recovery_actions` para cada tarefa:
  - `active_run_watchdog` `cancelled` com causa `native_provider_terminal_failed` imediatamente após a falha;
  - `active_run_watchdog` `resolved` com causa `provider_effect_inventory_unavailable`: “The previous run was cut off. Paperclip continues the task in a fresh run from its last saved work.” (preservação segura, sem replay de efeitos incertos);
  - após repetição idêntica (limite de 3 falhas idênticas — `FRESH_CONTINUATION_MAX_IDENTICAL_FAILURES=3`), registro `stranded_assigned_issue` `active` com causa `fresh_continuation_limit_reached`: “Automatic recovery stopped after repeated failures without progress. Review the failure and retry when ready.”
- `agent_wakeup_requests`: retries `on_demand/task_retry` e `automation/issue_recovery_action_restored`; todos falharam com a mesma categoria de stderr, até o limite automático.
- **Volume histórico:** 46 runs no total, 36 falhos e 10 bem-sucedidos. As três tarefas tiveram ~6 runs falhos cada entre 2026-12-31 e 2027-01-01.
- **Recursos aguardados:** nenhuma dependência bloqueadora (`issue_relations`) impedindo SQU-1/5/6; nenhum run ativo restante; os agentes ficaram em `error`.

## 4. Causa raiz: cadeia causal e limites exatos

### 4.1 Limites mapeados na cadeia LLM → Harness → Sidecar → Runner → Controller → Banco → UI

| Camada | Limite encontrado | Papel no incidente |
|---|---|---|
| Sidecar Node (`acpx-runtime-sidecar.ts`) | `MAX_BUFFERED_OUTPUT_BYTES = 4 × ACPX_SIDECAR_MAX_FRAME_BYTES` = **4 MiB** | **Limite efetivamente excedido.** `writeFrame` soma `process.stdout.writableLength + bytes + 1`; ao passar de 4 MiB escreve `output_buffer_limit_exceeded` no stderr e chama `requestShutdown("ACPX sidecar output buffer limit exceeded")`, que encerra o provider. |
| Sidecar Node | `ACPX_SIDECAR_MAX_FRAME_BYTES` = **1 MiB**; `MAX_EVENT_PAYLOAD_BYTES` = **256 KiB** | Não foi o limite excedido; payloads acima de 1 MiB são rejeitados (`output_frame_too_large`). |
| Sidecar Node — coalescer | janela **150 ms**, teto **8 KiB** por frame | Existia na fonte (31/12 15:03) mas **não no artefato** usado até 12:47; e rejeitava `tag` não nulo. |
| ACPX 0.22 (`runtime.js`) | `text_delta` com `tag: "agent_message_chunk"` / `"agent_thought_chunk"` | `sanitizeRuntimeEvent` preserva `tag`; o coalescer antigo só aceitava `tag` nulo, resultando em **1 frame por delta** (13.558 deltas → 13.558 frames no teste de reprodução). |
| Runner Rust — transporte | `MAX_BUFFERED_EVENT_BYTES = 16 MiB`, `MAX_BUFFERED_EVENTS = 65.536`, `event.poll` timeouts até 120 s | Buffer de transporte; não foi o primeiro limite a estourar. |
| Runner Rust — normalização | `MAX_TEXT_CHARS = 4.000` + `redact_text()` com corte em **4.096 bytes** | Limite oculto: truncaria deltas coalescidos > ~4 KiB com `…[truncated]` e comprometeria a resposta final. |
| Runner Rust — outbox durável | `sanitize_value` → `redact_text()` (4.096 bytes) para strings genéricas | Segundo limite oculto de 4 KiB sobre `item.delta`, antes mesmo do batch do servidor. |
| Servidor — controle PRP | `STREAMING_EVENT_BATCH_MS = 250 ms`, `STREAMING_EVENT_BATCH_MAX = 100` | Batch seguro já existente; os deltas do run foram persistidos em ~3.978 transações (média 3,6, máx. 11 por timestamp), sem backlog após o término (máx. 15 s de lag). |
| Banco/UI | PostgreSQL `heartbeat_run_events.payload` (jsonb) | Sem limite de tamanho que tenha causado a falha; cada `item.delta` do run ocupava ~1,08 KB. |

### 4.2 Cadeia causal comprovada

1. O provider Claude/DeepSeek emitiu longos streams de raciocínio como `text_delta` com `tag=agent_thought_chunk` (e saída com `tag=agent_message_chunk`).
2. O sidecar em execução (build antigo, sem coalescer) converteu cada delta em um frame `runtime.event` individual; o runner normalizou cada frame em `item.delta` persistido no PostgreSQL.
3. Durante uma rajada de raciocínio, a taxa de produção de frames superou a capacidade de drenagem do pipe/stdout do sidecar (`process.stdout.writableLength` acumulado). O consumidor a jusante (runnerd → PRP → persistência em lote) é polling-dependente e pode ficar ocupado em persistência/observadores.
4. Ao ultrapassar `4 MiB` de saída bufferizada, `writeFrame` acionou o desligamento: stderr `output_buffer_limit_exceeded` + `sidecar_shutdown_requested`, encerrando o provider e fazendo o sidecar sair com código 1.
5. O Rust registrou `ACPX sidecar exited at event.poll: exitCode=Some(1) ... stderrCategories=sidecar_output_buffer_limit_exceeded,sidecar_shutdown_requested`; o run terminou `native_provider_terminal_failed`/`terminal_failure`.
6. A recuperação automática iniciou novos runs da mesma tarefa; como a causa era determinística e presente no mesmo build, o ciclo se repetiu até `fresh_continuation_limit_reached`, deixando SQU-1/5/6 bloqueadas.
7. A auditoria anterior (`docs/EXECUTION_STABILITY_AUDIT.md`) descreveu o coalescedor, mas: (a) o artefato empacotado/rodando ainda era anterior; (b) o teste de 13.558 deltas usava host fake sem `tag`; (c) o teste não cobria a forma real do `acpx@0.22.0`; (d) os tetos ocultos de 4 KiB em Rust não estavam alinhados com o teto de 8 KiB do coalescedor.

### 4.3 Isolamento Codex / MCP Plane (Fase 6)

- O run do CEO `e0dfdc11` (`codex_app_server`, `provider=codex`, `model=gpt-6.1-sol`) registrou `provider.notice.recorded` com `category=mcp_server_startup_failed`, servidor `plane`, erro HTTP 503 (`no available server`) em `https://plan.clazar.net/...`.
- Origem confirmada: plugin remoto **pessoal** `created-by-me-remote/plane-deliverydata` (`~/.codex/plugins/cache/.../0.1.1/mcp.json` define `mcpServers.plane` tipo `streamable-http`). O cache desse plugin (e de outros plugins remotos `openai-curated-remote/*`) apareceu replicado no `codex-home` isolado do agente em `runtime/paperclip-runner/durable-sessions/.../codex-home/plugins/cache/...` no momento do run (13:06).
- O MCP falhou, mas o Codex continuou e o run do CEO concluiu com sucesso; portanto **não foi a causa** das falhas de SQU-1/5/6 (harness ACPX/Claude), mas é um vazamento de isolamento relevante: plugins/MCPs pessoais da conta estavam sendo herdados pelo agente.
- A configuração pessoal `~/.codex/config.toml` (mtime 13:03, 126 bytes, somente `[tui]` e `[projects]`) **não foi modificada nem excluída** por esta investigação.
- O harness ACPX/Claude não usa `PAPERCLIP_NATIVE_MCP_STDIO` neste ambiente; ainda assim, `stdio_mcp.rs` foi ajustado para MCPs atribuídos não-bloqueantes (`required=false`).

## 5. Correções estruturais implementadas

### 5.1 Coalescência compatível com o ACPX real
Arquivo: `paperclip/packages/paperclip-runner/src/cli/acpx-runtime-delta-coalescer.ts`.
- Aceita `tag` de chunk de texto real: `agent_message_chunk` e `agent_thought_chunk` (além de nulo); rejeita tags de fronteira/ferramenta (`tool`, etc.).
- Inclui `tag` na chave de agrupamento (nunca mistura streams/tags distintos).
- Mantém flush em troca de stream/mensagem/turno, eventos não-delta, marcadores de histórico/fronteira, resposta e terminal; mantém ordenação e texto exato; teto de 8 KiB por frame.
- Testes unitários e de sidecar real com o formato `tag` do ACPX.

### 5.2 Backpressure ponta a ponta no sidecar
Arquivo: `paperclip/packages/paperclip-runner/src/cli/acpx-runtime-sidecar.ts`.
- Soft watermark de saída: **1 MiB** (`OUTPUT_BACKPRESSURE_HIGH_WATER_BYTES`).
- Quando `stdout.writableLength` passa do watermark, os loops de eventos do provider (`pumpTurn` e `pumpProviderTurn`) aguardam `drain` antes de continuar consumindo eventos, limitando a memória e preservando a ordem.
- Tempo de dreno limitado e configurável por `PAPERCLIP_ACPX_OUTPUT_DRAIN_TIMEOUT_MS` (padrão 15 s, faixa 50 ms–5 min), evitando espera indefinida.
- Se o consumidor permanecer bloqueado além da carência, o sidecar deixa de pausar e o limite rígido existente de **4 MiB** continua sendo a última barreira de segurança (mesma categoria de erro, sem buffer ilimitado).
- Nenhum limite de segurança foi removido; o teto duro de frame de 1 MiB e payload de 256 KiB permanecem.

### 5.3 Preservação integral de deltas longos no Rust
Arquivos: `runner/crates/runner-core/src/provider_events.rs`, `runner/crates/runner-core/src/durable/state.rs`.
- `bounded_text()` passou a usar `redact_sensitive_text_values()` (sem o corte de preview de 4.096 bytes) e aplica o limite do chamador.
- `MAX_STREAM_DELTA_TEXT_CHARS = 32_000` para deltas de texto/raciocínio ACPX e Codex (`item/agentMessage/delta`, `item/reasoning/summaryTextDelta`), acima do teto de 8 KiB do coalescedor.
- Novo `preserve_stream_delta_text()` no outbox durável restaura os campos `text`/`delta` de `item.delta` após a sanitização genérica, com redaction sem corte e verificação de orçamento do frame seguro; rejeita explicitamente (em vez de truncar em silêncio) um delta que não caiba no frame.
- O caminho de resposta final já preservava texto completo até `MAX_FINAL_AGENT_MESSAGE_CHARS` (32.000) com verificação de frame; agora os deltas que alimentam a resposta também não são truncados em 4 KiB.

### 5.4 Recuperação inteligente e circuit breaker provider/harness
Arquivos: `paperclip/server/src/services/recovery/harness-failure-classifier.ts`, `paperclip/server/src/services/fresh-continuation-fallback.ts`.
- Classificação de falhas de harness/provider:
  - determinística: `harness_output_overflow` (`sidecar_output_buffer_limit_exceeded`, `output_frame_too_large`, `sidecar_shutdown_requested`) e `provider_session_incompatible`;
  - transitória: `provider_transport_transient`;
  - terminal genérica: `provider_terminal_failed`.
- **Circuit breaker** por `(companyId, driverKind, categoria determinística)`: janela de 2 h, limiar de 2 falhas (run atual + 1 anterior) → `person_owned` com razão `harness_circuit_breaker_open`, sem nova continuação automática e `nextCheckAt=null` (não fica rechecando em loop). Assim, uma falha determinística não queima uma tarefa inteira por tarefa até o limite de 3 falhas idênticas.
- Falhas transitórias continuam elegíveis ao retry limitado existente (caps por hora/consecutivas/idênticas).
- Preservadas as garantias de recuperação segura já existentes: isolamento de workspace quando o writer não está provadamente encerrado, registro de ações não verificadas (`unverifiedActions`), nenhum replay de efeito externo incerto e nenhuma reativação automática de campanhas/publicações/gastos.

### 5.5 Isolamento de ambiente Codex e MCPs
Arquivos: `paperclip/packages/paperclip-runner/src/drivers/codex/codex-security-config.ts`, `paperclip/packages/paperclip-runner/src/drivers/runtime-context-materializer.ts`, `paperclip/packages/paperclip-runner/src/drivers/acpx/runtime-sandbox.ts`, `runner/crates/runner-core/src/stdio_mcp.rs`.
- Apps-server Codex isolado inicia com `--disable plugins --disable remote_plugin --disable apps --disable plugin_sharing` (somente fora do modo preconfigured do host), impedindo o carregamento de plugins/MCPs remotos pessoais da conta.
- `config.toml` do `codex-home` isolado grava `plugins=false`, `remote_plugin=false`, `apps=false`, `plugin_sharing=false` (além de `shell_snapshot=false`); o mesmo vale para o sandbox ACPX de agente Codex.
- A preparação do `codex-home` isolado (normal e recovery) remove apenas caches de plugins remotos e staging dentro do **próprio `codex-home`** (com guarda que nunca apaga o `~/.codex` do host nem o `sourceCodexHome`).
- Skills continuam sendo somente as materializadas/autorizadas pelo runtime (`materializeNativeRuntimeSkills`); configuração pessoal do host não é lida como ferramenta do agente.
- `stdio_mcp.rs`: bindings MCP stdio atribuídos usam `required=false`; indisponibilidade de um MCP opcional não bloqueia a inicialização nem gera loop de reinicialização (o aviso de startup `mcp_server_startup_failed` continua sendo emitido uma vez, sem bloquear o turno).
- Testes adicionados cobrem: args de launch isolados, config features, limpeza de cache de plugin pessoal no home isolado sem tocar no host, e falha de MCP como aviso não-bloqueante.

### 5.6 Diagnóstico nativo em uma operação
Arquivos: `paperclip/server/src/services/native-runtime/execution-diagnostics.ts`, `runner-bridge-tools.ts`, `paperclip-runner-tool-authority.ts`.
- Nova ferramenta interna de agente **`get_execution_diagnostics`** (read-only; `issueId?`, `limit?` 1–50), retornando em uma única chamada e respeitando a autorização de leitura de tarefas da empresa:
  - resumo (`openTasks`, `blockedTasks`, `activeExecutions`, `recentErrors`, `deterministicRecentErrors`, `automaticRecoveryStopped`, `awaitingHumanInput`);
  - tarefas abertas/bloqueadas com status, assignee, run ativo, último run, último progresso funcional (evento de ferramenta/item/turno, sem texto), último erro seguro classificado (categoria + `stderrCategories`, sem stderr bruto), histórico resumido de recovery actions, tentativas consecutivas, dependências (`blockedBy`), recursos aguardados (dependência, pergunta humana, aprovação, retry agendado, ação de operador), bloqueio/reason/cause/owner, recuperabilidade, modo de recuperação e próxima ação;
  - execuções ativas e erros recentes da empresa.
- Saída estritamente estruturada: não inclui raciocínio, conteúdo de mensagens, saída bruta de ferramentas, artefatos, credenciais ou stderr bruto.
- Teste de integração com PostgreSQL real cobre o payload, classificação, prioridades de bloqueio, recursos aguardados e ausência de vazamento de textos sintéticos.

## 6. Reprodução determinística antes/depois

### 6.1 Falha reproduzida antes da correção
- `acpx-runtime-delta-coalescer.test.ts` — “accepts the real ACPX chunk tags…” **falhou** antes: `isCoalescibleRuntimeDelta` retornava `false` para `tag: "agent_thought_chunk"`.
- `acpx-runtime-sidecar.test.ts` — burst real com `tag` **falhou** antes: 13.558 deltas → **13.558 frames** (esperado <64).
- `acpx-runtime-sidecar.test.ts` — slow-drain **falhou** antes: com stdout pausado por 500 ms e 6.291.456 bytes de texto (1.536 chunks de 4 KiB), o provider foi encerrado (`provider-cleanup.json` criado) e o buffer explodiu em vez de drenar.
- `acpx_provider_events.rs` — “keeps_coalesced_stream_deltas_untruncated” **falhou** antes: 15.288 chars viravam 4.108 chars (`4.096 + "…[truncated]"`) por causa do teto interno de `redact_text`.
- `fresh-continuation-fallback.test.ts` — circuit breaker **não existia**: falhas determinísticas repetidas de overflow seguiam para novas continuações até o limite por tarefa.

### 6.2 Depois da correção
- Coalescer: 13.558 deltas com `tag: "agent_thought_chunk"` → **7 frames** (49.251 chars reconstruídos exatamente; máxima frame ≤ 8 KiB).
- Sidecar real (build de teste via fonte TS): 13.558 deltas taggados → `<64` frames, turno conclui com `closeCount=1, code=0, signal=null`, sem `output_buffer_limit_exceeded`/`output_frame_too_large`.
- Slow-drain: 6.291.456 bytes → **769 frames** (teto de 8 KiB + arredondamento), texto reconstruído idêntico ao original, sem aborto; stdout pausado 500 ms, provider pausado e drenado.
- Backpressure permanente (stdout bloqueado, `PAPERCLIP_ACPX_OUTPUT_DRAIN_TIMEOUT_MS=250`): continua abortando pelo limite rígido de 4 MiB com `output_buffer_limit_exceeded` e exit 1, preservando o limite de segurança.
- Rust: deltas de 15.288 chars preservados integralmente (ACPX text/thinking e Codex agentMessage/reasoning); outbox durável preserva `item.delta` de 8.000 chars com redaction e sem `…[truncated]`.
- Servidor: 8 chunks coalescidos de ~8 KB (com marcador multibyte parcial) persistidos em ordem, completos, sem truncamento, via batch streaming.
- Recuperação: duas falhas determinísticas de `harness_output_overflow` no mesmo `driverKind` (mesmo em tarefas diferentes) abrem o circuit breaker (`harness_circuit_breaker_open`) e bloqueiam nova continuação automática; primeira falha isolada continua elegível; falha de outro driver/harness não conta para o mesmo breaker.
- Codex/MCP: cache de plugin pessoal `plane-deliverydata` é removido do `codex-home` isolado e permanece intacto no host; config isolada tem features de plugins/apps desligadas e sem `mcp_servers`.
- Diagnóstico: uma chamada retorna tarefas abertas/bloqueadas, execução ativa, último erro classificado, dependências, último progresso, recovery, recursos aguardados, recuperabilidade e próxima ação, sem vazar textos sintéticos sensíveis.

## 7. Comparativo antes/depois

| Métrica | Antes | Depois |
|---|---|---|
| Frames para rajada de 13.558 deltas (`acpx` real, `tag=agent_thought_chunk`) | 13.558 frames (1:1) | 7 frames (~1.937× menos) |
| Texto reconstruído da rajada | — (buffer estourado sob pressão) | 49.251/49.251 chars exatos |
| Stream lento de 6,29 MB com pausa de 500 ms | Aborto do provider ao atingir 4 MiB | 769 frames, dreno e conclusão sem aborto |
| Truncamento silencioso de delta coalescido no Rust | 4.096 bytes + `…[truncated]` | Integral até o orçamento do frame (32k chars para delta; 8 KiB no coalescer) |
| Duplicação/volume de eventos persistidos | ~14.334 `item.delta` em 22m47s (run 8a7a) | Redução proporcional ao número de deltas (rajada sintética: ~1.937×) |
| Recovery em falha determinística de harness | Até 3 falhas idênticas por tarefa antes de bloquear | Circuit breaker após 2 falhas no mesmo `driverKind`/categoria (empresa) |
| Herança de MCP/plugin pessoal no Codex | `plane` (e cache de plugins remotos) no `codex-home` isolado | Plugins remotos/apps/MCPs pessoais desabilitados e cache isolado limpo |
| Diagnóstico de incidente pelo agente | Múltiplas chamadas (`get_task_context`, histórico, docs, shell) | 1 chamada `get_execution_diagnostics` com resumo e próxima ação |

## 8. Limitações e fronteiras preservadas

- A validação de execução real contra os provedores externos (DeepSeek/OpenAI) **não foi disparada** nesta investigação para não gerar gasto real; a homologação usa sidecar real (fonte), normalizador/outbox Rust reais, runnerd real + servidor/PRP reais com providers sintéticos locais, e testes de integração com PostgreSQL embutido.
- O limite rígido de saída do sidecar (4 MiB) e o limite de frame (1 MiB) permanecem como barreiras de segurança; o backpressure suave (1 MiB) evita alcançá-los em lentidão transitória.
- O teto explícito de resposta final concluída (`MAX_FINAL_AGENT_MESSAGE_CHARS = 32.000`) permanece como limite de transporte documentado; deltas de streaming não são truncados em 4 KiB.
- As tarefas SQU-1/5/6 permanecem `blocked` com seus históricos, artefatos e registros de recovery preservados. Elas não foram reativadas automaticamente nem tiveram o banco alterado; após a correção, um Retry manual do usuário (ou reativação explícita) pode iniciar novas execuções com o build corrigido.
- Configurações pessoais do usuário (`~/.codex`, configs de outros projetos) não foram modificadas nem excluídas.
- Nenhum arquivo em `.github/workflows/` foi alterado; nenhum CI/CD foi habilitado ou disparado; nenhuma release foi publicada; nenhum gasto externo foi realizado.

## 9. Evidências complementares

- Consultas SQL somente leitura no PostgreSQL embutido (`heartbeat_runs`, `heartbeat_run_events`, `issue_recovery_actions`, `agent_wakeup_requests`, `issues`, `agents`, `issue_relations`).
- Logs NDJSON de run em `~/.local/share/com.squadia.desktop/paperclip/instances/squadia/data/run-logs/1042c9d1-3684-4812-a2db-5ad1b154ddfa/...`.
- Cópia empacotada antiga do sidecar em `src-tauri/target/release/resources/paperclip/server/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.cjs` (2026-12-28, `coalescer=0`).
- Cache do plugin pessoal em `~/.codex/plugins/cache/created-by-me-remote/plane-deliverydata/` (não modificado) e cópia no `codex-home` isolado do agente (limpa na próxima preparação do home isolado).
- Código e testes alterados listados nas seções 5 e 6; `docs/EXECUTION_STABILITY_AUDIT.md` permanece como auditoria anterior.

## 10. Validação final executada (2027-01-01, pós-correção)

### 10.1 Build e artefatos efetivamente carregados

- `pnpm --dir paperclip --filter @paperclipai/paperclip-runner run build` (TypeScript + `paperclip-runnerd` release) concluído com exit 0.
- `pnpm --dir paperclip --filter @paperclipai/server run build` + `run build:runtime` concluídos com exit 0; `server/dist/vendor` e `server/dist-runtime` atualizados.
- Hashes SHA-256 dos artefatos finais:
  - `paperclip-runner/dist/cli/acpx-runtime-sidecar.cjs` e `server/dist/vendor/paperclip-runner/cli/acpx-runtime-sidecar.cjs`: `fdea14164950250cb9c96a44ff2b9102e2d59f7d2de596cb5b6c2ab60f6871e5` (mesmo hash nos dois; contém `COALESCIBLE_TEXT_TAGS`, `applyOutputBackpressure`, `PAPERCLIP_ACPX_OUTPUT_DRAIN_TIMEOUT_MS`).
  - `paperclip-runnerd` release/staged/vendor: `3de05a238c274ba57387fdd5ac4d285447326dee8a7853f4c297f73626fa8fbf` (contém a nova mensagem de limite de frame de delta).
  - `server/dist-runtime/index.mjs`: `c6677a8cf067c35a03e2f608d2e52ace091d50f33375dcd0c4e721bf139ee201` (chunks contêm `get_execution_diagnostics`, `harness_circuit_breaker_open`, `harness_output_overflow`).
- App local parado com SIGTERM e reiniciado com o build novo; health `status=ok`, `startupRecovery.phase=ready`, porta persistente `40939`, `0 ERROR` no log, 109 tools do plugin registradas, `nativeRecovery.blocked=36`.
- Tarefas SQU-1/5/6 e histórico preservados: `blocked`, `0` runs ativos, `36` falhos / `10` bem-sucedidos (nenhuma mutação de dados ou retry automático).

### 10.2 Testes e verificações

- **Runner TypeScript (7 arquivos):** 323/323 testes passaram, incluindo coalescer real com `tag`, burst de 13.558 deltas (7 frames), slow-drain de 6.291.456 bytes (769 frames, texto exato), backpressure permanente (aborto seguro em 4 MiB), saída HTML grande (tail 64 KiB + byte count + digest), isolamento Codex/MCP e sandbox.
- **Rust `acpx_provider_events`:** 19/19 passaram; **`durable::state::tests`:** 51/51; **`stdio_mcp`:** 3/3.
- **Servidor:** 4 arquivos de diagnósticos/recovery/bridge (23 testes) passaram; 3 arquivos de catálogo/ferramentas (126 testes) passaram; 5 testes de regressão de recovery (limite idêntico + circuit breaker) passaram; `paperclip-runner-real-server.integration.test.ts` (servidor real + PRP + runnerd + fake Codex) passou.
- **Runnerd real + ACPX fake (`runnerd-acpx-provider-turn.test.ts`):** 37/37 passaram (incluindo cenários de provider turn, reconexão/recovery e streams).
- **Testes raiz (`npm test`):** 23/23 passaram.
- **E2E multiagente sintético (`squadia-agent-execution-e2e.test.ts`):** 2/2 passaram em execução isolada (10 agentes concorrentes, dependências, artefatos, aprovação e entrega final). Em uma execução simultânea ao teste headless de shell, o harness registrou 11 runs folha em vez de 10 por uma corrida de agendamento sob carga; não se reproduziu isoladamente (2/2 no rerun). Nenhuma alteração de recovery foi acionada nesse cenário (todos os runs sintéticos concluíram com sucesso).
- **E2E headless do shell (`./scripts/e2e-headless.sh`):** PASS (health, autenticação de sessão, leads/integrações, webview `/squadia`, single-instance, shutdown gracioso).
- **Evidência estruturada:** `docs/evidence/execution-failure-root-cause-2027-01-01.json` (metadados sanitizados, hashes, limites, linha do tempo, validação e comparação antes/depois).
