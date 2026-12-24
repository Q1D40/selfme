import { privateWindow } from "../../../packages/contracts/src/awaken.ts";
import type { Decision, DesktopFrame, Position } from "./awaken-decision.ts";

export type ControlQuery = {
  kind: "entry" | "prepareEditor";
  name: string;
};
export type Control = Position & { label: string };
export type Shortcut = {
  step: Decision;
  purpose: "activate" | "open" | "quit" | "dock" | "entry";
  name: string;
};
const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/\.app$/iu, "")
    .replace(/\s+/gu, "");
type Launcher = NonNullable<DesktopFrame["launchers"]>[number];
export function launcherMatches(i: Launcher, name: string) {
  return [i.name, ...(i.aliases ?? [])].some((a) => norm(a) === norm(name));
}
// A pinned or recent copy that is explicitly stopped can't own a window.
// Unknown running state must still count towards ambiguity. A fresh launch
// can target either copy, so it must consider *all* matching icons.
export function matchingIcons(
  f: DesktopFrame,
  name: string,
  scope: "any" | "running",
) {
  return (f.launchers ?? []).filter(
    (i) => (scope === "any" || i.running !== false) && launcherMatches(i, name),
  );
}
export function visibleApp(
  f: DesktopFrame,
  name: string,
  scope: "any" | "running" = "any",
) {
  const choices = matchingIcons(f, name, scope);
  if (choices.length !== 1) return;
  const icon = choices[0];
  if (!icon.name || privateWindow(icon.name)) return;
  if (scope === "any" || icon.running === true) return icon;
}
export function matchesFront(f: DesktopFrame, name: string) {
  return (
    !!name &&
    [f.application, ...(f.aliases ?? [])].some((a) => norm(a) === norm(name))
  );
}
export function baseStep(
  kind: Decision["kind"],
  target: string,
  p?: Position,
): Decision {
  return {
    kind,
    target,
    text: "",
    x: p?.x ?? null,
    y: p?.y ?? null,
    x2: null,
    y2: null,
    key: null,
    deltaY: null,
  };
}
// Resolve an already selected operation against current, unambiguous
// native identities. No natural language or user transcript enters binding.
export function bindLauncher(
  d: Decision,
  f: DesktopFrame,
): Shortcut | undefined {
  if (f.search || f.studio || f.held || !d.target || privateWindow(d.target))
    return;
  if (d.kind === "activateApp") {
    const icon = visibleApp(f, d.target, "running");
    if (icon)
      return {
        step: baseStep("click", icon.name, icon),
        purpose: "activate",
        name: icon.name,
      };
  }
  if (d.kind === "openApp") {
    const icon = visibleApp(f, d.target);
    if (icon)
      return {
        step: baseStep("click", icon.name, icon),
        purpose: "open",
        name: icon.name,
      };
  }
  if (d.kind !== "quitApp") return;
  if (
    matchesFront(f, d.target) &&
    !privateWindow(f.application) &&
    !d.intent?.pointerOnly
  )
    return {
      step: baseStep("quitApp", f.application),
      purpose: "quit",
      name: f.application,
    };
  const icon = visibleApp(f, d.target, "running");
  if (icon)
    return {
      step: baseStep("rightClick", icon.name, icon),
      purpose: "dock",
      name: icon.name,
    };
}
export function landingLabel(label: string, f: DesktopFrame) {
  const suffix = norm(label).match(/^(?:进入|enter)(.+)$/u)?.[1];
  return !!suffix && matchesFront(f, suffix);
}
export function plainEntryLabel(label: string, f: DesktopFrame) {
  const item = norm(label).replace(/(?:按钮|button)$/u, "");
  if (/^(?:进入|登录|登入|enter|login|signin)$/u.test(item)) return true;
  const suffix = item.match(
    /^(?:进入|登录|登入|enter|signin(?:to)?|log(?:in|into))(.+)$/u,
  )?.[1];
  return !!suffix && matchesFront(f, suffix);
}
export function inImage(f: DesktopFrame, p: Position) {
  return {
    x: Math.floor(((p.x - f.bounds.x) * f.width) / f.bounds.width),
    y: Math.floor(((p.y - f.bounds.y) * f.height) / f.bounds.height),
  };
}
