import React, { useState, useEffect, useCallback, useRef } from "react";
import { createRoot } from "react-dom/client";
import { NobleAdapter } from "../ble/noble-adapter";
import { WalkingPadController } from "../controller";
import { SPEED_STEP_KMH, MIN_SPEED_KMH, MAX_SPEED_KMH } from "../protocol/constants";
import type { WalkingPadStatus } from "../protocol/types";
import type { BleDevice } from "../ble/types";

const adapter = new NobleAdapter();
const controller = new WalkingPadController(adapter);

function formatTime(s: number): string {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

type View = "scan" | "control";

function App() {
  const [view, setView] = useState<View>("scan");
  const [scanning, setScanning] = useState(false);
  const [devices, setDevices] = useState<BleDevice[]>([]);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState<WalkingPadStatus | null>(null);
  const [running, setRunning] = useState(false);
  const [targetSpeed, setTargetSpeed] = useState(0);
  const [message, setMessage] = useState("");
  const msgTimer = useRef<ReturnType<typeof setTimeout>>();

  const showMessage = useCallback((msg: string) => {
    setMessage(msg);
    if (msgTimer.current) clearTimeout(msgTimer.current);
    msgTimer.current = setTimeout(() => setMessage(""), 3000);
  }, []);

  useEffect(() => {
    controller.onStatus((s) => {
      setStatus(s);
      setRunning(controller.running);
      setTargetSpeed(controller.targetSpeed);
    });
    controller.onDisconnect(() => {
      setConnected(false);
      setRunning(false);
      setTargetSpeed(0);
      setStatus(null);
      setView("scan");
      showMessage("Disconnected");
    });
  }, [showMessage]);

  const handleScan = useCallback(async () => {
    setScanning(true);
    setDevices([]);
    try {
      const results = await controller.scan(5000);
      setDevices(results);
    } catch (e: any) {
      showMessage(e.message);
    }
    setScanning(false);
  }, [showMessage]);

  const handleConnect = useCallback(async (device: BleDevice) => {
    setConnecting(device.id);
    try {
      await controller.connectToDevice(device);
      setConnected(true);
      setView("control");
      showMessage("Connected");
    } catch (e: any) {
      showMessage(e.message);
    }
    setConnecting(null);
  }, [showMessage]);

  const handleStart = useCallback(async () => {
    try {
      await controller.start();
      setRunning(true);
      setTargetSpeed(controller.targetSpeed);
    } catch (e: any) { showMessage(e.message); }
  }, [showMessage]);

  const handleStop = useCallback(async () => {
    try {
      await controller.stop();
      setRunning(false);
      setTargetSpeed(0);
    } catch (e: any) { showMessage(e.message); }
  }, [showMessage]);

  const handleSpeedChange = useCallback(async (delta: number) => {
    const next = Math.min(MAX_SPEED_KMH, Math.max(MIN_SPEED_KMH, controller.targetSpeed + delta));
    try {
      await controller.setSpeed(next);
      setTargetSpeed(next);
    } catch (e: any) { showMessage(e.message); }
  }, [showMessage]);

  const handleDisconnect = useCallback(async () => {
    try { await controller.disconnect(); } catch {}
    setConnected(false);
    setRunning(false);
    setView("scan");
  }, []);

  if (view === "scan") {
    return <ScanView
      devices={devices}
      scanning={scanning}
      connecting={connecting}
      message={message}
      onScan={handleScan}
      onConnect={handleConnect}
    />;
  }

  return <ControlView
    status={status}
    running={running}
    targetSpeed={targetSpeed}
    message={message}
    onStart={handleStart}
    onStop={handleStop}
    onSpeedUp={() => handleSpeedChange(SPEED_STEP_KMH)}
    onSpeedDown={() => handleSpeedChange(-SPEED_STEP_KMH)}
    onDisconnect={handleDisconnect}
  />;
}

function ScanView({ devices, scanning, connecting, message, onScan, onConnect }: {
  devices: BleDevice[];
  scanning: boolean;
  connecting: string | null;
  message: string;
  onScan: () => void;
  onConnect: (d: BleDevice) => void;
}) {
  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <div style={styles.titleRow}>
          <div style={styles.dot} />
          <span style={styles.title}>Walking Pad</span>
        </div>
        <span style={styles.subtitle}>Find your treadmill</span>
      </div>

      <button
        onClick={onScan}
        disabled={scanning}
        style={{
          ...styles.scanBtn,
          opacity: scanning ? 0.5 : 1,
        }}
      >
        {scanning ? "Scanning..." : "Scan for devices"}
      </button>

      <div style={styles.deviceList}>
        {devices.map((d) => (
          <button
            key={d.id}
            onClick={() => onConnect(d)}
            disabled={!!connecting}
            style={{
              ...styles.deviceItem,
              opacity: connecting === d.id ? 0.5 : 1,
            }}
          >
            <div style={styles.deviceInfo}>
              <span style={styles.deviceName}>{d.name || "Unknown"}</span>
              <span style={styles.deviceMeta}>{d.id}</span>
            </div>
            <span style={styles.rssi}>{d.rssi} dBm</span>
          </button>
        ))}
        {!scanning && devices.length === 0 && (
          <div style={styles.emptyState}>
            Press scan to discover nearby devices
          </div>
        )}
      </div>

      {message && <div style={styles.toast}>{message}</div>}
    </div>
  );
}

function ControlView({ status, running, targetSpeed, message, onStart, onStop, onSpeedUp, onSpeedDown, onDisconnect }: {
  status: WalkingPadStatus | null;
  running: boolean;
  targetSpeed: number;
  message: string;
  onStart: () => void;
  onStop: () => void;
  onSpeedUp: () => void;
  onSpeedDown: () => void;
  onDisconnect: () => void;
}) {
  const displaySpeed = status?.speed ?? (running ? targetSpeed : 0);
  const distance = status ? (status.totalDistance / 1000).toFixed(2) : "0.00";
  const time = status ? formatTime(status.elapsedTime) : "0:00";
  const calories = status?.totalEnergy ?? 0;

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <div style={styles.titleRow}>
          <div style={{ ...styles.dot, background: running ? "var(--accent)" : "var(--danger)" }} />
          <span style={styles.title}>{running ? "Running" : "Stopped"}</span>
        </div>
        <button onClick={onDisconnect} style={styles.disconnectBtn}>
          Disconnect
        </button>
      </div>

      {/* Speed display */}
      <div style={styles.speedSection}>
        <div style={styles.speedValue}>{displaySpeed.toFixed(1)}</div>
        <div style={styles.speedUnit}>km/h</div>
      </div>

      {/* Speed controls */}
      <div style={styles.speedControls}>
        <button onClick={onSpeedDown} disabled={!running} style={styles.speedBtn}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M5 12h14" />
          </svg>
        </button>
        <div style={styles.speedBar}>
          <div style={{
            ...styles.speedFill,
            width: `${(displaySpeed / MAX_SPEED_KMH) * 100}%`,
          }} />
        </div>
        <button onClick={onSpeedUp} disabled={!running} style={styles.speedBtn}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>

      {/* Metrics */}
      <div style={styles.metrics}>
        <div style={styles.metric}>
          <span style={styles.metricValue}>{time}</span>
          <span style={styles.metricLabel}>Time</span>
        </div>
        <div style={styles.metricDivider} />
        <div style={styles.metric}>
          <span style={styles.metricValue}>{distance}</span>
          <span style={styles.metricLabel}>km</span>
        </div>
        <div style={styles.metricDivider} />
        <div style={styles.metric}>
          <span style={styles.metricValue}>{calories}</span>
          <span style={styles.metricLabel}>kcal</span>
        </div>
      </div>

      {/* Start / Stop */}
      <div style={styles.actionRow}>
        {running ? (
          <button onClick={onStop} style={styles.stopBtn}>Stop</button>
        ) : (
          <button onClick={onStart} style={styles.startBtn}>Start</button>
        )}
      </div>

      {message && <div style={styles.toast}>{message}</div>}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    padding: "48px 28px 28px",
    gap: 24,
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: "50%",
    background: "var(--accent)",
  },
  title: {
    fontSize: 20,
    fontWeight: 600,
    letterSpacing: "-0.02em",
  },
  subtitle: {
    fontSize: 14,
    color: "var(--text-dim)",
    fontWeight: 300,
  },
  scanBtn: {
    background: "var(--surface-2)",
    border: "1px solid var(--border)",
    color: "var(--text)",
    padding: "14px 0",
    borderRadius: 12,
    fontSize: 15,
    fontWeight: 500,
    fontFamily: "'Outfit', sans-serif",
    cursor: "pointer",
    transition: "all 0.15s",
  },
  deviceList: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    flex: 1,
    overflowY: "auto",
  },
  deviceItem: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    background: "var(--surface)",
    border: "1px solid var(--border)",
    borderRadius: 10,
    padding: "14px 16px",
    cursor: "pointer",
    color: "var(--text)",
    fontFamily: "'Outfit', sans-serif",
    textAlign: "left" as const,
    transition: "all 0.15s",
  },
  deviceInfo: {
    display: "flex",
    flexDirection: "column" as const,
    gap: 2,
  },
  deviceName: {
    fontSize: 14,
    fontWeight: 500,
  },
  deviceMeta: {
    fontSize: 11,
    color: "var(--text-dim)",
    fontFamily: "'DM Mono', monospace",
    fontWeight: 300,
  },
  rssi: {
    fontSize: 12,
    color: "var(--text-dim)",
    fontFamily: "'DM Mono', monospace",
  },
  emptyState: {
    color: "var(--text-dim)",
    fontSize: 14,
    textAlign: "center" as const,
    padding: "48px 0",
    fontWeight: 300,
  },
  disconnectBtn: {
    background: "none",
    border: "none",
    color: "var(--text-dim)",
    fontSize: 13,
    fontFamily: "'Outfit', sans-serif",
    cursor: "pointer",
    padding: "6px 12px",
    borderRadius: 8,
    transition: "color 0.15s",
  },
  speedSection: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "center",
    gap: 8,
    padding: "24px 0 8px",
  },
  speedValue: {
    fontSize: 80,
    fontWeight: 700,
    letterSpacing: "-0.04em",
    lineHeight: 1,
    fontFamily: "'DM Mono', monospace",
  },
  speedUnit: {
    fontSize: 18,
    color: "var(--text-dim)",
    fontWeight: 300,
  },
  speedControls: {
    display: "flex",
    alignItems: "center",
    gap: 12,
  },
  speedBtn: {
    width: 48,
    height: 48,
    borderRadius: 12,
    background: "var(--surface-2)",
    border: "1px solid var(--border)",
    color: "var(--text)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    flexShrink: 0,
    transition: "all 0.15s",
  },
  speedBar: {
    flex: 1,
    height: 6,
    background: "var(--surface-2)",
    borderRadius: 3,
    overflow: "hidden",
  },
  speedFill: {
    height: "100%",
    background: "var(--accent)",
    borderRadius: 3,
    transition: "width 0.3s ease",
  },
  metrics: {
    display: "flex",
    background: "var(--surface)",
    border: "1px solid var(--border)",
    borderRadius: 14,
    padding: "20px 0",
  },
  metric: {
    flex: 1,
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    gap: 4,
  },
  metricValue: {
    fontSize: 22,
    fontWeight: 500,
    fontFamily: "'DM Mono', monospace",
    letterSpacing: "-0.02em",
  },
  metricLabel: {
    fontSize: 12,
    color: "var(--text-dim)",
    fontWeight: 300,
    textTransform: "uppercase" as const,
    letterSpacing: "0.08em",
  },
  metricDivider: {
    width: 1,
    background: "var(--border)",
  },
  actionRow: {
    display: "flex",
    gap: 12,
    marginTop: "auto",
  },
  startBtn: {
    flex: 1,
    padding: "16px 0",
    borderRadius: 14,
    border: "none",
    background: "var(--accent)",
    color: "#0a0a0f",
    fontSize: 16,
    fontWeight: 600,
    fontFamily: "'Outfit', sans-serif",
    cursor: "pointer",
    letterSpacing: "-0.01em",
    transition: "all 0.15s",
  },
  stopBtn: {
    flex: 1,
    padding: "16px 0",
    borderRadius: 14,
    border: "1px solid var(--danger)",
    background: "var(--danger-dim)",
    color: "var(--danger)",
    fontSize: 16,
    fontWeight: 600,
    fontFamily: "'Outfit', sans-serif",
    cursor: "pointer",
    letterSpacing: "-0.01em",
    transition: "all 0.15s",
  },
  toast: {
    position: "fixed" as const,
    bottom: 20,
    left: "50%",
    transform: "translateX(-50%)",
    background: "var(--surface-2)",
    border: "1px solid var(--border)",
    padding: "10px 20px",
    borderRadius: 10,
    fontSize: 13,
    color: "var(--text-dim)",
  },
};

const root = createRoot(document.getElementById("root")!);
root.render(<App />);
