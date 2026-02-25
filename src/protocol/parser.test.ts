import { test, expect } from "bun:test";
import { parseTreadmillData, parseEslinkerNotification } from "./parser";
import { BeltState } from "./types";

/**
 * Build an FTMS Treadmill Data packet.
 * Flags are uint16 LE at bytes 0-1, followed by fields based on set bits.
 */
function makeTreadmillPacket(opts: {
  speed?: number; // 0.01 km/h units
  avgSpeed?: number;
  distance?: number; // meters (uint24)
  elapsedTime?: number; // seconds
  energy?: number; // kcal
  heartRate?: number;
}): Uint8Array {
  const bytes: number[] = [];
  let flags = 0;

  // Bit 0 = 0 means speed is present (inverted)
  // We always include speed
  const hasAvgSpeed = opts.avgSpeed !== undefined;
  const hasDistance = opts.distance !== undefined;
  const hasEnergy = opts.energy !== undefined;
  const hasHeartRate = opts.heartRate !== undefined;
  const hasElapsedTime = opts.elapsedTime !== undefined;

  if (hasAvgSpeed) flags |= 0x02;
  if (hasDistance) flags |= 0x04;
  if (hasEnergy) flags |= 0x80;
  if (hasHeartRate) flags |= 0x100;
  if (hasElapsedTime) flags |= 0x400;

  // Flags (uint16 LE)
  bytes.push(flags & 0xff, (flags >> 8) & 0xff);

  // Instantaneous Speed (uint16 LE, 0.01 km/h)
  const speed = opts.speed ?? 0;
  bytes.push(speed & 0xff, (speed >> 8) & 0xff);

  // Average Speed
  if (hasAvgSpeed) {
    const avg = opts.avgSpeed!;
    bytes.push(avg & 0xff, (avg >> 8) & 0xff);
  }

  // Total Distance (uint24 LE, meters)
  if (hasDistance) {
    const d = opts.distance!;
    bytes.push(d & 0xff, (d >> 8) & 0xff, (d >> 16) & 0xff);
  }

  // Expended Energy: total (uint16) + per_hour (uint16) + per_min (uint8)
  if (hasEnergy) {
    const e = opts.energy!;
    bytes.push(e & 0xff, (e >> 8) & 0xff);
    bytes.push(0, 0); // per hour
    bytes.push(0); // per minute
  }

  // Heart Rate (uint8)
  if (hasHeartRate) {
    bytes.push(opts.heartRate!);
  }

  // Elapsed Time (uint16 LE, seconds)
  if (hasElapsedTime) {
    const t = opts.elapsedTime!;
    bytes.push(t & 0xff, (t >> 8) & 0xff);
  }

  return new Uint8Array(bytes);
}

test("parses speed-only treadmill data", () => {
  // 3.0 km/h = 300 units
  const data = makeTreadmillPacket({ speed: 300 });
  const status = parseTreadmillData(data);
  expect(status).not.toBeNull();
  expect(status!.speed).toBe(3.0);
  expect(status!.beltState).toBe(BeltState.Running);
});

test("parses idle status (speed = 0)", () => {
  const data = makeTreadmillPacket({ speed: 0 });
  const status = parseTreadmillData(data);
  expect(status).not.toBeNull();
  expect(status!.speed).toBe(0);
  expect(status!.beltState).toBe(BeltState.Idle);
});

test("parses speed with distance and time", () => {
  const data = makeTreadmillPacket({
    speed: 450, // 4.5 km/h
    distance: 1500, // 1500 meters
    elapsedTime: 600, // 10 minutes
  });
  const status = parseTreadmillData(data);
  expect(status).not.toBeNull();
  expect(status!.speed).toBe(4.5);
  expect(status!.totalDistance).toBe(1500);
  expect(status!.elapsedTime).toBe(600);
});

test("parses average speed", () => {
  const data = makeTreadmillPacket({
    speed: 300,
    avgSpeed: 250,
  });
  const status = parseTreadmillData(data);
  expect(status).not.toBeNull();
  expect(status!.speed).toBe(3.0);
  expect(status!.averageSpeed).toBe(2.5);
});

test("parses energy", () => {
  const data = makeTreadmillPacket({
    speed: 300,
    energy: 150,
  });
  const status = parseTreadmillData(data);
  expect(status).not.toBeNull();
  expect(status!.totalEnergy).toBe(150);
});

test("parses heart rate", () => {
  const data = makeTreadmillPacket({
    speed: 300,
    heartRate: 120,
  });
  const status = parseTreadmillData(data);
  expect(status).not.toBeNull();
  expect(status!.heartRate).toBe(120);
});

test("parses full packet with all fields", () => {
  const data = makeTreadmillPacket({
    speed: 350,
    avgSpeed: 320,
    distance: 2500,
    energy: 200,
    heartRate: 110,
    elapsedTime: 1200,
  });
  const status = parseTreadmillData(data);
  expect(status).not.toBeNull();
  expect(status!.speed).toBe(3.5);
  expect(status!.averageSpeed).toBe(3.2);
  expect(status!.totalDistance).toBe(2500);
  expect(status!.totalEnergy).toBe(200);
  expect(status!.heartRate).toBe(110);
  expect(status!.elapsedTime).toBe(1200);
});

test("returns null for packet too short", () => {
  const data = new Uint8Array([0x00, 0x00, 0x01]);
  expect(parseTreadmillData(data)).toBeNull();
});

test("parses high speed (6.0 km/h)", () => {
  const data = makeTreadmillPacket({ speed: 600 });
  const status = parseTreadmillData(data);
  expect(status!.speed).toBe(6.0);
});

// ESLINKER Vendor Notification tests (fff1)

test("parseEslinkerNotification returns null for short data", () => {
  const result = parseEslinkerNotification(new Uint8Array([0x00, 0x00]));
  expect(result).toBeNull();
});

test("parseEslinkerNotification returns null for out-of-range speed", () => {
  // Speed > 10 km/h out of range (byte 3 > 100)
  const data = new Uint8Array([0xa9, 0xa3, 0x01, 0x96]); // 150 / 10 = 15 km/h
  const result = parseEslinkerNotification(data);
  expect(result).toBeNull();
});

test("parseEslinkerNotification extracts speed from byte 3", () => {
  // Byte 3 = 0x1e = 30 → speed = 30 / 10 = 3.0 km/h
  const data = new Uint8Array([0xa9, 0xa3, 0x01, 0x1e, 0x0a]);
  const result = parseEslinkerNotification(data);
  expect(result).not.toBeNull();
  expect(result!.speed).toBe(3.0);
  expect(result!.beltState).toBe(BeltState.Running);
});

test("parseEslinkerNotification sets belt to idle for zero speed", () => {
  const data = new Uint8Array([0xa9, 0xa3, 0x01, 0x00, 0x0b]);
  const result = parseEslinkerNotification(data);
  expect(result).not.toBeNull();
  expect(result!.speed).toBe(0);
  expect(result!.beltState).toBe(BeltState.Idle);
});
