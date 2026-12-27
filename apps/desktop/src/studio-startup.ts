import type { WindowTheme } from "../../../packages/contracts/src/contracts.ts";
import { createStartupMark } from "../../studio/src/startup-art.ts";
import { parseWindowTheme } from "./window-appearance.ts";

// Deadlines reveal loading UI. None is a minimum display time.
export const launchTiming = { mark: 500, shell: 1350, recovery: 12000 };

export function savedWindowTheme(read: () => string | null): WindowTheme {
  try {
    return parseWindowTheme(JSON.parse(read() ?? "null"));
  } catch {
    return "system";
  }
}

export type LaunchStage = "loading" | "shell" | "ready";

export function launchView(stage: LaunchStage, elapsed: number) {
  if (stage === "ready") return "ready";
  if (elapsed >= launchTiming.recovery) return "recovery";
  if (stage === "shell" && elapsed >= launchTiming.shell) return "shell";
  return elapsed < launchTiming.mark ? "hidden" : "mark";
}

// Runs in the isolated preload, independent of the React bundle and restored
// drafts. Only the first painted frame needs a native show request.
export function installStudioStartup(host: {
  theme(value: WindowTheme): void;
  painted(ready: boolean): void;
  locale(): string;
}) {
  let stage: LaunchStage = "loading";
  let refresh: (() => void) | undefined;
  function attach() {
    const cover = document.getElementById("startup");
    const root = document.getElementById("root");
    if (!cover || !root) return;
    const theme = savedWindowTheme(() =>
      localStorage.getItem("selfme-app-theme"),
    );
    const dark =
      theme === "system"
        ? matchMedia("(prefers-color-scheme: dark)").matches
        : theme === "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    host.theme(theme);
    let queued = false;
    let shown = false;
    let timers: number[] = [];
    const update = () => {
      const view = launchView(stage, performance.now());
      if (view === "hidden") return;
      if (view === "mark") {
        if (cover.hidden) {
          cover.append(createStartupMark());
          cover.hidden = false;
        }
      } else if (view === "recovery") {
        const zh = host.locale() === "zh-CN";
        const message = document.createElement("p");
        message.textContent = zh
          ? "启动时间比平时长，可以继续等待或重新加载。"
          : "Startup is taking longer than usual. You can wait or reload.";
        const retry = document.createElement("button");
        retry.textContent = zh ? "重新加载" : "Reload";
        retry.addEventListener("click", () => location.reload());
        const recovery = document.createElement("div");
        recovery.className = "startup-recovery";
        recovery.append(message, retry);
        cover.replaceChildren(recovery);
        cover.hidden = false;
      } else {
        if (view === "ready") {
          timers.forEach((timer) => window.clearTimeout(timer));
          refresh = undefined;
        }
        if (!cover.hidden && !cover.classList.contains("startup-leaving")) {
          cover.classList.add("startup-leaving");
          window.setTimeout(() => {
            cover.hidden = true;
            cover.replaceChildren();
            cover.classList.remove("startup-leaving");
          }, 200);
        }
      }
      root.inert = view !== "ready";
      if (!queued && (!shown || view === "ready")) {
        queued = true;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            queued = false;
            shown = true;
            host.painted(stage === "ready");
          }),
        );
      }
    };
    refresh = update;
    timers = Object.values(launchTiming).map((ms) =>
      window.setTimeout(
        update,
        Math.max(0, Math.ceil(ms - performance.now()) + 1),
      ),
    );
    update();
  }
  if (document.readyState === "loading")
    document.addEventListener("readystatechange", attach, { once: true });
  else attach();
  return (next: Exclude<LaunchStage, "loading">) => {
    if (
      stage === "ready" ||
      stage === next ||
      (next !== "shell" && next !== "ready")
    )
      return;
    stage = next;
    refresh?.();
  };
}
