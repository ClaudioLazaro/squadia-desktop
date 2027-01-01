#!/usr/bin/env bash
# Headless end-to-end smoke test of the SquadIA desktop shell.
#
# Boots the Tauri binary under Xvfb with an isolated data dir and verifies:
#   - the Paperclip server child starts and answers /api/health;
#   - /api/squadia/state rejects unauthenticated calls and accepts the session token;
#   - leads/integrations work, secrets are encrypted at rest and never written to .env;
#   - the webview loads /squadia (server log shows GET /state 200);
#   - a second instance exits immediately (single-instance plugin);
#   - SIGTERM shuts the app down and stops the Node child process.
#
# Requires: Node >= 24.11 (with paperclip dependencies installed), xvfb-run and a
# built debug binary (`cargo build --manifest-path src-tauri/Cargo.toml`).
#
# To validate a release bundle instead (uses the embedded runtime archive and
# bundled Node.js):
#   SQUADIA_E2E_BUNDLED=1 SQUADIA_BIN=src-tauri/target/release/bundle/appimage/SquadIA_1.0.0_amd64.AppImage ./scripts/e2e-headless.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN="${SQUADIA_BIN:-$ROOT/src-tauri/target/debug/squadia-desktop}"

if [ -z "${DISPLAY:-}" ]; then
  if command -v xvfb-run >/dev/null 2>&1; then
    exec xvfb-run -a -s "-screen 0 1440x900x24" "$0" "$@"
  fi
  echo "SKIP: sem DISPLAY e sem xvfb-run" >&2
  exit 0
fi

[ -x "$BIN" ] || { echo "Binary not found: $BIN (run cargo build first)" >&2; exit 1; }
command -v node >/dev/null || { echo "node not found in PATH" >&2; exit 1; }

TMP="$(mktemp -d /tmp/squadia-e2e.XXXXXX)"
APP=""
REAL_APP=""
NPID=""
cleanup() {
  [ -n "$REAL_APP" ] && kill -TERM "$REAL_APP" 2>/dev/null || true
  [ -n "$APP" ] && kill -TERM "$APP" 2>/dev/null || true
  sleep 1
  [ -n "$REAL_APP" ] && kill -KILL "$REAL_APP" 2>/dev/null || true
  [ -n "$APP" ] && kill -KILL "$APP" 2>/dev/null || true
  [ -n "$NPID" ] && kill -KILL "$NPID" 2>/dev/null || true
  rm -rf "$TMP"
}

find_real_app_pid() {
  local envfile pid comm
  for envfile in /proc/[0-9]*/environ; do
    pid="${envfile#/proc/}"; pid="${pid%/environ}"
    [ -r "/proc/$pid/comm" ] || continue
    comm="$(cat "/proc/$pid/comm" 2>/dev/null || true)"
    [ "$comm" = "squadia-desktop" ] || continue
    if tr '\0' '\n' < "$envfile" 2>/dev/null | grep -qx "XDG_DATA_HOME=$TMP/data"; then
      echo "$pid"
      return 0
    fi
  done
  return 1
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  echo "--- app log (tail) ---" >&2
  tail -15 "$TMP/app.log" >&2 2>/dev/null || true
  exit 1
}

export XDG_DATA_HOME="$TMP/data"
export HOME="$TMP/home"
if [ "${SQUADIA_E2E_BUNDLED:-0}" = "1" ]; then
  # Release/bundled run: use the runtime archive + node embedded as resources.
  unset SQUADIA_PAPERCLIP_DIR SQUADIA_BUNDLE_DIR SQUADIA_NODE_BIN
else
  # Debug/dev run: point at the local Paperclip checkout and host Node.js.
  export SQUADIA_PAPERCLIP_DIR="$ROOT/paperclip"
  export SQUADIA_BUNDLE_DIR="$ROOT/squadia-bundle"
  export SQUADIA_NODE_BIN="$(readlink -f "$(command -v node)")"
fi
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
mkdir -p "$XDG_DATA_HOME" "$HOME"

"$BIN" > "$TMP/app.log" 2>&1 &
APP=$!
for _ in $(seq 1 20); do
  REAL_APP="$(find_real_app_pid || true)"
  [ -n "$REAL_APP" ] && break
  sleep 0.5
done
[ -n "$REAL_APP" ] || fail "processo do app não encontrado para XDG_DATA_HOME isolado"

echo "1. Aguardando servidor filho..."
descendants() {
  local parent="$1" child
  for child in $(pgrep -P "$parent" 2>/dev/null || true); do
    echo "$child"
    descendants "$child"
  done
}
for _ in $(seq 1 60); do
  sleep 1
  for child in $(descendants "$REAL_APP"); do
    if tr '\0' ' ' < "/proc/$child/cmdline" 2>/dev/null | grep -Eq '(^|[ /])(dist-runtime/index\.mjs|dist/index\.js)( |$)'; then
      NPID="$child"
      break
    fi
  done
  [ -n "$NPID" ] && break
done
[ -n "$NPID" ] || fail "processo Node do Paperclip não foi encontrado"

PORT="$(tr '\0' '\n' < "/proc/$NPID/environ" | grep '^PORT=' | cut -d= -f2)"
TOKEN="$(tr '\0' '\n' < "/proc/$NPID/environ" | grep '^SQUADIA_SESSION_TOKEN=' | cut -d= -f2)"
[ -n "$PORT" ] && [ ${#TOKEN} -ge 32 ] || fail "PORT/TOKEN ausentes no ambiente do servidor"

echo "2. Aguardando healthcheck em 127.0.0.1:$PORT..."
CODE=000
for _ in $(seq 1 60); do
  sleep 1
  CODE="$(curl -s -m 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)"
  [ "$CODE" = "200" ] && break
done
[ "$CODE" = "200" ] || fail "healthcheck não respondeu 200 (último: $CODE)"

BASE="http://127.0.0.1:$PORT/api/squadia"
AUTH=(-H "x-squadia-token: $TOKEN")

echo "3. Autenticação de sessão..."
[ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' "$BASE/state")" = "401" ] || fail "state sem token deveria ser 401"
[ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' "${AUTH[@]}" "$BASE/state")" = "200" ] || fail "state com token deveria ser 200"

echo "4. Leads e integrações..."
[ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' -X POST "${AUTH[@]}" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke E2E","phone":"11999998888"}' "$BASE/leads")" = "201" ] || fail "criação de lead falhou"
[ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' -X POST "${AUTH[@]}" -H 'Content-Type: application/json' \
  -d '{"provider":"meta","values":{"accessToken":"e2e-secret-token-value","adAccountId":"123"}}' \
  "$BASE/integrations")" = "200" ] || fail "salvar integração falhou"

DIAG="$(curl -s -m 3 "${AUTH[@]}" "$BASE/diagnostics")"
echo "$DIAG" | grep -q '"encryptionEnabled":true' || fail "cifragem não está ativa"
echo "$DIAG" | grep -q '"envSyncEnabled":false' || fail "espelho .env deveria estar desativado por padrão"

DATA_DIR="$XDG_DATA_HOME/com.squadia.desktop"
INTEGRATIONS_FILE="$(find "$DATA_DIR" -name 'squadia-integrations.json' -type f 2>/dev/null | head -1)"
[ -n "$INTEGRATIONS_FILE" ] || fail "squadia-integrations.json não encontrado em $DATA_DIR"
grep -q '"enc:v1:' "$INTEGRATIONS_FILE" || fail "segredo não foi cifrado em disco"
if grep -q 'e2e-secret-token-value' "$INTEGRATIONS_FILE"; then
  fail "segredo encontrado em texto plano"
fi
[ -z "$(find "$DATA_DIR" -name .env -type f)" ] || fail "arquivo .env em texto plano foi criado"
if [ -f "$DATA_DIR/master.key" ]; then
  echo "   chave mestra em arquivo 0600 (keyring indisponível neste ambiente)"
else
  echo "   chave mestra no keyring do SO"
fi

echo "5. Webview carregando /squadia..."
for _ in $(seq 1 60); do
  sleep 1
  grep -q "GET /state 200" "$TMP/app.log" && grep -q "GET /squadia 200" "$TMP/app.log" && break
done
grep -q "GET /state 200" "$TMP/app.log" || fail "UI não chamou /api/squadia/state"
grep -q "GET /squadia 200" "$TMP/app.log" || fail "página /squadia não foi servida"
[ -f "$DATA_DIR/.squadia-seeded-v1" ] || fail "seed inicial (empresa/agentes/skills) não concluiu"

echo "6. Single-instance..."
START="$(date +%s)"
set +e
timeout 12 "$BIN" > "$TMP/app2.log" 2>&1
SECOND_RC=$?
set -e
ELAPSED=$(( $(date +%s) - START ))
[ "$SECOND_RC" = "0" ] || fail "segunda instância retornou $SECOND_RC"
[ "$ELAPSED" -le 5 ] || fail "segunda instância demorou ${ELAPSED}s para encerrar"

echo "7. Shutdown gracioso (SIGTERM)..."
kill -TERM "$REAL_APP"
for _ in $(seq 1 15); do
  sleep 1
  kill -0 "$REAL_APP" 2>/dev/null || break
done
kill -0 "$REAL_APP" 2>/dev/null && fail "app não encerrou após SIGTERM"
for _ in $(seq 1 15); do
  sleep 1
  kill -0 "$NPID" 2>/dev/null || break
done
kill -0 "$NPID" 2>/dev/null && fail "servidor Node continuou rodando após fechar o app"
APP=""
REAL_APP=""
NPID=""

echo "PASS: e2e headless concluído com sucesso"
