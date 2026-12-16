import type { BrowserWindowConstructorOptions } from "electron";
import type { WindowTheme } from "../../../packages/contracts/src/contracts.ts";

// Kept in step with canonical design tokens by window-appearance.test.ts.
const palette = {
  light: { backgroundColor: "#f6f7f8", symbolColor: "#232628" },
  dark: { backgroundColor: "#28282a", symbolColor: "#efefef" },
} as const;

export function parseWindowTheme(value: unknown): WindowTheme {
  if (value !== "system" && value !== "dark" && value !== "light")
    throw new Error("界面主题必须是 system、dark 或 light。");
  return value;
}

export function windowAppearance(dark: boolean) {
  return palette[dark ? "dark" : "light"];
}

export function nativeWindowOptions(
  platform: string,
  dark: boolean,
): Pick<
  BrowserWindowConstructorOptions,
  | "backgroundColor"
  | "titleBarStyle"
  | "trafficLightPosition"
  | "titleBarOverlay"
  | "autoHideMenuBar"
> {
  const colors = windowAppearance(dark);
  if (platform === "darwin")
    return {
      backgroundColor: colors.backgroundColor,
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 17, y: 16 },
    };
  if (platform === "win32")
    return {
      backgroundColor: colors.backgroundColor,
      titleBarStyle: "hidden",
      titleBarOverlay: {
        height: 44,
        color: colors.backgroundColor,
        symbolColor: colors.symbolColor,
      },
      autoHideMenuBar: true,
    };
  return {
    backgroundColor: colors.backgroundColor,
    titleBarStyle: "default",
  };
}
