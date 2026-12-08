// rfm desktop app: the re-frame editor in a window, running on the user's own
// muapi key. The key never reaches the page: it is encrypted with Windows'
// user-account protection (safeStorage) in the app's data folder, and only this
// process talks to muapi. Never log the key or anything that could hold it.
const { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createMuapi } = require("./muapi.cjs");

const SCHEME = "app";
const HOST = "rfm";
const WEB_ROOT = app.isPackaged ? path.join(process.resourcesPath, "web") : path.join(__dirname, "..", "web", "dist-desktop");

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

/* ---------- the key ---------- */

const keyFile = () => path.join(app.getPath("userData"), "muapi-key.bin");

function readKey() {
  try {
    const buf = fs.readFileSync(keyFile());
    return safeStorage.decryptString(buf);
  } catch {
    return null;
  }
}

function writeKey(key) {
  let sealed;
  try {
    sealed = safeStorage.encryptString(key);
  } catch {
    throw new Error("Windows can't encrypt the key on this account.");
  }
  fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
  fs.writeFileSync(keyFile(), sealed);
}

function muapi() {
  const key = readKey();
  if (!key) throw new Error("Add your muapi key first.");
  return createMuapi(key);
}

const msg = (err) => (err && err.message ? String(err.message) : "Something went wrong.");
const handle = (name, fn) =>
  ipcMain.handle(name, async (_e, ...args) => {
    try {
      return { ok: true, ...(await fn(...args)) };
    } catch (err) {
      return { ok: false, error: msg(err) };
    }
  });

/* ---------- what the page can ask for ---------- */

ipcMain.handle("key:status", () => ({ hasKey: readKey() !== null }));

handle("key:set", async (key) => {
  key = String(key ?? "").trim();
  if (!key || key.length > 500 || /\s/.test(key)) throw new Error("That doesn't look like an API key.");
  // Check it with muapi before saving: a free balance read.
  try {
    await createMuapi(key).balance();
  } catch (err) {
    if (err && (err.status === 401 || err.status === 403)) throw new Error("muapi didn't accept that key.");
    throw new Error(`Couldn't check the key with muapi: ${msg(err)}`);
  }
  writeKey(key);
  return {};
});

handle("key:clear", async () => {
  fs.rmSync(keyFile(), { force: true });
  return {};
});

handle("balance", async () => ({ usd: await muapi().balance() }));

handle("upload", async (file) => {
  const name = path.basename(String(file?.name || "shot")).replace(/[^\w.\-]+/g, "_").slice(-120) || "shot";
  const bytes = file?.path ? await fs.promises.readFile(file.path) : Buffer.from(file?.bytes ?? []);
  if (!bytes.length) throw new Error("The file is empty.");
  const mu = muapi();
  const blob = new Blob([bytes], { type: file?.type || "application/octet-stream" });
  // muapi has two upload routes and documents neither response well: try both.
  try {
    return { url: await mu.uploadFile(name, blob) };
  } catch (first) {
    try {
      const t = await mu.uploadTarget(name);
      let res;
      if (t.method === "POST") {
        const form = new FormData();
        for (const [k, v] of Object.entries(t.fields ?? {})) form.append(k, v);
        form.append("file", blob, name);
        res = await fetch(t.url, { method: "POST", body: form });
      } else {
        res = await fetch(t.url, { method: "PUT", body: blob, headers: { "Content-Type": blob.type } });
      }
      if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
      return { url: t.fileUrl };
    } catch (second) {
      throw new Error(`Couldn't upload to muapi: ${msg(first)} / ${msg(second)}`);
    }
  }
});

handle("submit", async (model, input) => ({ requestId: (await muapi().submit(String(model), input)).requestId }));

handle("result", async (requestId) => {
  const r = await muapi().result(String(requestId));
  return { status: r.status, phase: r.phase, outputs: r.outputs, ...(r.error ? { error: r.error } : {}) };
});

handle("save", async (url, name) => {
  url = String(url);
  if (!/^https:\/\//.test(url)) throw new Error("Not a downloadable result.");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't fetch the result (${res.status}).`);
  const type = res.headers.get("content-type") || "";
  const urlExt = path.extname(new URL(url).pathname).slice(1).toLowerCase();
  const ext = /png/.test(type) ? "png" : /jpe?g/.test(type) ? "jpg" : /webp/.test(type) ? "webp" : /mp4/.test(type) ? "mp4" : /webm/.test(type) ? "webm" : urlExt || "bin";
  const win = BrowserWindow.getFocusedWindow();
  const pick = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath(ext === "mp4" || ext === "webm" ? "videos" : "pictures"), `${String(name || "reframe")}.${ext}`),
  });
  if (pick.canceled || !pick.filePath) return {};
  await fs.promises.writeFile(pick.filePath, Buffer.from(await res.arrayBuffer()));
  return { path: pick.filePath };
});

ipcMain.handle("open-external", (_e, url) => {
  if (/^https:\/\//.test(String(url))) void shell.openExternal(String(url));
});

/* ---------- the window ---------- */

function serveApp() {
  protocol.handle(SCHEME, (req) => {
    const { pathname } = new URL(req.url);
    let rel = decodeURIComponent(pathname).replace(/^\/+/, "");
    if (rel === "" || rel === "index.html") rel = "app.html";
    const file = path.resolve(WEB_ROOT, rel);
    if (!file.startsWith(path.resolve(WEB_ROOT) + path.sep) || !fs.existsSync(file)) {
      return new Response("Not found", { status: 404 });
    }
    return net.fetch(pathToFileURL(file).toString());
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#0b0b0c",
    title: "rfm",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // Links out of the app (muapi.ai, the website) open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith(`${SCHEME}://${HOST}/`)) return;
    e.preventDefault();
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
  });
  void win.loadURL(`${SCHEME}://${HOST}/app.html`);
}

app.whenReady().then(() => {
  serveApp();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => app.quit());
