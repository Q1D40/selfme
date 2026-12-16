export type ReadingAnchor = { id: string; offset: number };
export type ReadingAnchorReference = ReadingAnchor & {
  fallback?: ReadingAnchor;
};
export type ReadingAnchorCandidate = {
  id: string;
  parentId: string | null;
  top: number;
  bottom: number;
};

/** A no-ID summary has only an owner fallback, whose offset is independent. */
export function readingAnchorTargets(
  anchor: ReadingAnchorReference,
): ReadingAnchor[] {
  return [anchor, anchor.fallback].filter(
    (value): value is ReadingAnchor =>
      !!value?.id && Number.isFinite(value.offset),
  );
}

/** Scroll events from our own writes must not repeatedly reclaim tail space. */
export function readingScrollDisposition(
  moved: number,
  geometryChanged: boolean,
  nativeIntent: boolean,
): "read" | "layout" | "none" {
  if (nativeIntent) return "read";
  if (geometryChanged) return "layout";
  return Number.isFinite(moved) && Math.abs(moved) > 1 ? "read" : "none";
}

/** Discrete input lasts one frame; held gestures remain native until released. */
export function createNativeReadingIntent(
  requestFrame: (callback: () => void) => number,
  cancelFrame: (frame: number) => void,
) {
  let pending = false;
  let active = false;
  let frame: number | null = null;
  const clearPending = () => {
    pending = false;
    if (frame !== null) cancelFrame(frame);
    frame = null;
  };
  const arm = () => {
    clearPending();
    pending = true;
    frame = requestFrame(() => {
      pending = false;
      frame = null;
    });
  };
  return {
    arm,
    begin() {
      active = true;
    },
    end() {
      active = false;
      arm();
    },
    peek: () => pending || active,
    take(moved = Infinity) {
      // A stationary held scrollbar is not input for our own zero-delta writes.
      const value = pending || (active && Math.abs(moved) > 1);
      clearPending();
      return value;
    },
    clear() {
      active = false;
      clearPending();
    },
  };
}

/** Prefer the deepest record at the reading line, not an assistant containing it. */
export function selectReadingAnchor(
  candidates: readonly ReadingAnchorCandidate[],
  viewportTop: number,
  viewportHeight: number,
  inset = 12,
): ReadingAnchor | null {
  if (
    !Number.isFinite(viewportTop) ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0
  )
    return null;
  const line = viewportTop + inset;
  const byId = new Map(
    candidates.map((candidate) => [candidate.id, candidate]),
  );
  const depth = (candidate: ReadingAnchorCandidate) => {
    const seen = new Set([candidate.id]);
    let parent = candidate.parentId,
      value = 0;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      value++;
      parent = byId.get(parent)?.parentId ?? null;
    }
    return value;
  };
  const visible = candidates.filter(
    (candidate) =>
      !!candidate.id &&
      Number.isFinite(candidate.top) &&
      Number.isFinite(candidate.bottom) &&
      candidate.bottom > candidate.top &&
      candidate.bottom > line &&
      candidate.top < viewportTop + viewportHeight,
  );
  const crossing = visible.filter((candidate) => candidate.top <= line);
  const chosen = crossing.length
    ? crossing.slice().sort((a, b) => depth(b) - depth(a) || b.top - a.top)[0]
    : visible.slice().sort((a, b) => a.top - b.top || depth(b) - depth(a))[0];
  return chosen ? { id: chosen.id, offset: chosen.top - viewportTop } : null;
}

/** Restore the chosen record's screen position after content before it changes. */
export function restoreReadingAnchor(
  anchor: ReadingAnchor,
  nodeTop: number,
  viewportTop: number,
  scrollTop: number,
  nodeBottom?: number,
): number {
  if (
    ![anchor.offset, nodeTop, viewportTop, scrollTop].every(Number.isFinite) ||
    (nodeBottom !== undefined &&
      (!Number.isFinite(nodeBottom) || nodeBottom <= nodeTop))
  )
    return scrollTop;
  return scrollTop + nodeTop - viewportTop - anchor.offset;
}
