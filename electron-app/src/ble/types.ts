export interface BleDevice {
  id: string;
  name: string | null;
  rssi: number;
  serviceUuids: string[];
}

export interface BleAdapter {
  scan(durationMs?: number): Promise<BleDevice[]>;
  connect(deviceId: string): Promise<void>;
  disconnect(): Promise<void>;
  write(data: Uint8Array): Promise<void>;
  writeFtmsControl(data: Uint8Array): Promise<void>;
  onVendorNotification(callback: (data: Uint8Array) => void): void;
  onTreadmillData(callback: (data: Uint8Array) => void): void;
  onDisconnect(callback: () => void): void;
  isConnected(): boolean;
}
