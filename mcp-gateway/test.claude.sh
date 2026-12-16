#!/usr/bin/env bash
# Runs test/llm-client.mjs: Claude gets the gateway's tools and decides which to call.
#   1) Input prompt   2) Exit
# Usage:  bash run-llm-client.sh      (the gateway must already be running)
set -u
cd "$(dirname "$0")"

# ---- ANTHROPIC_API_KEY: loaded from test-llm/.env.llm.api.keys (lines of the form VAR_NAME=VAR_VALUE) ----
# The path is relative to the project root, where this script lives.
# Values are read as plain text (no shell expansion). Blank lines and lines starting with # are ignored.
ENV_FILE="${ENV_FILE:-test-llm/.env.llm.api.keys}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Env file not found: $ENV_FILE"
  echo "Create it with a line like:  ANTHROPIC_API_KEY=sk-ant-..."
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

echo "Loaded from $ENV_FILE: ${loaded[*]:-none}"
if [[ -z "${ANTHROPIC_API_KEY:-}" ]]; then
  echo "ANTHROPIC_API_KEY is not set in $ENV_FILE"
  exit 1
fi

# ---- 1. install the SDK used by test/llm-client.mjs ----
echo "Installing @anthropic-ai/sdk ..."
npm i -D @anthropic-ai/sdk || { echo "npm install failed."; exit 1; }

MCP_PORT="${MCP_PORT:-4000}"   # only used for the "is the gateway running?" check below

# ---- menu ----
while true; do
  echo
  echo "1) Input prompt"
  echo "2) Exit"
  read -r -p "Choose [1-2]: " choice || choice=2
  case "$choice" in
    1)
      if [[ -z "${MCP_URL:-}" ]] && ! nc -z localhost "$MCP_PORT" 2>/dev/null; then
        echo ""
        echo "========================================================================================================="
        echo "The mcp-gateway is not running on port $MCP_PORT. Start it first (bash test.local.sh or ./test.local.sh)."
        echo "========================================================================================================="
        continue
      fi
      read -r -p "Prompt: " prompt || prompt=""
      if [[ -z "${prompt//[[:space:]]/}" ]]; then
        echo "Empty prompt, nothing sent."
        continue
      fi
      echo
      node test-llm/llm-client-claude.mjs "$prompt" || echo "The request failed (exit code $?)."
      ;;
    2)
      echo "Bye."
      exit 0
      ;;
    *) echo "Invalid choice." ;;
  esac
done