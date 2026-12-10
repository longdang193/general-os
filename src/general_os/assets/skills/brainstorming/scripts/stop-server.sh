#!/usr/bin/env bash
# Stop the brainstorm server without deleting its session directory
# Usage: stop-server.sh <screen_dir>
#
# Preserves session files. Refuses to signal a PID unless its command line
# identifies this exact server script and session directory.

SCREEN_DIR="$1"

if [[ -z "$SCREEN_DIR" ]]; then
  echo '{"error": "Usage: stop-server.sh <screen_dir>"}'
  exit 1
fi
if [[ ! -d "$SCREEN_DIR" || -L "$SCREEN_DIR" ]]; then
  echo '{"status": "blocked", "error": "session directory missing or symlinked"}'
  exit 1
fi
SCREEN_DIR="$(cd -P -- "$SCREEN_DIR" && pwd)"
PID_FILE="${SCREEN_DIR}/.server.pid"

if [[ -f "$PID_FILE" ]]; then
  pid=$(cat "$PID_FILE")
  if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    echo '{"status": "blocked", "error": "invalid process identity"}'
    exit 1
  fi

  if ! kill -0 "$pid" 2>/dev/null; then
    echo '{"status": "not_running", "session_files": "preserved"}'
    exit 0
  fi

  process_info=$(ps eww -p "$pid" -o args= 2>/dev/null || true)
  if [[ "$process_info" != *"node server.cjs"* || "$process_info" != *"BRAINSTORM_DIR=$SCREEN_DIR"* ]]; then
    echo '{"status": "blocked", "error": "process identity does not match this session"}'
    exit 1
  fi

  # Try to stop gracefully, fallback to force if still alive
  kill "$pid" 2>/dev/null || true

  # Wait for graceful shutdown (up to ~2s)
  for i in {1..20}; do
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 0.1
  done

  # If still running, escalate to SIGKILL
  if kill -0 "$pid" 2>/dev/null; then
    echo '{"status": "blocked", "error": "owned process did not stop gracefully; manual inspection required"}'
    exit 1
  fi

  echo '{"status": "stopped", "session_files": "preserved"}'
else
  echo '{"status": "not_running"}'
fi
