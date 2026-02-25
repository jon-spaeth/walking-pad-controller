// ── ESLINKER / YIJIAN Protocol ──
// Manufacturer: YIJIAN, BLE name: ESLINKER-*
// Control goes through vendor service fff0, NOT FTMS 1826
// FTMS 2acd is read-only for treadmill data notifications

// Vendor service (fff0) — actual control channel
export const VENDOR_SERVICE_UUID = "fff0";
export const VENDOR_NOTIFY_UUID = "fff1"; // notify - responses & status
export const VENDOR_WRITE_UUID = "fff2"; // write/writeWithoutResponse - commands

// FTMS service (1826) — data + control
export const FTMS_SERVICE_UUID = "1826";
export const TREADMILL_DATA_UUID = "2acd"; // notify - live treadmill data
export const FTMS_CONTROL_POINT_UUID = "2ad9"; // indicate/write - FTMS control
export const FTMS_STATUS_UUID = "2ada"; // notify - machine status

// Vendor-specific characteristic hidden inside FTMS service
// Noble strips dashes from 128-bit UUIDs, so store without dashes
export const CUSTOM_CONTROL_UUID = "d18d2c10c44c11e8a355529269fb1459";

// TI CC2541 alternate vendor service (some walking pads use this instead of fff0)
export const TI_VENDOR_SERVICE_UUID = "f000ffc004514000b000000000000000";
export const TI_VENDOR_NOTIFY_UUID = "f000ffc104514000b000000000000000";
export const TI_VENDOR_WRITE_UUID = "f000ffc204514000b000000000000000";

// For auto-detect during scan
export const SERVICE_UUID_SHORT = FTMS_SERVICE_UUID;

// ESLINKER packet header
export const ESL_HEADER = 0xa9;

// ESLINKER command bytes
export const ESL_CMD_SPEED = 0x01;
export const ESL_CMD_QUERY = 0x08;
export const ESL_CMD_START_STOP = 0xa3;
export const ESL_CMD_CONTROL = 0xa0;
export const ESL_CMD_INIT1 = 0xf2;
export const ESL_CMD_INIT2 = 0x0a;
export const ESL_CMD_INIT3 = 0xae;
export const ESL_CMD_INIT4 = 0x1e;

// Start/stop values
export const ESL_START = 0x01;
export const ESL_STOP = 0x00;

// Minimum interval between commands (ms)
export const MIN_COMMAND_INTERVAL_MS = 200;

// Speed limits (km/h)
export const MIN_SPEED_KMH = 0.5;
export const MAX_SPEED_KMH = 6.0;
export const SPEED_STEP_KMH = 0.5;
