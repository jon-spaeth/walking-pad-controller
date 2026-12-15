import { test, expect } from "bun:test";
import { WalkingPadController, type Transport } from "./controller";

function fake() {
  const writes: number[][] = [];
  let vendor: (d: Uint8Array) => void = () => {};
  let onDisc: () => void = () => {};
  let connected = true;
  const t: Transport = {
    write: async (d) => { writes.push(Array.from(d)); },
    disconnect: async () => { connected = false; onDisc(); },
    isConnected: () => connected,
    onVendorNotification: (cb) => { vendor = cb; },
    onDisconnect: (cb) => { onDisc = cb; },
  };
  return { t, writes, notify: (b: number[]) => vendor(new Uint8Array(b)) };
}

test("start sends init, start belt, then 2.0 km/h speed", async () => {
  const f = fake(); const c = new WalkingPadController(f.t);
  await c.start();
  expect(f.writes[0]).toEqual([0x08, 0x01, 0x01]);
  expect(f.writes).toContainEqual([0xa9, 0xa3, 0x01, 0x01, 0x0a]);
  expect(f.writes.at(-1)).toEqual([0x01, 0x01, 20]);
  expect(c.running).toBe(true);
  await c.stop();
  expect(f.writes.at(-1)).toEqual([0xa9, 0xa3, 0x01, 0x00, 0x0b]);
  expect(c.running).toBe(false);
}, 10000);

test("setSpeed validates range and writes", async () => {
  const f = fake(); const c = new WalkingPadController(f.t);
  await c.start();
  await c.setSpeed(3.3);
  expect(f.writes.at(-1)).toEqual([0x01, 0x01, 33]);
  expect(c.setSpeed(7)).rejects.toThrow();
  expect(c.setSpeed(0.1)).rejects.toThrow();
  await c.stop();
}, 10000);

test("cadenza handshake replies", async () => {
  const f = fake(); new WalkingPadController(f.t);
  f.notify([0x08, 0x01, 0xff]);
  await Bun.sleep(300);
  expect(f.writes.at(-1)).toEqual([0x08, 0x01, 0x01]);
});

test("disconnect resets running state", async () => {
  const f = fake(); const c = new WalkingPadController(f.t);
  let dropped = false; c.onDisconnect(() => (dropped = true));
  await c.start();
  await c.disconnect();
  expect(c.running).toBe(false);
  expect(dropped).toBe(true);
  expect(f.writes.some((w) => w.join() === "169,163,1,0,11")).toBe(true);
}, 10000);
