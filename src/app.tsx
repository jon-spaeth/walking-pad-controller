import { useState, useEffect, useCallback, useRef } from "react";
import { useKeyboard } from "@opentui/react";
import type { WalkingPadController, ProtocolVariant } from "./controller";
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
  connectionInfo,
  bleLog,
  showDiag,
  variantLabel,
}: {
  status: WalkingPadStatus | null;
  message: string;
  connectionInfo: string;
  bleLog: string[];
  showDiag: boolean;
  variantLabel: string;
}) {
  const beltLabel =
    status?.beltState === BeltState.Running
      ? "Running"
      : status?.beltState === BeltState.Paused
        ? "Paused"
        : "Stopped";

  const beltColor =
    status?.beltState === BeltState.Running ? "#00FF00" : "#FF6666";

  const distanceKm = status ? (status.totalDistance / 1000).toFixed(2) : "---";
  const calories = status ? status.totalEnergy : 0;

  return (
    <box flexDirection="column" padding={1} gap={1}>
      <text content={` Walking Pad Controller [${variantLabel}] `} fg="#000000" bg="#00CCFF" />

      <box flexDirection="column" gap={0}>
        <box flexDirection="row" gap={2}>
          <text
            content={`  Speed: ${status ? status.speed.toFixed(1) : "---"} km/h`}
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
        <text content="  [S] Start      [X] Stop" fg="#888888" />
        <text content="  [1] CADENZA [2] RHYTHM_FUN [3] COSTAWAY [4] ESANGLINKER" fg="#888888" />
        <text content="  [F] FTMS start  [C] Custom ctrl  [W] Write mode" fg="#888888" />
        <text content="  [B] Brute force  [D] Diag  [Q] Quit" fg="#888888" />
      </box>

      {message ? <text content={`  ${message}`} fg="#FFFF00" /> : null}
      {showDiag ? (
        <box flexDirection="column">
          <text content="  Connection Info:" fg="#00CCFF" />
          <text content={connectionInfo} fg="#AAAAAA" />
          <text content="  BLE Log (last 30):" fg="#00CCFF" />
          {bleLog.slice(-30).map((line, i) => (
            <text key={i} content={`  ${line}`} fg="#666666" />
          ))}
        </box>
      ) : null}
    </box>
  );
}

export function App({ controller }: { controller: WalkingPadController }) {
  const [screen, setScreen] = useState<Screen>("init");
  const [devices, setDevices] = useState<BleDevice[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [status, setStatus] = useState<WalkingPadStatus | null>(null);
  const [message, setMessage] = useState("");
  const [showDiag, setShowDiag] = useState(false);
  const [bleLog, setBleLog] = useState<string[]>([]);
  const busyRef = useRef(false);

  const showMessage = useCallback((msg: string, durationMs = 3000) => {
    setMessage(msg);
    if (durationMs > 0) {
      setTimeout(() => setMessage(""), durationMs);
    }
  }, []);

  const refreshLog = useCallback(() => {
    setBleLog([...controller.getBleLog()]);
  }, [controller]);

  const doScan = useCallback(async () => {
    setScreen("scanning");
    try {
      const found = await controller.scan();
      const walkingPads = controller.getWalkingPadDevices();

      if (walkingPads.length === 1) {
        // Auto-connect to the only walking pad found
        setScreen("connecting");
        try {
          await controller.connectToDevice(walkingPads[0]!);
          setScreen("dashboard");
          showMessage(`Connected to ${walkingPads[0]!.name ?? "Walking Pad"} [${controller.getProtocolInfo()}]`);
          refreshLog();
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
  }, [controller, showMessage, refreshLog]);

  // Start scanning on mount (or direct connect if env var set)
  useEffect(() => {
    const directDeviceId = Bun.env.WALKING_PAD_DEVICE_ID;
    if (directDeviceId) {
      // Skip scanning, connect directly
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
          showMessage(`Connected! [${controller.getProtocolInfo()}]`);
          refreshLog();
        })
        .catch((err: any) => {
          showMessage(`Connection failed: ${err.message}`, 10000);
          setScreen("init");
        });
    } else {
      doScan();
    }
  }, []);

  // Listen for status updates
  useEffect(() => {
    controller.onStatus((s) => setStatus(s));
    controller.onDisconnect(() => {
      setScreen("init");
      showMessage("Disconnected from device");
    });
  }, [controller]);

  // Periodically refresh BLE log when diagnostics are visible
  useEffect(() => {
    if (!showDiag) return;
    const interval = setInterval(refreshLog, 1000);
    return () => clearInterval(interval);
  }, [showDiag, refreshLog]);

  useKeyboard((event) => {
    if (busyRef.current) return;

    const name = event.name;

    // Global quit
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
            showMessage(`Connected! [${controller.getProtocolInfo()}]`);
            refreshLog();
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
        const current = status?.speed ?? 0;
        const next = Math.min(current + SPEED_STEP_KMH, MAX_SPEED_KMH);
        busyRef.current = true;
        controller
          .setSpeed(next)
          .then(() => {
            showMessage(`Speed → ${next.toFixed(1)} km/h`);
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "down") {
        const current = status?.speed ?? 0;
        const next = Math.max(current - SPEED_STEP_KMH, MIN_SPEED_KMH);
        if (current > 0) {
          busyRef.current = true;
          controller
            .setSpeed(next)
            .then(() => {
              showMessage(`Speed → ${next.toFixed(1)} km/h`);
              refreshLog();
            })
            .catch((err: any) => {
              showMessage(`Error: ${err.message}`);
              refreshLog();
            })
            .finally(() => {
              busyRef.current = false;
            });
        }
      } else if (name === "s") {
        busyRef.current = true;
        controller
          .start()
          .then(() => {
            showMessage(`Belt started [${controller.variantLabel}]`);
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "x") {
        busyRef.current = true;
        controller
          .stop()
          .then(() => {
            showMessage("Belt stopped");
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "1") {
        // Switch to CADENZA variant
        busyRef.current = true;
        controller
          .setVariant("cadenza")
          .then(() => {
            showMessage("Switched to CADENZA — press [S] to start");
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "2") {
        // Switch to RHYTHM_FUN variant
        busyRef.current = true;
        controller
          .setVariant("rhythm_fun")
          .then(() => {
            showMessage("Switched to RHYTHM_FUN — press [S] to start");
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "3") {
        // Switch to COSTAWAY variant
        busyRef.current = true;
        controller
          .setVariant("costaway")
          .then(() => {
            showMessage("Switched to COSTAWAY — press [S] to start");
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "4") {
        // Switch to ESANGLINKER variant (with handshake)
        busyRef.current = true;
        showMessage("Switching to ESANGLINKER (handshake)...", 0);
        controller
          .setVariant("esanglinker")
          .then(() => {
            showMessage("Switched to ESANGLINKER — press [S] to start");
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "w") {
        // Toggle BLE write mode
        const withResp = controller.toggleWriteMode();
        showMessage(`Write mode: ${withResp ? "WRITE (with response)" : "WRITE_NO_RESPONSE"}`);
        refreshLog();
      } else if (name === "b") {
        // Brute force: try ALL combos of write mode + variant + start method
        busyRef.current = true;
        showMessage("Brute forcing all combos...", 0);
        controller
          .bruteForce((msg) => {
            showMessage(msg, 0);
            refreshLog();
          })
          .then(() => {
            showMessage(`Done — variant: ${controller.variantLabel}, write: ${controller.getWriteMode() ? "withResp" : "noResp"}`);
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "c") {
        // Try custom control characteristic (d18d2c10...) inside FTMS
        busyRef.current = true;
        showMessage("Trying custom control (d18d2c10)...", 0);
        controller
          .tryCustomControl()
          .then((result) => {
            showMessage(`Custom: ${result}`);
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`Custom error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "f") {
        // Try FTMS control point (2ad9) — might work after vendor init unlocks it
        busyRef.current = true;
        showMessage("Trying FTMS control point (2ad9)...", 0);
        controller
          .tryFtmsStart()
          .then((result) => {
            showMessage(`FTMS: ${result}`);
            refreshLog();
          })
          .catch((err: any) => {
            showMessage(`FTMS error: ${err.message}`);
            refreshLog();
          })
          .finally(() => {
            busyRef.current = false;
          });
      } else if (name === "d") {
        setShowDiag((v) => !v);
        refreshLog();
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
          connectionInfo={controller.getConnectionInfo()}
          bleLog={bleLog}
          showDiag={showDiag}
          variantLabel={controller.variantLabel}
        />
      );
  }
}
