import express from "express";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createServer(controller, options = {}) {
  const app = express();
  app.use(express.json());

  const safetyStopSeconds = Number(options.safetyStopSeconds || 0);
  const sitPresetIndex = Number(options.sitPresetIndex || 1);
  const standPresetIndex = Number(options.standPresetIndex || 2);
  const macroSitSeconds = Number(options.macroSitSeconds || 0);
  const macroStandSeconds = Number(options.macroStandSeconds || 0);
  const macroPulseMs = Number(options.macroPulseMs || 800);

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

  app.get("/", (_, res) => {
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>Standing Desk</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root {
      --bg: #0f0f13;
      --surface: #1c1c24;
      --border: #2e2e3d;
      --accent: #6c63ff;
      --accent2: #ff6584;
      --text: #e8e8f0;
      --muted: #7c7c99;
      --radius: 18px;
    }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      min-height: 100dvh;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 24px 16px 40px;
      gap: 20px;
    }
    h1 {
      font-size: 1.3rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      color: var(--text);
    }
    #status {
      font-size: 0.82rem;
      color: var(--muted);
      min-height: 1.2em;
      text-align: center;
      transition: color 0.2s;
    }
    #status.ok { color: #4ade80; }
    #status.err { color: var(--accent2); }
    .grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
      width: 100%;
      max-width: 360px;
    }
    .grid.wide { grid-template-columns: 1fr; }
    button {
      background: var(--surface);
      border: 1.5px solid var(--border);
      border-radius: var(--radius);
      color: var(--text);
      font-size: 1.05rem;
      font-weight: 600;
      padding: 22px 12px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      transition: background 0.15s, transform 0.1s, border-color 0.15s;
      -webkit-tap-highlight-color: transparent;
      user-select: none;
      touch-action: manipulation;
    }
    button:active { transform: scale(0.96); background: #26263a; }
    button .icon { font-size: 1.8rem; line-height: 1; }
    button.primary { border-color: var(--accent); color: var(--accent); }
    button.danger  { border-color: var(--accent2); color: var(--accent2); }
    button.full    { grid-column: 1 / -1; }
    .section-label {
      font-size: 0.7rem;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--muted);
      width: 100%;
      max-width: 360px;
    }
  </style>
</head>
<body>
  <h1>&#x1F5A5; Standing Desk</h1>
  <div id="status">Tap a button to control your desk</div>

  <div class="section-label">Presets</div>
  <div class="grid">
    <button class="primary" onclick="cmd('/move/sit')">
      <span class="icon">&#x1FA91;</span>Sit
    </button>
    <button class="primary" onclick="cmd('/move/stand')">
      <span class="icon">&#x1F9CD;</span>Stand
    </button>
  </div>

  <div class="section-label">Manual</div>
  <div class="grid">
    <button onclick="cmd('/move/up')">
      <span class="icon">&#x2191;</span>Up
    </button>
    <button onclick="cmd('/move/down')">
      <span class="icon">&#x2193;</span>Down
    </button>
    <button class="danger full" onclick="cmd('/move/stop')">
      <span class="icon">&#x23F9;</span>Stop
    </button>
  </div>

  <script>
    async function cmd(path) {
      const el = document.getElementById('status');
      el.textContent = 'Sending…';
      el.className = '';
      try {
        const r = await fetch(path, { method: 'POST' });
        const j = await r.json();
        el.textContent = j.ok ? '✓ ' + (j.action || 'done') : '✗ ' + (j.error || 'error');
        el.className = j.ok ? 'ok' : 'err';
      } catch (e) {
        el.textContent = '✗ ' + e.message;
        el.className = 'err';
      }
    }
  </script>
</body>
</html>`);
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

  app.post("/move/up", async (_, res) => {
    cancelActiveMacro();
    await controller.moveUp();
    scheduleSafetyStop("move-up");
    res.json({ ok: true, action: "up" });
  });

  app.post("/move/down", async (_, res) => {
    cancelActiveMacro();
    await controller.moveDown();
    scheduleSafetyStop("move-down");
    res.json({ ok: true, action: "down" });
  });

  app.post("/move/stop", async (_, res) => {
    clearSafetyTimer();
    await hardStop();
    res.json({ ok: true, action: "stop" });
  });

  app.post("/move/preset/:index", async (req, res) => {
    clearSafetyTimer();
    cancelActiveMacro();
    const index = Number(req.params.index);
    await controller.movePreset(index);
    res.json({ ok: true, action: `preset-${index}` });
  });

  app.post("/move/sit", async (_, res) => {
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

  app.post("/move/stand", async (_, res) => {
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
