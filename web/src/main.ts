import { WalkingPadController, type Status } from "./controller";
import { WebBleAdapter, BleStepError, describeError, isUserCancelledError } from "./ble";
import {
  MIN_SPEED_KMH, MAX_SPEED_KMH, kmhToMph, mphToKmh,
} from "./protocol";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const adapter = new WebBleAdapter();
const pad = new WalkingPadController(adapter);

let useMph = (() => { try { return localStorage.getItem("unit") !== "kmh"; } catch { return true; } })();
let busy = false;
let status: Status = { running: false, speedKmh: 0, elapsedSec: 0, distanceM: 0 };
let wakeLock: WakeLockSentinel | null = null;

const clamp = (kmh: number) => Math.min(MAX_SPEED_KMH, Math.max(MIN_SPEED_KMH, kmh));
const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

function say(text: string, isErr = false) {
  const m = $("msg"); m.textContent = text; m.className = "small" + (isErr ? " err" : "");
}

function render() {
  const kmh = status.speedKmh;
  $("speedNum").textContent = (useMph ? kmhToMph(kmh) : kmh).toFixed(1);
  $("speedUnit").textContent = useMph ? "mph" : "km/h";
  $("speedAlt").textContent = useMph ? `${kmh.toFixed(1)} km/h` : `${kmhToMph(kmh).toFixed(1)} mph`;
  $("time").textContent = mmss(status.elapsedSec);
  $("dist").textContent = (useMph ? status.distanceM / 1609.344 : status.distanceM / 1000).toFixed(2);
  $("distUnit").textContent = useMph ? "mi" : "km";
  $("state").textContent = status.running ? "Running" : "Stopped";
  const b = $<HTMLButtonElement>("startStop");
  b.textContent = status.running ? "STOP" : "START";
  b.className = status.running ? "stop" : "go";
  $("unitBtn").textContent = useMph ? "Switch to km/h" : "Switch to mph";
  $<HTMLButtonElement>("slower").disabled = !status.running;
  $<HTMLButtonElement>("faster").disabled = !status.running;
  document.querySelectorAll<HTMLButtonElement>("#presets button").forEach((p) => (p.disabled = !status.running));
}

function buildPresets() {
  const el = $("presets"); el.innerHTML = "";
  const opts = useMph ? [1, 1.5, 2, 2.5] : [2, 3, 4, 5];
  for (const v of opts) {
    const btn = document.createElement("button");
    btn.textContent = String(v);
    btn.onclick = () => act(() => pad.setSpeed(clamp(useMph ? mphToKmh(v) : v)));
    el.appendChild(btn);
  }
}

async function act(fn: () => Promise<void>) {
  if (busy) return;
  busy = true;
  try { say(""); await fn(); } catch (e: unknown) { say(describeError(e), true); }
  finally { busy = false; render(); }
}

function step(dir: 1 | -1) {
  const cur = status.speedKmh;
  const next = useMph
    ? mphToKmh(Math.round(kmhToMph(cur) * 10 + dir) / 10)
    : Math.round(cur * 10 + dir) / 10;
  // guarantee movement even if rounding collapses the step
  const target = next === cur ? Math.round((cur + dir * 0.1) * 10) / 10 : next;
  return act(() => pad.setSpeed(clamp(target)));
}

async function lockScreen() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && pad.isConnected()) lockScreen();
});

function show(connected: boolean) {
  $("connectView").classList.toggle("hidden", connected);
  $("controlView").classList.toggle("hidden", !connected);
}

async function connect(showAll: boolean) {
  const err = $("connectErr"); err.textContent = "";
  const btn = $<HTMLButtonElement>("connectBtn"); btn.disabled = true; btn.textContent = "Connecting…";
  try {
    await adapter.connect(showAll);
    try {
      await pad.initConnection();
    } catch (e: unknown) {
      throw e instanceof BleStepError ? e : new BleStepError("Treadmill handshake", e);
    }
    status = { running: false, speedKmh: 0, elapsedSec: 0, distanceM: 0 };
    show(true); render(); lockScreen();
    say(`Connected to ${adapter.deviceName}`);
  } catch (e: unknown) {
    if (!isUserCancelledError(e)) err.textContent = describeError(e);
    try { await adapter.disconnect(); } catch {}
  } finally {
    btn.disabled = false; btn.textContent = "Connect";
  }
}

pad.onStatus((s) => { status = s; render(); });
pad.onDisconnect(() => {
  status = { running: false, speedKmh: 0, elapsedSec: 0, distanceM: 0 };
  wakeLock?.release().catch(() => {}); wakeLock = null;
  show(false);
  $("connectErr").textContent = "Disconnected from the treadmill. The belt stops when the connection drops.";
});

$("connectBtn").onclick = () => connect(false);
$("showAllBtn").onclick = () => connect(true);
$("faster").onclick = () => step(1);
$("slower").onclick = () => step(-1);
$("startStop").onclick = () => act(() => (pad.running ? pad.stop() : pad.start()));
$("disconnectBtn").onclick = () => act(async () => { await pad.disconnect(); });
$("unitBtn").onclick = () => {
  useMph = !useMph;
  try { localStorage.setItem("unit", useMph ? "mph" : "kmh"); } catch {}
  buildPresets(); render();
};
// Best-effort safety: if the page is closed/navigated away, ask the pad to stop.
addEventListener("pagehide", () => { if (pad.running) pad.stop().catch(() => {}); });

if (!navigator.bluetooth) {
  $("unsupported").classList.remove("hidden");
  $("connectView").classList.add("hidden");
}
buildPresets(); render();
