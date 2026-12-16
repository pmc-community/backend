#!/usr/bin/env bash

# macOS MCP Gateway development launcher
#
# Opens 3 Terminal windows:
#   1. CRM mock API
#   2. Billing mock API
#   3. MCP gateway
#
# Terminal menu (every request sends "Authorization: Bearer ${MCP_API_KEY}"):
#   1. List tools
#   2. Billing Tool
#   3. Close all       - stops the servers, then closes the 3 Terminal windows
#   4. Force kill all  - SIGKILLs servers + anything left on their ports/TTYs,
#                        then force-closes the 3 Terminal windows
#
# MCP_API_KEY is the REAL gateway key (mcpk_...), not its SHA-256 hash. It is read from the
# environment, or from test-mock-api/.env.test.mock (override with ENV_FILE=...), as a line:
#   MCP_API_KEY=mcpk_...
#
# Run from project root:
#   chmod +x test.mock.sh
#   ./test.mock.sh

set -euo pipefail

DIR="$PWD"
TMP_DIR="$(mktemp -d)"
PID_DIR="$TMP_DIR/pids"
LAUNCH_DIR="$TMP_DIR/launchers"
WINDOW_TAG="MCPDEV_${$}"

SERVICES=(crm billing gateway)
SERVER_PORTS=(4000 4001 4002)

MCP_URL="http://localhost:4000/mcp"
ENV_FILE="${ENV_FILE:-test-mock-api/.env.test.mock}"

FORCE_MODE=0
CLEANUP_DONE=0

mkdir -p "$PID_DIR" "$LAUNCH_DIR"

# --------------------------------------------------
# Gateway API key (sent as a Bearer token)
# --------------------------------------------------

# Loads VAR_NAME=VAR_VALUE lines as plain text (no shell expansion).
# Blank lines and lines starting with # are ignored. Surrounding "..." or '...' are removed.
# Unquoted values are trimmed, so a stray trailing space cannot break a key.
load_env_file() {
    local file="$1" line key value
    local dq='^"(.*)"$'
    local sq="^'(.*)'\$"

    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%$'\r'}"                                   # tolerate Windows line endings
        if [[ -z "${line//[[:space:]]/}" || "$line" =~ ^[[:space:]]*# ]]; then
            continue
        fi
        line="${line#"${line%%[![:space:]]*}"}"                # trim leading spaces
        line="${line#export }"                                 # allow "export VAR=value"
        if [[ "$line" != *=* ]]; then
            echo "Skipping invalid line in $file (no '=')"
            continue
        fi
        key="${line%%=*}"
        value="${line#*=}"
        key="${key//[[:space:]]/}"
        if [[ ! "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
            echo "Skipping invalid variable name in $file: $key"
            continue
        fi
        value="${value#"${value%%[![:space:]]*}"}"             # trim leading spaces
        value="${value%"${value##*[![:space:]]}"}"             # trim trailing spaces
        if [[ "$value" =~ $dq ]]; then value="${BASH_REMATCH[1]}"
        elif [[ "$value" =~ $sq ]]; then value="${BASH_REMATCH[1]}"
        fi
        export "$key=$value"
    done < "$file"
}

if [[ -f "$ENV_FILE" ]]; then
    load_env_file "$ENV_FILE"
    echo "Loaded environment from $ENV_FILE"
fi

MCP_API_KEY="${MCP_API_KEY:-}"
MCP_API_KEY="${MCP_API_KEY#"${MCP_API_KEY%%[![:space:]]*}"}"   # trim leading spaces
MCP_API_KEY="${MCP_API_KEY%"${MCP_API_KEY##*[![:space:]]}"}"   # trim trailing spaces

if [[ -z "$MCP_API_KEY" ]]; then
    echo "MCP_API_KEY is not set."
    echo "Add  MCP_API_KEY=mcpk_...  to $ENV_FILE or export it in your shell."
    echo "(Use the real mcpk_... key, not the SHA-256 hash.)"
    exit 1
fi

if [[ "$MCP_API_KEY" =~ ^[0-9a-fA-F]{64}$ ]]; then
    echo "MCP_API_KEY looks like a SHA-256 hash. The client needs the real mcpk_... key."
    exit 1
fi

AUTH_HEADER="Authorization: Bearer ${MCP_API_KEY}"

# --------------------------------------------------
# Process helpers
# --------------------------------------------------

# Prints the content of a PID/TTY file, or nothing if it doesn't exist.
read_file() {
    if [[ -f "$1" ]]; then
        cat "$1"
    fi
}

# Sends a signal (default TERM) to a process and all its descendants.
stop_process_tree() {
    local pid="$1"
    local signal="${2:-TERM}"
    local child

    for child in $(pgrep -P "$pid" 2>/dev/null || true); do
        stop_process_tree "$child" "$signal"
    done

    kill "-$signal" "$pid" 2>/dev/null || true
}

# Sends a signal (default TERM) to the servers and the launcher shells.
stop_servers() {
    local signal="${1:-TERM}"
    local service pid

    # 1. Server processes and descendants.
    for service in "${SERVICES[@]}"; do
        pid="$(read_file "$PID_DIR/$service.pid")"

        if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
            stop_process_tree "$pid" "$signal"
        fi
    done

    # 2. Launcher shells.
    for service in "${SERVICES[@]}"; do
        pid="$(read_file "$PID_DIR/$service.shell")"

        if [[ -n "$pid" ]]; then
            kill "-$signal" "$pid" 2>/dev/null || true
        fi
    done
}

# Returns 0 if any server process is still alive or any port is still in use.
servers_alive() {
    local service pid port

    for service in "${SERVICES[@]}"; do
        pid="$(read_file "$PID_DIR/$service.pid")"

        if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
            return 0
        fi
    done

    for port in "${SERVER_PORTS[@]}"; do
        if lsof -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
            return 0
        fi
    done

    return 1
}

# Waits up to N seconds (default 5) for the servers to exit.
# Returns 0 if they exited, 1 on timeout.
wait_for_servers_exit() {
    local timeout="${1:-5}"
    local i

    for ((i = 0; i < timeout * 2; i++)); do
        if ! servers_alive; then
            return 0
        fi
        sleep 0.5
    done

    return 1
}

# --------------------------------------------------
# Terminal window helpers
# --------------------------------------------------

# Closes ONLY the Terminal windows created by this script.
# Windows are matched by TTY (reliable, recorded by each launcher) and,
# as a fallback, by the window title tag.
close_terminal_windows() {
    local tty_list=","
    local f

    for f in "$PID_DIR"/*.tty; do
        [[ -f "$f" ]] || continue
        tty_list+="$(cat "$f"),"
    done

    osascript - "${WINDOW_TAG}-" "$tty_list" <<'APPLESCRIPT' 2>/dev/null || true
on run argv
    set windowTag to item 1 of argv
    set ttyList to item 2 of argv

    tell application "Terminal"
        -- Collect IDs first: closing windows while iterating shifts indexes.
        set windowIds to id of every window

        repeat with windowId in windowIds
            try
                set w to window id (contents of windowId)
                set matched to false

                -- Match by TTY
                repeat with t in (every tab of w)
                    if ttyList contains ("," & (tty of t) & ",") then
                        set matched to true
                    end if
                end repeat

                -- Fallback: match by window title tag
                if (name of w) contains windowTag then
                    set matched to true
                end if

                if matched then
                    close w saving no
                end if
            end try
        end repeat
    end tell
end run
APPLESCRIPT
}

# SIGKILLs everything this script started, then closes the windows.
force_kill_all() {
    local f t pid port

    echo "Force killing all servers..."

    # 1. SIGKILL server process trees and launcher shells.
    stop_servers KILL

    # 2. SIGKILL anything still attached to our Terminal windows.
    for f in "$PID_DIR"/*.tty; do
        [[ -f "$f" ]] || continue

        t="$(cat "$f")"
        t="${t#/dev/}"

        if [[ -n "$t" ]]; then
            pkill -KILL -t "$t" 2>/dev/null || true
        fi
    done

    # 3. SIGKILL anything still listening on the server ports.
    for port in "${SERVER_PORTS[@]}"; do
        for pid in $(lsof -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true); do
            kill -KILL "$pid" 2>/dev/null || true
        done
    done

    sleep 1

    echo "Closing Terminal windows..."
    close_terminal_windows
}

# --------------------------------------------------
# Cleanup (runs on exit, Ctrl+C, option 3 and option 4)
# --------------------------------------------------

cleanup() {
    # Run only once.
    if [[ "$CLEANUP_DONE" == "1" ]]; then
        return
    fi
    CLEANUP_DONE=1

    echo

    if [[ "$FORCE_MODE" == "1" ]]; then
        force_kill_all
    else
        echo "Stopping servers..."
        stop_servers TERM

        if ! wait_for_servers_exit 5; then
            echo "Warning: some processes did not stop in time."
        fi

        echo "Closing Terminal windows..."
        close_terminal_windows
    fi

    # Remove temporary launchers and PID files.
    rm -rf "$TMP_DIR"

    echo "Cleanup completed."
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# --------------------------------------------------
# Open Terminal window
# --------------------------------------------------

open_terminal() {
    local service="$1"
    local command="$2"
    local launcher="$LAUNCH_DIR/$service.command"
    local title="$WINDOW_TAG-$service"

    cat > "$launcher" <<EOF
#!/bin/bash

echo \$\$ > "$PID_DIR/$service.shell"
tty > "$PID_DIR/$service.tty"

printf '\\033]0;$title\\007'

cd "$DIR" || exit 1

$command

exit
EOF

    chmod +x "$launcher"

    echo "Opening $service Terminal..."

    open -a Terminal "$launcher"

    sleep 0.5
}

# --------------------------------------------------
# 1. CRM mock API
# --------------------------------------------------

open_terminal crm "
node test-mock-api/mock-api.mjs crm 4001 &
echo \$! > '$PID_DIR/crm.pid'
wait \$!
"

# --------------------------------------------------
# 2. Billing mock API
# --------------------------------------------------

open_terminal billing "
node test-mock-api/mock-api.mjs billing 4002 &
echo \$! > '$PID_DIR/billing.pid'
wait \$!
"

# --------------------------------------------------
# 3. MCP gateway
# --------------------------------------------------

open_terminal gateway "
until nc -z localhost 4001 && nc -z localhost 4002; do
    sleep 0.5
done

CONFIG_PATH=test-mock-api/config.local.json npm run dev &
echo \$! > '$PID_DIR/gateway.pid'
wait \$!
"

# --------------------------------------------------
# Wait for gateway
# --------------------------------------------------

echo
echo "Waiting for MCP gateway..."

until nc -z localhost 4000; do
    sleep 0.5
done

sleep 1

echo
echo "MCP gateway is ready."

# --------------------------------------------------
# Pretty JSON output
# --------------------------------------------------

# Reads a curl response on stdin and prints it as pretty JSON.
# - Keeps the HTTP headers (when curl -i is used) unchanged.
# - Extracts the JSON from the "data:" line of the event-stream reply.
# - Uses jq, else python3; falls back to the raw text if neither can parse it.
pretty_json() {
    local raw body
    local sep=$'\r\n\r\n'

    raw="$(cat)"

    if [[ "$raw" == HTTP/* && "$raw" == *"$sep"* ]]; then
        printf '%s\n\n' "${raw%%"$sep"*}"
        body="${raw#*"$sep"}"
    else
        body="$raw"
    fi

    if grep -q '^data: ' <<< "$body"; then
        body="$(sed -n 's/^data: //p' <<< "$body")"
    fi

    if command -v jq >/dev/null 2>&1; then
        printf '%s\n' "$body" | jq . 2>/dev/null || printf '%s\n' "$body"
    elif command -v python3 >/dev/null 2>&1; then
        printf '%s\n' "$body" | python3 -m json.tool 2>/dev/null || printf '%s\n' "$body"
    else
        printf '%s\n' "$body"
    fi
}

# --------------------------------------------------
# Interactive menu
# --------------------------------------------------

while true; do

    echo
    echo "======================================"
    echo "              MCP GATEWAY"
    echo "======================================"
    echo
    echo "  1. List tools"
    echo "  2. Billing Tool"
    echo "  3. Close all"
    echo "  4. Force kill all"
    echo
    echo "======================================"

    read -r -p "Select an option [1-4]: " OPTION

    echo

    case "$OPTION" in

        # ------------------------------------------
        # List tools
        # ------------------------------------------

        1)
            echo "========== AVAILABLE TOOLS =========="
            echo

            curl -i -s "$MCP_URL" \
                -H "$AUTH_HEADER" \
                -H 'content-type: application/json' \
                -H 'accept: application/json, text/event-stream' \
                -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
                | pretty_json \
                || echo "ERROR: List tools request failed."

            echo
            echo "(HTTP 401/403 above: MCP_API_KEY does not match the gateway's stored SHA-256.)"
            echo
            ;;

        # ------------------------------------------
        # Billing tool
        # ------------------------------------------

        2)
            echo "========== BILLING TOOL ============="
            echo

            curl -s "$MCP_URL" \
                -H "$AUTH_HEADER" \
                -H 'content-type: application/json' \
                -H 'accept: application/json, text/event-stream' \
                -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"billing__get_customer","arguments":{"id":"42"}}}' \
                | pretty_json \
                || echo "ERROR: Billing tool request failed."

            echo
            ;;

        # ------------------------------------------
        # Close all (graceful)
        # ------------------------------------------

        3)
            echo "Closing all servers and Terminal windows..."

            stop_servers TERM

            if wait_for_servers_exit 5; then
                # Servers are down: the EXIT trap closes the windows.
                break
            fi

            echo "Some processes are still running."
            echo "Use option 4 (Force kill all) to kill them."
            ;;

        # ------------------------------------------
        # Force kill all
        # ------------------------------------------

        4)
            echo "Force killing everything..."
            FORCE_MODE=1
            break
            ;;

        *)
            echo "Invalid option. Select 1, 2, 3 or 4."
            ;;

    esac

done