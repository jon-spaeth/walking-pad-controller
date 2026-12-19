import {
  VENDOR_SERVICE,
  VENDOR_NOTIFY,
  VENDOR_WRITE,
  VENDOR_SERVICE_UUID,
  FTMS_SERVICE_UUID,
  canonicalUuid,
} from "./protocol";
import type { Transport } from "./controller";

function shortUuid(short: number): string {
  return short.toString(16).padStart(4, "0");
}

/**
 * Match a GATT UUID returned by a browser against a 16-bit SIG UUID.
 * Handles full 128-bit UUIDs (Chrome/Edge), 8-char zero-padded hex,
 * and 4-char short UUIDs (iOS CoreBluetooth / Bluefy), case-insensitively.
 */
export function matchesUuid(uuid: string, short: number): boolean {
  const norm = uuid.trim().toLowerCase().replace(/^0x/, "");
  const hex4 = shortUuid(short);
  return norm === hex4 || norm === `0000${hex4}` || norm.startsWith(`0000${hex4}-`);
}

/** Format any thrown/rejected value (Error, DOMException, numeric code, plain object) for display. */
export function describeError(err: unknown): string {
  if (err instanceof BleStepError) return err.message;
  if (err instanceof Error) {
    const msg = err.message?.trim();
    if (msg) {
      if (err.name && err.name !== "Error" && !msg.includes(err.name)) {
        return `${err.name}: ${msg}`;
      }
      return msg;
    }
    return err.name || "Unknown error";
  }
  if (typeof err === "number") return `Bluetooth error code ${err}`;
  if (typeof err === "string") return err.trim() || "Unknown error";
  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.trim()) {
      const msg = obj.message.trim();
      const name = typeof obj.name === "string" && obj.name && obj.name !== "Error" ? obj.name : "";
      return name && !msg.includes(name) ? `${name}: ${msg}` : msg;
    }
    if (typeof obj.code === "number" || typeof obj.code === "string") {
      const name = typeof obj.name === "string" && obj.name ? `${obj.name} (` : "Bluetooth error (";
      return `${name}code ${obj.code})`;
    }
    try {
      const json = JSON.stringify(err);
      if (json && json !== "{}") return json;
    } catch {}
  }
  return "Unknown error";
}

export function formatBleError(step: string, err: unknown): string {
  if (err instanceof BleStepError) return err.message;
  return `${step} failed: ${describeError(err)}`;
}

export class BleStepError extends Error {
  readonly step: string;
  readonly rawCause: unknown;
  readonly cancelled: boolean;

  constructor(step: string, cause: unknown, cancelled = false) {
    super(formatBleError(step, cause));
    this.name = "BleStepError";
    this.step = step;
    this.rawCause = cause;
    this.cancelled = cancelled;
  }
}

function isNotFoundError(err: unknown): boolean {
  if (err instanceof BleStepError) return isNotFoundError(err.rawCause);
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "NotFoundError";
}

function isPickerDismissedError(err: unknown): boolean {
  if (isNotFoundError(err)) return true;
  if (typeof err === "string") return /cancel/i.test(err);
  if (err instanceof Error) return /cancel/i.test(err.message);
  if (err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string") {
    return /cancel/i.test((err as { message: string }).message);
  }
  return false;
}

export function isUserCancelledError(err: unknown): boolean {
  if (err instanceof BleStepError) return err.cancelled;
  return isNotFoundError(err);
}

async function getPrimaryServiceCompat(
  server: BluetoothRemoteGATTServer,
  short: number,
): Promise<BluetoothRemoteGATTService> {
  try {
    return await server.getPrimaryService(canonicalUuid(short));
  } catch (canonicalErr) {
    try {
      return await server.getPrimaryService(shortUuid(short));
    } catch {
      throw canonicalErr;
    }
  }
}

async function getCharacteristicCompat(
  service: BluetoothRemoteGATTService,
  short: number,
): Promise<BluetoothRemoteGATTCharacteristic> {
  try {
    return await service.getCharacteristic(canonicalUuid(short));
  } catch (canonicalErr) {
    try {
      return await service.getCharacteristic(shortUuid(short));
    } catch {
      throw canonicalErr;
    }
  }
}

function extractBytes(value: unknown): Uint8Array | null {
  if (!value) return null;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  return null;
}

/** Web Bluetooth transport for the pad's vendor (fff0) channel. */
export class WebBleAdapter implements Transport {
  private device: BluetoothDevice | null = null;
  private writeChar: BluetoothRemoteGATTCharacteristic | null = null;
  private notifyChar: BluetoothRemoteGATTCharacteristic | null = null;
  private vendorCbs: Array<(d: Uint8Array) => void> = [];
  private disconnectCbs: Array<() => void> = [];

  private readonly onGattDisconnected = () => {
    this.clearCharacteristics();
    for (const cb of this.disconnectCbs) cb();
  };

  private readonly onNotifyValueChanged = (ev: Event) => {
    const target = (ev.target as BluetoothRemoteGATTCharacteristic | null) ?? this.notifyChar;
    const bytes = extractBytes(target?.value ?? this.notifyChar?.value);
    if (!bytes) return;
    for (const cb of this.vendorCbs) cb(bytes);
  };

  constructor(private readonly getBluetooth: () => Bluetooth | undefined = () => navigator.bluetooth) {}

  get deviceName(): string { return this.device?.name ?? "Walking pad"; }

  private clearCharacteristics() {
    if (this.notifyChar && typeof this.notifyChar.removeEventListener === "function") {
      try {
        this.notifyChar.removeEventListener("characteristicvaluechanged", this.onNotifyValueChanged);
      } catch {}
    }
    this.notifyChar = null;
    this.writeChar = null;
  }

  /** Must be called from a user gesture (button click). */
  async connect(showAll = false): Promise<void> {
    const bt = this.getBluetooth();
    if (!bt) throw new Error("Web Bluetooth is not available in this browser.");

    // Detach listener from any previous device before selecting a new one.
    if (this.device && typeof this.device.removeEventListener === "function") {
      try {
        this.device.removeEventListener("gattserverdisconnected", this.onGattDisconnected);
      } catch {}
    }
    this.clearCharacteristics();

    let device: BluetoothDevice;
    try {
      device = await bt.requestDevice(
        showAll
          ? { acceptAllDevices: true, optionalServices: [VENDOR_SERVICE_UUID, FTMS_SERVICE_UUID] }
          : { filters: [{ services: [FTMS_SERVICE_UUID] }], optionalServices: [VENDOR_SERVICE_UUID] },
      );
    } catch (err) {
      throw new BleStepError("Device selection", err, isPickerDismissedError(err));
    }

    this.device = device;
    if (typeof device.addEventListener === "function") {
      device.addEventListener("gattserverdisconnected", this.onGattDisconnected);
    }

    if (!device.gatt) {
      throw new BleStepError("GATT connection", new Error("Selected device does not expose a GATT server."));
    }

    let server: BluetoothRemoteGATTServer;
    try {
      server = await device.gatt.connect();
    } catch (err) {
      throw new BleStepError("GATT connection", err);
    }

    const { writeChar, notifyChar } = await this.discoverCharacteristics(server);
    this.writeChar = writeChar;
    this.notifyChar = notifyChar;

    if (notifyChar) {
      notifyChar.addEventListener("characteristicvaluechanged", this.onNotifyValueChanged);
      try {
        await notifyChar.startNotifications();
      } catch (err) {
        this.clearCharacteristics();
        try { server.disconnect(); } catch {}
        throw new BleStepError("Enable notifications (fff1)", err);
      }
    }
  }

  private async discoverCharacteristics(server: BluetoothRemoteGATTServer): Promise<{
    writeChar: BluetoothRemoteGATTCharacteristic;
    notifyChar: BluetoothRemoteGATTCharacteristic | null;
  }> {
    let writeChar: BluetoothRemoteGATTCharacteristic | null = null;
    let notifyChar: BluetoothRemoteGATTCharacteristic | null = null;
    let directServiceErr: unknown = null;
    let directWriteErr: unknown = null;
    let serviceFound = false;

    // 1. Direct lookup on the vendor service (fff0).
    // Bluefy on iOS rejects server.getPrimaryServices() with no args, so direct lookup must run first.
    let vendorService: BluetoothRemoteGATTService | null = null;
    try {
      vendorService = await getPrimaryServiceCompat(server, VENDOR_SERVICE);
      serviceFound = true;
    } catch (err) {
      directServiceErr = err;
    }

    if (vendorService) {
      try {
        writeChar = await getCharacteristicCompat(vendorService, VENDOR_WRITE);
      } catch (err) {
        directWriteErr = err;
      }

      try {
        notifyChar = await getCharacteristicCompat(vendorService, VENDOR_NOTIFY);
      } catch {
        // Optional; may still be found via getCharacteristics() below.
      }

      if ((!writeChar || !notifyChar) && typeof vendorService.getCharacteristics === "function") {
        try {
          const chars = await vendorService.getCharacteristics();
          for (const c of chars) {
            if (!writeChar && matchesUuid(c.uuid, VENDOR_WRITE)) writeChar = c;
            else if (!notifyChar && matchesUuid(c.uuid, VENDOR_NOTIFY)) notifyChar = c;
          }
        } catch {
          // Ignore if getCharacteristics() is unsupported by the browser.
        }
      }
    }

    // 2. Fallback: scan all primary services when fff2 wasn't found under fff0 (e.g. Chrome/Edge).
    let fallbackScanned = false;
    if (!writeChar && typeof server.getPrimaryServices === "function") {
      try {
        const services = await server.getPrimaryServices();
        fallbackScanned = true;
        for (const svc of services) {
          if (typeof svc.getCharacteristics !== "function") continue;
          let chars: BluetoothRemoteGATTCharacteristic[] = [];
          try {
            chars = await svc.getCharacteristics();
          } catch {
            continue;
          }
          for (const c of chars) {
            if (!writeChar && matchesUuid(c.uuid, VENDOR_WRITE)) writeChar = c;
            else if (!notifyChar && matchesUuid(c.uuid, VENDOR_NOTIFY)) notifyChar = c;
          }
        }
      } catch {
        // Bluefy rejects getPrimaryServices() with no arguments; surface the direct error below.
      }
    }

    if (!writeChar) {
      try { server.disconnect(); } catch {}
      if (fallbackScanned || serviceFound) {
        if (!fallbackScanned && directWriteErr && !isNotFoundError(directWriteErr)) {
          throw new BleStepError("Characteristic discovery (fff2)", directWriteErr);
        }
        throw new Error("This doesn't look like the treadmill (control characteristic fff2 not found).");
      }
      throw new BleStepError(
        "Service discovery (fff0)",
        directServiceErr ?? new Error("Vendor service fff0 not found."),
      );
    }

    return { writeChar, notifyChar };
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.writeChar) throw new Error("Not connected.");
    const c = this.writeChar as BluetoothRemoteGATTCharacteristic & {
      writeValueWithResponse?: (v: BufferSource) => Promise<void>;
      writeValueWithoutResponse?: (v: BufferSource) => Promise<void>;
      writeValue?: (v: BufferSource) => Promise<void>;
    };
    const payload = new Uint8Array(data);
    const props = c.properties;

    try {
      if (props?.writeWithoutResponse && !props?.write) {
        if (typeof c.writeValueWithoutResponse === "function") {
          await c.writeValueWithoutResponse(payload);
          return;
        }
        if (typeof c.writeValue === "function") {
          await c.writeValue(payload);
          return;
        }
      }

      if (props?.write) {
        if (typeof c.writeValueWithResponse === "function") {
          await c.writeValueWithResponse(payload);
          return;
        }
        if (typeof c.writeValue === "function") {
          await c.writeValue(payload);
          return;
        }
      }

      // Properties missing or incomplete (common in Bluefy/WebBLE shims): try available write methods.
      if (typeof c.writeValueWithResponse === "function") {
        try {
          await c.writeValueWithResponse(payload);
          return;
        } catch (err) {
          if (typeof c.writeValueWithoutResponse === "function") {
            await c.writeValueWithoutResponse(payload);
            return;
          }
          if (typeof c.writeValue === "function") {
            await c.writeValue(payload);
            return;
          }
          throw err;
        }
      }

      if (typeof c.writeValueWithoutResponse === "function") {
        await c.writeValueWithoutResponse(payload);
        return;
      }

      if (typeof c.writeValue === "function") {
        await c.writeValue(payload);
        return;
      }

      throw new Error("Characteristic does not support any write method.");
    } catch (err) {
      throw new BleStepError("Write command (fff2)", err);
    }
  }

  async disconnect(): Promise<void> {
    try { this.device?.gatt?.disconnect(); } catch {}
    this.clearCharacteristics();
  }

  isConnected(): boolean { return !!this.device?.gatt?.connected && !!this.writeChar; }
  onVendorNotification(cb: (d: Uint8Array) => void) { this.vendorCbs.push(cb); }
  onDisconnect(cb: () => void) { this.disconnectCbs.push(cb); }
}
