import { ipcRenderer } from "electron";
import {
  iconData,
  mountControls,
  type OverlayAction,
  type OverlayState,
} from "../../studio/src/awaken-overlay.ts";
import {
  mountFloatingReply,
  type ReplySpace,
} from "../../studio/src/awaken-reply-motion.ts";
const channel = "selfme:awaken-hud";
function send(value: OverlayAction) {
  ipcRenderer.send(channel + "-action", value);
}
window.addEventListener("DOMContentLoaded", () => {
  const root = document.querySelector<HTMLElement>("main")!;
  if (root.id === "guide") {
    const button = root.querySelector("button")!;
    ipcRenderer.on("selfme:awaken-guide-hover", (_event, visible: boolean) => {
      button.hidden = !visible;
    });
    button.addEventListener("click", () =>
      ipcRenderer.send("selfme:awaken-guide-clear"),
    );
    return;
  }
  const panel = root.id === "controls" ? mountControls(root, send) : undefined;
  const reply = panel ? undefined : mountFloatingReply(root, send);
  if (reply) ipcRenderer.on(channel + "-exit", () => reply.exit());
  if (panel) ipcRenderer.send(channel + "-action", { icon: iconData() });
  ipcRenderer.on(
    channel,
    (_event, s: OverlayState, limit: number, layout?: ReplySpace) => {
      if (limit) root.style.setProperty("--limit", limit + "px");
      panel?.update(s);
      reply?.update(s, layout);
    },
  );
  if (panel) {
    ipcRenderer.on(channel + "-focus", () => panel.focus());
    window.addEventListener("blur", () => panel.collapse());
    document.addEventListener("pointerdown", (e) => {
      if (!(e.target as Element).closest("input")) e.preventDefault();
    });
  }
});
