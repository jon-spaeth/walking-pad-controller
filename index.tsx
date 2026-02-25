import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./src/app";
import { createBleAdapter } from "./src/ble";
import { WalkingPadController } from "./src/controller";

async function main() {
  const adapter = await createBleAdapter();
  const controller = new WalkingPadController(adapter);

  const renderer = await createCliRenderer({
    exitOnCtrlC: true,
  });
  const root = createRoot(renderer);
  root.render(<App controller={controller} />);
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
