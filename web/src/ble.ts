import { VENDOR_SERVICE, VENDOR_NOTIFY, VENDOR_WRITE, FTMS_SERVICE } from "./protocol";
import type { Transport } from "./controller";

const matches = (uuid: string, short: number) =>
  uuid.toLowerCase().startsWith(`0000${short.toString(16).padStart(4, "0")}-`);

/** Web Bluetooth transport for the pad's vendor (fff0) channel. */
export class WebBleAdapter implements Transport {
  private device: BluetoothDevice | null = null;
  private writeChar: BluetoothRemoteGATTCharacteristic | null = null;
  private vendorCbs: Array<(d: Uint8Array) => void> = [];
  private disconnectCbs: Array<() => void> = [];

  get deviceName(): string { return this.device?.name ?? "Walking pad"; }

  /** Must be called from a user gesture (button click). */
  async connect(showAll = false): Promise<void> {
    const bt = navigator.bluetooth;
    if (!bt) throw new Error("Web Bluetooth is not available in this browser.");

    this.device = await bt.requestDevice(
      showAll
        ? { acceptAllDevices: true, optionalServices: [VENDOR_SERVICE, FTMS_SERVICE] }
        : { filters: [{ services: [FTMS_SERVICE] }], optionalServices: [VENDOR_SERVICE] },
    );
    this.device.addEventListener("gattserverdisconnected", () => {
      this.writeChar = null;
      for (const cb of this.disconnectCbs) cb();
    });

    const server = await this.device.gatt!.connect();
    const services = await server.getPrimaryServices();
    let notifyChar: BluetoothRemoteGATTCharacteristic | null = null;
    for (const svc of services) {
      let chars: BluetoothRemoteGATTCharacteristic[] = [];
      try { chars = await svc.getCharacteristics(); } catch { continue; }
      for (const c of chars) {
        if (matches(c.uuid, VENDOR_WRITE)) this.writeChar = c;
        else if (matches(c.uuid, VENDOR_NOTIFY)) notifyChar = c;
      }
    }
    if (!this.writeChar) {
      server.disconnect();
      throw new Error("This doesn't look like the treadmill (control characteristic fff2 not found).");
    }
    if (notifyChar) {
      notifyChar.addEventListener("characteristicvaluechanged", (ev) => {
        const v = (ev.target as BluetoothRemoteGATTCharacteristic).value!;
        const bytes = new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
        for (const cb of this.vendorCbs) cb(bytes);
      });
      await notifyChar.startNotifications();
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.writeChar) throw new Error("Not connected.");
    const c = this.writeChar as any;
    if (c.writeValueWithResponse) await c.writeValueWithResponse(data);
    else await c.writeValue(data);
  }

  async disconnect(): Promise<void> {
    this.device?.gatt?.disconnect();
    this.writeChar = null;
  }

  isConnected(): boolean { return !!this.device?.gatt?.connected && !!this.writeChar; }
  onVendorNotification(cb: (d: Uint8Array) => void) { this.vendorCbs.push(cb); }
  onDisconnect(cb: () => void) { this.disconnectCbs.push(cb); }
}
