import { ESL_HEADER, ESL_CMD_START_STOP, ESL_START, ESL_STOP } from "./constants";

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
  const speedByte = Math.round(kmh * 10);
  return new Uint8Array([0x01, 0x01, speedByte]);
}

export function buildSetIncline(incline: number): Uint8Array {
  return new Uint8Array([0x04, 0x01, incline & 0xff]);
}
