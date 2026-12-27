import type { BrowserWindow, IpcMain, IpcMainEvent } from "electron";

// ready-to-show may precede the first useful frame. A loading frame can
// reveal the window, but only the workspace acknowledges an installed update.
export function waitForStudio(
  window: BrowserWindow,
  ipcMain: IpcMain,
  trusted: (event: IpcMainEvent) => void,
  reveal: () => void,
) {
  const studio = window.webContents;
  return new Promise<void>((resolve, reject) => {
    let shown = false;
    const deadline = setTimeout(fail, 20000);
    function cleanup() {
      clearTimeout(deadline);
      ipcMain.off("selfme:painted", painted);
      studio.off("preload-error", fail);
      studio.off("render-process-gone", fail);
      window.off("closed", fail);
    }
    function fail() {
      cleanup();
      reject(new Error("SelfMe 启动失败，请重新打开应用。"));
    }
    function painted(event: IpcMainEvent, ready: unknown) {
      try {
        trusted(event);
      } catch {
        return;
      }
      if (typeof ready !== "boolean") return;
      if (!shown) {
        shown = true;
        // Once visible, the renderer has its own long-wait recovery UI.
        clearTimeout(deadline);
        reveal();
      }
      if (ready) {
        cleanup();
        resolve();
      }
    }
    ipcMain.on("selfme:painted", painted);
    studio.once("preload-error", fail);
    studio.once("render-process-gone", fail);
    window.once("closed", fail);
  });
}
