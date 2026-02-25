import {
  ESL_HEADER,
  ESL_CMD_SPEED,
  ESL_CMD_START_STOP,
  ESL_START,
  ESL_STOP,
} from "./constants";

/**
 * ESLINKER / YIJIAN protocol commands.
 * Written to vendor characteristic fff2.
 *
 * Packet format (when using 0xa9 header):
 *   [0xa9, cmd, len, data..., XOR_checksum]
 * CADENZA variant uses shorter packets without 0xa9 header.
 */

function xorChecksum(bytes: number[]): number {
  let xor = 0;
  for (const b of bytes) {
    xor ^= b;
  }
  return xor & 0xff;
}

function eslPacket(...bytes: number[]): Uint8Array {
  const checksum = xorChecksum(bytes);
  return new Uint8Array([...bytes, checksum]);
}

// ── CRC8 (polynomial 0x07) for ESANGLINKER handshake ──
const CRC8_TABLE = (() => {
  const table = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let j = 0; j < 8; j++) {
      if (crc & 0x80) {
        crc = ((crc << 1) ^ 0x07) & 0xff;
      } else {
        crc = (crc << 1) & 0xff;
      }
    }
    table[i] = crc;
  }
  return table;
})();

export function crc8(data: number[]): number {
  let crc = 0x00;
  for (const b of data) {
    crc = CRC8_TABLE[(crc ^ b) & 0xff]!;
  }
  return crc;
}

/**
 * ESANGLINKER cryptographic array response for pair handshake.
 * Takes the challenge byte from the device and returns 4 response bytes.
 */
export function cryptographicArray(challengeByte: number): number[] {
  const i = challengeByte % 6;
  const r1 = 1 + Math.floor(Math.random() * 14); // 1-15
  const r2 = 1 + Math.floor(Math.random() * 14); // 1-15
  const sum = r1 + r2;
  const prod = r1 * r2;
  const result = [0, 0, 0, 0];

  switch (i) {
    case 0:
      result[0] = r1;
      result[1] = r2;
      result[2] = sum;
      result[3] = prod;
      break;
    case 1:
      result[0] = r1;
      result[1] = r2;
      result[2] = prod;
      result[3] = sum;
      break;
    case 2:
      result[0] = sum;
      result[1] = r1;
      result[2] = r2;
      result[3] = prod;
      break;
    case 3:
      result[0] = prod;
      result[1] = r1;
      result[2] = r2;
      result[3] = sum;
      break;
    case 4:
      result[0] = sum;
      result[1] = prod;
      result[2] = r1;
      result[3] = r2;
      break;
    case 5:
      result[0] = prod;
      result[1] = sum;
      result[2] = r1;
      result[3] = r2;
      break;
  }

  return result.map((v) => v & 0xff);
}

// ── Init sequence packets ──

// CADENZA variant (simplest — just 1 packet)
export function buildCadenzaInit(): Uint8Array[] {
  return [new Uint8Array([0x08, 0x01, 0x01])];
}

// RHYTHM_FUN variant (matches reference: 16 writes with repeats)
export function buildRhythmFunInit(): Uint8Array[] {
  const d1 = new Uint8Array([0x08, 0x01, 0x86]);
  const d2 = eslPacket(ESL_HEADER, 0x08, 0x01, 0x86);
  const d3 = eslPacket(ESL_HEADER, 0x80, 0x05, 0x05, 0xb0, 0x04, 0x52, 0xa9);
  const d4 = eslPacket(ESL_HEADER, 0x08, 0x04, 0xb2, 0x51, 0x03, 0x52);
  const d5 = eslPacket(ESL_HEADER, 0x1e, 0x01, 0xfe);
  const d6 = eslPacket(ESL_HEADER, 0x0a, 0x01, 0x01);
  const d7 = eslPacket(ESL_HEADER, 0xf0, 0x01, 0x01);
  const d8 = eslPacket(ESL_HEADER, 0xa0, 0x03, 0xff, 0x00, 0x00);
  const d9 = eslPacket(ESL_HEADER, 0xa0, 0x03, 0x00, 0x00, 0x00);
  const d10 = eslPacket(ESL_HEADER, 0xa0, 0x03, 0x01, 0x00, 0x00);
  const d11 = eslPacket(ESL_HEADER, 0x01, 0x01, 0x08);
  const d12 = eslPacket(ESL_HEADER, 0xa0, 0x03, 0x02, 0x08, 0x00);
  return [
    d1, d2, d3, d4, d5, d6, d7, d8, d9,
    d7,  // repeat
    d9,  // repeat
    d10,
    d10, // repeat
    d11,
    d12,
    d12, // repeat
  ];
}

// COSTAWAY variant init
export function buildCostAwayInit(): Uint8Array[] {
  return [
    eslPacket(ESL_HEADER, 0xf2, 0x01, 0x2f),
    eslPacket(ESL_HEADER, 0x08, 0x01, 0x79),
    eslPacket(ESL_HEADER, 0x08, 0x04, 0x05, 0x04, 0x04, 0x01),
    eslPacket(ESL_HEADER, 0x1e, 0x01, 0xfe),
    eslPacket(ESL_HEADER, 0xa0, 0x03, 0x00, 0x00, 0x00),
    eslPacket(ESL_HEADER, 0x0a, 0x01, 0x48),
    eslPacket(ESL_HEADER, 0xae, 0x01, 0xfe),
  ];
}

// ESANGLINKER variant init (phase 1 — before handshake)
export function buildEsanglinkerInitPhase1(): Uint8Array[] {
  return [
    eslPacket(ESL_HEADER, 0xf2, 0x01, 0x2f),
    eslPacket(ESL_HEADER, 0x0a, 0x01, 0xc6),
    eslPacket(ESL_HEADER, 0xae, 0x01, 0xfe),
    eslPacket(ESL_HEADER, 0xa0, 0x03, 0x00, 0x00, 0x00),
  ];
}

// ESANGLINKER handshake response: a9 08 01 [random] [crc8]
export function buildEsanglinkerHandshakeResponse(): Uint8Array {
  const randomByte = Math.floor(Math.random() * 256);
  const crcVal = crc8([randomByte]);
  return new Uint8Array([ESL_HEADER, 0x08, 0x01, randomByte, crcVal]);
}

// ESANGLINKER pair response: a9 08 04 [crypto0-3] [crc8]
export function buildEsanglinkerPairResponse(challengeByte: number): Uint8Array {
  const crypto = cryptographicArray(challengeByte);
  const crcVal = crc8(crypto);
  return new Uint8Array([ESL_HEADER, 0x08, 0x04, ...crypto, crcVal]);
}

// ESANGLINKER variant init (phase 2 — after handshake/pair)
export function buildEsanglinkerInitPhase2(): Uint8Array[] {
  return [
    eslPacket(ESL_HEADER, 0x1e, 0x01, 0xfe),
    eslPacket(ESL_HEADER, 0xae, 0x01, 0xfe),
    // Start command (reference sends this as part of init)
    eslPacket(ESL_HEADER, ESL_CMD_START_STOP, 0x01, ESL_START),
    eslPacket(ESL_HEADER, 0x8e, 0x01, 0x09),
    eslPacket(ESL_HEADER, 0xb2, 0x01, 0xfe),
    // Repeated — reference sends these twice
    eslPacket(ESL_HEADER, 0x8e, 0x01, 0x09),
    eslPacket(ESL_HEADER, 0xae, 0x01, 0xfe),
  ];
}

// ── Default init: try CADENZA first (simplest) ──
export function buildInitPackets(): Uint8Array[] {
  return buildCadenzaInit();
}

// ═══════════════════════════════
// Start / Stop (same across all variants)
// ═══════════════════════════════

/** Start the treadmill belt: a9 a3 01 01 0a */
export function buildStartBelt(): Uint8Array {
  return eslPacket(ESL_HEADER, ESL_CMD_START_STOP, 0x01, ESL_START);
}

/** Stop the treadmill belt: a9 a3 01 00 0b */
export function buildStopBelt(): Uint8Array {
  return eslPacket(ESL_HEADER, ESL_CMD_START_STOP, 0x01, ESL_STOP);
}

// ═══════════════════════════════
// Speed commands (varies by variant)
// ═══════════════════════════════

/** CADENZA speed: 01 01 [speed*10] (no header, no checksum) */
export function buildSetSpeedCadenza(kmh: number): Uint8Array {
  const speedByte = Math.round(kmh * 10);
  return new Uint8Array([0x01, 0x01, speedByte]);
}

/** RHYTHM_FUN/YPOO speed: a9 01 01 [speed*10] [xor] */
export function buildSetSpeedRhythm(kmh: number): Uint8Array {
  const speedByte = Math.round(kmh * 10);
  return eslPacket(ESL_HEADER, ESL_CMD_SPEED, 0x01, speedByte);
}

/** COSTAWAY speed: a9 a0 03 02 [speed*10] 00 [xor] */
export function buildSetSpeedCostaway(kmh: number): Uint8Array {
  const speedByte = Math.round(kmh * 10);
  return eslPacket(ESL_HEADER, 0xa0, 0x03, 0x02, speedByte, 0x00);
}

/** ESANGLINKER speed: a9 01 01 [mph*10] [xor] — speed in mph! */
export function buildSetSpeedEsanglinker(kmh: number): Uint8Array {
  const mphByte = Math.round(kmh * 10 * 0.621371);
  return eslPacket(ESL_HEADER, ESL_CMD_SPEED, 0x01, mphByte);
}

/**
 * Display/speed update packet (sent periodically by qdomyos-zwift).
 * Used by RHYTHM_FUN/YPOO/COSTAWAY: a9 a0 03 02 [speed*10] 00 [xor]
 */
export function buildDisplayUpdate(kmh: number): Uint8Array {
  const speedByte = Math.round(kmh * 10);
  return eslPacket(ESL_HEADER, 0xa0, 0x03, 0x02, speedByte, 0x00);
}

/** Default: try CADENZA speed format */
export function buildSetSpeed(kmh: number): Uint8Array {
  return buildSetSpeedCadenza(kmh);
}
