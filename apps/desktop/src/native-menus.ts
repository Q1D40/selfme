import type { AppLocale } from "../../../packages/contracts/src/language.ts";
import { translateAppText } from "../../../packages/contracts/src/localization.ts";
import type { Menu, MenuItemConstructorOptions } from "electron";

export interface NativeMenuActions {
  open(): void;
  settings(): void;
  quit(): void;
}

interface TrayMenuHost {
  on(event: "click", listener: (event: { ctrlKey?: boolean }) => void): unknown;
  on(event: "right-click", listener: () => void): unknown;
  setContextMenu(menu: Menu): void;
  popUpContextMenu(menu: Menu): void;
}

export function trayMenuTemplate(
  actions: NativeMenuActions,
  locale: AppLocale = "zh-CN",
  appName = "SelfMe",
): MenuItemConstructorOptions[] {
  const tr = (source: string) =>
    translateAppText(source, locale).replace("SelfMe", appName);
  return [
    { label: tr("打开 SelfMe"), click: actions.open },
    { label: tr("设置…"), click: actions.settings },
    { type: "separator" },
    { label: tr("退出 SelfMe"), click: actions.quit },
  ];
}

export function bindTrayActions(
  tray: TrayMenuHost,
  menu: Menu | (() => Menu),
  actions: NativeMenuActions,
  platform: string,
): void {
  // On macOS an attached context menu also opens on ordinary left clicks.
  // Dispatch the two buttons explicitly so a left click only restores the app.
  const currentMenu = typeof menu === "function" ? menu : () => menu;
  if (platform === "darwin") {
    tray.on("click", (event) => {
      if (event.ctrlKey) tray.popUpContextMenu(currentMenu());
      else actions.open();
    });
    tray.on("right-click", () => tray.popUpContextMenu(currentMenu()));
  } else {
    tray.setContextMenu(currentMenu());
    tray.on("click", actions.open);
  }
}

export function applicationMenuTemplate({
  platform,
  development,
  appName = "SelfMe",
  settings,
  locale = "zh-CN",
}: {
  platform: string;
  development: boolean;
  appName?: string;
  locale?: AppLocale;
  settings(): void;
}): MenuItemConstructorOptions[] {
  const tr = (source: string) =>
    translateAppText(source, locale).replace("SelfMe", appName);
  const settingsItem: MenuItemConstructorOptions = {
    label: tr("设置…"),
    accelerator: "CmdOrCtrl+,",
    click: settings,
  };
  return [
    platform === "darwin"
      ? {
          label: appName,
          submenu: [
            { role: "about", label: tr("关于 SelfMe") },
            { type: "separator" },
            settingsItem,
            { type: "separator" },
            { role: "hide", label: tr("隐藏 SelfMe") },
            { role: "hideOthers", label: tr("隐藏其他应用") },
            { role: "unhide", label: tr("显示全部") },
            { type: "separator" },
            { role: "quit", label: tr("退出 SelfMe") },
          ],
        }
      : {
          label: tr("文件"),
          submenu: [
            settingsItem,
            { type: "separator" },
            { role: "quit", label: tr("退出 SelfMe") },
          ],
        },
    {
      label: tr("编辑"),
      submenu: [
        { role: "undo", label: tr("撤销") },
        { role: "redo", label: tr("重做") },
        { type: "separator" },
        { role: "cut", label: tr("剪切") },
        { role: "copy", label: tr("复制") },
        { role: "paste", label: tr("粘贴") },
        { role: "pasteAndMatchStyle", label: tr("粘贴并匹配样式") },
        { role: "delete", label: tr("删除") },
        { type: "separator" },
        { role: "selectAll", label: tr("全选") },
      ],
    },
    {
      label: tr("视图"),
      submenu: [
        { role: "resetZoom", label: tr("实际大小") },
        { role: "zoomIn", label: locale === "en" ? "Zoom In" : "放大" },
        { role: "zoomOut", label: tr("缩小") },
        { type: "separator" },
        { role: "togglefullscreen", label: tr("切换全屏") },
        ...(development
          ? [{ role: "toggleDevTools" as const, label: tr("开发者工具") }]
          : []),
      ],
    },
    {
      role: "windowMenu",
      label: tr("窗口"),
      submenu: [
        { role: "minimize", label: tr("最小化") },
        { role: "zoom", label: tr("缩放窗口") },
        ...(platform === "darwin"
          ? [{ role: "front" as const, label: tr("前置全部窗口") }]
          : []),
        { role: "close", label: tr("关闭窗口") },
      ],
    },
  ];
}
