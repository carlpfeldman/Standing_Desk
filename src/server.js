import express from "express";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MOBILE_UI = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>Desk Control</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, sans-serif; background: #f2f2f7; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px; }
  h1 { font-size: 22px; font-weight: 700; color: #1c1c1e; margin-bottom: 32px; letter-spacing: -0.3px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; width: 100%; max-width: 320px; }
  .grid .full { grid-column: 1 / -1; }
  button { border: none; border-radius: 16px; padding: 22px 12px; font-size: 18px; font-weight: 600; cursor: pointer; width: 100%; transition: opacity 0.15s; -webkit-tap-highlight-color: transparent; }
  button:active { opacity: 0.7; }
  .sit    { background: #34c759; color: #fff; }
  .stand  { background: #007aff; color: #fff; }
  .up     { background: #5ac8fa; color: #fff; }
  .down   { background: #ff9500; color: #fff; }
  .stop   { background: #ff3b30; color: #fff; }
  #status { margin-top: 20px; font-size: 13px; color: #8e8e93; min-height: 18px; }
</style>
</head>
<body>
<h1>Desk Control</h1>
<div class="grid">
  <button class="sit"   onclick="send('sit')">Sit</button>
  <button class="stand" onclick="send('stand')">Stand</button>
  <button class="up"    onclick="send('up')">Up</button>
  <button class="down"  onclick="send('down')">Down</button>
  <button class="stop full" onclick="send('stop')">Stop</button>
</div>
<div id="status"></div>
<script>
const TOKEN = new URLSearchParams(location.search).get('token') || '';
async function send(action) {
  const url = action === 'up' || action === 'down' || action === 'stop'
    ? '/move/' + action
    : '/move/' + action;
  const headers = { 'Content-Type': 'application/json' };
  if (TOKEN) headers['Authorization'] = 'Bearer ' + TOKEN;
  const el = document.getElementById('status');
  try {
    const r = await fetch(url, { method: 'POST', headers });
    const j = await r.json();
    el.textContent = j.ok ? '✓ ' + action : '✗ ' + (j.error || 'error');
  } catch (e) {
    el.textContent = '✗ ' + e.message;
  }
}
</script>
</body>
</html>`;

export function createServer(controller, options = {}) {
  const app = express();
  app.use(express.json());

  const safetyStopSeconds = Number(options.safetyStopSeconds || 0);
  const sitPresetIndex = Number(options.sitPresetIndex || 1);
  const standPresetIndex = Number(options.standPresetIndex || 2);
  const macroSitSeconds = Number(options.macroSitSeconds || 0);
  const macroStandSeconds = Number(options.macroStandSeconds || 0);
  const macroPulseMs = Number(options.macroPulseMs || 800);
  const apiToken = options.apiToken || "";

  let safetyTimer = null;
  let activeMacroToken = null;

  function clearSafetyTimer() {
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
  }

  function cancelActiveMacro() {
    if (activeMacroToken) {
      activeMacroToken.cancelled = true;
      activeMacroToken = null;
    }
  }

  function hasPreset(index) {
    return index === 1 ? Boolean(controller.config?.commands?.preset1) : Boolean(controller.config?.commands?.preset2);
  }

  async function hardStop() {
    cancelActiveMacro();
    await controller.stop();
    await sleep(120);
    await controller.stop();
  }

  async function runTimedMove(direction, seconds) {
    if (seconds <= 0) {
      throw new Error("Timed macro seconds must be greater than 0");
    }

    const token = { cancelled: false };
    activeMacroToken = token;

    const endAt = Date.now() + seconds * 1000;
    while (!token.cancelled && Date.now() < endAt) {
      if (direction === "up") {
        await controller.moveUp();
      } else {
        await controller.moveDown();
      }

      if (token.cancelled) {
        break;
      }
      await sleep(macroPulseMs);
    }

    if (activeMacroToken === token) {
      activeMacroToken = null;
    }

    await hardStop();
    return !token.cancelled;
  }

  function scheduleSafetyStop(reason) {
    clearSafetyTimer();
    if (safetyStopSeconds <= 0) {
      return;
    }

    safetyTimer = setTimeout(async () => {
      try {
        await hardStop();
        console.log(`Safety auto-stop triggered after ${safetyStopSeconds}s (${reason})`);
      } catch (error) {
        console.error("Safety auto-stop failed:", error?.message || error);
      } finally {
        safetyTimer = null;
      }
    }, safetyStopSeconds * 1000);
  }

  function requireToken(req, res, next) {
    if (!apiToken) {
      return next();
    }
    const auth = req.headers["authorization"] || "";
    const provided = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (provided !== apiToken) {
      return res.status(401).json({ ok: false, error: "Unauthorized" });
    }
    next();
  }

  app.get("/", (req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(MOBILE_UI);
  });

  app.get("/health", (_, res) => {
    res.json({
      ok: true,
      safetyStopSeconds,
      macroSitSeconds,
      macroStandSeconds,
      macroPulseMs,
      hasPreset1: hasPreset(1),
      hasPreset2: hasPreset(2)
    });
  });

  app.post("/move/up", requireToken, async (_, res) => {
    cancelActiveMacro();
    await controller.moveUp();
    scheduleSafetyStop("move-up");
    res.json({ ok: true, action: "up" });
  });

  app.post("/move/down", requireToken, async (_, res) => {
    cancelActiveMacro();
    await controller.moveDown();
    scheduleSafetyStop("move-down");
    res.json({ ok: true, action: "down" });
  });

  app.post("/move/stop", requireToken, async (_, res) => {
    clearSafetyTimer();
    await hardStop();
    res.json({ ok: true, action: "stop" });
  });

  app.post("/move/preset/:index", requireToken, async (req, res) => {
    clearSafetyTimer();
    cancelActiveMacro();
    const index = Number(req.params.index);
    await controller.movePreset(index);
    res.json({ ok: true, action: `preset-${index}` });
  });

  app.post("/move/sit", requireToken, async (_, res) => {
    clearSafetyTimer();
    cancelActiveMacro();

    if (hasPreset(sitPresetIndex)) {
      await controller.movePreset(sitPresetIndex);
      res.json({ ok: true, action: "sit", mode: "preset", preset: sitPresetIndex });
      return;
    }

    const completed = await runTimedMove("down", macroSitSeconds);
    res.json({ ok: true, action: "sit", mode: "timed", seconds: macroSitSeconds, pulseMs: macroPulseMs, completed });
  });

  app.post("/move/stand", requireToken, async (_, res) => {
    clearSafetyTimer();
    cancelActiveMacro();

    if (hasPreset(standPresetIndex)) {
      await controller.movePreset(standPresetIndex);
      res.json({ ok: true, action: "stand", mode: "preset", preset: standPresetIndex });
      return;
    }

    const completed = await runTimedMove("up", macroStandSeconds);
    res.json({ ok: true, action: "stand", mode: "timed", seconds: macroStandSeconds, pulseMs: macroPulseMs, completed });
  });

  app.use((err, _, res, __) => {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : "Unknown error"
    });
  });

  return app;
}
