/** Shared by the trusted desktop boundary and its independent policy tests. */
export function previewURL(value: string): string | null {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function previewBounds(
  bounds: { x: number; y: number; width: number; height: number },
  width: number,
  height: number,
  zoom = 1,
) {
  const left = Math.max(0, Math.min(width, Math.round(bounds.x * zoom)));
  const top = Math.max(0, Math.min(height, Math.round(bounds.y * zoom)));
  const right = Math.max(
    left,
    Math.min(width, Math.round((bounds.x + bounds.width) * zoom)),
  );
  const bottom = Math.max(
    top,
    Math.min(height, Math.round((bounds.y + bounds.height) * zoom)),
  );
  return { x: left, y: top, width: right - left, height: bottom - top };
}
