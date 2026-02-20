#!/usr/bin/env node

const [action, rawArg] = process.argv.slice(2);
const port = process.env.PORT || 3976;
const base = `http://127.0.0.1:${port}`;

function usage() {
  console.log("Usage: deskctl up|down|stop|sit|stand|preset <1|2>");
}

async function call(path) {
  const response = await fetch(`${base}${path}`, { method: "POST" });
  const data = await response.json();
  if (!response.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  console.log(`OK: ${data.action}`);
}

(async () => {
  if (!action) {
    usage();
    process.exit(1);
  }

  if (action === "up") return call("/move/up");
  if (action === "down") return call("/move/down");
  if (action === "stop") return call("/move/stop");
  if (action === "sit") return call("/move/sit");
  if (action === "stand") return call("/move/stand");
  if (action === "preset") {
    const n = Number(rawArg);
    if (![1, 2].includes(n)) {
      usage();
      process.exit(1);
    }
    return call(`/move/preset/${n}`);
  }

  usage();
  process.exit(1);
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
