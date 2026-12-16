#!/usr/bin/env bash
# macOS launcher: loads the API keys from an env file, starts the MCP gateway, then shows a menu.
#   1) List all tools   2) Kill server
# Usage:  bash run-gateway.sh
set -u
cd "$(dirname "$0")"

# ---- API keys: loaded from test-local-api/.env.test.local.api (lines of the form VAR_NAME=VAR_VALUE) ----
# The path is relative to the project root, where this script lives.
# The variable names must match the ${...} placeholders in your config file.
# Enter each value exactly as the API expects it in X-Api-Key, e.g. API_A_KEY=Bearer sk_live_...
# Values are read as plain text (no shell expansion), so $, spaces and quotes inside a key are safe.
# Blank lines and lines starting with # are ignored. Surrounding "..." or '...' are removed.
#
# MCP_API_KEY (required): the REAL mcpk_... key this script sends to the gateway as
#   Authorization: Bearer ${MCP_API_KEY}
# The gateway itself only holds its SHA-256 hash (MCP_APIKEY_..._SHA256), never the real key.
ENV_FILE="${ENV_FILE:-test-local-api/.env.test.local.api}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Env file not found: $ENV_FILE"
  echo "Create it with lines like:  API_A_KEY=your-key"
  echo "                            MCP_API_KEY=mcpk_..."
  exit 1
fi

dq='^"(.*)"$'
sq="^'(.*)'\$"
loaded=()
while IFS= read -r line || [[ -n "$line" ]]; do
  line="${line%$'\r'}"                                   # tolerate Windows line endings
  [[ -z "${line//[[:space:]]/}" || "$line" =~ ^[[:space:]]*# ]] && continue
  line="${line#"${line%%[![:space:]]*}"}"                # trim leading spaces
  line="${line#export }"                                 # allow "export VAR=value"
  [[ "$line" == *=* ]] || { echo "Skipping invalid line in $ENV_FILE (no '=')"; continue; }
  key="${line%%=*}"
  value="${line#*=}"
  key="${key//[[:space:]]/}"
  if [[ ! "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    echo "Skipping invalid variable name in $ENV_FILE: $key"
    continue
  fi
  if [[ "$value" =~ $dq ]]; then value="${BASH_REMATCH[1]}"
  elif [[ "$value" =~ $sq ]]; then value="${BASH_REMATCH[1]}"
  fi
  export "$key=$value"
  loaded+=("$key")
done < "$ENV_FILE"

if [[ ${#loaded[@]} -eq 0 ]]; then
  echo "No variables found in $ENV_FILE"
  exit 1
fi
echo "Loaded from $ENV_FILE: ${loaded[*]}"

# ---- the gateway's own API key (sent as a Bearer token) ----
MCP_API_KEY="${MCP_API_KEY:-}"
MCP_API_KEY="${MCP_API_KEY#"${MCP_API_KEY%%[![:space:]]*}"}"   # trim leading spaces
MCP_API_KEY="${MCP_API_KEY%"${MCP_API_KEY##*[![:space:]]}"}"   # trim trailing spaces
if [[ -z "$MCP_API_KEY" ]]; then
  echo "MCP_API_KEY is not set in $ENV_FILE (use the real mcpk_... key, not the SHA-256 hash)."
  exit 1
fi
if [[ "$MCP_API_KEY" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "MCP_API_KEY looks like a SHA-256 hash. The client needs the real mcpk_... key."
  exit 1
fi
export MCP_API_KEY

export CONFIG_PATH="${CONFIG_PATH:-test-local-api/config.local.json}"
MCP_PORT="${MCP_PORT:-4000}"   # must match "port" in the config file
LOG="${TMPDIR:-/tmp}/mcp-gateway.log"

if nc -z localhost "$MCP_PORT" 2>/dev/null; then
  echo "Port $MCP_PORT is already in use. Stop the other process first."
  exit 1
fi

SERVER_PID=""

stop_server() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill -TERM -- "-$SERVER_PID" 2>/dev/null || kill -TERM "$SERVER_PID" 2>/dev/null
    sleep 1
    kill -KILL -- "-$SERVER_PID" 2>/dev/null || true
  fi
  # safety net: anything still listening on the gateway port
  if command -v lsof >/dev/null 2>&1; then
    local pids
    pids="$(lsof -ti :"$MCP_PORT" 2>/dev/null || true)"
    [[ -n "$pids" ]] && kill $pids 2>/dev/null
  fi
  SERVER_PID=""
}
trap stop_server EXIT          # also runs on Ctrl+C so nothing is left running
trap 'echo; exit 130' INT TERM

# ---- launch (own process group, so the whole npm/tsx tree can be stopped) ----
echo "Starting MCP gateway with $CONFIG_PATH (log: $LOG) ..."
set -m
npm run dev </dev/null >"$LOG" 2>&1 &   # </dev/null: tsx watch must not read the menu input
SERVER_PID=$!
set +m

for _ in $(seq 1 60); do
  nc -z localhost "$MCP_PORT" 2>/dev/null && break
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "Server exited during startup:"; cat "$LOG"; exit 1
  fi
  sleep 0.5
done
if ! nc -z localhost "$MCP_PORT" 2>/dev/null; then
  echo "Timed out waiting for port $MCP_PORT. Log:"; cat "$LOG"; exit 1
fi
grep -E 'registry|listening' "$LOG"

# ---- pretty printing (jq, else python3, else raw) ----
pretty() {
  if command -v jq >/dev/null 2>&1; then jq .
  elif command -v python3 >/dev/null 2>&1; then python3 -m json.tool
  else cat
  fi
}

list_tools() {
  local tmp code
  tmp="$(mktemp)"
  code="$(curl -s -o "$tmp" -w '%{http_code}' "http://localhost:$MCP_PORT/mcp" \
    -H "Authorization: Bearer ${MCP_API_KEY}" \
    -H 'content-type: application/json' \
    -H 'accept: application/json, text/event-stream' \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')" || {
    echo "Could not reach the gateway on port $MCP_PORT."; rm -f "$tmp"; return
  }
  echo "HTTP $code"
  if [[ "$code" == "401" || "$code" == "403" ]]; then
    echo "The gateway rejected the key. Check that sha256 of MCP_API_KEY matches the stored hash:"
    echo "  printf '%s' \"\$MCP_API_KEY\" | shasum -a 256"
  fi
  if grep -q '^data: ' "$tmp"; then   # Streamable HTTP answers as an SSE "data:" line
    sed -n 's/^data: //p' "$tmp" | pretty
  else
    pretty < "$tmp" || cat "$tmp"
  fi
  rm -f "$tmp"
}

# ---- menu ----
while true; do
  echo
  echo "1) List all tools"
  echo "2) Kill server"
  read -r -p "Choose [1-2]: " choice || choice=2
  case "$choice" in
    1) list_tools ;;
    2)
      stop_server
      echo "Server stopped."
      exit 0
      ;;
    *) echo "Invalid choice." ;;
  esac
done