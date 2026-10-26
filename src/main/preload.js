const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hs", {
  info: () => ipcRenderer.invoke("hs:info"),
  selectDisplay: (displayId) => ipcRenderer.invoke("hs:select-display", displayId),
  openMockup: () => ipcRenderer.invoke("hs:open-mockup"),
  openPhonePreview: () => ipcRenderer.invoke("hs:open-phone-preview"),
  saveScreenshot: (dataUrl) => ipcRenderer.invoke("hs:save-screenshot", dataUrl),
  castShow: () => ipcRenderer.invoke("hs:cast-show"),
  castFit: (w, h) => ipcRenderer.invoke("hs:cast-fit", w, h),
  castResize: (phase, edge, dx, dy) => ipcRenderer.invoke("hs:cast-resize", phase, edge, dx, dy),
  castPin: (on) => ipcRenderer.invoke("hs:cast-pin", on),
  castMinimize: () => ipcRenderer.invoke("hs:cast-minimize"),
  onInfo: (fn) => ipcRenderer.on("hs:info", (_e, info) => fn(info)),
  engineDevices: () => ipcRenderer.invoke("hs:engine-devices"),
  engineBench: (opts) => ipcRenderer.invoke("hs:engine-bench", opts),
  engineHost: (on, opts) => ipcRenderer.invoke("hs:engine-host", on, opts),
  onEngine: (fn) => ipcRenderer.on("hs:engine", (_e, evt) => fn(evt)),
});
