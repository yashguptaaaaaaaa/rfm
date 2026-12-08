// Bundle the muapi client (server/muapi.ts) into plain CommonJS for the desktop
// app's main process: ../desktop/muapi.cjs (generated - do not edit).
import { resolve } from "node:path";
import { build } from "rolldown";

const root = resolve(import.meta.dirname, "..");
await build({
  input: resolve(root, "server/muapi.ts"),
  platform: "node",
  external: [/^node:/],
  output: {
    file: resolve(root, "../desktop/muapi.cjs"),
    format: "cjs",
    banner: "// GENERATED from web/server/muapi.ts by web/scripts/build-desktop-muapi.mjs - do not edit.",
  },
  logLevel: "warn",
});
console.log("desktop/muapi.cjs");
