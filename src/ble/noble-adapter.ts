import type { BleAdapter, BleDevice } from "./types";
import {
  FTMS_SERVICE_UUID,
  TREADMILL_DATA_UUID,
  VENDOR_SERVICE_UUID,
  VENDOR_WRITE_UUID,
  VENDOR_NOTIFY_UUID,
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

  private vendorCallbacks: Array<(data: Uint8Array) => void> = [];
  private treadmillDataCallbacks: Array<(data: Uint8Array) => void> = [];
  private disconnectCallbacks: Array<() => void> = [];
  private discoveredPeripherals: Map<string, any> = new Map();

  async init(): Promise<void> {
    const noble = await import("@abandonware/noble");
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

    const { services } = await new Promise<{
      services: any[];
      characteristics: any[];
    }>((resolve, reject) => {
      peripheral.discoverAllServicesAndCharacteristics(
        (err: Error | null, services: any[], characteristics: any[]) => {
          if (err) reject(new Error(`Discovery failed: ${err.message}`));
          else resolve({ services, characteristics });
        },
      );
    });

    // Find vendor service (fff0)
    const vendorService = services.find(
      (s: any) => s.uuid?.toLowerCase() === VENDOR_SERVICE_UUID,
    );

    if (!vendorService) {
      await this.disconnect();
      throw new Error(`Vendor service (fff0) not found`);
    }

    const vendorChars: any[] = vendorService.characteristics ?? [];
    for (const char of vendorChars) {
      const uuid = char.uuid?.toLowerCase();
      if (uuid === VENDOR_WRITE_UUID) this.vendorWriteChar = char;
      if (uuid === VENDOR_NOTIFY_UUID) this.vendorNotifyChar = char;
    }

    if (!this.vendorWriteChar) {
      await this.disconnect();
      throw new Error(`Vendor write characteristic (fff2) not found`);
    }

    // Find FTMS service (1826) for treadmill data
    const ftmsService = services.find(
      (s: any) => s.uuid?.toLowerCase() === FTMS_SERVICE_UUID,
    );

    if (ftmsService) {
      const ftmsChars: any[] = ftmsService.characteristics ?? [];
      for (const char of ftmsChars) {
        if (char.uuid?.toLowerCase() === TREADMILL_DATA_UUID) {
          this.treadmillDataChar = char;
        }
      }
    }

    // Subscribe to fff1 notifications (vendor / handshake)
    if (this.vendorNotifyChar) {
      this.vendorNotifyChar.on("data", (data: Buffer) => {
        const bytes = new Uint8Array(data);
        for (const cb of this.vendorCallbacks) cb(bytes);
      });

      await new Promise<void>((resolve) => {
        this.vendorNotifyChar.subscribe((err: Error | null) => {
          if (err) console.error(`Subscribe fff1 failed: ${err.message}`);
          resolve();
        });
      });
    }

    // Subscribe to 2acd notifications (FTMS treadmill data)
    if (this.treadmillDataChar) {
      this.treadmillDataChar.on("data", (data: Buffer) => {
        const bytes = new Uint8Array(data);
        for (const cb of this.treadmillDataCallbacks) cb(bytes);
      });

      await new Promise<void>((resolve) => {
        this.treadmillDataChar.subscribe((err: Error | null) => {
          if (err) console.error(`Subscribe 2acd failed: ${err.message}`);
          resolve();
        });
      });
    }

    this.connected = true;
  }

  async disconnect(): Promise<void> {
    if (this.peripheral) {
      await new Promise<void>((resolve) => {
        this.peripheral.disconnect(() => resolve());
      });
    }
    this.connected = false;
    this.vendorWriteChar = null;
    this.vendorNotifyChar = null;
    this.treadmillDataChar = null;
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
