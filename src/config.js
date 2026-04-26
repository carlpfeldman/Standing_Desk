import dotenv from "dotenv";

dotenv.config();

function cleanUuid(value) {
  return value ? value.toLowerCase().replace(/-/g, "") : "";
}

function parseHexBytes(value) {
  if (!value) {
    return null;
  }
  const normalized = value.replace(/\s+/g, "").replace(/^0x/i, "");
  if (normalized.length % 2 !== 0 || /[^0-9a-f]/i.test(normalized)) {
    throw new Error(`Invalid hex payload: ${value}`);
  }
  return Buffer.from(normalized, "hex");
}

function parsePositiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    return fallback;
  }
  return Math.floor(n);
}

function parsePositiveNumber(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    return fallback;
  }
  return n;
}

export const config = {
  port: Number(process.env.PORT || 3976),
  bindHost: process.env.BIND_HOST || "127.0.0.1",
  apiToken: process.env.API_TOKEN || "",
  linak: {
    deviceName: process.env.LINAK_DEVICE_NAME || "LINAK",
    deviceMac: (process.env.LINAK_DEVICE_MAC || "").toLowerCase(),
    deviceId: (process.env.LINAK_DEVICE_ID || "").toLowerCase(),
    applePeripheralUuid: process.env.LINAK_APPLE_PERIPHERAL_UUID || "",
    serviceUuid: cleanUuid(process.env.LINAK_SERVICE_UUID || ""),
    commandCharUuid: cleanUuid(process.env.LINAK_COMMAND_CHAR_UUID || ""),
    commandCharUuidAlt: cleanUuid(process.env.LINAK_COMMAND_CHAR_UUID_ALT || ""),
    notifyCharUuid: cleanUuid(process.env.LINAK_NOTIFY_CHAR_UUID || ""),
    helperScriptPath: process.env.LINAK_SWIFT_HELPER || "swift/DeskBLEHelper.swift",
    daemonScriptPath: process.env.LINAK_SWIFT_DAEMON || "swift/DeskBLEDaemon.swift",
    commandTimeoutSec: parsePositiveInt(process.env.LINAK_COMMAND_TIMEOUT_SEC || "25", 25),
    safetyStopSeconds: parsePositiveInt(process.env.LINAK_SAFETY_STOP_SECONDS || "15", 15),
    sitPresetIndex: parsePositiveInt(process.env.LINAK_SIT_PRESET || "1", 1),
    standPresetIndex: parsePositiveInt(process.env.LINAK_STAND_PRESET || "2", 2),
    macroSitSeconds: parsePositiveNumber(process.env.LINAK_MACRO_SIT_SECONDS || "8.5", 8.5),
    macroStandSeconds: parsePositiveNumber(process.env.LINAK_MACRO_STAND_SECONDS || "8.5", 8.5),
    macroPulseMs: parsePositiveInt(process.env.LINAK_MACRO_PULSE_MS || "800", 800)
  },
  commands: {
    up: parseHexBytes(process.env.LINAK_CMD_UP || ""),
    down: parseHexBytes(process.env.LINAK_CMD_DOWN || ""),
    stop: parseHexBytes(process.env.LINAK_CMD_STOP || ""),
    preset1: parseHexBytes(process.env.LINAK_CMD_PRESET1 || ""),
    preset2: parseHexBytes(process.env.LINAK_CMD_PRESET2 || "")
  }
};

export function validateConfig() {
  const required = [
    ["LINAK_SERVICE_UUID", config.linak.serviceUuid],
    ["LINAK_COMMAND_CHAR_UUID", config.linak.commandCharUuid],
    ["LINAK_CMD_UP", config.commands.up],
    ["LINAK_CMD_DOWN", config.commands.down],
    ["LINAK_CMD_STOP", config.commands.stop]
  ];

  const missing = required.filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`Missing required config: ${missing.join(", ")}`);
  }

  for (const presetName of ["sitPresetIndex", "standPresetIndex"]) {
    const value = config.linak[presetName];
    if (![1, 2].includes(value)) {
      throw new Error(`${presetName} must be 1 or 2`);
    }
  }
}
