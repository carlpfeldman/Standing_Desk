#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node bin/deskctl.js preset 1
