/** Common conversation viewport transitions and layout geometry. */
export type ConversationViewportState = {
  mode: "free" | "turn" | "manual" | "bottom";
  turn: string;
  spare: number;
  scrollTop: number;
};

export type ViewportLayoutMetrics = {
  viewportHeight?: unknown;
  naturalHeight?: unknown;
  turnTop?: unknown;
  gap?: unknown;
  scrollTop?: unknown;
  /** Composer geometry changed; retain reading position without changing follow intent. */
  preservePosition?: boolean;
};

function nonnegative(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, value)
    : fallback;
}

function extent(value: number): number {
  return Math.max(0, Math.min(Number.MAX_VALUE, value));
}

export function create(): ConversationViewportState {
  return { mode: "free", turn: "", spare: 0, scrollTop: 0 };
}

export function sent(state: ConversationViewportState, messageId: unknown) {
  state.mode = "turn";
  state.turn = typeof messageId === "string" ? messageId : "";
  state.spare = 0;
  return state;
}

export function manual(state: ConversationViewportState) {
  state.mode = "manual";
  state.turn = "";
  return state;
}

export function bottom(state: ConversationViewportState) {
  state.mode = "bottom";
  state.turn = "";
  state.spare = 0;
  return state;
}

export function layout(
  state: ConversationViewportState,
  metrics: ViewportLayoutMetrics | null = {},
): { top: number; spare: number } {
  metrics ??= {};
  const viewport = nonnegative(metrics.viewportHeight, 0);
  const savedTop = nonnegative(state.scrollTop, 0);
  let spare = nonnegative(state.spare, 0);
  // Hidden panes have no useful geometry. Preserve the pending turn and position.
  if (!viewport) return { top: savedTop, spare };
  const natural = nonnegative(metrics.naturalHeight, 0);
  const gap = nonnegative(metrics.gap, 24);
  let top: number;
  if (metrics.preservePosition === true) {
    const requested = nonnegative(metrics.scrollTop, savedTop);
    const needed = extent(requested + viewport - natural);
    spare = state.mode === "manual" ? Math.min(spare, needed) : needed;
    top = Math.min(requested, extent(natural + spare - viewport));
  } else if (
    state.mode === "turn" &&
    typeof metrics.turnTop === "number" &&
    Number.isFinite(metrics.turnTop)
  ) {
    top = extent(metrics.turnTop - gap);
    spare = extent(top + viewport - natural);
    if (natural > top + viewport) {
      state.mode = "bottom";
      state.turn = "";
      top = extent(natural - viewport);
    }
  } else if (state.mode === "bottom") {
    spare = 0;
    top = extent(natural - viewport);
  } else {
    const requested = nonnegative(metrics.scrollTop, savedTop);
    // Only reclaim tail space already below the reader's viewport. Repeated
    // redraws and later downward scrolling cannot recreate a reclaimed gap.
    if (state.mode === "manual")
      spare = Math.min(spare, extent(requested + viewport - natural));
    const maximum = extent(natural + spare - viewport);
    top = Math.min(requested, maximum);
  }
  state.spare = spare;
  state.scrollTop = top;
  return { top, spare };
}
