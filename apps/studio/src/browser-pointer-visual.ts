/** Shared page-overlay appearance. It never replaces or hides the system pointer. */
// A mirrored three-corner outline: bowed sides and a soft concave heel, with no long stem.
export const selfmePointerOutline =
  "M-2.05 3.1Q0-.2 2.05 3.1C4.4 7.2 7.1 13 9.2 18.7C10.3 21 8.8 22 6.9 20.4C4.8 18.8 2.7 17.65 1 16.8Q0 16.3-1 16.8C-2.7 17.65-4.8 18.8-6.9 20.4C-8.8 22-10.3 21-9.2 18.7C-7.1 13-4.4 7.2-2.05 3.1Z";
// The rounded tip lands at (4, 4) in the viewport. Keep it fixed while waiting.
export const pointerHotspot = 4;
export const awakenPointerScale = 1.75;
const awakenOffset = pointerHotspot * (1 - awakenPointerScale);
export const selfmePointerSVG = `<svg viewBox="0 0 22 24" fill="none" xmlns="http://www.w3.org/2000/svg">
  <path transform="translate(3.1 3.1) rotate(-45) scale(.85)" d="${selfmePointerOutline}" fill="#151515" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
</svg>`;

export const browserPointerMotion = {
  enter: 160,
  travel: 180,
  click: 320,
  leave: 160,
  settle: 600,
  idle: 2400,
  swing: 7.5,
} as const;

/** Match CSS ease-out when an in-flight overlay is replaced by the next action. */
export function browserPointerPosition(
  from: { x: number; y: number },
  to: { x: number; y: number },
  elapsedMs: number,
) {
  if (elapsedMs <= 0) return from;
  if (elapsedMs >= browserPointerMotion.travel) return to;
  const progress = elapsedMs / browserPointerMotion.travel;
  let low = 0,
    high = 1;
  for (let n = 0; n < 16; n++) {
    const t = (low + high) / 2;
    const x = 3 * (1 - t) * t * t * 0.58 + t * t * t;
    if (x < progress) low = t;
    else high = t;
  }
  const t = (low + high) / 2;
  const eased = 3 * (1 - t) * t * t + t * t * t;
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
  };
}

export const selfmePointerCSS = `
.selfme-browser-pointer { position:absolute; width:22px; height:24px; opacity:1; scale:1; pointer-events:none; z-index:2147483647; transform-origin:${pointerHotspot}px ${pointerHotspot}px; filter:drop-shadow(0 1px 1px #00000030); animation:var(--selfme-pointer-entry,selfme-pointer-enter ${browserPointerMotion.enter}ms ease-out both),var(--selfme-pointer-movement,none),var(--selfme-pointer-ending,none); transition:var(--selfme-pointer-transition,none); }
.selfme-browser-pointer svg { display:block; width:22px; height:24px; overflow:visible; rotate:0deg; animation:selfme-pointer-idle ${browserPointerMotion.idle}ms ease-in-out infinite; animation-delay:calc(${browserPointerMotion.settle}ms + var(--selfme-pointer-phase,0ms)); transform-origin:${pointerHotspot}px ${pointerHotspot}px; }
.selfme-browser-pointer.aiming svg,.selfme-browser-pointer.travelling svg { animation:none; }
.selfme-browser-pointer.awaken svg { position:absolute; left:${awakenOffset}px; top:${awakenOffset}px; width:${22 * awakenPointerScale}px; height:${24 * awakenPointerScale}px; animation:none; }
.selfme-browser-pointer.continuing { --selfme-pointer-entry:none; }
.selfme-browser-pointer.travelling { --selfme-pointer-movement:selfme-pointer-travel ${browserPointerMotion.travel}ms ease-out both; }
.selfme-browser-pointer.persistent { --selfme-pointer-entry:none; --selfme-pointer-transition:left ${browserPointerMotion.travel}ms ease-out,top ${browserPointerMotion.travel}ms ease-out,opacity ${browserPointerMotion.leave}ms ease-out,scale ${browserPointerMotion.leave}ms ease-out; }
.selfme-browser-pointer.persistent.entering { opacity:0; scale:.94; }
.selfme-browser-pointer .pointer-click { position:absolute; left:${pointerHotspot}px; top:${pointerHotspot}px; width:15px; height:15px; border:1px solid #42B793; border-radius:50%; translate:-50% -50%; animation:selfme-pointer-click ${browserPointerMotion.click}ms ease-out both; }
.selfme-browser-pointer.leaving { --selfme-pointer-entry:none; --selfme-pointer-movement:none; --selfme-pointer-ending:selfme-pointer-leave ${browserPointerMotion.leave}ms ease-out forwards; }
.selfme-browser-pointer.persistent.leaving { --selfme-pointer-ending:none; opacity:0; scale:.97; }
@keyframes selfme-pointer-travel { from { translate:var(--selfme-pointer-dx,0px) var(--selfme-pointer-dy,0px) } to { translate:0 0 } }
@keyframes selfme-pointer-idle { 0%,100% { rotate:0deg; animation-timing-function:cubic-bezier(.28,0,.62,1) } 25% { rotate:-${browserPointerMotion.swing}deg; animation-timing-function:cubic-bezier(.37,0,.63,1) } 75% { rotate:${browserPointerMotion.swing}deg; animation-timing-function:cubic-bezier(.34,0,.67,.48) } }
@keyframes selfme-pointer-enter { from { opacity:0; scale:.94 } to { opacity:1; scale:1 } }
@keyframes selfme-pointer-leave { from { opacity:1 } to { opacity:0; scale:.97 } }
@keyframes selfme-pointer-click { from { scale:.6; opacity:.65 } to { scale:1.5; opacity:0 } }
@media (prefers-reduced-motion:reduce) { .selfme-browser-pointer,.selfme-browser-pointer svg { animation:none; transition:none } .selfme-browser-pointer.persistent.entering { opacity:1; scale:1 } .selfme-browser-pointer .pointer-click { display:none } .selfme-browser-pointer.leaving,.selfme-browser-pointer.persistent.leaving { opacity:0 } }
`;

export function browserPointerMarkup(
  x: number,
  y: number,
  click = false,
  leaving = false,
  from?: { x: number; y: number },
  presentation: {
    continuing?: boolean;
    phaseMs?: number;
    aiming?: boolean;
    awaken?: boolean;
  } = {},
) {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw Error("Invalid browser pointer position.");
  if (from && (!Number.isFinite(from.x) || !Number.isFinite(from.y)))
    throw Error("Invalid browser pointer origin.");
  const phaseMs = presentation.phaseMs ?? 0;
  if (!Number.isFinite(phaseMs) || phaseMs < 0)
    throw Error("Invalid browser pointer phase.");
  // Keep the initial still period separate from the repeating swing.
  const { settle, idle } = browserPointerMotion;
  const phase =
    phaseMs < settle ? phaseMs : settle + ((phaseMs - settle) % idle);
  const motion =
    from && !leaving
      ? `;--selfme-pointer-dx:${from.x - x}px;--selfme-pointer-dy:${from.y - y}px`
      : "";
  const classes = [
    "selfme-browser-pointer",
    (presentation.continuing ?? !!from) && "continuing",
    from && !leaving && "travelling",
    presentation.aiming && "aiming",
    presentation.awaken && "awaken",
    leaving && "leaving",
  ]
    .filter(Boolean)
    .join(" ");
  return `<style>${selfmePointerCSS}</style><div class="${classes}" aria-hidden="true" style="left:${x - pointerHotspot}px;top:${y - pointerHotspot}px;--selfme-pointer-phase:${-phase}ms${motion}">${click ? '<span class="pointer-click"></span>' : ""}${selfmePointerSVG}</div>`;
}
