#!/bin/sh
# Starts Nirnay for a demo: mock agents (free, same result every time), agents slowed so people
# can watch them work, and a separate case store full of demo data. Your real cases are untouched.
# Run from the project root:  sh .claude/skills/nirnay-demo/scripts/start-demo.sh [port] [delay-ms]
PORT="${1:-8787}"
DELAY="${2:-1500}"
STORE="data/demo-store"

if [ ! -f package.json ] || [ ! -d packs ]; then
  echo "Run this from the Nirnay project root (the folder with package.json and packs/)."; exit 1
fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Node.js 22 or newer is needed (found: $(node -v 2>/dev/null || echo none)). Install it from https://nodejs.org"; exit 1
fi
if [ ! -d node_modules ]; then
  echo "Installing packages (once)..."; npm install --silent || exit 1
fi
if lsof -ti:"$PORT" >/dev/null 2>&1; then
  echo "Port $PORT is in use (probably another Nirnay server). Stop it, or pass another port: start-demo.sh 8788"; exit 1
fi
if [ -z "$(ls "$STORE" 2>/dev/null)" ]; then
  echo "Loading demo data into $STORE..."
  STORE_DIR="$STORE" npm run -s demo:seed || exit 1
fi
echo "Starting the demo on http://localhost:$PORT (mock agents, ${DELAY} ms per agent step). Ctrl-C stops it."
HARNESS_MOCK=1 HARNESS_MOCK_DELAY_MS="$DELAY" STORE_DIR="$STORE" PORT="$PORT" exec npm run -s server
