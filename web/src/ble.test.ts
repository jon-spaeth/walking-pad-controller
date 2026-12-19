import { describe, test, expect } from "bun:test";
import {
  WebBleAdapter,
  BleStepError,
  matchesUuid,
  describeError,
  formatBleError,
  isUserCancelledError,
} from "./ble";
import {
  VENDOR_SERVICE,
  VENDOR_NOTIFY,
  VENDOR_WRITE,
  VENDOR_SERVICE_UUID,
  VENDOR_NOTIFY_UUID,
  VENDOR_WRITE_UUID,
  FTMS_SERVICE_UUID,
} from "./protocol";

describe("matchesUuid", () => {
  test("matches canonical 128-bit lowercase and uppercase UUIDs", () => {
    expect(matchesUuid("0000fff2-0000-1000-8000-00805f9b34fb", VENDOR_WRITE)).toBe(true);
    expect(matchesUuid("0000FFF2-0000-1000-8000-00805F9B34FB", VENDOR_WRITE)).toBe(true);
    expect(matchesUuid("0000fff1-0000-1000-8000-00805f9b34fb", VENDOR_NOTIFY)).toBe(true);
  });

  test("matches short 4-char CoreBluetooth / Bluefy UUIDs and 0x-prefixed or 8-char forms", () => {
    expect(matchesUuid("fff2", VENDOR_WRITE)).toBe(true);
    expect(matchesUuid("FFF2", VENDOR_WRITE)).toBe(true);
    expect(matchesUuid("0xfff2", VENDOR_WRITE)).toBe(true);
    expect(matchesUuid("0000fff2", VENDOR_WRITE)).toBe(true);
    expect(matchesUuid("  fff1 ", VENDOR_NOTIFY)).toBe(true);
  });

  test("rejects non-matching UUIDs", () => {
    expect(matchesUuid("fff1", VENDOR_WRITE)).toBe(false);
    expect(matchesUuid("0000fff1-0000-1000-8000-00805f9b34fb", VENDOR_WRITE)).toBe(false);
    expect(matchesUuid("1826", VENDOR_SERVICE)).toBe(false);
    expect(matchesUuid("fff20", VENDOR_WRITE)).toBe(false);
    expect(matchesUuid("", VENDOR_WRITE)).toBe(false);
  });
});

describe("error formatting", () => {
  test("formats raw numeric Bluefy rejection codes with step context", () => {
    expect(describeError(2)).toBe("Bluetooth error code 2");
    expect(formatBleError("Service discovery (fff0)", 2)).toBe(
      "Service discovery (fff0) failed: Bluetooth error code 2",
    );
  });

  test("formats DOMException, Error, strings, plain objects, and nullish values", () => {
    const domErr = new DOMException("GATT operation failed", "NetworkError");
    expect(describeError(domErr)).toBe("NetworkError: GATT operation failed");
    expect(describeError(new DOMException("", "NotSupportedError"))).toBe("NotSupportedError");
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("  Bluefy timed out  ")).toBe("Bluefy timed out");
    expect(describeError({ code: 2 })).toBe("Bluetooth error (code 2)");
    expect(describeError({ name: "CBError", code: 6 })).toBe("CBError (code 6)");
    expect(describeError(null)).toBe("Unknown error");
    expect(describeError(undefined)).toBe("Unknown error");
  });

  test("does not double-prefix BleStepError", () => {
    const inner = new BleStepError("GATT connection", 2);
    expect(formatBleError("Outer", inner)).toBe("GATT connection failed: Bluetooth error code 2");
    expect(describeError(inner)).toBe("GATT connection failed: Bluetooth error code 2");
  });

  test("distinguishes picker cancellation from GATT NotFoundError", () => {
    const cancelled = new BleStepError("Device selection", new DOMException("User cancelled", "NotFoundError"), true);
    const serviceMissing = new BleStepError("Service discovery (fff0)", new DOMException("No service", "NotFoundError"));
    expect(isUserCancelledError(cancelled)).toBe(true);
    expect(isUserCancelledError(serviceMissing)).toBe(false);
  });
});

interface MockCharOptions {
  uuid: string;
  properties?: Partial<BluetoothCharacteristicProperties>;
  writeValueWithResponse?: (v: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (v: BufferSource) => Promise<void>;
  writeValue?: (v: BufferSource) => Promise<void>;
  startNotifications?: () => Promise<void>;
}

function makeMockChar(opts: MockCharOptions) {
  const listeners = new Map<string, Set<EventListener>>();
  const char: any = {
    uuid: opts.uuid,
    value: undefined,
    properties: opts.properties,
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    startNotifications: opts.startNotifications ?? (async () => {}),
    emitValue(value: unknown, useCharValueFallback = false) {
      if (useCharValueFallback) {
        char.value = value;
        for (const fn of listeners.get("characteristicvaluechanged") ?? []) {
          fn({ target: null } as unknown as Event);
        }
      } else {
        for (const fn of listeners.get("characteristicvaluechanged") ?? []) {
          fn({ target: { value } } as unknown as Event);
        }
      }
    },
  };
  if (opts.writeValueWithResponse) char.writeValueWithResponse = opts.writeValueWithResponse;
  if (opts.writeValueWithoutResponse) char.writeValueWithoutResponse = opts.writeValueWithoutResponse;
  if (opts.writeValue) char.writeValue = opts.writeValue;
  return char;
}

function makeMockDevice(server: any, name = "WalkingPad") {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    name,
    gatt: {
      connected: true,
      connect: async () => server,
      disconnect: () => {
        server.connected = false;
      },
      ...server,
    },
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    emitDisconnect() {
      for (const fn of listeners.get("gattserverdisconnected") ?? []) {
        fn({} as Event);
      }
    },
  };
}

describe("WebBleAdapter", () => {
  test("passes canonical 128-bit UUID strings to requestDevice in filtered and showAll modes", async () => {
    const calls: RequestDeviceOptions[] = [];
    const writeChar = makeMockChar({ uuid: VENDOR_WRITE_UUID, writeValueWithResponse: async () => {} });
    const notifyChar = makeMockChar({ uuid: VENDOR_NOTIFY_UUID });
    const server = {
      connected: true,
      disconnect: () => {},
      getPrimaryService: async () => ({
        getCharacteristic: async (u: string) => (u === VENDOR_WRITE_UUID ? writeChar : notifyChar),
      }),
    };
    const bt = {
      requestDevice: async (opts: RequestDeviceOptions) => {
        calls.push(opts);
        return makeMockDevice(server);
      },
    } as unknown as Bluetooth;

    const adapter = new WebBleAdapter(() => bt);
    await adapter.connect(false);
    await adapter.connect(true);

    expect(calls[0]).toEqual({
      filters: [{ services: [FTMS_SERVICE_UUID] }],
      optionalServices: [VENDOR_SERVICE_UUID],
    });
    expect(calls[1]).toEqual({
      acceptAllDevices: true,
      optionalServices: [VENDOR_SERVICE_UUID, FTMS_SERVICE_UUID],
    });
  });

  test("Bluefy direct lookup succeeds without calling getPrimaryServices() even when it rejects with 2", async () => {
    let getPrimaryServicesCalled = false;
    const writes: number[][] = [];
    const writeChar = makeMockChar({
      uuid: "fff2",
      writeValue: async (v: BufferSource) => {
        const u8 = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
        writes.push(Array.from(u8));
      },
    });
    const notifyChar = makeMockChar({ uuid: "fff1" });

    const server = {
      connected: true,
      disconnect: () => {},
      getPrimaryServices: async () => {
        getPrimaryServicesCalled = true;
        throw 2;
      },
      getPrimaryService: async (uuid: string) => {
        if (uuid !== VENDOR_SERVICE_UUID) throw 2;
        return {
          getCharacteristic: async (cUuid: string) => {
            if (cUuid === VENDOR_WRITE_UUID) return writeChar;
            if (cUuid === VENDOR_NOTIFY_UUID) return notifyChar;
            throw 2;
          },
        };
      },
    };

    const bt = {
      requestDevice: async () => makeMockDevice(server, "BluefyPad"),
    } as unknown as Bluetooth;

    const adapter = new WebBleAdapter(() => bt);
    const received: number[][] = [];
    adapter.onVendorNotification((d) => received.push(Array.from(d)));

    await adapter.connect(false);
    expect(getPrimaryServicesCalled).toBe(false);
    expect(adapter.deviceName).toBe("BluefyPad");
    expect(adapter.isConnected()).toBe(true);

    // Legacy writeValue works in Bluefy
    await adapter.write(new Uint8Array([0x08, 0x01, 0x01]));
    expect(writes).toEqual([[0x08, 0x01, 0x01]]);

    // Notification with DataView slice (non-zero byteOffset) and char.value fallback
    const backing = new Uint8Array([0xaa, 0x08, 0x01, 0xff, 0xbb]);
    notifyChar.emitValue(new DataView(backing.buffer, 1, 3));
    notifyChar.emitValue(new Uint8Array([0x08, 0x02, 0x00, 0x00]), true);
    expect(received).toEqual([
      [0x08, 0x01, 0xff],
      [0x08, 0x02, 0x00, 0x00],
    ]);
  });

  test("falls back to short 4-char UUIDs when canonical lookup rejects", async () => {
    const writeChar = makeMockChar({ uuid: "FFF2", writeValue: async () => {} });
    const notifyChar = makeMockChar({ uuid: "FFF1" });
    const server = {
      connected: true,
      disconnect: () => {},
      getPrimaryService: async (uuid: string) => {
        if (uuid === "fff0") {
          return {
            getCharacteristic: async (cUuid: string) => {
              if (cUuid === "fff2") return writeChar;
              if (cUuid === "fff1") return notifyChar;
              throw 2;
            },
          };
        }
        throw 2;
      },
    };
    const bt = { requestDevice: async () => makeMockDevice(server) } as unknown as Bluetooth;
    const adapter = new WebBleAdapter(() => bt);

    await adapter.connect(false);
    expect(adapter.isConnected()).toBe(true);
  });

  test("falls back to vendorService.getCharacteristics() and matches short 4-char UUIDs", async () => {
    const writeChar = makeMockChar({ uuid: "fff2", writeValueWithResponse: async () => {} });
    const notifyChar = makeMockChar({ uuid: "fff1" });
    const server = {
      connected: true,
      disconnect: () => {},
      getPrimaryService: async () => ({
        getCharacteristic: async () => {
          throw 2;
        },
        getCharacteristics: async () => [notifyChar, writeChar],
      }),
    };
    const bt = { requestDevice: async () => makeMockDevice(server) } as unknown as Bluetooth;
    const adapter = new WebBleAdapter(() => bt);

    await adapter.connect(false);
    expect(adapter.isConnected()).toBe(true);
  });

  test("falls back to server.getPrimaryServices() when fff2 lives on another service (Chrome/Edge)", async () => {
    const writeChar = makeMockChar({ uuid: VENDOR_WRITE_UUID, writeValueWithResponse: async () => {} });
    const notifyChar = makeMockChar({ uuid: VENDOR_NOTIFY_UUID });
    const server = {
      connected: true,
      disconnect: () => {},
      getPrimaryService: async () => {
        throw new DOMException("No service", "NotFoundError");
      },
      getPrimaryServices: async () => [
        { getCharacteristics: async () => [makeMockChar({ uuid: "00002a00-0000-1000-8000-00805f9b34fb" })] },
        { getCharacteristics: async () => [writeChar, notifyChar] },
      ],
    };
    const bt = { requestDevice: async () => makeMockDevice(server) } as unknown as Bluetooth;
    const adapter = new WebBleAdapter(() => bt);

    await adapter.connect(false);
    expect(adapter.isConnected()).toBe(true);
  });

  test("surfaces step-specific error messages when Bluefy rejects with numeric code 2", async () => {
    const btRequestFail = {
      requestDevice: async () => {
        throw 2;
      },
    } as unknown as Bluetooth;
    const a1 = new WebBleAdapter(() => btRequestFail);
    await expect(a1.connect(false)).rejects.toThrow("Device selection failed: Bluetooth error code 2");

    const btServiceFail = {
      requestDevice: async () =>
        makeMockDevice({
          connected: true,
          disconnect: () => {},
          getPrimaryService: async () => {
            throw 2;
          },
          getPrimaryServices: async () => {
            throw 2;
          },
        }),
    } as unknown as Bluetooth;
    const a2 = new WebBleAdapter(() => btServiceFail);
    await expect(a2.connect(false)).rejects.toThrow("Service discovery (fff0) failed: Bluetooth error code 2");

    const btNotifyFail = {
      requestDevice: async () =>
        makeMockDevice({
          connected: true,
          disconnect: () => {},
          getPrimaryService: async () => ({
            getCharacteristic: async (u: string) =>
              u === VENDOR_WRITE_UUID
                ? makeMockChar({ uuid: VENDOR_WRITE_UUID, writeValueWithResponse: async () => {} })
                : makeMockChar({
                    uuid: VENDOR_NOTIFY_UUID,
                    startNotifications: async () => {
                      throw 2;
                    },
                  }),
          }),
        }),
    } as unknown as Bluetooth;
    const a3 = new WebBleAdapter(() => btNotifyFail);
    await expect(a3.connect(false)).rejects.toThrow("Enable notifications (fff1) failed: Bluetooth error code 2");
  });

  test("prefers writeValueWithoutResponse when characteristic only advertises writeWithoutResponse", async () => {
    const calls: string[] = [];
    const writeChar = makeMockChar({
      uuid: VENDOR_WRITE_UUID,
      properties: { write: false, writeWithoutResponse: true },
      writeValueWithResponse: async () => {
        calls.push("withResponse");
      },
      writeValueWithoutResponse: async () => {
        calls.push("withoutResponse");
      },
    });
    const server = {
      connected: true,
      disconnect: () => {},
      getPrimaryService: async () => ({
        getCharacteristic: async (u: string) => (u === VENDOR_WRITE_UUID ? writeChar : makeMockChar({ uuid: VENDOR_NOTIFY_UUID })),
      }),
    };
    const bt = { requestDevice: async () => makeMockDevice(server) } as unknown as Bluetooth;
    const adapter = new WebBleAdapter(() => bt);

    await adapter.connect(false);
    await adapter.write(new Uint8Array([0x01, 0x01, 20]));
    expect(calls).toEqual(["withoutResponse"]);
  });

  test("falls back from writeValueWithResponse to writeValueWithoutResponse when properties are missing", async () => {
    const calls: string[] = [];
    const writeChar = makeMockChar({
      uuid: "fff2",
      writeValueWithResponse: async () => {
        calls.push("withResponse");
        throw new DOMException("Not supported", "NotSupportedError");
      },
      writeValueWithoutResponse: async () => {
        calls.push("withoutResponse");
      },
    });
    const server = {
      connected: true,
      disconnect: () => {},
      getPrimaryService: async () => ({
        getCharacteristic: async (u: string) => (u === VENDOR_WRITE_UUID ? writeChar : makeMockChar({ uuid: "fff1" })),
      }),
    };
    const bt = { requestDevice: async () => makeMockDevice(server) } as unknown as Bluetooth;
    const adapter = new WebBleAdapter(() => bt);

    await adapter.connect(false);
    await adapter.write(new Uint8Array([0x01, 0x01, 20]));
    expect(calls).toEqual(["withResponse", "withoutResponse"]);
  });
});
