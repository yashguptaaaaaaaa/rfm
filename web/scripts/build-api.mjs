// Bundle each server route into one plain-JS Vercel function in api/.
// Vercel then has nothing to compile: what we test here is exactly what runs.
// Edit server/routes/*.ts, never api/*.js (generated).
import { readdirSync, rmSync, mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { build } from "rolldown";

const root = resolve(import.meta.dirname, "..");
const routes = resolve(root, "server/routes");
const out = resolve(root, "api");

rmSync(out, { recursive: true, force: true });
mkdirSync(out);

for (const file of readdirSync(routes).filter((f) => f.endsWith(".ts"))) {
  const name = basename(file, ".ts");
  await build({
    input: resolve(routes, file),
    platform: "node",
    external: [/^node:/],
    output: {
      file: resolve(out, `${name}.js`),
      format: "esm",
      banner: `// GENERATED from server/routes/${file} by scripts/build-api.mjs - do not edit.`,
    },
    logLevel: "warn",
  });
  console.log(`api/${name}.js`);
}
