import { useState, useEffect, useCallback, useRef } from "react";
import { useKeyboard } from "@opentui/react";
import type { WalkingPadController } from "./controller";
import type { BleDevice } from "./ble/types";
import {
  BeltState,
  type WalkingPadStatus,
} from "./protocol/types";
import { MIN_SPEED_KMH, MAX_SPEED_KMH, SPEED_STEP_KMH } from "./protocol/constants";

type Screen = "init" | "scanning" | "devices" | "connecting" | "dashboard";

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function ScanScreen() {
  return (
    <box flexDirection="column" padding={1}>
      <text content="Scanning for walking pads..." fg="#FFFF00" />
    </box>
  );
}

function DeviceList({
  devices,
  selectedIndex,
}: {
  devices: BleDevice[];
  selectedIndex: number;
}) {
  if (devices.length === 0) {
    return (
      <box flexDirection="column" padding={1} gap={1}>
        <text content="No devices found." fg="#FF6666" />
        <text content="[R] Scan again  [Q] Quit" fg="#888888" />
      </box>
    );
  }

  return (
    <box flexDirection="column" padding={1} gap={1}>
      <text content="Select a device:" fg="#FFFF00" />
      <box flexDirection="column">
        {devices.map((d, i) => (
          <text
            key={d.id}
            content={`${i === selectedIndex ? " > " : "   "}${d.name ?? "Unknown"} (${d.id}) RSSI: ${d.rssi}`}
            fg={i === selectedIndex ? "#00FF00" : "#CCCCCC"}
          />
        ))}
      </box>
      <text content="[↑↓] Navigate  [Enter] Connect  [R] Rescan  [Q] Quit" fg="#888888" />
    </box>
  );
}

function Dashboard({
  status,
  message,
  targetSpeed,
  running,
}: {
  status: WalkingPadStatus | null;
  message: string;
  targetSpeed: number;
  running: boolean;
}) {
  const displaySpeed = status?.speed ?? (running ? targetSpeed : 0);
  const beltLabel = running ? "Running" : "Stopped";
  const beltColor = running ? "#00FF00" : "#FF6666";

  const distanceKm = status ? (status.totalDistance / 1000).toFixed(2) : "---";
  const calories = status ? status.totalEnergy : 0;

  return (
    <box flexDirection="column" padding={1} gap={1}>
      <text content=" Walking Pad Controller " fg="#000000" bg="#00CCFF" />

      <box flexDirection="column" gap={0}>
        <box flexDirection="row" gap={2}>
          <text
            content={`  Speed: ${displaySpeed.toFixed(1)} km/h`}
            fg="#FFFFFF"
          />
          <text
            content={`Time: ${status ? formatTime(status.elapsedTime) : "--:--"}`}
            fg="#FFFFFF"
          />
        </box>
        <box flexDirection="row" gap={2}>
          <text
            content={`  Distance: ${distanceKm} km`}
            fg="#FFFFFF"
          />
          <text
            content={`Calories: ${calories} kcal`}
            fg="#FFFFFF"
          />
        </box>
        <text content={`  Belt: ${beltLabel}`} fg={beltColor} />
      </box>

      <box flexDirection="column">
        <text content="  [↑] Speed up   [↓] Speed down" fg="#888888" />
        <text content="  [S] Start      [X] Stop       [Q] Quit" fg="#888888" />
      </box>

      {message ? <text content={`  ${message}`} fg="#FFFF00" /> : null}
    </box>
  );
}

export function App({ controller }: { controller: WalkingPadController }) {
  const [screen, setScreen] = useState<Screen>("init");
  const [devices, setDevices] = useState<BleDevice[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [status, setStatus] = useState<WalkingPadStatus | null>(null);
  const [message, setMessage] = useState("");
  const busyRef = useRef(false);

  const showMessage = useCallback((msg: string, durationMs = 3000) => {
    setMessage(msg);
    if (durationMs > 0) {
      setTimeout(() => setMessage(""), durationMs);
    }
  }, []);

  const doScan = useCallback(async () => {
    setScreen("scanning");
    try {
      const found = await controller.scan();
      const walkingPads = controller.getWalkingPadDevices();

      if (walkingPads.length === 1) {
        setScreen("connecting");
        try {
          await controller.connectToDevice(walkingPads[0]!);
          setScreen("dashboard");
          showMessage(`Connected to ${walkingPads[0]!.name ?? "Walking Pad"}`);
          return;
        } catch (err: any) {
          showMessage(`Auto-connect failed: ${err.message}`, 10000);
        }
      }

      setDevices(found);
      setSelectedIndex(0);
      setScreen("devices");
    } catch (err: any) {
      showMessage(`Scan error: ${err.message}`);
      setScreen("devices");
    }
  }, [controller, showMessage]);

  useEffect(() => {
    const directDeviceId = Bun.env.WALKING_PAD_DEVICE_ID;
    if (directDeviceId) {
      setScreen("connecting");
      showMessage(`Connecting to ${directDeviceId}...`);
      controller
        .connectToDevice({
          id: directDeviceId,
          name: "Direct Connect",
          rssi: 0,
          serviceUuids: [],
        })
        .then(() => {
          setScreen("dashboard");
          showMessage("Connected!");
        })
        .catch((err: any) => {
          showMessage(`Connection failed: ${err.message}`, 10000);
          setScreen("init");
        });
    } else {
      doScan();
    }
  }, []);

  useEffect(() => {
    controller.onStatus((s) => setStatus(s));
    controller.onDisconnect(() => {
      setScreen("init");
      showMessage("Disconnected from device");
    });
  }, [controller]);

  useKeyboard((event) => {
    if (busyRef.current) return;

    const name = event.name;

    if (name === "q") {
      busyRef.current = true;
      controller
        .disconnect()
        .catch(() => {})
        .finally(() => process.exit(0));
      return;
    }

    if (screen === "devices") {
      if (name === "up" && selectedIndex > 0) {
        setSelectedIndex((i) => i - 1);
      } else if (name === "down" && selectedIndex < devices.length - 1) {
        setSelectedIndex((i) => i + 1);
      } else if (name === "return" && devices.length > 0) {
        busyRef.current = true;
        setScreen("connecting");
        controller
          .connectByIndex(selectedIndex)
          .then(() => {
            setScreen("dashboard");
            showMessage("Connected!");
          })
          .catch((err: any) => {
            showMessage(`Connect error: ${err.message}`, 10000);
            setScreen("devices");
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "r") {
        busyRef.current = true;
        doScan().finally(() => {
          busyRef.current = false;
        });
      }
    }

    if (screen === "dashboard") {
      if (name === "up") {
        const next = Math.min(controller.targetSpeed + SPEED_STEP_KMH, MAX_SPEED_KMH);
        busyRef.current = true;
        controller
          .setSpeed(next)
          .then(() => showMessage(`Speed → ${next.toFixed(1)} km/h`))
          .catch((err: any) => showMessage(`Error: ${err.message}`))
          .finally(() => { busyRef.current = false; });
      } else if (name === "down") {
        const next = Math.max(controller.targetSpeed - SPEED_STEP_KMH, MIN_SPEED_KMH);
        if (controller.targetSpeed > 0) {
          busyRef.current = true;
          controller
            .setSpeed(next)
            .then(() => showMessage(`Speed → ${next.toFixed(1)} km/h`))
            .catch((err: any) => showMessage(`Error: ${err.message}`))
            .finally(() => { busyRef.current = false; });
        }
      } else if (name === "s") {
        busyRef.current = true;
        controller
          .start()
          .then(() => showMessage("Belt started"))
          .catch((err: any) => showMessage(`Error: ${err.message}`))
          .finally(() => { busyRef.current = false; });
      } else if (name === "x") {
        busyRef.current = true;
        controller
          .stop()
          .then(() => showMessage("Belt stopped"))
          .catch((err: any) => showMessage(`Error: ${err.message}`))
          .finally(() => { busyRef.current = false; });
      }
    }
  });

  switch (screen) {
    case "init":
    case "scanning":
      return <ScanScreen />;
    case "devices":
      return (
        <box flexDirection="column">
          <DeviceList devices={devices} selectedIndex={selectedIndex} />
          {message ? (
            <box padding={1}>
              <text content={message} fg="#FF6666" />
            </box>
          ) : null}
        </box>
      );
    case "connecting":
      return (
        <box padding={1}>
          <text content="Connecting..." fg="#FFFF00" />
        </box>
      );
    case "dashboard":
      return (
        <Dashboard
          status={status}
          message={message}
          targetSpeed={controller.targetSpeed}
          running={controller.running}
        />
      );
  }
}
