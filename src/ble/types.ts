export interface BleDevice {
  id: string;
  name: string | null;
  rssi: number;
  serviceUuids: string[];
}

export interface DiscoveredService {
  uuid: string;
  characteristics: {
    uuid: string;
    properties: string[];
  }[];
}

export interface BleAdapter {
  scan(durationMs?: number): Promise<BleDevice[]>;
  connect(deviceId: string): Promise<void>;
  disconnect(): Promise<void>;
  write(data: Uint8Array): Promise<void>;
  onNotification(callback: (data: Uint8Array) => void): void;
  onDisconnect(callback: () => void): void;
  isConnected(): boolean;
  getDiscoveredServices(): DiscoveredService[];
  getActiveCharacteristics(): { writeUuid: string; notifyUuid: string } | null;
  getLog?(): string[];
  setWriteMode?(withResponse: boolean): void;
  getWriteMode?(): boolean;
  writeFtmsControl?(data: Uint8Array): Promise<void>;
  writeCustomControl?(data: Uint8Array): Promise<void>;
}
