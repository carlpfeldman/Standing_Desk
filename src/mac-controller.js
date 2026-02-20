import { spawn } from "node:child_process";
import path from "node:path";

function toHex(buffer) {
  return buffer.toString("hex");
}

export class LinakDeskController {
  constructor(config, logger = console) {
    this.config = config;
    this.logger = logger;

    this.daemon = null;
    this.daemonReady = false;
    this.readyResolvers = [];
    this.readyRejectors = [];

    this.inflight = null;
    this.commandChain = Promise.resolve();
    this.stdoutBuffer = "";
  }

  async ensureDaemon() {
    if (this.daemon && this.daemonReady) {
      return;
    }

    if (!this.daemon) {
      this.startDaemon();
    }

    await new Promise((resolve, reject) => {
      this.readyResolvers.push(resolve);
      this.readyRejectors.push(reject);
    });
  }

  startDaemon() {
    const daemonPath = path.resolve(this.config.daemonScriptPath || "swift/DeskBLEDaemon.swift");
    const args = [
      daemonPath,
      "--service",
      this.config.serviceUuid,
      "--command-char",
      this.config.commandCharUuid
    ];

    if (this.config.deviceName) {
      args.push("--device-name", this.config.deviceName);
    }

    if (this.config.applePeripheralUuid) {
      args.push("--peripheral-uuid", this.config.applePeripheralUuid);
    }

    this.daemon = spawn("xcrun", ["swift", ...args], {
      stdio: ["pipe", "pipe", "pipe"]
    });

    this.daemon.stdout.on("data", (chunk) => this.handleDaemonStdout(chunk.toString()));
    this.daemon.stderr.on("data", (chunk) => {
      const text = chunk.toString().trim();
      if (text) {
        this.logger.error(text);
      }
    });

    this.daemon.on("error", (error) => {
      this.failReady(error);
      this.failInflight(error);
      this.resetDaemon();
    });

    this.daemon.on("close", (code) => {
      const err = new Error(`Desk daemon exited with code ${code}`);
      this.failReady(err);
      this.failInflight(err);
      this.resetDaemon();
    });
  }

  handleDaemonStdout(text) {
    this.stdoutBuffer += text;
    const lines = this.stdoutBuffer.split(/\r?\n/);
    this.stdoutBuffer = lines.pop() || "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }

      if (trimmed === "##READY") {
        this.daemonReady = true;
        this.resolveReady();
        continue;
      }

      if (trimmed.startsWith("##OK")) {
        if (this.inflight) {
          clearTimeout(this.inflight.timer);
          this.inflight.resolve();
          this.inflight = null;
        }
        continue;
      }

      if (trimmed.startsWith("##ERR")) {
        const message = trimmed.replace(/^##ERR\s*/, "") || "Unknown daemon error";
        if (this.inflight) {
          clearTimeout(this.inflight.timer);
          this.inflight.reject(new Error(message));
          this.inflight = null;
        } else {
          this.logger.error(message);
        }
        continue;
      }

      if (trimmed.startsWith("##LOG")) {
        this.logger.log(trimmed.replace(/^##LOG\s*/, ""));
        continue;
      }

      this.logger.log(trimmed);
    }
  }

  resolveReady() {
    for (const resolve of this.readyResolvers.splice(0)) {
      resolve();
    }
    this.readyRejectors = [];
  }

  failReady(error) {
    for (const reject of this.readyRejectors.splice(0)) {
      reject(error);
    }
    this.readyResolvers = [];
  }

  failInflight(error) {
    if (this.inflight) {
      clearTimeout(this.inflight.timer);
      this.inflight.reject(error);
      this.inflight = null;
    }
  }

  resetDaemon() {
    this.daemonReady = false;
    this.daemon = null;
    this.stdoutBuffer = "";
  }

  async sendHex(hex) {
    await this.ensureDaemon();

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.inflight = null;
        reject(new Error(`Timed out waiting for daemon ACK for ${hex}`));
      }, (Number(this.config.commandTimeoutSec) || 25) * 1000);

      this.inflight = { resolve, reject, timer };
      this.daemon.stdin.write(`CMD ${hex}\n`);
    });
  }

  async runCommand(buffer) {
    if (!buffer) {
      throw new Error("Command payload is not configured");
    }

    const hex = toHex(buffer);
    const next = this.commandChain.then(() => this.sendHex(hex), () => this.sendHex(hex));
    this.commandChain = next.catch(() => {});
    return next;
  }

  moveUp() {
    return this.runCommand(this.config.commands.up);
  }

  moveDown() {
    return this.runCommand(this.config.commands.down);
  }

  stop() {
    return this.runCommand(this.config.commands.stop);
  }

  movePreset(index) {
    if (index === 1) {
      return this.runCommand(this.config.commands.preset1);
    }
    if (index === 2) {
      return this.runCommand(this.config.commands.preset2);
    }
    throw new Error(`Unsupported preset index: ${index}`);
  }
}
