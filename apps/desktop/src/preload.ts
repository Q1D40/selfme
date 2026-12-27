import { contextBridge, ipcRenderer, webUtils } from "electron";
import { installStudioStartup } from "./studio-startup.ts";
import {
  clipboardFileTooLarge,
  maxClipboardFileBytes,
} from "../../../packages/contracts/src/composer-attachments.ts";
import { createToolSettingsClient } from "../../../packages/contracts/src/tool-settings-client.ts";
import { createBackupClient } from "../../../packages/contracts/src/data-backup.ts";
import { createSoftwareUpdateClient } from "../../../packages/contracts/src/software-updates-client.ts";
import {
  createAppPreferencesClient,
  type AppPreferencesView,
} from "../../../packages/contracts/src/app-preferences-client.ts";
import type { SoftwareUpdateView } from "../../../packages/contracts/src/ui-services.ts";
import { playCompletionSound } from "../../studio/src/completion-sound.ts";
import type {
  DesktopAPI,
  RendererCommand,
  Snapshot,
  WebPreviewState,
} from "../../../packages/contracts/src/contracts.ts";

let settingsSubscriptions = 0;
ipcRenderer.on("selfme:completion-sound", () => {
  void playCompletionSound(false).catch(() => {});
});
const preferences = createAppPreferencesClient((command) =>
  ipcRenderer.invoke("selfme:preferences", command),
);
ipcRenderer.on(
  "selfme:preferences-changed",
  (_event, view: AppPreferencesView) => preferences.accept(view),
);
void preferences.service.refresh().catch(() => {});
const updates = createSoftwareUpdateClient((command) =>
  ipcRenderer.invoke("selfme:updates", command),
);
ipcRenderer.on("selfme:update-state", (_event, view: SoftwareUpdateView) =>
  updates.accept(view),
);
void updates.refresh().catch(() => {
  /* A later subscription or action retries the real host. */
});
const settings = createToolSettingsClient(
  async (command) => {
    const reply = await ipcRenderer.invoke("selfme:command", command);
    if (reply.ok) settings.accept(reply.value.snapshot);
    return reply;
  },
  process.platform === "darwin" || process.platform === "win32"
    ? (id) => ipcRenderer.invoke("selfme:tool-terminal", id)
    : undefined,
);
ipcRenderer.on("selfme:snapshot", (_event, snapshot: Snapshot) =>
  settings.accept(snapshot),
);
const api: DesktopAPI = {
  reportStartup: installStudioStartup({
    theme: (value) =>
      void ipcRenderer.invoke("selfme:set-theme", value).catch(() => {}),
    painted: (ready) => ipcRenderer.send("selfme:painted", ready),
    locale: () => preferences.service.read().locale,
  }),
  preferences: preferences.service,
  awaken:
    process.platform === "darwin" || process.platform === "win32"
      ? {
          command: (command) => ipcRenderer.invoke("selfme:awaken", command),
          subscribe: (listener) => {
            const adapter: Parameters<typeof ipcRenderer.on>[1] = (
              _event,
              value,
            ) => listener(value);
            ipcRenderer.on("selfme:awaken-event", adapter);
            return () => {
              ipcRenderer.removeListener("selfme:awaken-event", adapter);
            };
          },
        }
      : undefined,
  backups: createBackupClient((command) =>
    ipcRenderer.invoke("selfme:backups", command),
  ),
  voiceInput:
    process.platform === "darwin" || process.platform === "win32"
      ? {
          authorize: () => ipcRenderer.invoke("selfme:voice-permission"),
          start: (id) => ipcRenderer.invoke("selfme:voice-start", id),
          write: (id, pcm) => ipcRenderer.send("selfme:voice-audio", id, pcm),
          finish: (id) => ipcRenderer.invoke("selfme:voice-finish", id),
          cancel: (id) => ipcRenderer.invoke("selfme:voice-cancel", id),
          subscribe: (listener) => {
            const adapter: Parameters<typeof ipcRenderer.on>[1] = (
              _event,
              value,
            ) => listener(value);
            ipcRenderer.on("selfme:voice-event", adapter);
            return () =>
              ipcRenderer.removeListener("selfme:voice-event", adapter);
          },
          openSettings: () =>
            ipcRenderer.invoke("selfme:open-microphone-settings"),
        }
      : undefined,
  updates: updates.service,
  toolSettings: settings.service,
  platform: process.platform,
  setCompletionView: (conversationId) =>
    ipcRenderer.send("selfme:completion-view", conversationId),
  setTheme: (theme) => ipcRenderer.invoke("selfme:set-theme", theme),
  chooseProject: () => ipcRenderer.invoke("selfme:choose-project"),
  chooseDirectories: () => ipcRenderer.invoke("selfme:choose-directories"),
  chooseFiles: () => ipcRenderer.invoke("selfme:choose-files"),
  chooseWorkbenchFiles: () =>
    ipcRenderer.invoke("selfme:choose-workbench-files"),
  chooseAttachments: (kind) =>
    ipcRenderer.invoke("selfme:choose-attachments", kind),
  async receiveAttachment(file, folder) {
    const path = webUtils.getPathForFile(file);
    if (path)
      return ipcRenderer.invoke("selfme:receive-local-attachment", path);
    if (folder) throw new Error("请通过加号选择这个文件夹。");
    if (file.size > maxClipboardFileBytes)
      throw new Error(clipboardFileTooLarge);
    return ipcRenderer.invoke(
      "selfme:paste-attachment",
      file.name,
      new Uint8Array(await file.arrayBuffer()),
    );
  },
  defaultProjectDirectory: () =>
    ipcRenderer.invoke("selfme:default-project-directory"),
  send: async (command: RendererCommand) => {
    const reply = await ipcRenderer.invoke("selfme:command", command);
    if (reply.ok) settings.accept(reply.value.snapshot);
    return reply;
  },
  webPreview: (command) => ipcRenderer.invoke("selfme:web-preview", command),
  onWebPreview: (listener: (state: WebPreviewState) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      state: WebPreviewState,
    ) => listener(state);
    ipcRenderer.on("selfme:web-preview", handler);
    return () => ipcRenderer.removeListener("selfme:web-preview", handler);
  },
  openExternal: (url) => ipcRenderer.invoke("selfme:open-external", url),
  resourceFileAction: (action) =>
    ipcRenderer.invoke("selfme:resource-file-action", action),
  onSnapshot: (listener: (snapshot: Snapshot) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: Snapshot) =>
      listener(snapshot);
    ipcRenderer.on("selfme:snapshot", handler);
    return () => ipcRenderer.removeListener("selfme:snapshot", handler);
  },
  onError: (listener: (message: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, message: string) =>
      listener(message);
    ipcRenderer.on("selfme:core-error", handler);
    return () => ipcRenderer.removeListener("selfme:core-error", handler);
  },
  onOpenSettings: (listener: () => void) => {
    const handler = () => listener();
    let subscribed = true;
    ipcRenderer.on("selfme:open-settings", handler);
    if (++settingsSubscriptions === 1)
      ipcRenderer.send("selfme:settings-listener", true);
    return () => {
      if (!subscribed) return;
      subscribed = false;
      ipcRenderer.removeListener("selfme:open-settings", handler);
      if (--settingsSubscriptions === 0)
        ipcRenderer.send("selfme:settings-listener", false);
    };
  },
};
contextBridge.exposeInMainWorld("selfme", api);
