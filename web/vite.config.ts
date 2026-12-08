import { resolve } from "node:path";
import { defineConfig } from "vite";

// Three pages: landing, editor, admin.
// `vite --mode devapi` adds a local fake back end (dev/api-plugin.ts). It is imported only
// in that mode, so production builds (and Vercel, which never receives dev/) don't need it.
// `vite build --mode desktop` builds only the editor, with relative paths, for the
// Electron app in ../desktop (served from its app:// scheme).
export default defineConfig(async ({ command, mode }) => ({
  plugins: command === "serve" && (mode === "devapi" || mode === "devsolo") ? [(await import("./dev/api-plugin.ts")).devApi()] : [],
  ...(mode === "desktop" ? { base: "./" } : {}),
  // The hosted editor runs on the host's own muapi key behind a passcode (wallets shelved).
  // Set here, not in an env file: Vercel uploads leave .env files out.
  ...(mode === "production" ? { define: { "import.meta.env.VITE_SOLO": JSON.stringify("1") } } : {}),
  build: mode === "desktop" ? {
    outDir: "dist-desktop",
    emptyOutDir: true,
    rollupOptions: { input: { app: resolve(import.meta.dirname, "app.html") } },
  } : {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        app: resolve(import.meta.dirname, "app.html"),
        admin: resolve(import.meta.dirname, "admin.html"),
      },
    },
  },
}));
