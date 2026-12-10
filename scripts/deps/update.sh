#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

pnpm --recursive update --latest '!typescript' "$@"
pnpm dedupe
