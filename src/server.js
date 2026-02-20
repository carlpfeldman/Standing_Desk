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
