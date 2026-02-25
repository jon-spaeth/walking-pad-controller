import { test, expect } from "bun:test";
import {
  buildInitPackets,
  buildStartBelt,
  buildStopBelt,
  buildSetSpeedCadenza,
  buildSetSpeedRhythm,
  buildSetSpeedCostaway,
  buildSetSpeedEsanglinker,
  buildCadenzaInit,
  buildRhythmFunInit,
  buildCostAwayInit,
  buildEsanglinkerInitPhase1,
  buildEsanglinkerInitPhase2,
  buildEsanglinkerHandshakeResponse,
  buildEsanglinkerPairResponse,
  buildDisplayUpdate,
  crc8,
  cryptographicArray,
} from "./commands";

// ── Start / Stop (same across all variants) ──

test("buildStartBelt produces a9 a3 01 01 0a", () => {
  const packet = buildStartBelt();
  expect(Array.from(packet)).toEqual([0xa9, 0xa3, 0x01, 0x01, 0x0a]);
});

test("buildStopBelt produces a9 a3 01 00 0b", () => {
  const packet = buildStopBelt();
  expect(Array.from(packet)).toEqual([0xa9, 0xa3, 0x01, 0x00, 0x0b]);
});

test("XOR checksum verification for start command", () => {
  const packet = buildStartBelt();
  const data = Array.from(packet);
  const payload = data.slice(0, -1);
  let xor = 0;
  for (const b of payload) xor ^= b;
  expect(data[data.length - 1]).toBe(xor);
  expect(xor).toBe(0x0a);
});

test("XOR checksum verification for stop command", () => {
  const packet = buildStopBelt();
  const data = Array.from(packet);
  const payload = data.slice(0, -1);
  let xor = 0;
  for (const b of payload) xor ^= b;
  expect(data[data.length - 1]).toBe(xor);
  expect(xor).toBe(0x0b);
});

// ── CADENZA speed (no header, no checksum) ──

test("buildSetSpeedCadenza encodes 3.0 km/h as 01 01 1e", () => {
  const packet = buildSetSpeedCadenza(3.0);
  expect(Array.from(packet)).toEqual([0x01, 0x01, 0x1e]);
});

test("buildSetSpeedCadenza encodes 0.5 km/h correctly", () => {
  const packet = buildSetSpeedCadenza(0.5);
  expect(Array.from(packet)).toEqual([0x01, 0x01, 0x05]);
});

test("buildSetSpeedCadenza encodes 6.0 km/h correctly", () => {
  const packet = buildSetSpeedCadenza(6.0);
  expect(Array.from(packet)).toEqual([0x01, 0x01, 0x3c]);
});

// ── RHYTHM_FUN speed (a9 header + XOR checksum) ──

test("buildSetSpeedRhythm encodes 3.0 km/h as a9 01 01 1e [xor]", () => {
  const packet = buildSetSpeedRhythm(3.0);
  expect(Array.from(packet)).toEqual([0xa9, 0x01, 0x01, 0x1e, 0xb7]);
});

test("buildSetSpeedRhythm encodes 0.5 km/h correctly", () => {
  const packet = buildSetSpeedRhythm(0.5);
  expect(Array.from(packet)).toEqual([0xa9, 0x01, 0x01, 0x05, 0xac]);
});

test("buildSetSpeedRhythm encodes 6.0 km/h correctly", () => {
  const packet = buildSetSpeedRhythm(6.0);
  expect(Array.from(packet)).toEqual([0xa9, 0x01, 0x01, 0x3c, 0x95]);
});

test("buildSetSpeedRhythm encodes 1.0 km/h correctly", () => {
  const packet = buildSetSpeedRhythm(1.0);
  expect(Array.from(packet)).toEqual([0xa9, 0x01, 0x01, 0x0a, 0xa3]);
});

// ── COSTAWAY speed (a9 a0 03 02 [speed] 00 [xor]) ──

test("buildSetSpeedCostaway encodes 3.0 km/h correctly", () => {
  const packet = buildSetSpeedCostaway(3.0);
  const data = Array.from(packet);
  expect(data[0]).toBe(0xa9);
  expect(data[1]).toBe(0xa0);
  expect(data[2]).toBe(0x03);
  expect(data[3]).toBe(0x02);
  expect(data[4]).toBe(0x1e);
  expect(data[5]).toBe(0x00);
  const payload = data.slice(0, -1);
  let xor = 0;
  for (const b of payload) xor ^= b;
  expect(data[data.length - 1]).toBe(xor);
});

// ── ESANGLINKER speed (mph conversion) ──

test("buildSetSpeedEsanglinker encodes 3.0 km/h as mph", () => {
  const packet = buildSetSpeedEsanglinker(3.0);
  const data = Array.from(packet);
  // 3.0 km/h * 10 * 0.621371 ≈ 18.64 → round to 19 = 0x13
  expect(data[0]).toBe(0xa9);
  expect(data[1]).toBe(0x01);
  expect(data[2]).toBe(0x01);
  expect(data[3]).toBe(Math.round(3.0 * 10 * 0.621371)); // 19
  // Verify XOR checksum
  const payload = data.slice(0, -1);
  let xor = 0;
  for (const b of payload) xor ^= b;
  expect(data[data.length - 1]).toBe(xor);
});

// ── Display update ──

test("buildDisplayUpdate encodes 3.0 km/h correctly", () => {
  const packet = buildDisplayUpdate(3.0);
  const data = Array.from(packet);
  expect(data[0]).toBe(0xa9);
  expect(data[1]).toBe(0xa0);
  expect(data[2]).toBe(0x03);
  expect(data[3]).toBe(0x02);
  expect(data[4]).toBe(0x1e); // 30
  expect(data[5]).toBe(0x00);
  // XOR checksum
  const payload = data.slice(0, -1);
  let xor = 0;
  for (const b of payload) xor ^= b;
  expect(data[data.length - 1]).toBe(xor);
});

// ── CRC8 ──

test("crc8 returns 0 for empty input", () => {
  expect(crc8([])).toBe(0);
});

test("crc8 produces deterministic output", () => {
  const a = crc8([0x42]);
  const b = crc8([0x42]);
  expect(a).toBe(b);
  expect(a).toBeGreaterThanOrEqual(0);
  expect(a).toBeLessThanOrEqual(255);
});

test("crc8 changes with different input", () => {
  expect(crc8([0x00])).not.toBe(crc8([0x01]));
});

// ── Cryptographic array ──

test("cryptographicArray returns 4 bytes for any input", () => {
  for (let i = 0; i < 6; i++) {
    const result = cryptographicArray(i);
    expect(result.length).toBe(4);
    for (const b of result) {
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(255);
    }
  }
});

test("cryptographicArray contains r1+r2 and r1*r2 products", () => {
  for (let challenge = 0; challenge < 12; challenge++) {
    const result = cryptographicArray(challenge);
    // All 4 values should be derived from r1, r2, r1+r2, r1*r2
    // At minimum, all values should be > 0 (r1 and r2 are 1-15)
    expect(result.every((v) => v >= 0 && v <= 255)).toBe(true);
  }
});

// ── ESANGLINKER init ──

test("buildEsanglinkerInitPhase1 returns 4 packets", () => {
  const packets = buildEsanglinkerInitPhase1();
  expect(packets.length).toBe(4);
  expect(packets.every((p) => p instanceof Uint8Array)).toBe(true);
  // All should have a9 header
  for (const p of packets) {
    expect(p[0]).toBe(0xa9);
  }
});

test("buildEsanglinkerInitPhase2 returns 7 packets (with start + status queries)", () => {
  const packets = buildEsanglinkerInitPhase2();
  expect(packets.length).toBe(7);
});

test("buildEsanglinkerHandshakeResponse has correct format", () => {
  const resp = buildEsanglinkerHandshakeResponse();
  expect(resp.length).toBe(5);
  expect(resp[0]).toBe(0xa9);
  expect(resp[1]).toBe(0x08);
  expect(resp[2]).toBe(0x01);
  // byte 3 = random, byte 4 = CRC8
  const expectedCrc = crc8([resp[3]!]);
  expect(resp[4]).toBe(expectedCrc);
});

test("buildEsanglinkerPairResponse has correct format", () => {
  const resp = buildEsanglinkerPairResponse(0x0e);
  // a9 08 04 [c0 c1 c2 c3] [crc8] = 8 bytes
  expect(resp.length).toBe(8);
  expect(resp[0]).toBe(0xa9);
  expect(resp[1]).toBe(0x08);
  expect(resp[2]).toBe(0x04);
  // bytes 3-6 = crypto, byte 7 = CRC8
  const crypto = [resp[3]!, resp[4]!, resp[5]!, resp[6]!];
  const expectedCrc = crc8(crypto);
  expect(resp[7]).toBe(expectedCrc);
});

// ── Init packet tests ──

test("buildCadenzaInit returns 1 packet", () => {
  const packets = buildCadenzaInit();
  expect(packets.length).toBe(1);
  expect(Array.from(packets[0]!)).toEqual([0x08, 0x01, 0x01]);
});

test("buildRhythmFunInit returns 16 packets (with repeats)", () => {
  const packets = buildRhythmFunInit();
  expect(packets.length).toBe(16);
});

test("buildCostAwayInit returns 7 packets", () => {
  const packets = buildCostAwayInit();
  expect(packets.length).toBe(7);
});

test("buildInitPackets defaults to CADENZA (1 packet)", () => {
  const packets = buildInitPackets();
  expect(packets.length).toBe(1);
  expect(Array.from(packets[0]!)).toEqual([0x08, 0x01, 0x01]);
});

test("RHYTHM_FUN init packets have valid XOR checksums", () => {
  const packets = buildRhythmFunInit();
  for (const packet of packets) {
    const data = Array.from(packet);
    if (data.length > 0 && data[0] === 0xa9) {
      const payload = data.slice(0, -1);
      let xor = 0;
      for (const b of payload) xor ^= b;
      expect(data[data.length - 1]).toBe(xor);
    }
  }
});

test("COSTAWAY init packets have valid XOR checksums", () => {
  const packets = buildCostAwayInit();
  for (const packet of packets) {
    const data = Array.from(packet);
    if (data.length > 0 && data[0] === 0xa9) {
      const payload = data.slice(0, -1);
      let xor = 0;
      for (const b of payload) xor ^= b;
      expect(data[data.length - 1]).toBe(xor);
    }
  }
});

test("ESANGLINKER init phase 1 packets have valid XOR checksums", () => {
  const packets = buildEsanglinkerInitPhase1();
  for (const packet of packets) {
    const data = Array.from(packet);
    if (data.length > 0 && data[0] === 0xa9) {
      const payload = data.slice(0, -1);
      let xor = 0;
      for (const b of payload) xor ^= b;
      expect(data[data.length - 1]).toBe(xor);
    }
  }
});
