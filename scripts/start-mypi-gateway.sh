#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

echo "Running hardened MyPiAgent startup self-check..."
node packages/mypi-gateway/dist/cli.js self-check

echo "Starting hardened MyPiAgent gateway..."
exec node packages/mypi-gateway/dist/cli.js run
