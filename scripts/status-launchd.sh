#!/usr/bin/env bash
set -euo pipefail

LABEL="com.carlfeldman.linak-bridge"
launchctl print "gui/$(id -u)/${LABEL}" || true
