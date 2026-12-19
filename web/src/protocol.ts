/** Convert a 16-bit Bluetooth SIG UUID (e.g. 0xfff0) to a canonical 128-bit lowercase UUID string. */
export function canonicalUuid(short: number): string {
  return `0000${short.toString(16).padStart(4, "0")}-0000-1000-8000-00805f9b34fb`;
}

// Vendor service (fff0) — control channel
export const VENDOR_SERVICE = 0xfff0;
export const VENDOR_NOTIFY = 0xfff1;
export const VENDOR_WRITE = 0xfff2;

export const VENDOR_SERVICE_UUID = canonicalUuid(VENDOR_SERVICE);
export const VENDOR_NOTIFY_UUID = canonicalUuid(VENDOR_NOTIFY);
export const VENDOR_WRITE_UUID = canonicalUuid(VENDOR_WRITE);

// FTMS service (1826) — data notifications only
export const FTMS_SERVICE = 0x1826;
export const TREADMILL_DATA = 0x2acd;

export const FTMS_SERVICE_UUID = canonicalUuid(FTMS_SERVICE);
export const TREADMILL_DATA_UUID = canonicalUuid(TREADMILL_DATA);

// ESLINKER packet header / commands
export const ESL_HEADER = 0xa9;
export const ESL_CMD_START_STOP = 0xa3;
export const ESL_START = 0x01;
export const ESL_STOP = 0x00;

// Minimum interval between commands (ms)
export const MIN_COMMAND_INTERVAL_MS = 200;

// Speed limits (km/h)
export const MIN_SPEED_KMH = 0.5;
export const MAX_SPEED_KMH = 6.0;
export const SPEED_STEP_KMH = 0.1;
export const START_SPEED_KMH = 2.0;

export const KMH_PER_MPH = 1.609344;

function xorChecksum(bytes: number[]): number {
  let xor = 0;
  for (const b of bytes) xor ^= b;
  return xor & 0xff;
}

function eslPacket(...bytes: number[]): Uint8Array {
  return new Uint8Array([...bytes, xorChecksum(bytes)]);
}

export function buildCadenzaInit(): Uint8Array[] {
  return [new Uint8Array([0x08, 0x01, 0x01])];
}

export function buildStartBelt(): Uint8Array {
  return eslPacket(ESL_HEADER, ESL_CMD_START_STOP, 0x01, ESL_START);
}

export function buildStopBelt(): Uint8Array {
  return eslPacket(ESL_HEADER, ESL_CMD_START_STOP, 0x01, ESL_STOP);
}

export function buildSetSpeed(kmh: number): Uint8Array {
  return new Uint8Array([0x01, 0x01, Math.round(kmh * 10)]);
}

export function kmhToMph(kmh: number): number {
  return kmh / KMH_PER_MPH;
}

/** Convert a mph value to the nearest 0.1 km/h the pad understands. */
export function mphToKmh(mph: number): number {
  return Math.round((mph * KMH_PER_MPH) * 10) / 10;
}
