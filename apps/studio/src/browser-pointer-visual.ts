/** Shared page-overlay appearance. It never replaces or hides the system pointer. */
// A mirrored three-corner outline: bowed sides and a soft concave heel, with no long stem.
export const selfmePointerOutline =
  "M-2.05 3.1Q0-.2 2.05 3.1C4.4 7.2 7.1 13 9.2 18.7C10.3 21 8.8 22 6.9 20.4C4.8 18.8 2.7 17.65 1 16.8Q0 16.3-1 16.8C-2.7 17.65-4.8 18.8-6.9 20.4C-8.8 22-10.3 21-9.2 18.7C-7.1 13-4.4 7.2-2.05 3.1Z";
// Translucent colour and separate reflections sit over a soft local contrast field.
export const selfmePointerSVG = `<svg viewBox="0 0 22 24" fill="none" xmlns="http://www.w3.org/2000/svg">
<defs>
  <radialGradient id="selfme-pointer-shade">
    <stop stop-color="#1C1C2D" stop-opacity=".305"/>
    <stop offset=".0833" stop-color="#1C1C2D" stop-opacity=".305"/>
    <stop offset=".1667" stop-color="#1C1C2D" stop-opacity=".277"/>
    <stop offset=".25" stop-color="#1C1C2D" stop-opacity=".241"/>
    <stop offset=".3333" stop-color="#1C1C2D" stop-opacity=".199"/>
    <stop offset=".4167" stop-color="#1C1C2D" stop-opacity=".153"/>
    <stop offset=".5" stop-color="#1C1C2D" stop-opacity=".112"/>
    <stop offset=".5833" stop-color="#1C1C2D" stop-opacity=".075"/>
    <stop offset=".6667" stop-color="#1C1C2D" stop-opacity=".046"/>
    <stop offset=".75" stop-color="#1C1C2D" stop-opacity=".025"/>
    <stop offset=".8333" stop-color="#1C1C2D" stop-opacity=".011"/>
    <stop offset=".9167" stop-color="#1C1C2D" stop-opacity=".004"/>
    <stop offset="1" stop-color="#1C1C2D" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="selfme-pointer-colour" x1="-7" y1="4" x2="9" y2="21" gradientUnits="userSpaceOnUse">
    <stop stop-color="#C7FFF1" stop-opacity=".55"/>
    <stop offset=".28" stop-color="#32E6C3" stop-opacity=".6"/>
    <stop offset=".54" stop-color="#86BDFF" stop-opacity=".4"/>
    <stop offset=".78" stop-color="#D1A6FF" stop-opacity=".56"/>
    <stop offset="1" stop-color="#D3FFF1" stop-opacity=".62"/>
  </linearGradient>
  <linearGradient id="selfme-pointer-reflection" x1="-5" y1="4" x2="6" y2="21" gradientUnits="userSpaceOnUse">
    <stop stop-color="#FFFFFF" stop-opacity=".85"/>
    <stop offset=".32" stop-color="#FFFFFF" stop-opacity=".34"/>
    <stop offset=".52" stop-color="#FFFFFF" stop-opacity="0"/>
    <stop offset=".8" stop-color="#E9DDFF" stop-opacity=".08"/>
    <stop offset="1" stop-color="#FFFFFF" stop-opacity=".46"/>
  </linearGradient>
  <radialGradient id="selfme-pointer-light" cx="-1.2" cy="4.8" r="9" gradientUnits="userSpaceOnUse">
    <stop stop-color="#FFFFFF" stop-opacity=".8"/>
    <stop offset=".35" stop-color="#FFFFFF" stop-opacity=".18"/>
    <stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
  </radialGradient>
</defs>
<circle cx="9.5" cy="8" r="45" fill="url(#selfme-pointer-shade)"/>
<g transform="translate(3.1 3.1) rotate(-45) scale(.85)" stroke-linejoin="round">
  <path d="${selfmePointerOutline}" fill="#FFFFFF" fill-opacity=".12" stroke="#FFFFFF" stroke-opacity=".96" stroke-width="1.6"/>
  <path d="${selfmePointerOutline}" fill="url(#selfme-pointer-colour)"/>
  <path d="${selfmePointerOutline}" fill="url(#selfme-pointer-reflection)"/>
  <path d="${selfmePointerOutline}" fill="url(#selfme-pointer-light)"/>
  <path d="M-1.1 4.1C-3.1 7.6-5.4 12.5-7.1 17.2" stroke="#FFFFFF" stroke-opacity=".66" stroke-width=".65" stroke-linecap="round"/>
</g>
</svg>`;

export const browserPointerMotion = {
  enter: 160,
  travel: 180,
  click: 320,
  leave: 160,
  idle: 2000,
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
.selfme-browser-pointer { position:absolute; width:22px; height:24px; opacity:1; scale:1; pointer-events:none; z-index:2147483647; transform-origin:4px 4px; filter:drop-shadow(0 1px 1.2px #00000038); animation:var(--selfme-pointer-entry,selfme-pointer-enter ${browserPointerMotion.enter}ms ease-out both),var(--selfme-pointer-movement,none),var(--selfme-pointer-ending,none); transition:var(--selfme-pointer-transition,none); }
.selfme-browser-pointer svg { display:block; width:22px; height:24px; overflow:visible; rotate:0deg; animation:selfme-pointer-idle ${browserPointerMotion.idle}ms ease-in-out infinite; animation-delay:var(--selfme-pointer-phase,0ms); transform-origin:11px 11px; }
.selfme-browser-pointer.aiming svg { animation:none; }
.selfme-browser-pointer.continuing { --selfme-pointer-entry:none; }
.selfme-browser-pointer.travelling { --selfme-pointer-movement:selfme-pointer-travel ${browserPointerMotion.travel}ms ease-out both; }
.selfme-browser-pointer.persistent { --selfme-pointer-entry:none; --selfme-pointer-transition:left ${browserPointerMotion.travel}ms ease-out,top ${browserPointerMotion.travel}ms ease-out,opacity ${browserPointerMotion.leave}ms ease-out,scale ${browserPointerMotion.leave}ms ease-out; }
.selfme-browser-pointer.persistent.entering { opacity:0; scale:.94; }
.selfme-browser-pointer .pointer-click { position:absolute; left:4px; top:4px; width:15px; height:15px; border:1px solid #42B793; border-radius:50%; translate:-50% -50%; animation:selfme-pointer-click ${browserPointerMotion.click}ms ease-out both; }
.selfme-browser-pointer.leaving { --selfme-pointer-entry:none; --selfme-pointer-movement:none; --selfme-pointer-ending:selfme-pointer-leave ${browserPointerMotion.leave}ms ease-out forwards; }
.selfme-browser-pointer.persistent.leaving { --selfme-pointer-ending:none; opacity:0; scale:.97; }
@keyframes selfme-pointer-travel { from { translate:var(--selfme-pointer-dx,0px) var(--selfme-pointer-dy,0px) } to { translate:0 0 } }
@keyframes selfme-pointer-idle { 0%,100% { rotate:0deg; animation-timing-function:cubic-bezier(.33,.52,.66,1) } 25% { rotate:-12deg; animation-timing-function:cubic-bezier(.37,0,.63,1) } 75% { rotate:12deg; animation-timing-function:cubic-bezier(.34,0,.67,.48) } }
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
  } = {},
) {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw Error("Invalid browser pointer position.");
  if (from && (!Number.isFinite(from.x) || !Number.isFinite(from.y)))
    throw Error("Invalid browser pointer origin.");
  const phaseMs = presentation.phaseMs ?? 0;
  if (!Number.isFinite(phaseMs) || phaseMs < 0)
    throw Error("Invalid browser pointer phase.");
  const motion =
    from && !leaving
      ? `;--selfme-pointer-dx:${from.x - x}px;--selfme-pointer-dy:${from.y - y}px`
      : "";
  const classes = [
    "selfme-browser-pointer",
    (presentation.continuing ?? !!from) && "continuing",
    from && !leaving && "travelling",
    presentation.aiming && "aiming",
    leaving && "leaving",
  ]
    .filter(Boolean)
    .join(" ");
  return `<style>${selfmePointerCSS}</style><div class="${classes}" aria-hidden="true" style="left:${x - 4}px;top:${y - 4}px;--selfme-pointer-phase:${-(phaseMs % browserPointerMotion.idle)}ms${motion}">${click ? '<span class="pointer-click"></span>' : ""}${selfmePointerSVG}</div>`;
}
