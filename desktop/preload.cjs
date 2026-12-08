// The page's only way to reach the app: a few named calls, no Node, no key.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("reframeDesktop", {
  keyStatus: () => ipcRenderer.invoke("key:status"),
  setKey: (key) => ipcRenderer.invoke("key:set", key),
  clearKey: () => ipcRenderer.invoke("key:clear"),
  balance: () => ipcRenderer.invoke("balance"),
  async upload(file) {
    // Files from disk go by path (big videos never cross into memory twice);
    // pasted images have no path, so their bytes go instead.
    const p = webUtils.getPathForFile(file);
    const meta = { name: file.name, type: file.type };
    return ipcRenderer.invoke("upload", p ? { ...meta, path: p } : { ...meta, bytes: new Uint8Array(await file.arrayBuffer()) });
  },
  submit: (model, input) => ipcRenderer.invoke("submit", model, input),
  result: (requestId) => ipcRenderer.invoke("result", requestId),
  save: (url, name) => ipcRenderer.invoke("save", url, name),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
});
