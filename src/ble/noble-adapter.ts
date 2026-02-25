import type { BleAdapter, BleDevice, DiscoveredService } from "./types";
import {
  FTMS_SERVICE_UUID,
  TREADMILL_DATA_UUID,
  FTMS_CONTROL_POINT_UUID,
  CUSTOM_CONTROL_UUID,
  VENDOR_SERVICE_UUID,
  VENDOR_WRITE_UUID,
  VENDOR_NOTIFY_UUID,
  TI_VENDOR_SERVICE_UUID,
  TI_VENDOR_WRITE_UUID,
  TI_VENDOR_NOTIFY_UUID,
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

  // Vendor service (fff0) — actual control channel
  private vendorWriteChar: any = null; // fff2 — write commands
  private vendorNotifyChar: any = null; // fff1 — read responses

  // FTMS service (1826) — data + control
  private treadmillDataChar: any = null; // 2acd — notify status
  private ftmsControlChar: any = null; // 2ad9 — control point (indicate/write)
  private customControlChar: any = null; // d18d2c10... — vendor control inside FTMS

  private notificationCallbacks: Array<(data: Uint8Array) => void> = [];
  private disconnectCallbacks: Array<() => void> = [];

  private discoveredPeripherals: Map<string, any> = new Map();
  private _discoveredServices: DiscoveredService[] = [];
  private _logLines: string[] = [];

  private log(msg: string): void {
    const ts = new Date().toISOString().slice(11, 23);
    this._logLines.push(`[${ts}] ${msg}`);
    if (this._logLines.length > 200) {
      this._logLines = this._logLines.slice(-200);
    }
  }

  getLog(): string[] {
    return this._logLines;
  }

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
    this._logLines = [];
    this.vendorWriteChar = null;
    this.vendorNotifyChar = null;
    this.treadmillDataChar = null;
    this.ftmsControlChar = null;
    this.customControlChar = null;
    this.log(`Connecting to ${deviceId}...`);

    await new Promise<void>((resolve, reject) => {
      peripheral.connect((err: Error | null) => {
        if (err) reject(new Error(`Connect failed: ${err.message}`));
        else resolve();
      });
    });

    this.log("Connected, discovering services...");

    peripheral.once("disconnect", () => {
      this.connected = false;
      this.vendorWriteChar = null;
      this.vendorNotifyChar = null;
      this.treadmillDataChar = null;
      this.log("Disconnected");
      for (const cb of this.disconnectCallbacks) cb();
    });

    // Discover all services and characteristics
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

    // Store for diagnostics
    this._discoveredServices = services.map((s: any) => ({
      uuid: s.uuid,
      characteristics: (s.characteristics ?? []).map((c: any) => ({
        uuid: c.uuid,
        properties: c.properties ?? [],
      })),
    }));

    this.log(
      `Found ${services.length} services: ${services.map((s: any) => s.uuid).join(", ")}`,
    );

    // Find vendor service (fff0, or TI f000ffc0... as fallback)
    let vendorService = services.find(
      (s: any) => s.uuid?.toLowerCase() === VENDOR_SERVICE_UUID,
    );

    let vendorLabel = "fff0";
    if (!vendorService) {
      vendorService = services.find(
        (s: any) => s.uuid?.toLowerCase() === TI_VENDOR_SERVICE_UUID,
      );
      vendorLabel = "f000ffc0 (TI)";
    }

    if (!vendorService) {
      await this.disconnect();
      throw new Error(`Vendor service not found (tried fff0 and f000ffc0)`);
    }

    const vendorChars: any[] = vendorService.characteristics ?? [];
    for (const char of vendorChars) {
      const uuid = char.uuid?.toLowerCase();
      if (uuid === VENDOR_WRITE_UUID || uuid === TI_VENDOR_WRITE_UUID)
        this.vendorWriteChar = char;
      if (uuid === VENDOR_NOTIFY_UUID || uuid === TI_VENDOR_NOTIFY_UUID)
        this.vendorNotifyChar = char;
    }

    if (!this.vendorWriteChar) {
      await this.disconnect();
      throw new Error(`Vendor write characteristic not found`);
    }

    this.log(`Found vendor service (${vendorLabel}): write=${this.vendorWriteChar.uuid}, notify=${this.vendorNotifyChar?.uuid ?? "none"}`);

    // Find FTMS service (1826) for treadmill data
    const ftmsService = services.find(
      (s: any) => s.uuid?.toLowerCase() === FTMS_SERVICE_UUID,
    );

    if (ftmsService) {
      const ftmsChars: any[] = ftmsService.characteristics ?? [];
      for (const char of ftmsChars) {
        const uuid = char.uuid?.toLowerCase();
        if (uuid === TREADMILL_DATA_UUID) {
          this.treadmillDataChar = char;
        }
        if (uuid === FTMS_CONTROL_POINT_UUID) {
          this.ftmsControlChar = char;
          this.log("Found FTMS control point (2ad9)");
        }
        // Custom vendor characteristic hidden inside FTMS service
        if (uuid === CUSTOM_CONTROL_UUID) {
          this.customControlChar = char;
          this.log(`Found custom control char (${CUSTOM_CONTROL_UUID.slice(0, 8)}...)`);
        }
      }
    }

    // Subscribe to fff1 notifications (vendor responses)
    if (this.vendorNotifyChar) {
      this.vendorNotifyChar.on("data", (data: Buffer) => {
        const bytes = new Uint8Array(data);
        this.log(`← fff1 (${data.length}B): ${toHex(bytes)}`);
        for (const cb of this.notificationCallbacks) cb(bytes);
      });

      await new Promise<void>((resolve) => {
        this.vendorNotifyChar.subscribe((err: Error | null) => {
          if (err) {
            this.log(`Subscribe fff1 failed: ${err.message}`);
          } else {
            this.log("Subscribed to fff1 notifications");
          }
          resolve();
        });
      });
    }

    // Subscribe to 2acd notifications (FTMS treadmill data)
    if (this.treadmillDataChar) {
      this.treadmillDataChar.on("data", (data: Buffer) => {
        const bytes = new Uint8Array(data);
        this.log(`← 2acd (${data.length}B): ${toHex(bytes)}`);
        for (const cb of this.notificationCallbacks) cb(bytes);
      });

      await new Promise<void>((resolve) => {
        this.treadmillDataChar.subscribe((err: Error | null) => {
          if (err) {
            this.log(`Subscribe 2acd failed: ${err.message}`);
          } else {
            this.log("Subscribed to 2acd notifications");
          }
          resolve();
        });
      });
    }

    // Subscribe to 2ad9 indications (FTMS control point responses)
    if (this.ftmsControlChar) {
      this.ftmsControlChar.on("data", (data: Buffer) => {
        const bytes = new Uint8Array(data);
        this.log(`← 2ad9 (${data.length}B): ${toHex(bytes)}`);
        for (const cb of this.notificationCallbacks) cb(bytes);
      });

      await new Promise<void>((resolve) => {
        this.ftmsControlChar.subscribe((err: Error | null) => {
          if (err) {
            this.log(`Subscribe 2ad9 failed: ${err.message}`);
          } else {
            this.log("Subscribed to 2ad9 indications");
          }
          resolve();
        });
      });
    }

    this.connected = true;
    this.log("Ready — ESLINKER protocol via fff2");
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
    this.ftmsControlChar = null;
    this.customControlChar = null;
    this.peripheral = null;
  }

  private _useWriteWithResponse = false;

  /**
   * Toggle between write-with-response (false) and writeWithoutResponse (true).
   * Some ESLINKER devices need the BLE ack handshake.
   */
  setWriteMode(withResponse: boolean): void {
    this._useWriteWithResponse = withResponse;
    this.log(`Write mode: ${withResponse ? "WRITE (with response)" : "WRITE_NO_RESPONSE"}`);
  }

  getWriteMode(): boolean {
    return this._useWriteWithResponse;
  }

  /**
   * Write ESLINKER command to fff2 vendor characteristic.
   */
  async write(data: Uint8Array): Promise<void> {
    if (!this.vendorWriteChar) {
      throw new Error("Not connected. Call connect() first.");
    }

    const buffer = Buffer.from(data);
    const noResp = !this._useWriteWithResponse;
    this.log(`→ fff2 (${data.length}B): ${toHex(data)} [${noResp ? "noResp" : "withResp"}]`);

    await new Promise<void>((resolve, reject) => {
      // false = write with response, true = writeWithoutResponse
      this.vendorWriteChar.write(buffer, noResp, (err: Error | null) => {
        if (err) {
          this.log(`fff2 write error: ${err.message}`);
          reject(new Error(`Write failed: ${err.message}`));
        } else {
          this.log("fff2 write OK");
          resolve();
        }
      });
    });
  }

  /**
   * Write to FTMS control point (2ad9).
   * Used to try FTMS start/speed after vendor init might have unlocked it.
   */
  async writeFtmsControl(data: Uint8Array): Promise<void> {
    if (!this.ftmsControlChar) {
      throw new Error("FTMS control point (2ad9) not found");
    }
    const buffer = Buffer.from(data);
    this.log(`→ 2ad9 (${data.length}B): ${toHex(data)}`);

    await new Promise<void>((resolve, reject) => {
      this.ftmsControlChar.write(buffer, false, (err: Error | null) => {
        if (err) {
          this.log(`2ad9 write error: ${err.message}`);
          reject(new Error(`FTMS write failed: ${err.message}`));
        } else {
          this.log("2ad9 write OK");
          resolve();
        }
      });
    });
  }

  /**
   * Write to vendor-specific custom control characteristic (d18d2c10...) inside FTMS.
   * This may be the actual motor control used by BesyFit app.
   */
  async writeCustomControl(data: Uint8Array): Promise<void> {
    if (!this.customControlChar) {
      throw new Error("Custom control characteristic not found");
    }
    const buffer = Buffer.from(data);
    const uuid = CUSTOM_CONTROL_UUID.slice(0, 8);
    this.log(`→ ${uuid} (${data.length}B): ${toHex(data)}`);

    await new Promise<void>((resolve, reject) => {
      this.customControlChar.write(buffer, false, (err: Error | null) => {
        if (err) {
          this.log(`${uuid} write error: ${err.message}`);
          reject(new Error(`Custom control write failed: ${err.message}`));
        } else {
          this.log(`${uuid} write OK`);
          resolve();
        }
      });
    });
  }

  onNotification(callback: (data: Uint8Array) => void): void {
    this.notificationCallbacks.push(callback);
  }

  onDisconnect(callback: () => void): void {
    this.disconnectCallbacks.push(callback);
  }

  isConnected(): boolean {
    return this.connected;
  }

  getDiscoveredServices(): DiscoveredService[] {
    return this._discoveredServices;
  }

  getActiveCharacteristics(): {
    writeUuid: string;
    notifyUuid: string;
  } | null {
    if (!this.vendorWriteChar) return null;
    return {
      writeUuid: "fff2",
      notifyUuid: "fff1+2acd",
    };
  }
}
