import type { BleAdapter, BleDevice } from "./ble/types";
import {
  buildStartBelt,
  buildStopBelt,
  buildCadenzaInit,
  buildSetSpeed,
} from "./protocol/commands";
import {
  MIN_COMMAND_INTERVAL_MS,
  MIN_SPEED_KMH,
  MAX_SPEED_KMH,
  SERVICE_UUID_SHORT,
  USER_WEIGHT_KG,
} from "./protocol/constants";
import { BeltState, type WalkingPadStatus } from "./protocol/types";

export class WalkingPadController {
  private adapter: BleAdapter;
  private lastCommandTime = 0;
  private statusCallback: ((status: WalkingPadStatus) => void) | null = null;
  private disconnectCallback: (() => void) | null = null;
  private lastScanResults: BleDevice[] = [];
  private initDone = false;

  private speedLoopTimer: ReturnType<typeof setInterval> | null = null;
  private _running = false;
  private _targetSpeed = 0;

  private _startTime = 0;
  private _totalDistance = 0;
  private _lastTickTime = 0;

  private _cadenzaReady = false;
  private _cadenzaHandshakeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(adapter: BleAdapter) {
    this.adapter = adapter;

    this.adapter.onVendorNotification((data) => {
      this.handleCadenzaNotification(data);
    });

    this.adapter.onDisconnect(() => {
      this.initDone = false;
      this._running = false;
      this._cadenzaReady = false;
      this._startTime = 0;
      this._totalDistance = 0;
      this._lastTickTime = 0;
      if (this._cadenzaHandshakeTimer) {
        clearTimeout(this._cadenzaHandshakeTimer);
        this._cadenzaHandshakeTimer = null;
      }
      this.stopSpeedLoop();
      this.disconnectCallback?.();
    });
  }

  /**
   * CADENZA interactive handshake — responds to device challenge packets.
   */
  private handleCadenzaNotification(data: Uint8Array): void {
    if (data.length === 3 && data[0] === 0x08 && data[1] === 0x01 && data[2] === 0xff) {
      this.throttledWrite(new Uint8Array([0x08, 0x01, 0x01])).catch(() => {});
    } else if (
      data.length === 6 &&
      data[0] === 0x08 && data[1] === 0x04 && data[2] === 0x01 &&
      data[3] === 0x00 && data[4] === 0x00 && data[5] === 0x01
    ) {
      this._cadenzaReady = true;
      (async () => {
        await this.throttledWrite(new Uint8Array([0x08, 0x04, 0x01, 0x00, 0x00, 0x01]));
        await this.throttledWrite(new Uint8Array([0x09, 0x01, 0x01]));
        await this.throttledWrite(new Uint8Array([0x09, 0x01, 0x02]));
      })().catch(() => {});
      if (this._cadenzaHandshakeTimer) clearTimeout(this._cadenzaHandshakeTimer);
      this._cadenzaHandshakeTimer = setTimeout(() => {
        const b = 0;
        this.throttledWrite(
          new Uint8Array([0x08, 0x03, b, (b ^ 245) & 0xff, (b ^ 66) & 0xff]),
        ).catch(() => {});
      }, 2000);
    } else if (
      data.length === 5 && data[0] === 0x08 && data[1] === 0x03 &&
      data[3] === ((data[2]! ^ 245) & 0xff) &&
      data[4] === ((data[2]! ^ 222) & 0xff)
    ) {
      const b4 = data[4]!;
      this.throttledWrite(
        new Uint8Array([0x08, 0x03, b4, (b4 ^ 245) & 0xff, (b4 ^ 66) & 0xff]),
      ).catch(() => {});
    } else if (data.length === 3 && data[0] === 0x08 && data[1] === 0x01) {
      this._cadenzaReady = true;
      this.throttledWrite(new Uint8Array([0x08, 0x01, 0x01])).catch(() => {});
    } else if (data.length === 4 && data[0] === 0x08 && data[1] === 0x02) {
      this._cadenzaReady = true;
    }
  }

  private emitStatus(): void {
    const now = Date.now();
    if (this._running && this._lastTickTime > 0) {
      const dtSeconds = (now - this._lastTickTime) / 1000;
      this._totalDistance += this._targetSpeed * dtSeconds * (1000 / 3600);
    }
    this._lastTickTime = now;

    const elapsedTime = this._startTime > 0
      ? Math.floor((now - this._startTime) / 1000)
      : 0;

    const hours = elapsedTime / 3600;
    const met = this._targetSpeed > 0 ? 1.5 + this._targetSpeed * 0.5 : 0;

    const status: WalkingPadStatus = {
      beltState: this._running ? BeltState.Running : BeltState.Idle,
      speed: this._targetSpeed,
      averageSpeed: hours > 0 ? (this._totalDistance / 1000) / hours : 0,
      totalDistance: Math.round(this._totalDistance),
      elapsedTime,
      totalEnergy: Math.round(met * USER_WEIGHT_KG * hours),
      heartRate: 0,
    };
    this.statusCallback?.(status);
  }

  get running(): boolean {
    return this._running;
  }

  get targetSpeed(): number {
    return this._targetSpeed;
  }

  async scan(durationMs = 5000): Promise<BleDevice[]> {
    this.lastScanResults = await this.adapter.scan(durationMs);
    return this.lastScanResults;
  }

  getScanResults(): BleDevice[] {
    return this.lastScanResults;
  }

  getWalkingPadDevices(): BleDevice[] {
    return this.lastScanResults.filter((d) =>
      d.serviceUuids.some(
        (uuid) =>
          uuid.toLowerCase() === SERVICE_UUID_SHORT ||
          uuid.toLowerCase().includes(SERVICE_UUID_SHORT),
      ),
    );
  }

  async connectByIndex(index: number): Promise<void> {
    const device = this.lastScanResults[index];
    if (!device) {
      throw new Error(`Invalid device index: ${index}`);
    }
    await this.adapter.connect(device.id);
    await this.initConnection();
  }

  async connectToDevice(device: BleDevice): Promise<void> {
    await this.adapter.connect(device.id);
    await this.initConnection();
  }

  private async initConnection(): Promise<void> {
    this.initDone = false;
    this._cadenzaReady = false;

    const initPackets = buildCadenzaInit();
    for (const pkt of initPackets) {
      await this.throttledWrite(pkt);
      await Bun.sleep(100);
    }
    await Bun.sleep(500);

    this.initDone = true;
  }

  private startSpeedLoop(): void {
    this.stopSpeedLoop();
    this._lastTickTime = Date.now();
    this.speedLoopTimer = setInterval(async () => {
      if (!this._running || this._targetSpeed <= 0) return;
      try {
        await this.throttledWrite(buildSetSpeed(this._targetSpeed));
      } catch {}
      this.emitStatus();
    }, 500);
  }

  private stopSpeedLoop(): void {
    if (this.speedLoopTimer) {
      clearInterval(this.speedLoopTimer);
      this.speedLoopTimer = null;
    }
  }

  async start(): Promise<void> {
    if (!this.initDone) {
      await this.initConnection();
    }

    await this.throttledWrite(buildStartBelt());
    await Bun.sleep(200);

    if (!this._running) {
      this._targetSpeed = 2.0;
      this._startTime = Date.now();
      this._totalDistance = 0;
    }
    await this.throttledWrite(buildSetSpeed(this._targetSpeed));

    this._running = true;
    this.startSpeedLoop();
  }

  async stop(): Promise<void> {
    this.emitStatus();
    this._running = false;
    this._targetSpeed = 0;
    this.stopSpeedLoop();
    await this.throttledWrite(buildSetSpeed(0));
    await Bun.sleep(200);
    await this.throttledWrite(buildStopBelt());
    this.emitStatus();
  }

  async setSpeed(kmh: number): Promise<void> {
    if (kmh < MIN_SPEED_KMH || kmh > MAX_SPEED_KMH) {
      throw new Error(
        `Speed must be between ${MIN_SPEED_KMH} and ${MAX_SPEED_KMH} km/h`,
      );
    }
    if (!this.initDone) {
      await this.initConnection();
    }
    this._targetSpeed = kmh;
    await this.throttledWrite(buildSetSpeed(kmh));
    this.emitStatus();
  }

  getStatus(): WalkingPadStatus | null {
    if (!this._startTime) return null;
    const now = Date.now();
    const elapsedTime = Math.floor((now - this._startTime) / 1000);
    const hours = elapsedTime / 3600;
    const met = this._targetSpeed > 0 ? 1.5 + this._targetSpeed * 0.5 : 0;
    return {
      beltState: this._running ? BeltState.Running : BeltState.Idle,
      speed: this._targetSpeed,
      averageSpeed: hours > 0 ? (this._totalDistance / 1000) / hours : 0,
      totalDistance: Math.round(this._totalDistance),
      elapsedTime,
      totalEnergy: Math.round(met * USER_WEIGHT_KG * hours),
      heartRate: 0,
    };
  }

  onStatus(callback: (status: WalkingPadStatus) => void): void {
    this.statusCallback = callback;
  }

  onDisconnect(callback: () => void): void {
    this.disconnectCallback = callback;
  }

  async disconnect(): Promise<void> {
    this.stopSpeedLoop();
    this._running = false;
    try {
      await this.throttledWrite(buildStopBelt());
    } catch {}
    await this.adapter.disconnect();
  }

  isConnected(): boolean {
    return this.adapter.isConnected();
  }

  private async throttledWrite(data: Uint8Array): Promise<void> {
    const now = Date.now();
    const elapsed = now - this.lastCommandTime;
    if (elapsed < MIN_COMMAND_INTERVAL_MS) {
      await Bun.sleep(MIN_COMMAND_INTERVAL_MS - elapsed);
    }
    await this.adapter.write(data);
    this.lastCommandTime = Date.now();
  }
}
