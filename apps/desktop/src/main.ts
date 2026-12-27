import { awakenPermissions } from "./awaken-native.ts";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  systemPreferences,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  shell,
  Tray,
} from "electron";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { acknowledgeLaunch } from "./update-download.ts";
import { startInstaller } from "./update-install.ts";
import { DirectUpdateDriver } from "./direct-update-driver.ts";
import release from "../../../release.json" with { type: "json" };
import { waitForStudio } from "./window-startup.ts";
import { desktopIdentity, developmentIdentity } from "./desktop-identity.ts";
import { fileURLToPath } from "node:url";
import { CoreHost } from "./core-host.ts";
import { probeVision } from "./awaken-decision.ts";
import { visualDesktop } from "./awaken-desktop.ts";
import { foregroundWeb } from "./foreground-web.ts";
import {
  rendererCommandSchema,
  webPreviewCommandSchema,
  type Reply,
  type CommandResult,
} from "../../../packages/contracts/src/contracts.ts";
import { WebPreviewHost } from "./web-preview.ts";
import { previewURL } from "./web-preview-policy.ts";
import {
  nativeWindowOptions,
  parseWindowTheme,
  windowAppearance,
} from "./window-appearance.ts";
import {
  applicationMenuTemplate,
  bindTrayActions,
  trayMenuTemplate,
} from "./native-menus.ts";
import { WindowActions } from "./window-actions.ts";
import { WorkAwake } from "./work-awake.ts";
import { CompletionAlerts } from "../../../packages/contracts/src/completion-alerts.ts";
import { ComputerPointerOverlay } from "./computer-pointer.ts";
import { COMPUTER_REQUIRES_UNLOCK } from "../../../packages/contracts/src/computer-use.ts";
import { AppPreferences } from "./app-preferences.ts";
import { translateAppText } from "../../../packages/contracts/src/localization.ts";
import { presentError } from "../../../packages/contracts/src/error-presentation.ts";
import { resolveAppLocale } from "../../../packages/contracts/src/language.ts";
import { SoftwareUpdateService } from "./software-update-service.ts";
import { createNativeUpdateDriver } from "./software-update-driver.ts";
import { FilePreviewHost, filePreviewScheme } from "./file-preview.ts";
import { saveResourceCopy } from "./resource-file-actions.ts";
import {
  localAttachmentPath,
  saveClipboardAttachment,
} from "./clipboard-attachment.ts";
import { VoiceInput } from "./voice-input.ts";
import { createAwakenLog } from "./awaken-log.ts";
import { AwakenService } from "./awaken-service.ts";
import { AwakenShortcut } from "./awaken-shortcut.ts";
import { AwakenHud } from "./awaken-hud.ts";
import { exchangeLiveOffer } from "./awaken-api.ts";
import { ConnectorVault } from "./connector-vault.ts";
import { DesktopBackups, initializeBackupRecovery } from "./desktop-backups.ts";
import { openToolTerminal } from "./tool-terminal.ts";
import { isAgentToolId } from "../../../packages/contracts/src/ui-services.ts";
import { voiceErrors } from "../../../packages/contracts/src/voice-input.ts";
import {
  asFolderPath,
  thumbnailImageName,
  type ComposerAttachmentResource,
} from "../../../packages/contracts/src/composer-attachments.ts";
import {
  canOpenLocalResource,
  resourceFileActionSchema,
} from "../../../packages/contracts/src/resource-preview.ts";
import {
  softwareUpdateCommandSchema,
  updateInstallBlocked,
} from "../../../packages/contracts/src/software-updates.ts";

const fromSource = !app.isPackaged;
const distribution = app.isPackaged
  ? JSON.parse(
      readFileSync(path.join(app.getAppPath(), "package.json"), "utf8"),
    ).selfmeDistribution
  : { channel: "development", repository: release.repository };
const identity = desktopIdentity(app.isPackaged, distribution?.channel);
app.setName(identity.name);
if (process.platform === "win32") app.setAppUserModelId(identity.id);
protocol.registerSchemesAsPrivileged([
  {
    scheme: filePreviewScheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
const dataDirectory =
  process.env.SELFME_DATA_DIR ??
  path.join(app.getPath("appData"), identity.directory);
app.setPath("userData", dataDirectory);
app.setPath("sessionData", dataDirectory);
let window: BrowserWindow | null = null;
let firstFramePainted = false;
let tray: Tray | null = null;
let core: CoreHost;
let quitting = false;
let quitConfirmed = false;
let closingCore = false;
let restarting = false;
let restoreAfterUnlock = false;
let screenLocked = false;
let awaken: AwakenService | undefined;
let activeHud: AwakenHud | undefined;
let pendingCommands = 0;
let updates: SoftwareUpdateService | null = null;
let preferences: AppPreferences | null = null;
let trayMenu: Menu | null = null;
const computerPointer = new ComputerPointerOverlay();
const workAwake = new WorkAwake(powerSaveBlocker);
const nativeText = (source: string) =>
  translateAppText(source, preferences?.read().locale ?? "en");
async function startPreferences() {
  preferences = new AppPreferences({
    filename: path.join(dataDirectory, "preferences.json"),
    systemLanguages: () => app.getPreferredSystemLanguages(),
    changed: (view) => {
      if (!view.completionSound) completionAlerts.silence();
      if (core) {
        core.setAppLocale(view.locale);
        core.setScreenWorkState(screenWorkState());
        syncWorkAwake();
      }
      refreshNativeMenus();
      showCompletionBadge(completionAlerts.unreadCount);
      if (window && !window.isDestroyed())
        window.webContents.send("selfme:preferences-changed", view);
    },
  });
  await preferences.start();
}
let viewedConversation: string | null = null;
let completionBadge: Electron.NativeImage | undefined;
function showCompletionBadge(count: number) {
  if (!app.isReady()) return;
  if (process.platform === "darwin")
    app.dock?.setBadge(count ? String(count) : "");
  if (process.platform !== "win32" || !window || window.isDestroyed()) return;
  const visible = count > 0;
  if (visible && !completionBadge) {
    // NativeImage bitmaps use premultiplied BGRA on Windows.
    const size = 16;
    const pixels = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const distance = Math.hypot(x - 7.5, y - 7.5);
        const alpha = Math.max(0, Math.min(1, 6.8 - distance));
        const ring = Math.max(0, Math.min(1, distance - 4.5));
        const index = (y * size + x) * 4;
        pixels[index] = Math.round(alpha * (135 + 120 * ring));
        pixels[index + 1] = Math.round(alpha * (167 + 88 * ring));
        pixels[index + 2] = Math.round(alpha * (21 + 234 * ring));
        pixels[index + 3] = Math.round(alpha * 255);
      }
    }
    completionBadge = nativeImage.createFromBitmap(pixels, {
      width: size,
      height: size,
    });
  }
  window.setOverlayIcon(
    visible ? (completionBadge ?? null) : null,
    visible ? nativeText("有对话结果待查看") : "",
  );
}
const completionAlerts = new CompletionAlerts({
  soundEnabled: () =>
    !!window &&
    !window.isDestroyed() &&
    !window.webContents.isLoadingMainFrame() &&
    !screenLocked &&
    !quitting &&
    !restarting &&
    preferences?.read().completionSound === true,
  foregroundConversation: () =>
    window &&
    !window.isDestroyed() &&
    window.isFocused() &&
    window.isVisible() &&
    !window.isMinimized()
      ? viewedConversation
      : null,
  playSound: () => window?.webContents.send("selfme:completion-sound"),
  showBadge: showCompletionBadge,
});
function syncCompletionAlerts() {
  const snapshot = core.cachedSnapshot();
  if (snapshot) completionAlerts.update(snapshot);
}
function screenWorkState() {
  return {
    locked: screenLocked,
    pauseTasks:
      screenLocked && preferences?.read().continueTasksWhenLocked === false,
  };
}
function syncWorkAwake() {
  const power = preferences?.read();
  workAwake.update(
    quitting || restarting || core.isClosed() ? null : core.cachedSnapshot(),
    {
      desktopUnavailable: screenLocked || !core.screenStateCurrent,
      keepDisplayAwake: power?.keepDisplayAwake,
      continueTasksWhenLocked: power?.continueTasksWhenLocked,
    },
  );
}
function setScreenLocked(locked: boolean) {
  if (screenLocked === locked) return;
  screenLocked = locked;
  if (locked) {
    awaken?.stop("locked");
    computerPointer.close();
    completionAlerts.silence();
  }
  if (!core || quitting) return;
  if (!locked && restoreAfterUnlock) {
    restoreAfterUnlock = false;
    windows.show();
  }
  core.setScreenWorkState(screenWorkState());
  syncWorkAwake();
}
function createCoreHost() {
  return new CoreHost(
    path.join(__dirname, "core.cjs"),
    dataDirectory,
    screenWorkState(),
    preferences?.read().locale ?? "en",
  );
}
function bindCore(host: CoreHost) {
  host.on("snapshot", (snapshot) => {
    if (host !== core) return;
    syncWorkAwake();
    if (!quitting && !restarting) completionAlerts.update(snapshot);
    if (window && !window.isDestroyed()) {
      if (screenLocked || !host.screenStateCurrent) computerPointer.close();
      else computerPointer.update(snapshot.computerUse);
      window.webContents.send("selfme:snapshot", snapshot);
    }
  });
  host.on("crashed", (message) => {
    if (host !== core) return;
    awaken?.stop("lost");
    workAwake.update(null);
    completionAlerts.reset();
    if (window && !window.isDestroyed() && !restarting) {
      computerPointer.close();
      window.webContents.send("selfme:core-error", message);
    }
  });
}
const windows = new WindowActions({
  getWindow: () => window,
  canShow: () => firstFramePainted && !quitting && !restarting && !screenLocked,
  showApplication: () => {
    if (process.platform === "darwin") app.show();
  },
});
const menuActions = {
  open: windows.show,
  settings: windows.openSettings,
  quit: () => app.quit(),
};
function refreshNativeMenus() {
  if (!window || !tray) return;
  const locale = preferences?.read().locale ?? "en";
  trayMenu = Menu.buildFromTemplate(
    trayMenuTemplate(menuActions, locale, identity.name),
  );
  if (process.platform !== "darwin") tray.setContextMenu(trayMenu);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      applicationMenuTemplate({
        platform: process.platform,
        development: fromSource,
        appName: identity.name,
        settings: windows.openSettings,
        locale,
      }),
    ),
  );
}
// Runtime paths refer to dist/desktop, independent of the source tree layout.
const rendererDirectory = path.join(__dirname, "../renderer");
const resources = path.join(rendererDirectory, "brand");
// The QA host can load the packaged entry point in an unpackaged Electron.
// The development icon sits alongside app.asar, never inside it.
const runtimeRoot = path.resolve(__dirname, "../..");
const devIcon = path.join(
  runtimeRoot.endsWith(".asar")
    ? path.dirname(runtimeRoot)
    : path.join(runtimeRoot, "packaging"),
  "dev.png",
);
const appIcon =
  identity === developmentIdentity && existsSync(devIcon)
    ? devIcon
    : path.join(resources, "icon.png");
const developmentURL = fromSource ? process.env.SELFME_RENDERER_URL : undefined;
if (developmentURL && !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(developmentURL))
  throw new Error("开发界面必须来自本机预览服务。");
function isTrustedURL(url: string): boolean {
  try {
    const parsed = new URL(url);
    return developmentURL
      ? parsed.origin === new URL(developmentURL).origin
      : parsed.protocol === "file:" &&
          fileURLToPath(parsed) === path.join(rendererDirectory, "index.html");
  } catch {
    return false;
  }
}

let lastOutlineObservation = Date.now();
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", windows.show);
  app.on("activate", () => {
    preferences?.refreshSystem();
    if (!activeHud?.enteringText) windows.show();
  });
  app.on("browser-window-focus", () => {
    preferences?.refreshSystem();
    if (
      core &&
      !restarting &&
      !quitting &&
      Date.now() - lastOutlineObservation >= 5000
    ) {
      lastOutlineObservation = Date.now();
      core.observeProjectOutlines();
    }
    if (core?.cachedSnapshot()?.computerUse && !restarting && !quitting)
      void core.send({ type: "computer.permissions.refresh" }).catch(() => {});
  });
  app.on("before-quit", (event) => {
    quitting = true;
    awaken?.stop();
    workAwake.update(null);
    computerPointer.close();
    completionAlerts.reset();
    if (quitConfirmed || !core) return;
    event.preventDefault();
    if (closingCore) return;
    closingCore = true;
    void Promise.all([
      core.close(),
      updates?.close(),
      preferences?.close(),
    ]).finally(() => {
      quitConfirmed = true;
      tray?.destroy();
      app.quit();
    });
  });
  process.once("SIGTERM", () => app.quit());
  process.once("SIGINT", () => app.quit());
  void app
    .whenReady()
    .then(async () => {
      if (fromSource && process.platform === "darwin")
        app.dock?.setIcon(appIcon);
      if (process.platform === "darwin" || process.platform === "win32") {
        screenLocked = powerMonitor.getSystemIdleState(1) === "locked";
        powerMonitor.on("lock-screen", () => setScreenLocked(true));
        powerMonitor.on("unlock-screen", () => setScreenLocked(false));
        powerMonitor.on("suspend", () => awaken?.stop("lost"));
      }
      const backupRecovery = await initializeBackupRecovery(dataDirectory);
      await startPreferences();
      if (quitting) return;
      core = createCoreHost();
      bindCore(core);
      window = new BrowserWindow({
        title: identity.name,
        width: 1360,
        height: 900,
        minWidth: 860,
        minHeight: 620,
        show: false,
        ...nativeWindowOptions(
          process.platform,
          nativeTheme.shouldUseDarkColors,
        ),
        icon: appIcon,
        webPreferences: {
          preload: path.join(__dirname, "preload.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          autoplayPolicy: "no-user-gesture-required",
        },
      });
      showCompletionBadge(completionAlerts.unreadCount);
      if (identity === developmentIdentity) {
        if (fromSource && process.env.SELFME_WINDOW_TITLE)
          window.setTitle(process.env.SELFME_WINDOW_TITLE.slice(0, 100));
        window.on("page-title-updated", (event) => event.preventDefault());
      }
      const trusted = (
        event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent,
      ) => {
        if (
          !window ||
          event.sender !== window.webContents ||
          event.senderFrame !== window.webContents.mainFrame ||
          !isTrustedURL(event.senderFrame.url)
        )
          throw new Error("请求来源不属于当前应用界面。");
      };
      const createdWindow = window;
      const studio = createdWindow.webContents;
      const voice = new VoiceInput(
        path.join(__dirname, "voice-worker.cjs"),
        (event) => {
          if (!studio.isDestroyed()) studio.send("selfme:voice-event", event);
        },
      );
      const voiceId = (value: unknown): value is string =>
        typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
      const hud = new AwakenHud(
        createdWindow,
        (signal) => {
          if (signal === "stop" || signal === "lost") awaken?.stop(signal);
          else awaken?.signal(signal);
        },
        {
          file: path.join(dataDirectory, "awaken-position"),
          icon: appIcon,
          restore() {
            if (quitting || restarting) return;
            if (screenLocked) restoreAfterUnlock = true;
            else windows.show();
          },
        },
      );
      const hasMic = () => {
        const s = systemPreferences.getMediaAccessStatus("microphone");
        return (
          s === "granted" ||
          (process.platform === "win32" && s !== "denied" && s !== "restricted")
        );
      };
      activeHud = hud;
      createdWindow.once("closed", () => {
        if (activeHud === hud) activeHud = undefined;
      });
      const trace = createAwakenLog(dataDirectory);
      // This separate entry is not bundled in the public app. Never use a
      // profile path, environment variable or renderer flag to enable it.
      const diagnostics =
        identity === developmentIdentity
          ? (
              require(
                path.join(__dirname, "development", "awaken-diagnostics.cjs"),
              ) as typeof import("./awaken-development.ts")
            ).developmentJournal(dataDirectory)
          : undefined;
      createdWindow.once("closed", () => diagnostics?.close());
      const shortcut = new AwakenShortcut(globalShortcut, () => {
        if (quitting || screenLocked || restarting || studio.isDestroyed())
          return;
        if (awaken?.presenting) {
          awaken.stop();
          return;
        }
        if (awaken?.running) return;
        windows.show();
        studio.send("selfme:awaken-event", { id: "", signal: "shortcut" });
      });
      createdWindow.once("closed", () => shortcut.close());
      app.once("will-quit", () => shortcut.close());
      const awakenExecutable = path.join(
        app.isPackaged
          ? path.join(process.resourcesPath, "awaken")
          : path.resolve(
              __dirname,
              "../awaken",
              process.platform,
              process.arch,
            ),
        process.platform === "win32" ? "SelfMeAwaken.exe" : "SelfMeAwaken",
      );
      awaken = new AwakenService({
        diagnostics,
        shortcut: (choice) => shortcut.configure(choice),
        trace,
        reserveDisplay: (id) =>
          core.displayLease({ type: "reserveDisplay", id }),
        probeVision: (key, locale, signal) =>
          probeVision(key, locale, signal, net.fetch.bind(net) as typeof fetch),
        createVisual: (
          runId,
          locale,
          signal,
          credential,
          preferences,
          journal,
        ) =>
          visualDesktop({
            journal,
            hud,
            web: foregroundWeb(
              () =>
                core.cachedSnapshot()?.browser?.configuration.preference ??
                "auto",
              () => app.getApplicationNameForProtocol("https:"),
              (href) => shell.openExternal(href),
            ),
            studio: createdWindow,
            trustedStudio: () =>
              !createdWindow.isDestroyed() &&
              isTrustedURL(createdWindow.webContents.getURL()),
            session(action) {
              if (
                !awaken?.owns(runId) ||
                quitting ||
                restarting ||
                screenLocked
              )
                return false;
              switch (action) {
                case "showStudio":
                  windows.show();
                  return true;
                case "hideStudio":
                  createdWindow.hide();
                  return true;
                case "endAwaken":
                  awaken.stop();
                  return true;
                case "quitStudio":
                  if (updateInstallBlocked(core.cachedSnapshot())) return false;
                  app.quit();
                  return true;
              }
            },
            runId,
            locale,
            signal,
            credential,
            persistent: true,
            trace(event) {
              void trace(event);
              journal?.trace(event);
            },
            preferences,
            stop: () => {
              if (awaken?.owns(runId) && !hud.enteringText)
                awaken.signal("interrupt");
            },
            executable: awakenExecutable,
            available: () =>
              !!awaken?.owns(runId) &&
              !screenLocked &&
              !quitting &&
              !restarting &&
              !core.isClosed() &&
              core.screenStateCurrent,
          }),
        vault: new ConnectorVault(
          path.join(dataDirectory, "awaken-authorization.bin"),
          "OpenAI",
        ),
        exchange: (key, sdp, locale, signal) =>
          exchangeLiveOffer(key, sdp, locale, signal, net.fetch.bind(net)),
        available: () =>
          !quitting &&
          !restarting &&
          !screenLocked &&
          !core.isClosed() &&
          core.screenStateCurrent,
        microphone: async (request) => {
          if (!request || hasMic()) return hasMic();
          const result = await voice.authorizeMicrophone();
          if (!result.ok) await voice.openSettings();
          return hasMic();
        },
        waitForControls: () => hud.waitForControls(),
        desktopReady: async () =>
          !screenLocked &&
          !voice.recording &&
          hasMic() &&
          (await awakenPermissions(awakenExecutable)),
        permission: async () => !voice.recording && hasMic(),
        releaseDisplay: (id) => core.displayLease({ type: "release", id }),
        signal: (id, signal) => {
          if (!studio.isDestroyed())
            studio.send("selfme:awaken-event", { id, signal });
        },
        present: (phase, muted, level, sharing, detail) => {
          if (
            !studio.isDestroyed() &&
            studio.getBackgroundThrottling() === !!phase
          )
            studio.setBackgroundThrottling(!phase);
          hud.set(
            phase,
            muted,
            preferences?.read().locale === "zh-CN",
            level,
            sharing,
            detail,
          );
        },
      });
      ipcMain.handle("selfme:awaken", (event, command: unknown) => {
        trusted(event);
        return awaken!.command(command);
      });
      createdWindow.once("closed", () => awaken?.stop());
      studio.on("render-process-gone", () => awaken?.stop("lost"));
      studio.on("unresponsive", () => awaken?.stop("lost"));
      const canUseMicrophone = (
        contents: Electron.WebContents | null,
        frame: {
          isMainFrame: boolean;
          requestingUrl?: string;
        },
      ) =>
        contents === studio &&
        frame.isMainFrame &&
        isTrustedURL(frame.requestingUrl ?? contents.getURL());
      studio.session.setPermissionCheckHandler(
        (contents, permission, _origin, details) =>
          permission !== "media" ||
          (details.mediaType === "audio" &&
            canUseMicrophone(contents, details)),
      );
      studio.session.setPermissionRequestHandler(
        (contents, permission, allow, details) => {
          allow(
            permission !== "media" ||
              (canUseMicrophone(contents, details) &&
                "mediaTypes" in details &&
                details.mediaTypes?.length === 1 &&
                details.mediaTypes[0] === "audio"),
          );
        },
      );
      ipcMain.handle("selfme:voice-permission", (event) => {
        trusted(event);
        return voice.authorize();
      });
      ipcMain.handle("selfme:open-microphone-settings", (event) => {
        trusted(event);
        return voice.openSettings();
      });
      ipcMain.handle("selfme:voice-start", (event, id: unknown) => {
        trusted(event);
        if (awaken?.running) return { ok: false, error: voiceErrors.capture };
        return voiceId(id)
          ? voice.start(id)
          : { ok: false, error: voiceErrors.transcription };
      });
      ipcMain.on("selfme:voice-audio", (event, id: unknown, pcm: unknown) => {
        try {
          trusted(event);
          if (voiceId(id)) voice.write(id, pcm);
        } catch {
          // Audio is accepted only from the trusted main Studio frame.
        }
      });
      ipcMain.handle("selfme:voice-finish", (event, id: unknown) => {
        trusted(event);
        return voiceId(id)
          ? voice.finish(id)
          : { ok: false, error: voiceErrors.transcription };
      });
      ipcMain.handle("selfme:voice-cancel", (event, id: unknown) => {
        trusted(event);
        if (voiceId(id)) voice.cancel(id);
      });
      createdWindow.once("closed", () => voice.cancel());
      const backups = new DesktopBackups(dataDirectory, backupRecovery, {
        window: createdWindow,
        text: nativeText,
        snapshot: async (operation) => {
          if (restarting || quitting)
            throw Error("请先暂停或结束当前工作，再备份或恢复数据。");
          const host = core;
          await host.setBackupLock(true);
          try {
            await preferences?.close();
            return await operation();
          } finally {
            if (!host.isClosed()) await host.setBackupLock(false);
          }
        },
        replace: async (operation) => {
          if (restarting || quitting || !core.cachedSnapshot())
            throw Error("请先暂停或结束当前工作，再备份或恢复数据。");
          restarting = true;
          const oldCore = core;
          awaken?.stop();
          let locked = false;
          const restart = async () => {
            await startPreferences();
            core = createCoreHost();
            bindCore(core);
            await core.ready;
          };
          try {
            await oldCore.setBackupLock(true);
            locked = true;
            await preferences?.close();
            await oldCore.prepareUpdate(true);
            voice.cancel();
            computerPointer.close();
            completionAlerts.reset();
            const result = await operation(restart, () => core.close());
            setImmediate(() => {
              if (createdWindow.isDestroyed() || quitting) return;
              windows.rendererLoading(createdWindow);
              windows.openSettings();
              studio.reload();
            });
            return result;
          } catch (error) {
            if (!quitting && core.isClosed()) {
              await backupRecovery.recoverInterrupted();
              await restart();
            }
            throw error;
          } finally {
            if (locked && !oldCore.isClosed())
              await oldCore.setBackupLock(false).catch(() => {});
            restarting = false;
            syncWorkAwake();
            syncCompletionAlerts();
          }
        },
      });
      ipcMain.handle("selfme:backups", (event, value: unknown) => {
        trusted(event);
        return backups.command(value);
      });
      ipcMain.handle("selfme:preferences", (event, value: unknown) => {
        trusted(event);
        return preferences!.command(value);
      });
      window.webContents.on("did-start-loading", () => {
        awaken?.stop();
        voice.cancel();
        viewedConversation = null;
        windows.rendererLoading(createdWindow);
      });
      ipcMain.on("selfme:completion-view", (event, value: unknown) => {
        try {
          trusted(event);
          if (
            value === null ||
            (typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value))
          )
            viewedConversation = value;
        } catch {
          // Only the primary Studio can report its current conversation.
        }
      });
      ipcMain.on("selfme:settings-listener", (event, ready: unknown) => {
        try {
          trusted(event);
          if (ready === true) windows.rendererReady(createdWindow);
          else if (ready === false) windows.rendererLoading(createdWindow);
        } catch {
          // Native navigation only accepts the application's own main frame.
        }
      });
      const updateAppearance = () => {
        if (!window || window.isDestroyed()) return;
        const colors = windowAppearance(nativeTheme.shouldUseDarkColors);
        window.setBackgroundColor(colors.backgroundColor);
        if (process.platform === "win32")
          window.setTitleBarOverlay({
            height: 44,
            color: colors.backgroundColor,
            symbolColor: colors.symbolColor,
          });
      };
      nativeTheme.on("updated", updateAppearance);
      window.once("closed", () => {
        nativeTheme.removeListener("updated", updateAppearance);
      });
      ipcMain.handle(
        "selfme:set-theme",
        (event, value: unknown): Reply<null> => {
          try {
            trusted(event);
            nativeTheme.themeSource = parseWindowTheme(value);
            updateAppearance();
            return { ok: true, value: null };
          } catch (error) {
            return {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        },
      );
      const previews = new WebPreviewHost(window, (state) => {
        if (window && !window.isDestroyed())
          window.webContents.send("selfme:web-preview", state);
      });
      const files = new FilePreviewHost();
      window.webContents.session.protocol.handle(filePreviewScheme, (request) =>
        files.serve(request),
      );
      window.webContents.on(
        "did-start-navigation",
        (_event, _url, inPage, mainFrame) => {
          if (mainFrame && !inPage) files.clear();
        },
      );
      const inAppUpdates =
        distribution?.channel === "direct" && !!distribution.repository;
      updates = new SoftwareUpdateService({
        version: app.getVersion(),
        preferences: path.join(
          dataDirectory,
          inAppUpdates ? "release-downloads.json" : "updates.json",
        ),
        driver:
          distribution?.channel === "direct" ||
          distribution?.channel === "development"
            ? distribution.repository
              ? new DirectUpdateDriver(
                  distribution.repository,
                  app.getVersion(),
                  (url) => shell.openExternal(url),
                  fetch,
                  inAppUpdates
                    ? {
                        publicKey: distribution.updateKey,
                        directory: path.join(dataDirectory, "installer-cache"),
                        install: (file, installer) =>
                          startInstaller(
                            file,
                            installer,
                            process.resourcesPath,
                            () => app.quit(),
                          ),
                      }
                    : undefined,
                )
              : null
            : createNativeUpdateDriver(app.isPackaged, process.resourcesPath),
        changed: (view) => {
          if (window && !window.isDestroyed())
            window.webContents.send("selfme:update-state", view);
        },
        lifecycle: {
          canInstall: () =>
            pendingCommands
              ? "正在保存当前操作，请稍后重试。"
              : updateInstallBlocked(core.cachedSnapshot()),
          prepareInstall: async () => {
            awaken?.stop();
            restarting = true;
            completionAlerts.silence();
            syncWorkAwake();
            try {
              await preferences?.close();
              await core.prepareUpdate();
              quitting = true;
            } catch (e) {
              restarting = false;
              throw e;
            }
          },
          restoreAfterFailure: async () => {
            quitting = false;
            quitConfirmed = false;
            closingCore = false;
            try {
              if (core.isClosed()) {
                completionAlerts.reset();
                core = createCoreHost();
                bindCore(core);
                await core.ready;
                if (window && !window.isDestroyed())
                  // A new core has a fresh snapshot/revision sequence. Reload
                  // the trusted renderer so stale preload caches cannot win.
                  window.webContents.reload();
              }
            } finally {
              restarting = false;
              syncWorkAwake();
              syncCompletionAlerts();
            }
          },
        },
      });
      ipcMain.handle("selfme:updates", async (event, value: unknown) => {
        trusted(event);
        return updates!.command(softwareUpdateCommandSchema.parse(value));
      });
      ipcMain.handle("selfme:web-preview", (event, value: unknown) => {
        try {
          trusted(event);
          return {
            ok: true,
            value: previews.command(webPreviewCommandSchema.parse(value)),
          };
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      });
      ipcMain.handle("selfme:open-external", async (event, value: unknown) => {
        try {
          trusted(event);
          const url =
            typeof value === "string" && value.length <= 8192
              ? previewURL(value)
              : null;
          if (!url) throw new Error("仅支持普通 HTTP 或 HTTPS 网页地址。");
          await shell.openExternal(url);
          return { ok: true, value: null };
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      });
      ipcMain.handle(
        "selfme:resource-file-action",
        async (event, value: unknown): Promise<Reply<null>> => {
          try {
            trusted(event);
            if (restarting || quitting)
              throw new Error("正在准备重启更新，请稍候。");
            const { source, action, expectedStamp } =
              resourceFileActionSchema.parse(value);
            pendingCommands++;
            try {
              const locate = async () => {
                const reply = await core.send({
                  type: "resource.file",
                  source,
                });
                if (!reply.ok) throw new Error(reply.error);
                if (!reply.value.localFile)
                  throw new Error("没有找到这个文件。");
                return reply.value.localFile;
              };
              const file = await locate();
              if (action === "copy") clipboard.writeText(file.path);
              else if (action === "reveal") shell.showItemInFolder(file.path);
              else if (action === "open") {
                if (!file.canOpen) throw new Error("请在文件夹中查看此文件。");
                const failure = await shell.openPath(file.path);
                if (failure) throw new Error("系统应用未能打开此文件。");
              } else {
                if (file.kind !== "file")
                  throw new Error("请选择要另存的文件。");
                if (expectedStamp && expectedStamp !== file.stamp)
                  throw new Error("文件已变化，请重新打开后再保存。");
                const selection = await dialog.showSaveDialog(window!, {
                  title: nativeText("另存为…"),
                  defaultPath: path.join(
                    app.getPath("downloads"),
                    path.basename(file.path),
                  ),
                });
                if (selection.canceled || !selection.filePath)
                  return { ok: false, cancelled: true, error: "已取消保存。" };
                const current = await locate();
                if (current.kind !== "file" || current.path !== file.path)
                  throw new Error("文件位置已变化，请重新打开后再保存。");
                if (current.stamp !== file.stamp)
                  throw new Error("文件已变化，请重新打开后再保存。");
                await saveResourceCopy(current, selection.filePath);
              }
              return { ok: true, value: null };
            } finally {
              pendingCommands--;
            }
          } catch (error) {
            return {
              ok: false,
              error:
                error instanceof Error
                  ? error.message
                  : "操作未能完成，请重试。",
            };
          }
        },
      );
      ipcMain.handle(
        "selfme:tool-terminal",
        async (event, id: unknown): Promise<Reply<null>> => {
          try {
            trusted(event);
            if (restarting) throw new Error("正在准备重启更新，请稍候。");
            if (!isAgentToolId(id)) throw new Error("该工具接入开发中。");
            const reply = await core.send({ type: "tool.terminalTarget", id });
            if (!reply.ok) return reply;
            if (!reply.value.terminalExecutable)
              throw new Error("请先检测本机工具，再打开终端。");
            await openToolTerminal(id, reply.value.terminalExecutable);
            return { ok: true, value: null };
          } catch (error) {
            return {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        },
      );
      ipcMain.handle(
        "selfme:command",
        async (event, value: unknown): Promise<Reply<CommandResult>> => {
          try {
            trusted(event);
            if (restarting)
              return { ok: false, error: "正在准备重启更新，请稍候。" };
            const command = rendererCommandSchema.parse(value);
            if (
              command.type === "computer.permissions.request" &&
              (screenLocked || !core.screenStateCurrent)
            )
              throw Error(COMPUTER_REQUIRES_UNLOCK);
            pendingCommands++;
            let reply: Reply<CommandResult>;
            try {
              reply = await core.send(command);
            } finally {
              pendingCommands--;
            }
            if (reply.ok && reply.value.resource) {
              const resource = reply.value.resource;
              if (resource.kind === "asset" && !resource.previewError)
                resource.previewUrl = files.url(resource);
              if (
                command.type !== "workbench.samplePreview" &&
                command.type !== "attachment.preview" &&
                (resource.kind === "file" || resource.kind === "folder")
              ) {
                const opened =
                  canOpenLocalResource(resource.path, resource.kind) &&
                  !(await shell.openPath(resource.path));
                if (!opened) shell.showItemInFolder(resource.path);
              }
            }
            return reply;
          } catch (error) {
            return {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        },
      );
      ipcMain.handle("selfme:choose-project", async (event) => {
        trusted(event);
        const selection = await dialog.showOpenDialog(window!, {
          title: nativeText("打开项目文件夹"),
          properties: ["openDirectory", "createDirectory"],
        });
        if (selection.canceled || !selection.filePaths[0]) return null;
        if (restarting)
          return { ok: false, error: "正在准备重启更新，请稍候。" };
        return core.send({ type: "project.add", path: selection.filePaths[0] });
      });
      ipcMain.handle("selfme:choose-directories", async (event) => {
        trusted(event);
        const selection = await dialog.showOpenDialog(window!, {
          title: nativeText("选择项目目录"),
          properties: ["openDirectory", "multiSelections", "createDirectory"],
        });
        return selection.canceled ? null : selection.filePaths;
      });
      ipcMain.handle("selfme:choose-workbench-files", async (event) => {
        trusted(event);
        const selection = await dialog.showOpenDialog(window!, {
          title: nativeText("添加样例材料"),
          properties: ["openFile", "multiSelections"],
        });
        if (selection.canceled || !selection.filePaths.length) return null;
        const reply = await core.send({
          type: "workbench.grantSampleFiles",
          paths: selection.filePaths,
        });
        if (!reply.ok) throw Error(reply.error);
        return reply.value.selectedSampleFiles ?? [];
      });
      ipcMain.handle("selfme:choose-files", async (event) => {
        trusted(event);
        const selection = await dialog.showOpenDialog(window!, {
          title: nativeText("添加附件"),
          properties: ["openFile", "multiSelections"],
        });
        return selection.canceled ? null : selection.filePaths;
      });
      async function grantAttachments(paths: string[]) {
        const granted = await core.send({ type: "attachment.grant", paths });
        if (!granted.ok) throw Error(granted.error);
      }
      ipcMain.handle(
        "selfme:choose-attachments",
        async (event, kind: unknown) => {
          trusted(event);
          if (kind !== "folder" && kind !== "file")
            throw new Error("无法读取这份附件。");
          const folder = kind === "folder";
          const selection = await dialog.showOpenDialog(window!, {
            title: nativeText(folder ? "添加文件夹…" : "添加附件"),
            properties: [
              folder ? "openDirectory" : "openFile",
              "multiSelections",
            ],
          });
          if (selection.canceled || !selection.filePaths.length) return null;
          await grantAttachments(selection.filePaths);
          const items: ComposerAttachmentResource[] = [];
          for (const selected of selection.filePaths) {
            const item: ComposerAttachmentResource = {
              path: folder ? asFolderPath(selected) : selected,
            };
            if (
              !folder &&
              thumbnailImageName(selected) &&
              process.platform !== "linux"
            ) {
              try {
                const thumbnail = await nativeImage.createThumbnailFromPath(
                  selected,
                  { width: 64, height: 64 },
                );
                if (!thumbnail.isEmpty())
                  item.thumbnail = thumbnail.toDataURL();
              } catch {
                /* The file still has an image icon when no thumbnail is available. */
              }
            }
            items.push(item);
          }
          return items;
        },
      );
      ipcMain.handle(
        "selfme:paste-attachment",
        async (event, name: unknown, bytes: unknown) => {
          trusted(event);
          const target = await saveClipboardAttachment(
            dataDirectory,
            name,
            bytes,
          );
          await grantAttachments([target]);
          return { path: target };
        },
      );
      ipcMain.handle(
        "selfme:receive-local-attachment",
        async (event, selected: unknown) => {
          trusted(event);
          const target = await localAttachmentPath(selected);
          await grantAttachments([target]);
          return { path: target };
        },
      );
      ipcMain.handle("selfme:default-project-directory", (event) => {
        trusted(event);
        return path.join(
          app.getPath("documents"),
          identity.directory,
          "Projects",
        );
      });
      window.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//.test(url)) void shell.openExternal(url);
        return { action: "deny" };
      });
      window.webContents.on("will-navigate", (event, url) => {
        if (!isTrustedURL(url)) {
          event.preventDefault();
          if (/^https?:\/\//.test(url)) void shell.openExternal(url);
        }
      });
      window.on("close", (event) => {
        if (!quitting) {
          event.preventDefault();
          window?.hide();
        }
      });
      // Close hides the window even on the loading screen. Make sure there
      // is a native way to reopen it before rendering the very first frame.
      const trayImage = nativeImage.createFromPath(
        process.platform === "darwin"
          ? path.join(resources, "trayTemplate.png")
          : appIcon,
      );
      if (process.platform === "darwin") trayImage.setTemplateImage(true);
      // The macOS artwork is already 18pt with a 2x representation. Resizing creates
      // a new image and discards its template flag, preventing system appearance tinting.
      tray = new Tray(
        process.platform === "darwin"
          ? trayImage
          : trayImage.resize({ width: 20, height: 20 }),
      );
      tray.setToolTip(identity.name);
      refreshNativeMenus();
      bindTrayActions(tray, () => trayMenu!, menuActions, process.platform);
      const studioReady = waitForStudio(createdWindow, ipcMain, trusted, () => {
        if (quitting || createdWindow.isDestroyed()) return;
        firstFramePainted = true;
        if (screenLocked) restoreAfterUnlock = true;
        else createdWindow.show();
      });
      // CoreHost.send queues initial requests behind ready; neither tool
      // probes nor a slow core should hold up the renderer's first paint.
      await Promise.all([
        studioReady,
        core.ready.then(() => {
          if (quitting) return;
          syncWorkAwake();
          syncCompletionAlerts();
        }),
        developmentURL
          ? window.loadURL(developmentURL)
          : window.loadFile(path.join(rendererDirectory, "index.html")),
      ]);
      if (quitting) return;
      if (inAppUpdates)
        await acknowledgeLaunch(
          path.join(dataDirectory, "installer-cache"),
          app.getVersion(),
        ).catch(() => {});
      void updates.start();
    })
    .catch((error) => {
      // Closing a slow first launch can interrupt core startup or navigation.
      if (quitting) return;
      const locale =
        preferences?.read().locale ??
        resolveAppLocale("system", app.getPreferredSystemLanguages());
      const issue = presentError(
        error instanceof Error ? error.message : String(error),
        locale,
        {
          fallback: "SelfMe 启动失败，请重新打开应用。",
        },
      );
      dialog.showErrorBox(
        translateAppText("SelfMe 启动失败", locale),
        issue.detail
          ? issue.text +
              "\n\n" +
              translateAppText("原始错误", locale) +
              "\n" +
              issue.detail
          : issue.text,
      );
      quitConfirmed = true;
      app.quit();
    });
}
