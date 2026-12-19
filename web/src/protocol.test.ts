import { test, expect } from "bun:test";
import {
  buildCadenzaInit,
  buildStartBelt,
  buildStopBelt,
  buildSetSpeed,
  mphToKmh,
  kmhToMph,
  canonicalUuid,
  VENDOR_SERVICE,
  VENDOR_SERVICE_UUID,
  FTMS_SERVICE,
  FTMS_SERVICE_UUID,
} from "./protocol";

test("start/stop packets match the original app", () => {
  expect(Array.from(buildStartBelt())).toEqual([0xa9, 0xa3, 0x01, 0x01, 0x0a]);
  expect(Array.from(buildStopBelt())).toEqual([0xa9, 0xa3, 0x01, 0x00, 0x0b]);
});
test("speed encoding", () => {
  expect(Array.from(buildSetSpeed(3.0))).toEqual([0x01, 0x01, 0x1e]);
  expect(Array.from(buildSetSpeed(0.5))).toEqual([0x01, 0x01, 0x05]);
  expect(Array.from(buildSetSpeed(6.0))).toEqual([0x01, 0x01, 0x3c]);
  expect(Array.from(buildSetSpeed(0))).toEqual([0x01, 0x01, 0x00]);
});
test("cadenza init", () => {
  expect(buildCadenzaInit().map((p) => Array.from(p))).toEqual([[0x08, 0x01, 0x01]]);
});
test("unit conversion", () => {
  expect(mphToKmh(1)).toBe(1.6);
  expect(mphToKmh(2)).toBe(3.2);
  expect(kmhToMph(1.609344)).toBeCloseTo(1, 5);
});
test("canonical UUID formatting", () => {
  expect(canonicalUuid(VENDOR_SERVICE)).toBe("0000fff0-0000-1000-8000-00805f9b34fb");
  expect(VENDOR_SERVICE_UUID).toBe("0000fff0-0000-1000-8000-00805f9b34fb");
  expect(canonicalUuid(FTMS_SERVICE)).toBe("00001826-0000-1000-8000-00805f9b34fb");
  expect(FTMS_SERVICE_UUID).toBe("00001826-0000-1000-8000-00805f9b34fb");
});
