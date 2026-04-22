# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project does

A Node.js/Express HTTP bridge that controls a Bluetooth LINAK standing desk on macOS. It exposes a local REST API on `127.0.0.1:3976` so Stream Deck buttons (or any shell script) can trigger desk movements without needing BLE access themselves.

## Commands

```bash
npm install          # install dependencies
npm start            # start the HTTP server (requires .env with BLE config)
npm run discover     # scan nearby BLE devices and print services/characteristics
npm run lint         # syntax-check all JS files (node --check, no test framework)

# Control the desk (server must be running)
node bin/deskctl.js up
node bin/deskctl.js down
node bin/deskctl.js stop
node bin/deskctl.js sit
node bin/deskctl.js stand
node bin/deskctl.js preset 1
node bin/deskctl.js preset 2
```

There is no test suite. The lint script only checks for syntax errors.

## Setup

Copy `.env.example` to `.env` and fill in the BLE identifiers for your desk. Workflow to find them:

1. `npm run discover` — scans BLE and prints service + characteristic UUIDs per device
2. Populate `LINAK_SERVICE_UUID`, `LINAK_COMMAND_CHAR_UUID`, `LINAK_CMD_UP/DOWN/STOP` in `.env`
3. `npm start`, then `node bin/deskctl.js up` / `stop` to verify

Required `.env` vars (no defaults): `LINAK_SERVICE_UUID`, `LINAK_COMMAND_CHAR_UUID`, `LINAK_CMD_UP`, `LINAK_CMD_DOWN`, `LINAK_CMD_STOP`.

## Architecture

The project is **macOS-only** in production. The active BLE backend is `src/mac-controller.js`, which spawns `swift/DeskBLEDaemon.swift` as a long-lived subprocess using `xcrun swift`. The daemon owns the CoreBluetooth connection and communicates with Node over a line-based stdin/stdout protocol:

- Node → daemon: `CMD <hex>\n` (write a BLE characteristic value), `PING`
- Daemon → Node: `##READY` (connected and ready), `##OK <hex>`, `##ERR <message>`, `##LOG <text>`, `##PONG`

`LinakDeskController` in `mac-controller.js` serialises all commands through a promise chain (`commandChain`) so they run one at a time. It starts the daemon lazily on the first command.

`src/server.js` wraps the controller with Express routes. It handles two cross-cutting concerns independently of the controller:

- **Safety auto-stop**: a `setTimeout` fires `hardStop()` after `LINAK_SAFETY_STOP_SECONDS` if the desk is in continuous move mode (up/down).
- **Timed macros**: `sit` and `stand` fall back to a pulse loop (`runTimedMove`) when preset bytes are not configured. The loop repeatedly sends up/down for `LINAK_MACRO_SIT/STAND_SECONDS`, sleeping `LINAK_MACRO_PULSE_MS` between pulses, then calls `hardStop()`.

`src/index.js` wires config → controller → server and starts listening.

`bin/deskctl.js` is a thin CLI that POSTs to the running server. It does not talk to BLE directly.

`src/linak-controller.js` is an older noble-based controller (uses `@abandonware/noble`). It is **not imported by the current server** but is kept in the repo alongside `src/discover.js`, which also uses noble for the BLE scan helper.

## Key conventions

- **ESM throughout** (`"type": "module"` in package.json). Use `import`/`export`, not `require`.
- All BLE UUIDs are normalised to lowercase hex with no dashes before comparison (`cleanUuid` in `config.js`, `normalize` in controllers).
- Command payloads in `.env` are raw hex strings (e.g. `4700`); `parseHexBytes` in `config.js` converts them to `Buffer` at startup.
- The daemon writes to stdout with `fflush(stdout)` after every line — required because Swift buffers stdout by default.
- `hardStop()` sends stop twice with a 120 ms gap; this is intentional to ensure the desk halts.
