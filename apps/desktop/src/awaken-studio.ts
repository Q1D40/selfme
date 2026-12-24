import { screen, type BrowserWindow } from "electron";
import {
  VisualError,
  type Area,
  type DesktopFrame,
} from "./awaken-decision.ts";
import type { Hit, VisualInput } from "./awaken-visual.ts";

// This function runs in an isolated world in the first-party renderer only.
// The model never supplies selectors, script, text to execute, or a control id.
// A target must still be under the visual coordinate in the final event turn.
function inspectWorkspace(
  kind: string,
  x: number | null,
  y: number | null,
  fence: string | null,
  delta: number,
  insert: string | null,
  expectedDestination: string | null,
) {
  const forbidden =
    ".app-settings-page,.activity-approval,.approval-scope,[data-approval-attribution],.xterm,iframe,webview,input[type=password],.developer-tool-terminal,[role=dialog]:not(.selfme-search-dialog),dialog:not(.selfme-search-dialog)";
  const showing = (el: Element) => el.getClientRects().length > 0;
  if (
    !document.querySelector(".work-surface") ||
    [...document.querySelectorAll(forbidden)].some(showing)
  )
    return null;
  const composer = document.querySelector<HTMLTextAreaElement>(
    ".composer-editor textarea[data-awaken-draft]",
  );
  const destination = composer?.dataset.awakenDraft || "";
  const allowed =
    ".selfme-search-dialog input.global-search-input,.composer-editor textarea[data-awaken-draft]";
  if (expectedDestination !== null && destination !== expectedDestination)
    return null;
  if (kind === "capture") {
    const active = document.activeElement;
    const field =
      active?.matches(allowed) &&
      showing(active) &&
      !active.matches(":disabled,[readonly]")
        ? active
        : null;
    const box = field?.getBoundingClientRect();
    return {
      destination,
      activeDraft: !!field && field === composer,
      draftVisible: !!composer && showing(composer),
      editor: box && {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
      },
    };
  }
  const el =
    x === null || y === null
      ? document.activeElement
      : document.elementFromPoint(x, y);
  if (
    !el ||
    el.closest(
      "[inert],[disabled],[readonly],[aria-disabled=true],.awaken-panel",
    )
  )
    return null;
  const button = el.closest(
    ".app-project-sidebar-conversation,.app-project-sidebar-project,.app-project-sidebar-section-toggle,.sidebar-search-trigger,.global-search-result,.global-search-close,.global-search-load-more",
  );
  const field = el.closest(allowed);
  if (
    el.closest(".composer") &&
    (!composer || field !== composer || !destination)
  )
    return null;
  const list = el.closest(
    ".app-project-sidebar-scroll,.global-search-body,.conversation",
  );
  const node =
    kind === "scroll" ? list : kind === "move" ? el : (field ?? button);
  if (!node || !showing(node)) return null;
  if (kind === "type" && (!field || field !== document.activeElement))
    return null;
  if (!["type", "click", "move", "scroll"].includes(kind)) return null;
  const r = node.getBoundingClientRect(),
    label = (
      node.getAttribute("aria-label") ||
      button?.textContent ||
      "Navigation"
    )
      .trim()
      .slice(0, 120);
  const identity = [
    node.className,
    label,
    r.left,
    r.top,
    r.width,
    r.height,
    destination,
    ...(field instanceof HTMLTextAreaElement ||
    field instanceof HTMLInputElement
      ? [field.value.length, field.selectionStart, field.selectionEnd]
      : []),
  ].join("|");
  let verified = false;
  if (fence !== null) {
    if (identity !== fence || !document.hasFocus()) return null;
    if (kind === "type") {
      if (
        !(
          field instanceof HTMLTextAreaElement ||
          field instanceof HTMLInputElement
        ) ||
        !insert ||
        insert.length > 500 ||
        /[\u0000-\u0009\u000b-\u001f\u007f]/u.test(insert) ||
        (field !== composer && insert.includes("\n"))
      )
        return null;
      // Commit as a single text edit, never a keystroke. Scope, selection,
      // length and focus are checked in the very same renderer task.
      const start = field.selectionStart,
        end = field.selectionEnd;
      if (
        start === null ||
        end === null ||
        (field.maxLength >= 0 &&
          field.value.length - end + start + insert.length > field.maxLength)
      )
        return null;
      const expected =
        field.value.slice(0, start) + insert + field.value.slice(end);
      field.setRangeText(insert, start, end, "end");
      field.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertText",
          data: insert,
        }),
      );
      verified =
        field.isConnected &&
        document.activeElement === field &&
        field.value === expected;
    }
    if (kind === "click" && node instanceof HTMLElement) {
      if (field) {
        const moveToEnd =
          field === composer && document.activeElement !== field;
        node.focus();
        if (moveToEnd && composer)
          composer.setSelectionRange(
            composer.value.length,
            composer.value.length,
          );
      } else node.click();
    }
    if (kind === "scroll") {
      let scroller: Element | null = node;
      while (
        scroller &&
        scroller !== document.body &&
        scroller.scrollHeight <= scroller.clientHeight
      )
        scroller = scroller.parentElement;
      if (!scroller || scroller === document.body) return null;
      scroller.scrollBy({ top: delta, behavior: "instant" });
    }
  }
  return {
    fence: identity,
    verified,
    label,
    role: field
      ? field === composer
        ? "draftfield"
        : "searchfield"
      : "navigation",
    multiline: !!field && field === composer,
    editable: !!field,
  };
}

export class StudioSurface {
  constructor(
    private readonly window: BrowserWindow,
    private readonly available: () => boolean,
  ) {}
  focused() {
    const w = this.window;
    return (
      !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused()
    );
  }
  private bounds() {
    const r = this.window.getContentBounds();
    return process.platform === "win32"
      ? screen.dipToScreenRect(this.window, r)
      : r;
  }
  private valid(b: Area) {
    if (!this.focused() || !this.available()) throw new VisualError("focus");
    const r = this.bounds();
    if (
      r.x !== b.x ||
      r.y !== b.y ||
      r.width !== b.width ||
      r.height !== b.height
    )
      throw new VisualError("obscured");
  }
  private async inspect(
    b: Area,
    action?: VisualInput,
    fence?: string,
    destination?: string,
  ) {
    this.valid(b);
    const p = action?.point,
      w = this.window,
      zoom = w.webContents.getZoomFactor(),
      dip = w.getContentBounds();
    const args = [
      action?.kind ?? "capture",
      p ? ((p.x - b.x) * dip.width) / b.width / zoom : null,
      p ? ((p.y - b.y) * dip.height) / b.height / zoom : null,
      fence ?? null,
      action?.deltaY ?? 0,
      fence && action?.kind === "type" ? action.text : null,
      destination ?? null,
    ];
    const code =
      "(" + inspectWorkspace.toString() + ")(..." + JSON.stringify(args) + ")";
    const result = await w.webContents.executeJavaScriptInIsolatedWorld(1004, [
      { code },
    ]);
    this.valid(b);
    if (!result) throw new VisualError(fence ? "obscured" : "access");
    return result;
  }
  async capture(base: DesktopFrame): Promise<DesktopFrame> {
    const b = this.bounds(),
      d = base.bounds;
    if (
      b.x < d.x ||
      b.y < d.y ||
      b.x + b.width > d.x + d.width ||
      b.y + b.height > d.y + d.height
    )
      throw new VisualError("focus");
    const first = await this.inspect(b);
    const image = await this.window.webContents.capturePage();
    const state = await this.inspect(
      b,
      undefined,
      undefined,
      first.destination,
    );
    if (JSON.stringify(first.editor) !== JSON.stringify(state.editor))
      throw new VisualError("obscured");
    const zoom = this.window.webContents.getZoomFactor(),
      dip = this.window.getContentBounds();
    const sx = (zoom * b.width) / dip.width,
      sy = (zoom * b.height) / dip.height;
    const editor = state.editor as Area | undefined;
    const original = image.getSize();
    if (!original.width || !original.height) throw new VisualError("video");
    const ratio = Math.min(1, 1440 / original.width, 1080 / original.height);
    const picture = image.resize({
      width: Math.round(original.width * ratio),
      height: Math.round(original.height * ratio),
    });
    const { width, height } = picture.getSize();
    return {
      width,
      height,
      jpeg: picture.toJPEG(80).toString("base64"),
      application: "SelfMe",
      focus: "studio:" + base.focus,
      stamp: base.stamp,
      held: base.held,
      studio: true,
      studioDraft: state.draftVisible,
      windowToken: state.destination,
      editing: !!editor,
      editorRef: state.activeDraft ? state.destination : undefined,
      multiline: state.activeDraft,
      editorBounds: editor && {
        x: b.x + editor.x * sx,
        y: b.y + editor.y * sy,
        width: editor.width * sx,
        height: editor.height * sy,
      },
      search: false,
      bounds: b,
      windowBounds: b,
    };
  }
  async hit(f: DesktopFrame, a: VisualInput): Promise<Hit> {
    return {
      ...(await this.inspect(f.bounds, a, undefined, f.windowToken)),
      application: "SelfMe",
      studio: true,
      protected: false,
      search: false,
      launcher: false,
    };
  }
  async input(f: DesktopFrame, a: VisualInput, h: Hit) {
    if (!h.studio || !f.studio || !h.fence) throw new VisualError("access");
    if (a.kind === "type" && !h.editable) throw new VisualError("access");
    const result = await this.inspect(f.bounds, a, h.fence, f.windowToken);
    return { stamp: f.stamp, verified: result.verified === true };
  }
}
