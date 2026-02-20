import noble from "@abandonware/noble";

function getArgValue(flag, fallback = "") {
  const args = process.argv.slice(2);
  const inline = args.find((arg) => arg.startsWith(`${flag}=`));
  if (inline) return inline.slice(flag.length + 1);
  const index = args.indexOf(flag);
  if (index >= 0 && args[index + 1]) return args[index + 1];
  return fallback;
}

const durationSec = Number(getArgValue("--duration", "15"));
const durationMs = Number.isFinite(durationSec) && durationSec > 0 ? durationSec * 1000 : 15000;
const nameFilter = (getArgValue("--name", "linak") || "").toLowerCase();
const connectUnknown = process.argv.includes("--connect-unknown");
const connectAll = process.argv.includes("--connect-all");

function normalize(uuid) {
  return uuid?.toLowerCase().replace(/-/g, "") || "";
}

async function waitForReady() {
  if (noble.state === "poweredOn") return;

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      noble.removeListener("stateChange", onChange);
      reject(new Error("Bluetooth adapter not ready"));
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

function shouldProbe(name) {
  if (connectAll) return true;
  const lowerName = name.toLowerCase();
  const matchesName = nameFilter ? lowerName.includes(nameFilter) : true;
  return matchesName || (connectUnknown && name === "(no local name)");
}

async function scanDevice(peripheral, index) {
  const name = peripheral.advertisement?.localName || "(no local name)";
  const key = peripheral.address || peripheral.id;
  const advertisedServices = (peripheral.advertisement?.serviceUuids || []).map(normalize);

  console.log("\n==================================================");
  console.log(`Device #${index}`);
  console.log(`Name: ${name}`);
  console.log(`Key: ${key}`);
  console.log(`Address: ${peripheral.address || "unknown"}`);
  console.log(`RSSI: ${peripheral.rssi}`);
  if (advertisedServices.length) {
    console.log(`Advertised services: ${advertisedServices.join(", ")}`);
  }

  if (!shouldProbe(name)) {
    console.log("Probe: skipped by filter");
    return;
  }

  console.log("Probe: connecting...");
  try {
    await peripheral.connectAsync();
    const { services, characteristics } = await peripheral.discoverAllServicesAndCharacteristicsAsync();

    console.log("Services:");
    for (const service of services) {
      console.log(`  - ${normalize(service.uuid)}`);
    }

    console.log("Characteristics:");
    for (const characteristic of characteristics) {
      console.log(`  - ${normalize(characteristic.uuid)} (properties: ${characteristic.properties.join(",")})`);
    }

    await peripheral.disconnectAsync();
    console.log("Probe: complete");
  } catch (error) {
    console.log(`Probe: failed (${error.message})`);
    try {
      await peripheral.disconnectAsync();
    } catch {
      // no-op
    }
  }
}

async function run() {
  await waitForReady();

  const seen = new Set();
  const queue = [];

  noble.on("discover", (peripheral) => {
    const key = peripheral.address || peripheral.id;
    if (seen.has(key)) return;
    seen.add(key);
    queue.push(peripheral);
  });

  await noble.startScanningAsync([], true);
  console.log(`Scanning for ${durationMs / 1000}s...`);
  console.log(`Probe mode: name="${nameFilter || "*"}", connectUnknown=${connectUnknown}, connectAll=${connectAll}`);

  await new Promise((resolve) => setTimeout(resolve, durationMs));
  await noble.stopScanningAsync();

  console.log(`\nFound ${queue.length} devices. Probing sequentially...`);
  let i = 1;
  for (const peripheral of queue) {
    await scanDevice(peripheral, i);
    i += 1;
  }

  console.log("\nDone.");
}

run().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
