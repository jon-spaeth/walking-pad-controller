import { test, expect } from "bun:test";
import {
  buildCadenzaInit,
  buildStartBelt,
  buildStopBelt,
  buildSetSpeed,
  buildSetIncline,
} from "./commands";

test("buildStartBelt produces a9 a3 01 01 0a", () => {
  const packet = buildStartBelt();
  expect(Array.from(packet)).toEqual([0xa9, 0xa3, 0x01, 0x01, 0x0a]);
});

test("buildStopBelt produces a9 a3 01 00 0b", () => {
  const packet = buildStopBelt();
  expect(Array.from(packet)).toEqual([0xa9, 0xa3, 0x01, 0x00, 0x0b]);
});

test("XOR checksum verification for start command", () => {
  const data = Array.from(buildStartBelt());
  const payload = data.slice(0, -1);
  let xor = 0;
  for (const b of payload) xor ^= b;
  expect(data[data.length - 1]).toBe(xor);
});

test("buildSetSpeed encodes 3.0 km/h as 01 01 1e", () => {
  expect(Array.from(buildSetSpeed(3.0))).toEqual([0x01, 0x01, 0x1e]);
});

test("buildSetSpeed encodes 0.5 km/h correctly", () => {
  expect(Array.from(buildSetSpeed(0.5))).toEqual([0x01, 0x01, 0x05]);
});

test("buildSetSpeed encodes 6.0 km/h correctly", () => {
  expect(Array.from(buildSetSpeed(6.0))).toEqual([0x01, 0x01, 0x3c]);
});

test("buildSetIncline encodes incline value", () => {
  expect(Array.from(buildSetIncline(5))).toEqual([0x04, 0x01, 0x05]);
});

test("buildCadenzaInit returns 1 packet", () => {
  const packets = buildCadenzaInit();
  expect(packets.length).toBe(1);
  expect(Array.from(packets[0]!)).toEqual([0x08, 0x01, 0x01]);
});
