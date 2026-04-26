# LINAK + Stream Deck Bridge (macOS CoreBluetooth)

This app lets you control a Bluetooth LINAK standing desk from local commands and hook those commands to Stream Deck buttons.

## Architecture

- Node/Express local API on `127.0.0.1:3976` (configurable for LAN access)
- Native macOS BLE helper at `swift/DeskBLEHelper.swift` (CoreBluetooth)
- Stream Deck triggers API through `deskctl` and scripts
- Mobile-friendly web UI served at `GET /`

## Install

```bash
cd /Users/carlfeldman/Documents/new-project
npm install
cp .env.example .env
```

## Key `.env` values

```dotenv
PORT=3976
LINAK_DEVICE_NAME=Desk 4801
LINAK_APPLE_PERIPHERAL_UUID=53B90408-5860-20C0-DFCF-1848DD1ED67D
LINAK_SERVICE_UUID=99fa0001338a10248a49009c0215f78a
LINAK_COMMAND_CHAR_UUID=99fa0002338a10248a49009c0215f78a
LINAK_NOTIFY_CHAR_UUID=99fa0003338a10248a49009c0215f78a
LINAK_SWIFT_HELPER=swift/DeskBLEHelper.swift
LINAK_COMMAND_TIMEOUT_SEC=25
LINAK_SAFETY_STOP_SECONDS=15
LINAK_SIT_PRESET=1
LINAK_STAND_PRESET=2
LINAK_MACRO_SIT_SECONDS=8.5
LINAK_MACRO_STAND_SECONDS=8.5
LINAK_CMD_UP=4700
LINAK_CMD_DOWN=4600
LINAK_CMD_STOP=ff00
LINAK_CMD_PRESET1=
LINAK_CMD_PRESET2=
```

## Sit/Stand behavior

- If `LINAK_CMD_PRESET1/2` are configured, `/move/sit` and `/move/stand` use presets.
- If preset bytes are missing, app falls back to timed macro:
  - `sit` => `down` for `LINAK_MACRO_SIT_SECONDS`, then `stop`
  - `stand` => `up` for `LINAK_MACRO_STAND_SECONDS`, then `stop`

Tune those timing values until they land at your preferred heights.

## Run

Terminal A:

```bash
cd /Users/carlfeldman/Documents/new-project
npm start
```

Terminal B:

```bash
cd /Users/carlfeldman/Documents/new-project
node bin/deskctl.js up
node bin/deskctl.js stop
node bin/deskctl.js sit
node bin/deskctl.js stand
```

## Mobile Access

To control the desk from your phone or tablet on the same WiFi network:

1. Find your Mac's local IP address: `ipconfig getifaddr en0`
2. In `.env`, set:
   ```dotenv
   BIND_HOST=0.0.0.0
   API_TOKEN=your-secret-token
   ```
3. Restart the server, then open `http://<mac-ip>:3976/?token=your-secret-token` on your phone.

The page shows Sit, Stand, Up, Down, and Stop buttons. The token is passed automatically for API calls made from the UI.

## API

- `GET /` — Mobile web UI
- `POST /move/up`
- `POST /move/down`
- `POST /move/stop`
- `POST /move/preset/1`
- `POST /move/preset/2`
- `POST /move/sit`
- `POST /move/stand`
- `GET /health`

When `API_TOKEN` is set, all `POST` endpoints require `Authorization: Bearer <token>`.

## Stream Deck shell commands

Use your plugin with commands like:

```bash
/Users/carlfeldman/.nvm/versions/node/v20.20.0/bin/node /Users/carlfeldman/Documents/new-project/bin/deskctl.js up
```

Replace `up` with `down`, `stop`, `sit`, `stand` as needed.

## Auto-start At Login (launchd)

Install and start:

```bash
cd /Users/carlfeldman/Documents/new-project
./scripts/install-launchd.sh
```

Status:

```bash
cd /Users/carlfeldman/Documents/new-project
./scripts/status-launchd.sh
```

Uninstall:

```bash
cd /Users/carlfeldman/Documents/new-project
./scripts/uninstall-launchd.sh
```
