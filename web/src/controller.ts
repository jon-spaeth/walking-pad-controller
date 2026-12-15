import {
  MIN_COMMAND_INTERVAL_MS,
  MIN_SPEED_KMH,
  MAX_SPEED_KMH,
  START_SPEED_KMH,
  buildStartBelt,
  buildStopBelt,
  buildCadenzaInit,
  buildSetSpeed,
} from "./protocol";

/** Minimal transport the controller needs; implemented by WebBleAdapter. */
export interface Transport {
  write(data: Uint8Array): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  onVendorNotification(cb: (data: Uint8Array) => void): void;
  onDisconnect(cb: () => void): void;
}

export interface Status {
  running: boolean;
  speedKmh: number;
  elapsedSec: number;
  distanceM: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class WalkingPadController {
  private lastCommandTime = 0;
  private statusCb: ((s: Status) => void) | null = null;
  private disconnectCb: (() => void) | null = null;
  private initDone = false;
  private speedLoopTimer: ReturnType<typeof setInterval> | null = null;
  private _running = false;
  private _targetSpeed = 0;
  private startTime = 0;
  private totalDistance = 0;
  private lastTick = 0;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  cadenzaReady = false;

  constructor(private transport: Transport) {
    transport.onVendorNotification((d) => this.handleCadenza(d));
    transport.onDisconnect(() => {
      this.initDone = false;
      this._running = false;
      this.cadenzaReady = false;
      this.startTime = 0;
      this.totalDistance = 0;
      this.lastTick = 0;
      if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
      this.stopSpeedLoop();
      this.disconnectCb?.();
    });
  }

  get running() { return this._running; }
  get targetSpeed() { return this._targetSpeed; }
  isConnected() { return this.transport.isConnected(); }
  onStatus(cb: (s: Status) => void) { this.statusCb = cb; }
  onDisconnect(cb: () => void) { this.disconnectCb = cb; }

  /** CADENZA handshake — responds to the pad's challenge packets (ported 1:1). */
  private handleCadenza(d: Uint8Array): void {
    const w = (b: number[]) => this.throttledWrite(new Uint8Array(b)).catch(() => {});
    if (d.length === 3 && d[0] === 0x08 && d[1] === 0x01 && d[2] === 0xff) {
      w([0x08, 0x01, 0x01]);
    } else if (
      d.length === 6 && d[0] === 0x08 && d[1] === 0x04 && d[2] === 0x01 &&
      d[3] === 0x00 && d[4] === 0x00 && d[5] === 0x01
    ) {
      this.cadenzaReady = true;
      (async () => {
        await this.throttledWrite(new Uint8Array([0x08, 0x04, 0x01, 0x00, 0x00, 0x01]));
        await this.throttledWrite(new Uint8Array([0x09, 0x01, 0x01]));
        await this.throttledWrite(new Uint8Array([0x09, 0x01, 0x02]));
      })().catch(() => {});
      if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
      this.handshakeTimer = setTimeout(() => {
        const b = 0;
        w([0x08, 0x03, b, (b ^ 245) & 0xff, (b ^ 66) & 0xff]);
      }, 2000);
    } else if (
      d.length === 5 && d[0] === 0x08 && d[1] === 0x03 &&
      d[3] === ((d[2]! ^ 245) & 0xff) && d[4] === ((d[2]! ^ 222) & 0xff)
    ) {
      const b4 = d[4]!;
      w([0x08, 0x03, b4, (b4 ^ 245) & 0xff, (b4 ^ 66) & 0xff]);
    } else if (d.length === 3 && d[0] === 0x08 && d[1] === 0x01) {
      this.cadenzaReady = true;
      w([0x08, 0x01, 0x01]);
    } else if (d.length === 4 && d[0] === 0x08 && d[1] === 0x02) {
      this.cadenzaReady = true;
    }
  }

  /** Call right after the transport has connected. */
  async initConnection(): Promise<void> {
    this.initDone = false;
    this.cadenzaReady = false;
    for (const pkt of buildCadenzaInit()) {
      await this.throttledWrite(pkt);
      await sleep(100);
    }
    await sleep(500);
    this.initDone = true;
  }

  private snapshot(): Status {
    const now = Date.now();
    if (this._running && this.lastTick > 0) {
      this.totalDistance += this._targetSpeed * ((now - this.lastTick) / 1000) * (1000 / 3600);
    }
    this.lastTick = now;
    return {
      running: this._running,
      speedKmh: this._targetSpeed,
      elapsedSec: this.startTime > 0 ? Math.floor((now - this.startTime) / 1000) : 0,
      distanceM: Math.round(this.totalDistance),
    };
  }

  private emit() { this.statusCb?.(this.snapshot()); }

  private startSpeedLoop(): void {
    this.stopSpeedLoop();
    this.lastTick = Date.now();
    this.speedLoopTimer = setInterval(async () => {
      if (!this._running || this._targetSpeed <= 0) return;
      try { await this.throttledWrite(buildSetSpeed(this._targetSpeed)); } catch {}
      this.emit();
    }, 500);
  }

  private stopSpeedLoop(): void {
    if (this.speedLoopTimer) clearInterval(this.speedLoopTimer);
    this.speedLoopTimer = null;
  }

  async start(): Promise<void> {
    if (!this.initDone) await this.initConnection();
    await this.throttledWrite(buildStartBelt());
    await sleep(200);
    if (!this._running) {
      this._targetSpeed = START_SPEED_KMH;
      this.startTime = Date.now();
      this.totalDistance = 0;
    }
    await this.throttledWrite(buildSetSpeed(this._targetSpeed));
    this._running = true;
    this.startSpeedLoop();
    this.emit();
  }

  async stop(): Promise<void> {
    this.emit();
    this._running = false;
    this._targetSpeed = 0;
    this.stopSpeedLoop();
    await this.throttledWrite(buildSetSpeed(0));
    await sleep(200);
    await this.throttledWrite(buildStopBelt());
    this.emit();
  }

  async setSpeed(kmh: number): Promise<void> {
    if (kmh < MIN_SPEED_KMH || kmh > MAX_SPEED_KMH) {
      throw new Error(`Speed must be between ${MIN_SPEED_KMH} and ${MAX_SPEED_KMH} km/h`);
    }
    if (!this.initDone) await this.initConnection();
    this._targetSpeed = kmh;
    await this.throttledWrite(buildSetSpeed(kmh));
    this.emit();
  }

  async disconnect(): Promise<void> {
    this.stopSpeedLoop();
    this._running = false;
    try { await this.throttledWrite(buildStopBelt()); } catch {}
    await this.transport.disconnect();
  }

  // Serialise writes: GATT allows one operation at a time, and the pad wants >=200ms gaps.
  private queue: Promise<void> = Promise.resolve();
  private throttledWrite(data: Uint8Array): Promise<void> {
    const run = async () => {
      const elapsed = Date.now() - this.lastCommandTime;
      if (elapsed < MIN_COMMAND_INTERVAL_MS) await sleep(MIN_COMMAND_INTERVAL_MS - elapsed);
      await this.transport.write(data);
      this.lastCommandTime = Date.now();
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}
