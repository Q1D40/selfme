import type { BrowserPreference } from "../../../packages/contracts/src/browser.ts";
import { installedBrowser } from "../../../packages/engine/src/browser-policy.ts";
import { openBrowserPage } from "../../../packages/engine/src/browser-launch.ts";
import { parseWebLink, type WebNavigator } from "./awaken-web.ts";

// Opening a visible page uses the same local browser choice and OS launcher
// as the rest of the desktop app. No automation profile or remote connection.
export function foregroundWeb(
  preference: () => BrowserPreference,
  defaultName: () => string,
  openDefault: (href: string) => Promise<void>,
  installed = installedBrowser,
  launch: (executable: string, href: string) => Promise<void> = openBrowserPage,
): WebNavigator {
  return ({ browser, href }) => {
    if (!parseWebLink(href)) return;
    const selected = browser === "preferred" ? preference() : browser;
    const provider =
      selected === "auto"
        ? ((["chrome", "edge"] as const).find((key) => !!installed(key)) ??
          "system")
        : selected;
    const program = provider === "system" ? undefined : installed(provider);
    if (!program && provider !== "system") return;
    const normalize = (v: string) =>
      v
        .trim()
        .toLowerCase()
        .replace(/\.(app|exe)$/iu, "");
    const name = provider === "system" ? normalize(defaultName()) : provider;
    const apps = new Set(
      ["google chrome", "chrome"].includes(name)
        ? ["google chrome", "chrome"]
        : ["microsoft edge", "msedge", "edge"].includes(name)
          ? ["microsoft edge", "msedge", "edge"]
          : [name].filter(Boolean),
    );
    return {
      open: () => (program ? launch(program, href) : openDefault(href)),
      visible: (f) =>
        !f.search &&
        !f.studio &&
        !f.held &&
        !!f.windowBounds &&
        [f.application, ...(f.aliases ?? [])].some((a) =>
          apps.has(normalize(a)),
        ),
    };
  };
}
