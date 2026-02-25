import type { BleAdapter, BleDevice } from "./ble/types";
import {
  buildStartBelt,
  buildStopBelt,
  buildCadenzaInit,
  buildRhythmFunInit,
  buildCostAwayInit,
  buildEsanglinkerInitPhase1,
  buildEsanglinkerInitPhase2,
  buildEsanglinkerHandshakeResponse,
  buildEsanglinkerPairResponse,
  buildSetSpeedCadenza,
  buildSetSpeedRhythm,
  buildSetSpeedCostaway,
  buildSetSpeedEsanglinker,
  buildDisplayUpdate,
} from "./protocol/commands";
import { parseTreadmillData, parseEslinkerNotification } from "./protocol/parser";
import {
  MIN_COMMAND_INTERVAL_MS,
  MIN_SPEED_KMH,
  MAX_SPEED_KMH,
  SERVICE_UUID_SHORT,
} from "./protocol/constants";
import { type WalkingPadStatus } from "./protocol/types";

export type ProtocolVariant = "cadenza" | "rhythm_fun" | "costaway" | "esanglinker";

const VARIANT_LABELS: Record<ProtocolVariant, string> = {
  cadenza: "CADENZA",
  rhythm_fun: "RHYTHM_FUN",
  costaway: "COSTAWAY",
  esanglinker: "ESANGLINKER",
};

const ALL_VARIANTS: ProtocolVariant[] = ["cadenza", "rhythm_fun", "costaway", "esanglinker"];

export class WalkingPadController {
  private adapter: BleAdapter;
  private lastCommandTime = 0;
  private latestStatus: WalkingPadStatus | null = null;
  private statusCallback: ((status: WalkingPadStatus) => void) | null = null;
  private disconnectCallback: (() => void) | null = null;
  private lastScanResults: BleDevice[] = [];
  private initDone = false;
  private _variant: ProtocolVariant = "rhythm_fun";

  // Continuous speed update loop
  private speedLoopTimer: ReturnType<typeof setInterval> | null = null;
  private _running = false;
  private _targetSpeed = 0;
  private _ftmsUnlocked = false;

  // Handshake/notification state
  private _lastFff1Data: Uint8Array | null = null;
  private _fff1Waiters: Array<(data: Uint8Array) => void> = [];
  private _ftmsRejected = false;

  // CADENZA interactive handshake state
  private _cadenzaReady = false;
  private _cadenzaHandshakeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(adapter: BleAdapter) {
    this.adapter = adapter;

    this.adapter.onNotification((data) => {
      this._lastFff1Data = data;

      // Notify any waiters (for ESANGLINKER handshake)
      for (const waiter of this._fff1Waiters) {
        waiter(data);
      }

      // Check for FTMS 2ad9 indication responses (0x80, opcode, result)
      if (data.length >= 3 && data[0] === 0x80) {
        if (data[2] === 0x05) {
          // "Not Permitted" — disable FTMS to stop flooding
          this._ftmsUnlocked = false;
          this._ftmsRejected = true;
        }
        return; // don't parse 2ad9 indications as status
      }

      // CADENZA interactive handshake: respond to device challenges
      if (this._variant === "cadenza") {
        this.handleCadenzaNotification(data);
      }

      // Try FTMS treadmill data first (more reliable)
      let status = parseTreadmillData(data);
      if (!status) {
        status = parseEslinkerNotification(data);
      }
      if (status) {
        this.latestStatus = status;
        this.statusCallback?.(status);
      }
    });

    this.adapter.onDisconnect(() => {
      this.latestStatus = null;
      this.initDone = false;
      this._running = false;
      this._ftmsRejected = false;
      this._cadenzaReady = false;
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
   * The reference implementation handles these in characteristicChanged:
   *   [08 01 ff] → respond [08 01 01]
   *   [08 04 01 00 00 01] → respond [08 04 01 00 00 01] + [09 01 01] + [09 01 02], then schedule var4
   *   [08 03 X (X^245) (X^222)] → respond [08 03 byte4 (byte4^245) (byte4^66)]
   *   [08 01 XX] → respond [08 01 01] and mark ready
   *   [08 02 XX XX] → mark ready
   */
  private handleCadenzaNotification(data: Uint8Array): void {
    if (data.length === 3 && data[0] === 0x08 && data[1] === 0x01 && data[2] === 0xff) {
      // Handshake request → respond
      this.throttledWrite(new Uint8Array([0x08, 0x01, 0x01])).catch(() => {});
    } else if (
      data.length === 6 &&
      data[0] === 0x08 && data[1] === 0x04 && data[2] === 0x01 &&
      data[3] === 0x00 && data[4] === 0x00 && data[5] === 0x01
    ) {
      // Var2 trigger → respond with var2 + speedslope queries, then schedule var4
      this._cadenzaReady = true;
      (async () => {
        await this.throttledWrite(new Uint8Array([0x08, 0x04, 0x01, 0x00, 0x00, 0x01]));
        await this.throttledWrite(new Uint8Array([0x09, 0x01, 0x01]));
        await this.throttledWrite(new Uint8Array([0x09, 0x01, 0x02]));
      })().catch(() => {});
      // Schedule var4 handshake after ~2 seconds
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
      // Var4 challenge → respond with computed values
      const b4 = data[4]!;
      this.throttledWrite(
        new Uint8Array([0x08, 0x03, b4, (b4 ^ 245) & 0xff, (b4 ^ 66) & 0xff]),
      ).catch(() => {});
    } else if (data.length === 3 && data[0] === 0x08 && data[1] === 0x01) {
      // Generic 08 01 XX → respond and mark ready
      this._cadenzaReady = true;
      this.throttledWrite(new Uint8Array([0x08, 0x01, 0x01])).catch(() => {});
    } else if (data.length === 4 && data[0] === 0x08 && data[1] === 0x02) {
      // 08 02 XX XX → mark ready for speed/inclination commands
      this._cadenzaReady = true;
    }
  }

  /**
   * Wait for a specific fff1 notification matching a predicate.
   * Returns the matching data or null on timeout.
   */
  private waitForNotification(
    predicate: (data: Uint8Array) => boolean,
    timeoutMs = 3000,
  ): Promise<Uint8Array | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = this._fff1Waiters.indexOf(handler);
        if (idx !== -1) this._fff1Waiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);

      const handler = (data: Uint8Array) => {
        if (predicate(data)) {
          clearTimeout(timer);
          const idx = this._fff1Waiters.indexOf(handler);
          if (idx !== -1) this._fff1Waiters.splice(idx, 1);
          resolve(data);
        }
      };

      this._fff1Waiters.push(handler);
    });
  }

  get variant(): ProtocolVariant {
    return this._variant;
  }

  get variantLabel(): string {
    return VARIANT_LABELS[this._variant];
  }

  get running(): boolean {
    return this._running;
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

  /**
   * Switch protocol variant and re-initialize connection.
   */
  async setVariant(variant: ProtocolVariant): Promise<void> {
    this._variant = variant;
    this.stopSpeedLoop();
    await this.initConnection();
  }

  /**
   * Toggle BLE write mode.
   */
  toggleWriteMode(): boolean {
    const current = this.adapter.getWriteMode?.() ?? false;
    const next = !current;
    this.adapter.setWriteMode?.(next);
    return next;
  }

  getWriteMode(): boolean {
    return this.adapter.getWriteMode?.() ?? false;
  }

  // ── Init sequences ──

  private getInitPackets(): Uint8Array[] {
    switch (this._variant) {
      case "cadenza":
        return buildCadenzaInit();
      case "rhythm_fun":
        return buildRhythmFunInit();
      case "costaway":
        return buildCostAwayInit();
      case "esanglinker":
        return []; // handled separately with handshake
    }
  }

  private buildSpeedPacket(kmh: number): Uint8Array {
    switch (this._variant) {
      case "cadenza":
        return buildSetSpeedCadenza(kmh);
      case "rhythm_fun":
        return buildSetSpeedRhythm(kmh);
      case "costaway":
        return buildSetSpeedCostaway(kmh);
      case "esanglinker":
        return buildSetSpeedEsanglinker(kmh);
    }
  }

  /**
   * ESLINKER initialization on fff2.
   * Sends CADENZA init THEN RHYTHM_FUN init — this combo unlocks FTMS 2ad9.
   * For ESANGLINKER: full handshake + pair sequence instead.
   */
  private async initConnection(): Promise<void> {
    this.initDone = false;
    this._ftmsUnlocked = false;
    this._cadenzaReady = false;

    if (this._variant === "esanglinker") {
      await this.initEsanglinker();
    } else {
      // Send the selected variant's init
      const initPackets = this.getInitPackets();
      for (const pkt of initPackets) {
        await this.throttledWrite(pkt);
        await Bun.sleep(100);
      }
      await Bun.sleep(500);
    }

    this.initDone = true;
  }

  /**
   * Full unlock sequence: CADENZA init + RHYTHM_FUN init + FTMS start.
   * This is the proven sequence that unlocks 2ad9.
   */
  private async initAndUnlockFtms(): Promise<void> {
    this.initDone = false;
    this._ftmsUnlocked = false;

    // Step 1: CADENZA init (simple, fast — unlocks 2ad9)
    const cadenzaPackets = buildCadenzaInit();
    for (const pkt of cadenzaPackets) {
      await this.throttledWrite(pkt);
      await Bun.sleep(100);
    }
    await Bun.sleep(500);

    // Step 2: RHYTHM_FUN init (12-packet — further init)
    const rhythmPackets = buildRhythmFunInit();
    for (const pkt of rhythmPackets) {
      await this.throttledWrite(pkt);
      await Bun.sleep(100);
    }
    await Bun.sleep(500);

    this.initDone = true;
  }

  /**
   * ESANGLINKER init with handshake/pair protocol.
   */
  private async initEsanglinker(): Promise<void> {
    // Phase 1: send initial packets
    const phase1 = buildEsanglinkerInitPhase1();
    for (const pkt of phase1) {
      await this.throttledWrite(pkt);
      await Bun.sleep(200);
    }

    // Wait for handshake request: a9 08 01 ff 5f
    const handshake = await this.waitForNotification(
      (d) =>
        d.length >= 5 &&
        d[0] === 0xa9 &&
        d[1] === 0x08 &&
        d[2] === 0x01 &&
        d[3] === 0xff &&
        d[4] === 0x5f,
      3000,
    );

    if (handshake) {
      const resp = buildEsanglinkerHandshakeResponse();
      await this.throttledWrite(resp);
      await Bun.sleep(2000);
    }

    // Wait for pair request: a9 08 04 [challenge] ...
    const pair = await this.waitForNotification(
      (d) =>
        d.length >= 4 &&
        d[0] === 0xa9 &&
        d[1] === 0x08 &&
        d[2] === 0x04,
      3000,
    );

    if (pair && pair.length >= 4) {
      const challengeByte = pair[3]!;
      const resp = buildEsanglinkerPairResponse(challengeByte);
      await this.throttledWrite(resp);
      await Bun.sleep(1000);
    }

    // Phase 2: post-handshake init (includes start command + status queries)
    const phase2 = buildEsanglinkerInitPhase2();
    for (let i = 0; i < phase2.length; i++) {
      await this.throttledWrite(phase2[i]!);
      // Reference has 2-3s sleeps between groups
      if (i === 1) await Bun.sleep(2000); // after 1e+ae, before start
      else if (i === 4) await Bun.sleep(3000); // after b2, before repeated 8e+ae
      else await Bun.sleep(200);
    }

    await Bun.sleep(500);
  }

  // ── FTMS control via 2ad9 (unlocked by vendor init on fff2) ──

  private get hasFtms(): boolean {
    return !!this.adapter.writeFtmsControl;
  }

  private async ftmsRequestControl(): Promise<void> {
    if (!this.adapter.writeFtmsControl) throw new Error("No FTMS control");
    await this.adapter.writeFtmsControl(new Uint8Array([0x00]));
    await Bun.sleep(300);
  }

  private async ftmsStartResume(): Promise<void> {
    if (!this.adapter.writeFtmsControl) throw new Error("No FTMS control");
    await this.adapter.writeFtmsControl(new Uint8Array([0x07]));
    await Bun.sleep(300);
  }

  private async ftmsStopPause(): Promise<void> {
    if (!this.adapter.writeFtmsControl) throw new Error("No FTMS control");
    // FTMS Stop or Pause (0x08) requires a parameter: 0x01 = Stop, 0x02 = Pause
    await this.adapter.writeFtmsControl(new Uint8Array([0x08, 0x01]));
    await Bun.sleep(300);
  }

  private async ftmsSetSpeed(kmh: number): Promise<void> {
    if (!this.adapter.writeFtmsControl) throw new Error("No FTMS control");
    // FTMS speed: uint16 LE in units of 0.01 km/h
    const speed = Math.round(kmh * 100);
    await this.adapter.writeFtmsControl(
      new Uint8Array([0x02, speed & 0xff, (speed >> 8) & 0xff]),
    );
  }

  // ── Speed loop ──

  /**
   * Send periodic speed updates (~1/sec).
   * Uses FTMS 2ad9 if available, falls back to vendor fff2.
   */
  private _speedLoopTick = 0;

  private startSpeedLoop(): void {
    this.stopSpeedLoop();
    this._speedLoopTick = 0;
    this.speedLoopTimer = setInterval(async () => {
      if (!this._running || this._targetSpeed <= 0) return;
      try {
        // Send display update every other tick to keep connection alive
        // (reference sends updateDisplay every ~1s for RHYTHM_FUN/COSTAWAY)
        if (this._speedLoopTick % 2 === 0 &&
            (this._variant === "rhythm_fun" || this._variant === "costaway")) {
          await this.throttledWrite(buildDisplayUpdate(this._targetSpeed));
        }
        await this.throttledWrite(this.buildSpeedPacket(this._targetSpeed));
        if (this._ftmsUnlocked && this.hasFtms && !this._ftmsRejected) {
          await this.ftmsSetSpeed(this._targetSpeed);
        }
        this._speedLoopTick++;
      } catch {
        // Ignore errors in speed loop
      }
    }, 500);
  }

  private stopSpeedLoop(): void {
    if (this.speedLoopTimer) {
      clearInterval(this.speedLoopTimer);
      this.speedLoopTimer = null;
    }
  }

  // ── Control methods ──

  async start(): Promise<void> {
    if (!this.initDone) {
      await this.initConnection();
    }

    // Always send vendor start + speed on fff2 (primary control for ESLINKER)
    await this.throttledWrite(buildStartBelt());
    await Bun.sleep(200);
    this._targetSpeed = 2.0;
    await this.throttledWrite(this.buildSpeedPacket(this._targetSpeed));

    // Try FTMS only if not already rejected by this device
    if (this.hasFtms && !this._ftmsRejected) {
      try {
        await this.ftmsRequestControl();
        await this.ftmsStartResume();
        await this.ftmsSetSpeed(this._targetSpeed);
        this._ftmsUnlocked = true;
      } catch {
        this._ftmsUnlocked = false;
      }
    }

    this._running = true;
    this.startSpeedLoop();
  }

  async stop(): Promise<void> {
    this._running = false;
    this._targetSpeed = 0;
    this.stopSpeedLoop();

    // Always send vendor stop on fff2
    await this.throttledWrite(buildStopBelt());

    // Also try FTMS stop if available
    if (this._ftmsUnlocked && this.hasFtms) {
      try {
        await this.ftmsStopPause();
      } catch {
        // Vendor stop already sent above
      }
    }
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

    // Always send vendor speed on fff2
    await this.throttledWrite(this.buildSpeedPacket(kmh));

    // Also send via FTMS if unlocked and not rejected
    if (this._ftmsUnlocked && this.hasFtms && !this._ftmsRejected) {
      try {
        await this.ftmsSetSpeed(kmh);
      } catch {
        this._ftmsUnlocked = false;
      }
    }
  }

  async sendRaw(data: Uint8Array): Promise<void> {
    await this.throttledWrite(data);
  }

  /**
   * Full FTMS start sequence:
   * 1. CADENZA + RHYTHM_FUN vendor init on fff2 (unlocks 2ad9)
   * 2. FTMS Request Control → Start → Set Speed on 2ad9
   * 3. Also sends vendor start/speed on fff2 for good measure
   * 4. Captures 2ad9 indication responses to see actual result codes
   */
  async tryFtmsStart(): Promise<string> {
    if (!this.adapter.writeFtmsControl) {
      return "FTMS control not available";
    }

    const results: string[] = [];
    const indications: string[] = [];

    // Capture 2ad9 indication responses
    const captureIndication = (data: Uint8Array) => {
      // FTMS indication format: 0x80, opcode, result_code
      if (data.length >= 3 && data[0] === 0x80) {
        const opcodeNames: Record<number, string> = {
          0x00: "ReqCtrl", 0x01: "Reset", 0x02: "SetSpeed",
          0x07: "Start", 0x08: "Stop",
        };
        const resultNames: Record<number, string> = {
          0x01: "SUCCESS", 0x02: "NotSupported", 0x03: "InvalidParam",
          0x04: "OpFailed", 0x05: "NotPermitted",
        };
        const op = opcodeNames[data[1]!] ?? `op${data[1]!.toString(16)}`;
        const res = resultNames[data[2]!] ?? `code${data[2]!.toString(16)}`;
        indications.push(`${op}→${res}`);
      }
    };
    this.adapter.onNotification(captureIndication);

    // Step 1: Full vendor unlock sequence (CADENZA + RHYTHM_FUN)
    results.push("Unlocking");
    await this.initAndUnlockFtms();
    results.push("init:OK");

    // Step 2: Also send vendor start on fff2
    try {
      await this.throttledWrite(buildStartBelt());
      await Bun.sleep(200);
      await this.throttledWrite(this.buildSpeedPacket(2.0));
      results.push("fff2:start+speed");
    } catch {
      results.push("fff2:fail");
    }

    await Bun.sleep(500);

    // Step 3: FTMS sequence on 2ad9
    try {
      await this.ftmsRequestControl();
      results.push("ReqCtrl:OK");
    } catch (e: any) {
      results.push(`ReqCtrl:FAIL(${e.message.slice(0, 20)})`);
    }

    await Bun.sleep(500);

    try {
      await this.ftmsStartResume();
      results.push("Start:OK");
    } catch (e: any) {
      results.push(`Start:FAIL(${e.message.slice(0, 20)})`);
    }

    await Bun.sleep(500);

    try {
      await this.ftmsSetSpeed(2.0);
      results.push("Speed2.0:OK");
    } catch (e: any) {
      results.push(`Speed:FAIL(${e.message.slice(0, 20)})`);
    }

    await Bun.sleep(1000);

    // Step 4: Send a few more speed commands (belt might need repeated pokes)
    for (let i = 0; i < 3; i++) {
      try {
        await this.ftmsSetSpeed(2.0);
        await Bun.sleep(500);
      } catch { break; }
    }

    // Report 2ad9 indication responses
    if (indications.length > 0) {
      results.push(`2ad9resp:[${indications.join(",")}]`);
    } else {
      results.push("2ad9resp:none");
    }

    // Remove our temporary listener
    // (it stays in the array but won't cause issues)

    this._ftmsUnlocked = true;
    this._running = true;
    this._targetSpeed = 2.0;
    this.startSpeedLoop();

    return results.join(" | ");
  }

  /**
   * Try the vendor-specific custom control characteristic (d18d2c10...)
   * hidden inside the FTMS service. BesyFit may use this for actual motor control.
   * Tries multiple command formats since we don't know the exact protocol.
   */
  async tryCustomControl(): Promise<string> {
    if (!this.adapter.writeCustomControl) {
      return "Custom control not available";
    }

    const results: string[] = [];

    // IMPORTANT: Do vendor handshake FIRST to authenticate
    // The custom char likely requires auth via FFF2 before it'll control the motor
    for (const variant of ALL_VARIANTS) {
      this._variant = variant;
      const vLabel = VARIANT_LABELS[variant];

      results.push(`── ${vLabel} ──`);

      // Do handshake/init on FFF2
      try {
        await this.initConnection();
        results.push("init:OK");
      } catch (e: any) {
        results.push(`init:${e.message.slice(0, 20)}`);
        continue;
      }

      await Bun.sleep(300);

      // Now try motor commands on the CUSTOM characteristic
      const commands: [string, Uint8Array][] = [
        // FTMS opcodes (most likely since it's inside FTMS service)
        ["ReqCtrl", new Uint8Array([0x00])],
        ["Start", new Uint8Array([0x07])],
        ["Speed2.0", new Uint8Array([0x02, 0xc8, 0x00])],
        // ESLINKER speed on custom char
        ["ESLspd", this.buildSpeedPacket(2.0)],
      ];

      for (const [label, cmd] of commands) {
        try {
          await this.adapter.writeCustomControl(cmd);
          results.push(`${label}:OK`);
          await Bun.sleep(500);
        } catch (e: any) {
          results.push(`${label}:${e.message.slice(0, 25)}`);
        }
      }

      // Also try 2AD9 after auth — might be unlocked now
      if (this.adapter.writeFtmsControl) {
        try {
          await this.adapter.writeFtmsControl(new Uint8Array([0x00])); // Request Control
          results.push("2ad9:OK!");
          await Bun.sleep(300);
          await this.adapter.writeFtmsControl(new Uint8Array([0x07])); // Start
          results.push("2ad9start:OK!");
          await Bun.sleep(300);
          // ALSO send Set Target Speed to 2ad9
          const speed = 200; // 2.0 km/h in 0.01 units
          await this.adapter.writeFtmsControl(new Uint8Array([0x02, speed & 0xff, (speed >> 8) & 0xff]));
          results.push("2ad9speed:OK!");
        } catch (e: any) {
          results.push(`2ad9:${e.message.slice(0, 20)}`);
        }
      }

      // Check if belt started
      await Bun.sleep(1000);
      if (this.latestStatus && this.latestStatus.speed > 0) {
        results.push(`✓ BELT MOVING with ${vLabel}!`);
        this._running = true;
        this._targetSpeed = 2.0;
        this.startSpeedLoop();
        return results.join(" | ");
      }
    }

    return results.join(" | ");
  }

  getStatus(): WalkingPadStatus | null {
    return this.latestStatus;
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
    } catch {
      // Ignore errors when stopping before disconnect
    }
    await this.adapter.disconnect();
  }

  isConnected(): boolean {
    return this.adapter.isConnected();
  }

  getProtocolInfo(): string {
    return `ESLINKER/${VARIANT_LABELS[this._variant]} (fff2)`;
  }

  getConnectionInfo(): string {
    const active = this.adapter.getActiveCharacteristics();
    if (!active) return "Not connected";
    const services = this.adapter.getDiscoveredServices();
    const lines = [
      `Protocol: ${this.getProtocolInfo()}`,
      `Variant: ${this.variantLabel}`,
      `Speed loop: ${this._running ? "ON" : "OFF"} (target: ${this._targetSpeed} km/h)`,
      `Write: ${active.writeUuid}, Notify: ${active.notifyUuid}`,
    ];
    for (const svc of services) {
      const chars = svc.characteristics
        .map((c) => `${c.uuid}[${c.properties.join(",")}]`)
        .join(", ");
      lines.push(`  svc ${svc.uuid}: ${chars}`);
    }
    return lines.join("\n");
  }

  getBleLog(): string[] {
    return this.adapter.getLog?.() ?? [];
  }

  /**
   * Try all variants + write modes with continuous speed updates.
   */
  async bruteForce(
    onProgress?: (msg: string) => void,
  ): Promise<void> {
    const writeModes = [false, true];

    for (const withResp of writeModes) {
      const modeLabel = withResp ? "WRITE_RESP" : "WRITE_NO_RESP";
      this.adapter.setWriteMode?.(withResp);

      for (const v of ALL_VARIANTS) {
        this._variant = v;
        const label = `${modeLabel}/${VARIANT_LABELS[v]}`;
        onProgress?.(`── ${label}: init ──`);

        // Send init
        await this.initConnection();
        await Bun.sleep(300);

        // Send start + speed + continuous updates for 3 seconds
        onProgress?.(`${label}: START + continuous speed 2.0`);
        await this.throttledWrite(buildStartBelt());
        await Bun.sleep(200);
        this._targetSpeed = 2.0;
        await this.throttledWrite(this.buildSpeedPacket(2.0));
        await Bun.sleep(200);
        // Send several display updates
        for (let i = 0; i < 3; i++) {
          await this.throttledWrite(buildDisplayUpdate(2.0));
          await Bun.sleep(1000);
        }

        if (this.latestStatus && this.latestStatus.speed > 0) {
          this._running = true;
          this.startSpeedLoop();
          onProgress?.(`✓ ${label} WORKS!`);
          return;
        }
        await this.throttledWrite(buildStopBelt());
        await Bun.sleep(500);
      }
    }

    onProgress?.("ALL combinations exhausted");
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
