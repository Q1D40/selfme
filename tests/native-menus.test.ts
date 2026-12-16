import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Menu, MenuItemConstructorOptions } from "electron";
import {
  applicationMenuTemplate,
  bindTrayActions,
  trayMenuTemplate,
} from "../apps/desktop/src/native-menus.ts";
import { WindowActions } from "../apps/desktop/src/window-actions.ts";

test("macOS left click restores the app; right and Control-click only open the tray menu", () => {
  const calls: string[] = [];
  const menu = {} as Menu;
  const tray = Object.assign(new EventEmitter(), {
    setContextMenu() {
      calls.push("attached");
    },
    popUpContextMenu(value: Menu) {
      assert.equal(value, menu);
      calls.push("menu");
    },
  });
  bindTrayActions(
    tray,
    menu,
    {
      open: () => calls.push("open"),
      settings: () => calls.push("settings"),
      quit: () => calls.push("quit"),
    },
    "darwin",
  );
  tray.emit("click", { ctrlKey: false });
  tray.emit("right-click", { ctrlKey: false });
  tray.emit("click", { ctrlKey: true });
  assert.deepEqual(calls, ["open", "menu", "menu"]);
});

test("other platforms keep the native tray context menu and ordinary click restoration", () => {
  for (const platform of ["win32", "linux"]) {
    const calls: string[] = [];
    const menu = {} as Menu;
    const tray = Object.assign(new EventEmitter(), {
      setContextMenu(value: Menu) {
        assert.equal(value, menu);
        calls.push("attached");
      },
      popUpContextMenu() {
        calls.push("menu");
      },
    });
    bindTrayActions(
      tray,
      menu,
      { open: () => calls.push("open"), settings() {}, quit() {} },
      platform,
    );
    tray.emit("click", { ctrlKey: false });
    assert.deepEqual(calls, ["attached", "open"]);
  }
});

function findSettings(
  items: MenuItemConstructorOptions[],
): MenuItemConstructorOptions {
  for (const item of items) {
    if (item.label === "设置…") return item;
    if (Array.isArray(item.submenu)) {
      try {
        return findSettings(item.submenu);
      } catch {
        // Continue through sibling menus.
      }
    }
  }
  throw new Error("Settings menu is missing.");
}

test("the tray and application menu share settings, with a native accelerator and production-safe roles", () => {
  let opened = 0;
  const settings = () => opened++;
  const tray = trayMenuTemplate({ open() {}, settings, quit() {} });
  assert.deepEqual(
    tray.map((item) => item.label ?? item.type),
    ["打开 SelfMe", "设置…", "separator", "退出 SelfMe"],
  );
  assert.equal(findSettings(tray).click, settings);
  for (const platform of ["darwin", "win32", "linux"]) {
    const items = applicationMenuTemplate({
      platform,
      development: false,
      settings,
    });
    const entry = findSettings(items);
    assert.equal(entry.click, settings);
    assert.equal(entry.accelerator, "CmdOrCtrl+,");
    assert.ok(
      items.some(
        (item) =>
          Array.isArray(item.submenu) &&
          item.submenu.some((child) => child.role === "copy"),
      ),
    );
    assert.ok(items.some((item) => item.role === "windowMenu"));
    assert.ok(!JSON.stringify(items).includes("toggleDevTools"));
    assert.equal(items[0].label, platform === "darwin" ? "SelfMe" : "文件");
  }
  assert.ok(
    JSON.stringify(
      applicationMenuTemplate({
        platform: "darwin",
        development: true,
        settings,
      }),
    ).includes("toggleDevTools"),
  );
  assert.equal(opened, 0);
});

function setupWindow() {
  const calls: string[] = [];
  let minimized = false;
  let destroyed = false;
  let canShow = true;
  const window = {
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
    webContents: { send: (channel: string) => calls.push(channel) },
  };
  const actions = new WindowActions({
    getWindow: () => window,
    canShow: () => canShow,
    showApplication: () => calls.push("application"),
  });
  return {
    actions,
    window,
    calls,
    minimize: () => {
      minimized = true;
    },
    destroy: () => {
      destroyed = true;
    },
    quit: () => {
      canShow = false;
    },
  };
}

test("opening settings restores the existing minimized window and delivers the pending request once", () => {
  const f = setupWindow();
  f.minimize();
  f.actions.openSettings();
  assert.deepEqual(f.calls, ["application", "restore", "show", "focus"]);
  f.actions.rendererReady(f.window);
  f.actions.rendererReady(f.window);
  assert.deepEqual(f.calls, [
    "application",
    "restore",
    "show",
    "focus",
    "selfme:open-settings",
  ]);
});

test("settings requests during renderer reload wait for the active listener", () => {
  const f = setupWindow();
  f.actions.rendererReady(f.window);
  f.actions.openSettings();
  assert.equal(
    f.calls.filter((call) => call === "selfme:open-settings").length,
    1,
  );
  f.actions.rendererLoading(f.window);
  f.actions.openSettings();
  f.actions.openSettings();
  assert.equal(
    f.calls.filter((call) => call === "selfme:open-settings").length,
    1,
  );
  f.actions.rendererReady(f.window);
  assert.equal(
    f.calls.filter((call) => call === "selfme:open-settings").length,
    2,
  );
});

test("destroyed windows and shutdown cannot be revived by a menu or late readiness event", () => {
  const destroyed = setupWindow();
  destroyed.destroy();
  destroyed.actions.show();
  destroyed.actions.openSettings();
  destroyed.actions.rendererReady(destroyed.window);
  assert.deepEqual(destroyed.calls, []);

  const quitting = setupWindow();
  quitting.actions.openSettings();
  const beforeQuit = [...quitting.calls];
  quitting.quit();
  quitting.actions.rendererReady(quitting.window);
  quitting.actions.show();
  quitting.actions.openSettings();
  assert.deepEqual(quitting.calls, beforeQuit);
});

test("a packaged development app has distinct native menus without source-only actions", () => {
  const appName = "SelfMe Dev";
  const actions = { open() {}, settings() {}, quit() {} };
  for (const locale of ["zh-CN", "en"] as const) {
    for (const platform of ["darwin", "win32"]) {
      const items = applicationMenuTemplate({
        platform,
        development: false,
        locale,
        appName,
        settings: actions.settings,
      });
      if (platform === "darwin") assert.equal(items[0]?.label, appName);
      const commands = items.flatMap((item) =>
        Array.isArray(item.submenu) ? item.submenu : [],
      );
      assert.ok(
        commands.find((item) => item.role === "quit")?.label?.includes(appName),
      );
      assert.ok(!commands.some((item) => item.role === "toggleDevTools"));
      const tray = trayMenuTemplate(actions, locale, appName);
      assert.ok(tray[0]?.label?.includes(appName));
      assert.ok(tray.at(-1)?.label?.includes(appName));
    }
  }
});
