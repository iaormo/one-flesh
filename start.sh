#!/usr/bin/env bash
# Start the One Flesh PWA on a local server.
# Run from inside the web/ folder, or run by full path.

set -e

# cd into this script's directory so the server serves the web/ files
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

PORT="${PORT:-8000}"

# Try to find a free port if 8000 is busy
while lsof -i ":$PORT" >/dev/null 2>&1; do
  PORT=$((PORT + 1))
done

URL="http://localhost:$PORT/"

echo ""
echo "  One Flesh PWA"
echo "  Serving from: $DIR"
echo "  Open in browser: $URL"
echo ""
echo "  Press Ctrl+C to stop."
echo ""

# Open the browser automatically on macOS
if command -v open >/dev/null 2>&1; then
  ( sleep 1 && open "$URL" ) &
fi

# Start the Python static server
exec python3 -m http.server "$PORT"
