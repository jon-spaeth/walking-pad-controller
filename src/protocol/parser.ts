import { BeltState, type WalkingPadStatus } from "./types";

/**
 * Parse FTMS Treadmill Data notification (characteristic 0x2ACD).
 *
 * Format: Flags (uint16 LE) followed by optional fields based on flag bits.
 *
 * Flag bits:
 *   Bit 0:  0 = Instantaneous Speed present (inverted convention)
 *   Bit 1:  Average Speed present
 *   Bit 2:  Total Distance present
 *   Bit 3:  Inclination + Ramp Angle present
 *   Bit 4:  Elevation Gain present
 *   Bit 5:  Instantaneous Pace present
 *   Bit 6:  Average Pace present
 *   Bit 7:  Expended Energy present
 *   Bit 8:  Heart Rate present
 *   Bit 9:  Metabolic Equivalent present
 *   Bit 10: Elapsed Time present
 *   Bit 11: Remaining Time present
 *   Bit 12: Force on Belt + Power Output present
 */
export function parseTreadmillData(data: Uint8Array): WalkingPadStatus | null {
  if (data.length < 4) return null;

  const flags = data[0]! | (data[1]! << 8);
  let offset = 2;

  // Instantaneous Speed: uint16 LE, 0.01 km/h resolution
  // Present when bit 0 = 0 (inverted)
  let speed = 0;
  let beltState = BeltState.Idle;
  if ((flags & 0x01) === 0) {
    if (offset + 2 > data.length) return null;
    speed = (data[offset]! | (data[offset + 1]! << 8)) / 100;
    offset += 2;
    beltState = speed > 0 ? BeltState.Running : BeltState.Idle;
  }

  // Average Speed: uint16 LE, 0.01 km/h
  let averageSpeed = 0;
  if (flags & 0x02) {
    if (offset + 2 > data.length) return null;
    averageSpeed = (data[offset]! | (data[offset + 1]! << 8)) / 100;
    offset += 2;
  }

  // Total Distance: uint24 LE, meters
  let totalDistance = 0;
  if (flags & 0x04) {
    if (offset + 3 > data.length) return null;
    totalDistance =
      data[offset]! | (data[offset + 1]! << 8) | (data[offset + 2]! << 16);
    offset += 3;
  }

  // Inclination + Ramp Angle: sint16 LE + sint16 LE
  if (flags & 0x08) {
    offset += 4;
  }

  // Elevation Gain: uint16 LE + uint16 LE
  if (flags & 0x10) {
    offset += 4;
  }

  // Instantaneous Pace: uint8
  if (flags & 0x20) {
    offset += 1;
  }

  // Average Pace: uint8
  if (flags & 0x40) {
    offset += 1;
  }

  // Expended Energy: Total (uint16 LE) + Per Hour (uint16 LE) + Per Minute (uint8)
  let totalEnergy = 0;
  if (flags & 0x80) {
    if (offset + 5 > data.length) return null;
    totalEnergy = data[offset]! | (data[offset + 1]! << 8);
    offset += 5;
  }

  // Heart Rate: uint8 bpm
  let heartRate = 0;
  if (flags & 0x100) {
    if (offset + 1 > data.length) return null;
    heartRate = data[offset]!;
    offset += 1;
  }

  // Metabolic Equivalent: uint8
  if (flags & 0x200) {
    offset += 1;
  }

  // Elapsed Time: uint16 LE, seconds
  let elapsedTime = 0;
  if (flags & 0x400) {
    if (offset + 2 > data.length) return null;
    elapsedTime = data[offset]! | (data[offset + 1]! << 8);
    offset += 2;
  }

  return {
    beltState,
    speed,
    averageSpeed,
    totalDistance,
    elapsedTime,
    totalEnergy,
    heartRate,
  };
}

/**
 * Parse ESLINKER vendor notification (characteristic fff1).
 * Format varies by device model. For now, try to extract speed from common positions.
 * This is a best-effort parser; the FTMS 2acd stream is more reliable.
 */
export function parseEslinkerNotification(
  data: Uint8Array,
): WalkingPadStatus | null {
  // ESLINKER fff1 packets are typically short (5-17 bytes).
  // Speed is usually in byte 3-4 depending on model.
  // For now, we rely more on FTMS 2acd data, so this is optional parsing.

  if (data.length < 4) return null;

  // Attempt to extract speed from byte 3 (common in RHYTHM_FUN/YPOO)
  // Speed is typically [speed*10] in some models, or [speed] in others
  const possibleSpeed = data[3]! / 10.0;

  // Only return if speed is in reasonable range
  if (possibleSpeed >= 0 && possibleSpeed <= 10) {
    return {
      beltState: possibleSpeed > 0 ? BeltState.Running : BeltState.Idle,
      speed: possibleSpeed,
      averageSpeed: 0,
      totalDistance: 0,
      elapsedTime: 0,
      totalEnergy: 0,
      heartRate: 0,
    };
  }

  return null;
}
