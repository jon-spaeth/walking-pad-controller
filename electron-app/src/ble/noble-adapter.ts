import type { BleAdapter, BleDevice } from "./types";
import {
  TREADMILL_DATA_UUID,
  VENDOR_WRITE_UUID,
  VENDOR_NOTIFY_UUID,
  FTMS_CONTROL_POINT_UUID,
} from "../protocol/constants";

function toHex(data: Uint8Array): string {
  return Array.from(data)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join(" ");
}

export class NobleAdapter implements BleAdapter {
  private noble: any = null;
  private peripheral: any = null;
  private connected = false;

  private vendorWriteChar: any = null;
  private vendorNotifyChar: any = null;
  private treadmillDataChar: any = null;
  private ftmsControlChar: any = null;

  private vendorCallbacks: Array<(data: Uint8Array) => void> = [];
  private treadmillDataCallbacks: Array<(data: Uint8Array) => void> = [];
  private disconnectCallbacks: Array<() => void> = [];
  private discoveredPeripherals: Map<string, any> = new Map();
  private treadmillPollTimer: ReturnType<typeof setInterval> | null = null;

  async init(): Promise<void> {
    const noble = require("@abandonware/noble");
    this.noble = noble.default ?? noble;
  }

  async scan(durationMs = 5000): Promise<BleDevice[]> {
    if (!this.noble) await this.init();

    const devices: BleDevice[] = [];
    this.discoveredPeripherals.clear();

    return new Promise((resolve, reject) => {
      const onDiscover = (peripheral: any) => {
        const name =
          peripheral.advertisement?.localName ?? peripheral.name ?? null;
        const id = peripheral.id ?? peripheral.uuid ?? "";
        const rssi = peripheral.rssi ?? 0;
        const serviceUuids = peripheral.advertisement?.serviceUuids ?? [];

        if (!this.discoveredPeripherals.has(id)) {
          this.discoveredPeripherals.set(id, peripheral);
          devices.push({ id, name, rssi, serviceUuids });
        }
      };

      this.noble.on("discover", onDiscover);

      this.noble.startScanning([], true, (err: Error | null) => {
        if (err) {
          this.noble.removeListener("discover", onDiscover);
          reject(new Error(`Scan failed: ${err.message}`));
          return;
        }

        setTimeout(() => {
          this.noble.stopScanning();
          this.noble.removeListener("discover", onDiscover);
          resolve(devices);
        }, durationMs);
      });
    });
  }

  async connect(deviceId: string): Promise<void> {
    const peripheral = this.discoveredPeripherals.get(deviceId);
    if (!peripheral) {
      throw new Error(`Device ${deviceId} not found. Run scan first.`);
    }

    this.peripheral = peripheral;
    this.vendorWriteChar = null;
    this.vendorNotifyChar = null;
    this.treadmillDataChar = null;
    this.ftmsControlChar = null;

    await new Promise<void>((resolve, reject) => {
      peripheral.connect((err: Error | null) => {
        if (err) reject(new Error(`Connect failed: ${err.message}`));
        else resolve();
      });
    });

    peripheral.once("disconnect", () => {
      this.connected = false;
      this.vendorWriteChar = null;
      this.vendorNotifyChar = null;
      this.treadmillDataChar = null;
      for (const cb of this.disconnectCallbacks) cb();
    });

    const services: any[] = await new Promise((resolve, reject) => {
      peripheral.discoverServices([], (err: Error | null, svcs: any[]) => {
        if (err) reject(new Error(`Service discovery failed: ${err.message}`));
        else resolve(svcs);
      });
    });

    console.log(`[BLE] Discovered ${services.length} services: ${services.map((s: any) => s.uuid).join(", ")}`);

    for (const service of services) {
      const chars: any[] = await new Promise((resolve, reject) => {
        service.discoverCharacteristics([], (err: Error | null, chars: any[]) => {
          if (err) reject(new Error(`Char discovery failed: ${err.message}`));
          else resolve(chars);
        });
      });

      console.log(`[BLE]   Service ${service.uuid}: chars [${chars.map((c: any) => c.uuid).join(", ")}]`);

      for (const char of chars) {
        const uuid = (char.uuid ?? "").toLowerCase();
        if (uuid === VENDOR_WRITE_UUID) this.vendorWriteChar = char;
        else if (uuid === VENDOR_NOTIFY_UUID) this.vendorNotifyChar = char;
        else if (uuid === TREADMILL_DATA_UUID) this.treadmillDataChar = char;
        else if (uuid === FTMS_CONTROL_POINT_UUID) this.ftmsControlChar = char;
      }
    }

    if (!this.vendorWriteChar) {
      await this.disconnect();
      throw new Error(`Vendor write characteristic (fff2) not found`);
    }

    if (this.vendorNotifyChar) {
      this.vendorNotifyChar.on("data", (data: Buffer) => {
        const bytes = new Uint8Array(data);
        for (const cb of this.vendorCallbacks) cb(bytes);
      });
      await new Promise<void>((resolve) => {
        this.vendorNotifyChar.subscribe((err: Error | null) => {
          if (err) console.error(`[BLE] Subscribe fff1 failed: ${err.message}`);
          else console.log(`[BLE] Subscribed to fff1`);
          resolve();
        });
      });
    }

    if (this.treadmillDataChar) {
      console.log(`[BLE] Found 2acd, subscribing...`);

      const emitTreadmillData = (data: Buffer) => {
        const bytes = new Uint8Array(data);
        for (const cb of this.treadmillDataCallbacks) cb(bytes);
      };

      this.treadmillDataChar.on("data", (data: Buffer) => {
        console.log(`[BLE] 2acd notify: ${Array.from(data).map(b => b.toString(16).padStart(2, '0')).join(' ')}`);
        emitTreadmillData(data);
      });
      this.treadmillDataChar.on("read", (data: Buffer) => {
        emitTreadmillData(data);
      });

      await new Promise<void>((resolve) => {
        this.treadmillDataChar.subscribe((err: Error | null) => {
          if (err) console.error(`[BLE] Subscribe 2acd failed: ${err.message}`);
          else console.log(`[BLE] Subscribed to 2acd`);
          resolve();
        });
      });

      // Polling fallback: macOS CoreBluetooth sometimes doesn't deliver
      // notification events even after a successful subscribe.
      const pollChar = this.treadmillDataChar;
      this.treadmillPollTimer = setInterval(() => {
        pollChar.read((err: Error | null, data: Buffer) => {
          if (!err && data && data.length >= 4) {
            emitTreadmillData(data);
          }
        });
      }, 1000);
    } else {
      console.warn(`[BLE] 2acd characteristic NOT found`);
    }

    this.connected = true;
  }

  async disconnect(): Promise<void> {
    if (this.treadmillPollTimer) {
      clearInterval(this.treadmillPollTimer);
      this.treadmillPollTimer = null;
    }
    if (this.peripheral) {
      await new Promise<void>((resolve) => {
        this.peripheral.disconnect(() => resolve());
      });
    }
    this.connected = false;
    this.vendorWriteChar = null;
    this.vendorNotifyChar = null;
    this.treadmillDataChar = null;
    this.ftmsControlChar = null;
    this.peripheral = null;
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.vendorWriteChar) {
      throw new Error("Not connected. Call connect() first.");
    }

    const buffer = Buffer.from(data);

    await new Promise<void>((resolve, reject) => {
      this.vendorWriteChar.write(buffer, true, (err: Error | null) => {
        if (err) reject(new Error(`Write failed: ${err.message}`));
        else resolve();
      });
    });
  }

  async writeFtmsControl(data: Uint8Array): Promise<void> {
    if (!this.ftmsControlChar) return;
    const buffer = Buffer.from(data);
    await new Promise<void>((resolve) => {
      this.ftmsControlChar.write(buffer, false, (err: Error | null) => {
        if (err) console.log(`[BLE] FTMS control write failed: ${err.message}`);
        else console.log(`[BLE] FTMS control write OK: ${Array.from(data).map(b => b.toString(16).padStart(2, '0')).join(' ')}`);
        resolve();
      });
    });
  }

  onVendorNotification(callback: (data: Uint8Array) => void): void {
    this.vendorCallbacks.push(callback);
  }

  onTreadmillData(callback: (data: Uint8Array) => void): void {
    this.treadmillDataCallbacks.push(callback);
  }

  onDisconnect(callback: () => void): void {
    this.disconnectCallbacks.push(callback);
  }

  isConnected(): boolean {
    return this.connected;
  }
}
