#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

PID_FILE="$DIR/sushi.pid"
LOG_FILE="$DIR/sushi.log"

# Stop any previous 24/7 loop
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "${OLD_PID:-}" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    pkill -TERM -P "$OLD_PID" 2>/dev/null || true
    kill -TERM "$OLD_PID" 2>/dev/null || true
    sleep 1
  fi
  rm -f "$PID_FILE"
fi

# Prevent Android CPU sleep if available
if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock 2>/dev/null || true
fi

# Detached auto-restart loop
nohup setsid bash -c '
  cd "'"$DIR"'"
  while true; do
    echo "[$(date "+%Y-%m-%d %H:%M:%S")] Starting Sushi..." >> "'"$LOG_FILE"'"
    node src/index.js >> "'"$LOG_FILE"'" 2>&1
    CODE=$?
    echo "[$(date "+%Y-%m-%d %H:%M:%S")] Sushi exited with code $CODE. Restarting in 5s..." >> "'"$LOG_FILE"'"
    sleep 5
  done
' </dev/null >/dev/null 2>&1 &

LOOP_PID=$!
echo "$LOOP_PID" > "$PID_FILE"
echo "Sushi 24/7 supervisor started (PID: $LOOP_PID)"
echo "Logs: $LOG_FILE"
