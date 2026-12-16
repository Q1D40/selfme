import type { WebPreviewCommand } from "../../../packages/contracts/src/contracts.ts";

export type PreviewBounds = Extract<
  WebPreviewCommand,
  { type: "layout" }
>["bounds"];

export function previewBounds(
  rect: Pick<DOMRect, "x" | "y" | "width" | "height">,
): PreviewBounds {
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}

export function rectanglesOverlap(
  a: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
  b: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

/** Native guests must yield to actual renderer overlays, without losing their DOM. */
export function previewCovered(stage: HTMLElement): boolean {
  const bounds = stage.getBoundingClientRect();
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      'dialog[open],[role="dialog"],[aria-modal="true"],[role="menu"],[role="tooltip"],.ui-tooltip,.ui-toast,.shared-toast,.toast,.toast-stack,.selfme-toast,.update-notice',
    ),
  ).some((node) => {
    if (node === stage || stage.contains(node) || !node.getClientRects().length)
      return false;
    const style = getComputedStyle(node);
    return (
      style.visibility !== "hidden" &&
      style.display !== "none" &&
      Number(style.opacity) !== 0 &&
      (node.matches(":modal") ||
        node.getAttribute("aria-modal") === "true" ||
        rectanglesOverlap(bounds, node.getBoundingClientRect()))
    );
  });
}
