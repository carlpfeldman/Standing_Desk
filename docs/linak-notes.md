# LINAK BLE Notes

This project intentionally keeps GATT UUIDs and command payloads configurable.

Why: LINAK Bluetooth desks can differ by control box/firmware.

## Quick workflow

1. Run `npm run discover`.
2. Capture service + characteristic UUIDs from the matched LINAK device.
3. Populate `.env` values.
4. Test with `node bin/deskctl.js up` / `stop`.
5. Once stable, wire to Stream Deck shortcuts.

## Safety

- Always configure and test `stop` first.
- Start with short movement taps.
- Keep physical desk clearance while testing.
