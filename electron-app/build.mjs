import * as esbuild from "esbuild";

// Main process
await esbuild.build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  target: "node20",
  outfile: "dist/main.js",
  external: ["electron", "@abandonware/noble"],
  format: "cjs",
});

// Renderer process
await esbuild.build({
  entryPoints: ["src/renderer/app.tsx"],
  bundle: true,
  platform: "node",
  target: "chrome120",
  outfile: "dist/renderer/app.js",
  external: ["@abandonware/noble"],
  format: "cjs",
  jsx: "automatic",
  banner: {
    js: `require("module").globalPaths.push(require("path").join(__dirname, "..", "..", "node_modules"));`,
  },
  define: {
    "process.env.NODE_ENV": '"production"',
  },
});

// Copy HTML
import { copyFileSync, mkdirSync } from "fs";
mkdirSync("dist/renderer", { recursive: true });
copyFileSync("src/renderer/index.html", "dist/renderer/index.html");

console.log("Build complete.");
