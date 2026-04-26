import { config, validateConfig } from "./config.js";
import { LinakDeskController } from "./mac-controller.js";
import { createServer } from "./server.js";

try {
  validateConfig();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const controller = new LinakDeskController(
  {
    ...config.linak,
    commands: config.commands
  },
  console
);

const app = createServer(controller, {
  safetyStopSeconds: config.linak.safetyStopSeconds,
  sitPresetIndex: config.linak.sitPresetIndex,
  standPresetIndex: config.linak.standPresetIndex,
  macroSitSeconds: config.linak.macroSitSeconds,
  macroStandSeconds: config.linak.macroStandSeconds,
  macroPulseMs: config.linak.macroPulseMs,
  apiToken: config.apiToken
});

app.listen(config.port, config.bindHost, () => {
  console.log(`LINAK bridge listening on http://${config.bindHost}:${config.port}`);
  if (config.bindHost !== "127.0.0.1") {
    const tokenNote = config.apiToken ? `?token=${config.apiToken}` : "";
    console.log(`Mobile UI: http://${config.bindHost}:${config.port}/${tokenNote}`);
    if (!config.apiToken) {
      console.log("Warning: API_TOKEN is not set — anyone on the network can control the desk");
    }
  }
  if (config.linak.safetyStopSeconds > 0) {
    console.log(`Safety auto-stop enabled: ${config.linak.safetyStopSeconds}s`);
  } else {
    console.log("Safety auto-stop disabled");
  }
  console.log(`Sit mode: preset ${config.linak.sitPresetIndex} or timed ${config.linak.macroSitSeconds}s fallback`);
  console.log(`Stand mode: preset ${config.linak.standPresetIndex} or timed ${config.linak.macroStandSeconds}s fallback`);
});
