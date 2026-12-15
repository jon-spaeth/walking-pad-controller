// Vendor service (fff0) — control channel
export const VENDOR_SERVICE_UUID = "fff0";
export const VENDOR_NOTIFY_UUID = "fff1";
export const VENDOR_WRITE_UUID = "fff2";

// FTMS service (1826)
export const FTMS_SERVICE_UUID = "1826";
export const TREADMILL_DATA_UUID = "2acd";
export const FTMS_CONTROL_POINT_UUID = "2ad9";

// For auto-detect during scan
export const SERVICE_UUID_SHORT = FTMS_SERVICE_UUID;

// ESLINKER packet header
export const ESL_HEADER = 0xa9;

// ESLINKER command bytes
export const ESL_CMD_START_STOP = 0xa3;

// Start/stop values
export const ESL_START = 0x01;
export const ESL_STOP = 0x00;

// Minimum interval between commands (ms)
export const MIN_COMMAND_INTERVAL_MS = 200;

// Speed limits (km/h)
export const MIN_SPEED_KMH = 0.5;
export const MAX_SPEED_KMH = 6.0;
export const SPEED_STEP_KMH = 0.1;

// User weight in kg for calorie estimate (220 lbs ≈ 99.8 kg)
export const USER_WEIGHT_KG = 99.8;
