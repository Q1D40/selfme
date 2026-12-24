import type { Decision, DesktopFrame } from "./awaken-decision.ts";
import type { Hit, VisualInput } from "./awaken-visual.ts";
import { launcherMatches } from "./awaken-routes.ts";

type Binding = { key: string } | undefined;
const menuItem = (hit: Hit) =>
  /^(?:AXMenuItem|ControlType\.MenuItem)$/u.test(hit.role);
const normalized = (s: string) => s.normalize("NFKC").trim().toLowerCase();

// An observation can select a row, never authorize a different effect. Each
// native hit also binds the row's parent, current mark and enabled state.
export class MenuSession {
  private invoked = new Set<string>();
  bind(
    hit: Hit,
    input: VisualInput,
    step: Decision,
    owner: Hit | undefined,
    frame: DesktopFrame,
  ): Binding | "stale" | "satisfied" {
    if (input.kind !== "click" && !(input.kind === "move" && hit.submenu))
      return;
    if (!menuItem(hit)) {
      if (step.desiredState == null) return;
      // An inline toggle isn't a menu command. Bind to its own observed
      // value and label, and let the native fence reject a late change.
      if (
        owner ||
        frame.menu?.length ||
        input.kind !== "click" ||
        hit.application !== frame.application ||
        hit.protected ||
        hit.studio ||
        hit.launcher ||
        hit.search ||
        hit.editable ||
        hit.visual ||
        !/^(?:AX(?:CheckBox|Switch|RadioButton)|ControlType\.(?:CheckBox|RadioButton|Button))$/u.test(
          hit.role,
        ) ||
        !hit.label.trim() ||
        normalized(step.target) !== normalized(hit.label)
      )
        return "stale";
      // Some native bridges expose the checkbox label but no value. In
      // that case the planner can use the visible state once, only with
      // a verified window, an exact inline control and stable pixels.
      // A plain button without a state is never a switch.
      if (
        typeof hit.checked !== "boolean" &&
        (!frame.windowRef || !input.point || hit.role === "ControlType.Button")
      )
        return "stale";
      if (hit.checked === step.desiredState) return "satisfied";
      if (hit.role.endsWith("RadioButton") && !step.desiredState)
        return "stale";
      const key = JSON.stringify([
        "toggle",
        frame.windowRef ?? frame.focus,
        hit.role,
        hit.label,
        step.desiredState,
      ]);
      return this.invoked.has(key) ? "stale" : { key };
    }
    if (hit.protected || hit.visual || !hit.label.trim()) return "stale";
    if (owner && !owner.launcher && owner.application !== hit.application)
      return "stale";
    if (owner?.ownerRef && owner.ownerRef !== hit.ownerRef) return "stale";
    if (owner?.launcher && (!hit.dockOwner || hit.dockOwner !== owner.label))
      return "stale";
    if (hit.dockOwner) {
      if (!owner?.launcher || owner.label !== hit.dockOwner) return "stale";
      input.dockOwner = owner.label;
    }
    if (frame.menu?.length || hit.dockOwner || step.desiredState != null) {
      if (normalized(step.target) !== normalized(hit.label)) return "stale";
      if (
        frame.menu?.length &&
        frame.menu.filter(
          (row) =>
            row.label === hit.label &&
            (!hit.dockOwner || row.owner === hit.dockOwner) &&
            row.checked === hit.checked &&
            row.submenu === !!hit.submenu &&
            JSON.stringify(row.path) === JSON.stringify(hit.menuPath ?? []),
        ).length !== 1
      )
        return "stale";
    }
    if (hit.submenu) return;
    if (step.desiredState != null) {
      if (typeof hit.checked !== "boolean") return "stale";
      if (hit.checked === step.desiredState) return "satisfied";
    } else if (typeof hit.checked === "boolean") return "stale";
    const key = JSON.stringify([
      hit.dockOwner || hit.application,
      hit.menuPath,
      hit.label,
    ]);
    return this.invoked.has(key) ? "stale" : { key };
  }
  committed(binding: Binding) {
    if (binding) this.invoked.add(binding.key);
  }
}

// Only a native menu belonging to this exact launcher item may change
// shortcut visibility. Separate the requested state from the verb displayed
// by the OS (a checked positive toggle may stand for the reverse action).
const launcherScope =
  /程序[坞塢]|程式[坞塢]|任务栏|工作列|快捷方式|\b(?:dock|taskbar|launcher|shortcut)\b/iu;
const unpin =
  /移除|移出|去掉|拿掉|取消(?:固定|保留|置顶)|不再(?:保留|固定)|\b(?:unpin|remove|detach)\b/iu;
const pin = /保留|固定|置顶|\b(?:keep|pin)\b/iu;
const external =
  /清空|登录|开机|卸载|文件|目录|删除|抹掉|重置|账户|安全|废纸篓|安装|\b(?:erase|empty|delete|uninstall|install|login|trash|file|folder|account|reset)\b/iu;
function visibility(label: string) {
  if (external.test(label) || !launcherScope.test(label)) return;
  return unpin.test(label) ? false : pin.test(label) ? true : undefined;
}
export function launcherEffect(
  hit: Hit,
  owner: Hit | undefined,
  intent: Decision["intent"],
  target: string,
) {
  if (
    !menuItem(hit) ||
    hit.submenu ||
    !owner?.launcher ||
    !hit.dockOwner ||
    hit.dockOwner !== owner.label ||
    (owner.ownerRef && owner.ownerRef !== hit.ownerRef) ||
    hit.protected ||
    hit.visual ||
    hit.search ||
    normalized(hit.label) !== normalized(target)
  )
    return;
  const effect = visibility(hit.label);
  if (effect === undefined) return;
  if (
    intent?.effect !== "shortcut" ||
    !intent.application ||
    !launcherMatches(
      { name: owner.label, aliases: owner.aliases, x: 0, y: 0 },
      intent.application,
    )
  )
    return "unconfirmed";
  const want = intent.pinned;
  if (typeof want !== "boolean") return "unconfirmed";
  if (typeof hit.checked === "boolean") {
    const desired = want === effect;
    return hit.checked === desired
      ? "satisfied"
      : desired
        ? "check"
        : "uncheck";
  }
  // An opposite one-way command is never a substitute. In particular a
  // running or recent app can remain visible even when it isn't pinned.
  return effect === want ? "invoke" : "opposite";
}
export function launcherPresentation(
  hit: Hit,
  owner: Hit | undefined,
  intent: Decision["intent"],
  target: string,
) {
  const effect = launcherEffect(hit, owner, intent, target);
  return effect === "invoke" || effect === "check" || effect === "uncheck";
}
