import type { BleAdapter } from "./types";

export type { BleAdapter, BleDevice } from "./types";

export async function createBleAdapter(): Promise<BleAdapter> {
  const { NobleAdapter } = await import("./noble-adapter");
  const adapter = new NobleAdapter();
  await adapter.init();
  return adapter;
}
