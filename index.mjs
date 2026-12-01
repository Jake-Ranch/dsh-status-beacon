// dsh-status-beacon: run inside the DeepSeek Harness host and broadcast the
// current agent status on UDP so a desk robot can react without a separate
// bridge process, Task Scheduler entry, or Node installation.
//
// Wire format matches bridge/dsh-status.mjs:
//   {"service":"dsh-status","version":1,"state":"busy","anim":"typing",
//    "detail":"run_code","name":"<pc>","source":"dsh-plugin"}
//
// The robot listens on UDP 8766. This plugin never opens an inbound TCP port.

import dgram from "node:dgram";
import os from "node:os";
import path from "node:path";

import { SessionStore } from "./lib/logs.mjs";
import { SessionTracker, evaluateSessions } from "./lib/status.mjs";

const VERSION = "0.1.0";
const DEFAULT_UDP_PORT = 8766;
const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_POLL_MS = 250;
const DEFAULT_SLEEP_MINUTES = 10;

/** IPv4 broadcast addresses for every non-internal interface. */
function broadcastAddresses() {
  const out = new Set(["255.255.255.255"]);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family !== "IPv4" || ni.internal) continue;
      const ip = ni.address.split(".").map(Number);
      const mask = ni.netmask.split(".").map(Number);
      if (ip.length !== 4 || mask.length !== 4) continue;
      out.add(ip.map((o, i) => (o & mask[i]) | (~mask[i] & 255)).join("."));
    }
  }
  return [...out];
}

/**
 * Cordis plugin entry. Returning the cleanup function lets the loader unwind
 * the timers and socket when the plugin is disabled or DSH exits.
 */
export function apply(ctx, config = {}) {
  const logger = (ctx && ctx.logger) || console;
  const sessionsRoot = config.sessions || path.join(os.homedir(), ".dsh", "sessions");
  const udpPort = Number(config.udpPort) || DEFAULT_UDP_PORT;
  const intervalMs = Math.max(500, Number(config.intervalMs) || DEFAULT_INTERVAL_MS);
  const pollMs = Math.max(250, Number(config.pollMs) || DEFAULT_POLL_MS);
  const sleepAfterMinutes = Number(config.sleepAfterMinutes) || DEFAULT_SLEEP_MINUTES;
  const hostName = os.hostname();

  let disposed = false;
  let timer = null;
  let current = { state: "starting", anim: "none", detail: "" };

  const store = new SessionStore({
    root: sessionsRoot,
    logger,
    trackerFactory: (meta) => new SessionTracker(meta),
    onEvent: (tracker, ev) => tracker.apply(ev),
  });

  const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
  const targets = broadcastAddresses();

  function body() {
    return JSON.stringify({
      service: "dsh-status",
      version: 1,
      state: current.state,
      anim: current.anim,
      detail: current.detail,
      name: hostName,
      source: "dsh-plugin",
    });
  }

  function beacon() {
    if (disposed) return;
    const msg = body();
    for (const addr of targets) sock.send(msg, udpPort, addr, () => {});
  }

  async function loop() {
    if (disposed) return;
    try {
      await store.poll(Date.now());
      current = evaluateSessions(store.trackers(), Date.now(), {
        sleepAfterMs: sleepAfterMinutes * 60_000,
      });
    } catch (err) {
      logger.warn?.("dsh-status-beacon: poll failed: " + (err && err.message ? err.message : err));
    }
    if (!disposed) setTimeout(loop, pollMs);
  }

  sock.on("error", (err) => {
    if (!disposed) logger.warn?.("dsh-status-beacon: udp error: " + err.message);
  });

  // Send-only socket: no bind, so the plugin never grabs UDP 8766 for itself.
  // That lets listen.ps1 (and the optional standalone bridge) use the port.
  try { sock.setBroadcast(true); } catch {}
  beacon();
  timer = setInterval(beacon, intervalMs);
  logger.info?.("dsh-status-beacon " + VERSION + ": broadcasting to udp " + udpPort + " | sessions " + sessionsRoot);

  store.discover(Date.now()).then(() => loop()).catch((err) => {
    logger.warn?.("dsh-status-beacon: initial scan failed: " + (err && err.message ? err.message : err));
  });

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (timer) clearInterval(timer);
    try { sock.close(); } catch {}
    store.close();
  };
  if (ctx && typeof ctx.on === "function") ctx.on("dispose", cleanup);
  return cleanup;
}

export default apply;
