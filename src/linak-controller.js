import noble from "@abandonware/noble";

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    })
  ]);
}

function normalize(value) {
  return value?.toLowerCase().replace(/-/g, "") || "";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class LinakDeskController {
  constructor(config, logger = console) {
    this.config = config;
    this.logger = logger;
    this.peripheral = null;
    this.commandChar = null;
    this.connecting = null;
  }

  async ensureReady() {
    if (this.commandChar) {
      return;
    }
    if (!this.connecting) {
      this.connecting = this.connect();
    }
    await this.connecting;
  }

  async connect() {
    await this.waitForBluetooth();
    const peripheral = await this.findPeripheral();
    await withTimeout(peripheral.connectAsync(), 12000, "BLE connect");

    peripheral.on("disconnect", () => {
      this.logger.warn("Desk disconnected");
      this.commandChar = null;
      this.peripheral = null;
      this.connecting = null;
    });

    const { characteristics } = await withTimeout(
      peripheral.discoverSomeServicesAndCharacteristicsAsync(
        [this.config.serviceUuid],
        [this.config.commandCharUuid, this.config.notifyCharUuid].filter(Boolean)
      ),
      12000,
      "BLE characteristic discovery"
    );

    const cmdUuid = normalize(this.config.commandCharUuid);
    const commandChar = characteristics.find((c) => normalize(c.uuid) === cmdUuid);
    if (!commandChar) {
      throw new Error(`Command characteristic ${this.config.commandCharUuid} not found`);
    }

    this.peripheral = peripheral;
    this.commandChar = commandChar;
    this.connecting = null;
    this.logger.log(`Connected to ${peripheral.advertisement?.localName || peripheral.id}`);
  }

  async waitForBluetooth() {
    if (noble.state === "poweredOn") {
      return;
    }

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        noble.removeListener("stateChange", onChange);
        reject(new Error("Bluetooth adapter did not become ready"));
      }, 12000);

      const onChange = (state) => {
        if (state === "poweredOn") {
          clearTimeout(timeout);
          noble.removeListener("stateChange", onChange);
          resolve();
        }
      };

      noble.on("stateChange", onChange);
    });
  }

  matchesPeripheral(peripheral) {
    const targetName = (this.config.deviceName || "").toLowerCase();
    const targetMac = (this.config.deviceMac || "").toLowerCase();
    const targetId = (this.config.deviceId || "").toLowerCase();
    const targetService = normalize(this.config.serviceUuid);

    const localName = (peripheral.advertisement?.localName || "").toLowerCase();
    const addr = (peripheral.address || "").toLowerCase();
    const id = (peripheral.id || "").toLowerCase();
    const advertisedServices = (peripheral.advertisement?.serviceUuids || []).map(normalize);

    if (targetId && id === targetId) return true;
    if (targetMac && addr === targetMac) return true;
    if (targetService && advertisedServices.includes(targetService)) return true;
    if (targetName && localName.includes(targetName)) return true;
    return false;
  }

  async scanForMatch(services, timeoutMs, label) {
    await noble.startScanningAsync(services, true);
    return withTimeout(
      new Promise((resolve) => {
        const onDiscover = (p) => {
          if (this.matchesPeripheral(p)) {
            noble.removeListener("discover", onDiscover);
            resolve(p);
          }
        };
        noble.on("discover", onDiscover);
      }),
      timeoutMs,
      label
    ).finally(async () => {
      try {
        await noble.stopScanningAsync();
      } catch {
        // ignore stop errors during retries
      }
    });
  }

  async collectPeripherals(scanMs) {
    const map = new Map();
    const onDiscover = (p) => {
      const key = p.id || p.address;
      if (!key) {
        return;
      }
      map.set(key, p);
    };

    noble.on("discover", onDiscover);
    await noble.startScanningAsync([], true);
    await sleep(scanMs);
    await noble.stopScanningAsync();
    noble.removeListener("discover", onDiscover);

    return Array.from(map.values()).sort((a, b) => (b.rssi || -999) - (a.rssi || -999));
  }

  async probeCandidatesForService() {
    const targetService = normalize(this.config.serviceUuid);
    const candidates = await this.collectPeripherals(12000);

    for (const peripheral of candidates.slice(0, 12)) {
      const name = peripheral.advertisement?.localName || "(no local name)";
      this.logger.log(`Probing candidate ${name} (rssi ${peripheral.rssi})...`);

      try {
        await withTimeout(peripheral.connectAsync(), 7000, "BLE candidate connect");
        const services = await withTimeout(peripheral.discoverServicesAsync([]), 7000, "BLE service probe");
        const hasService = services.some((s) => normalize(s.uuid) === targetService);
        await peripheral.disconnectAsync();

        if (hasService) {
          this.logger.log(`Matched target service on ${name}`);
          return peripheral;
        }
      } catch {
        try {
          await peripheral.disconnectAsync();
        } catch {
          // ignore
        }
      }
    }

    throw new Error("No BLE peripheral exposed the configured LINAK service during candidate probing");
  }

  async findPeripheral() {
    const serviceFilter = this.config.serviceUuid ? [this.config.serviceUuid] : [];

    try {
      return await this.scanForMatch(
        serviceFilter,
        20000,
        "Scanning for LINAK desk (service-filtered)"
      );
    } catch (error) {
      this.logger.warn(`${error.message}. Retrying full BLE scan...`);
    }

    try {
      return await this.scanForMatch([], 30000, "Scanning for LINAK desk");
    } catch (error) {
      this.logger.warn(`${error.message}. Probing nearby BLE devices for service match...`);
      return this.probeCandidatesForService();
    }
  }

  async sendCommand(buffer) {
    if (!buffer) {
      throw new Error("Command payload is not configured");
    }
    await this.ensureReady();
    await withTimeout(this.commandChar.writeAsync(buffer, false), 5000, "BLE write");
  }

  moveUp() {
    return this.sendCommand(this.config.commands.up);
  }

  moveDown() {
    return this.sendCommand(this.config.commands.down);
  }

  stop() {
    return this.sendCommand(this.config.commands.stop);
  }

  movePreset(index) {
    if (index === 1) {
      return this.sendCommand(this.config.commands.preset1);
    }
    if (index === 2) {
      return this.sendCommand(this.config.commands.preset2);
    }
    throw new Error(`Unsupported preset index: ${index}`);
  }
}
