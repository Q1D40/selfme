import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { VisualError } from "./awaken-decision.ts";
import { inputChange } from "./awaken-intent.ts";
import type { Context, Decision, DesktopFrame } from "./awaken-decision.ts";
import { areaKey, grounded } from "./awaken-execution.ts";

// The model can choose a destination and a browser preference, never an
// executable, CLI flags, a profile, a script or an arbitrary protocol.
export type WebRequest = {
  browser: "preferred" | "system" | "chrome" | "edge";
  href: string;
};
export type WebNavigator = (request: WebRequest) =>
  | {
      open(): Promise<void>;
      visible(frame: DesktopFrame): boolean;
    }
  | undefined;

export function parseWebLink(value: string) {
  if (
    !value ||
    value.length > 2048 ||
    !/^https?:\/\/[^/?#]/iu.test(value) ||
    /[\s\\\u0000-\u001f\u007f]/u.test(value) ||
    /%(?:0a|0d|00)/iu.test(value)
  )
    return;
  try {
    const u = new URL(value);
    if (
      !u.hostname ||
      u.username ||
      u.password ||
      value
        .slice(value.indexOf("://") + 3)
        .split(/[/?#]/u)[0]
        .includes("@")
    )
      return;
    return u;
  } catch {
    return;
  }
}

// The direction to visit must be grounded in user speech/text. The
// transcript is never interpreted locally. A URL not supplied verbatim can
// only be a public HTTPS home page, with no payload or deep link.
export function websiteRequest(
  c: Context,
  d: Decision,
): WebRequest | undefined {
  const browser = d.target;
  if (
    !c.webNavigation ||
    d.kind !== "visitSite" ||
    d.intent?.effect !== "website" ||
    (browser !== "preferred" &&
      browser !== "system" &&
      browser !== "chrome" &&
      browser !== "edge") ||
    c.recheck ||
    c.deliveryCheck ||
    c.draftReady ||
    d.intent.pointerOnly ||
    d.message ||
    !grounded(c, d)
  )
    return;
  const u = parseWebLink(d.text);
  if (!u) return;
  const quote = d.intent.quote.trim();
  const supplied = parseWebLink(quote) ?? parseWebLink("https://" + quote);
  const literal = supplied?.href === u.href;
  if (!literal) {
    const name = u.hostname;
    if (
      quote.includes("://") ||
      supplied?.hostname.includes(".") ||
      u.protocol !== "https:" ||
      u.port ||
      u.href !== u.origin + "/" ||
      name.endsWith(".") ||
      isIP(name) ||
      name.includes(":") ||
      !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/iu.test(name) ||
      /(?:^|\.)(local|internal|localhost|home|lan|onion|test|invalid)$/iu.test(
        name,
      )
    )
      return;
  }
  return { browser, href: u.href };
}

// The OS can take several frames to bring an existing full-screen window
// forward. Require two observations of the same foreground surface, never
// coordinates from before the switch. Page verification comes afterwards.
export async function observeBrowser(
  before: DesktopFrame,
  browser: NonNullable<ReturnType<WebNavigator>>,
  capture: () => Promise<DesktopFrame>,
  check: () => void,
  signal: AbortSignal,
) {
  const until = performance.now() + 5600;
  let previous: DesktopFrame | undefined;
  do {
    await delay(previous ? 220 : 165, undefined, { signal });
    check();
    let frame: DesktopFrame;
    try {
      frame = await capture();
    } catch (e) {
      if (
        e instanceof VisualError &&
        ["obscured", "focus", "video"].includes(e.code)
      ) {
        previous = undefined;
        continue;
      }
      throw e;
    }
    check();
    if (frame.stamp !== before.stamp && inputChange(before, frame) === "input")
      throw new VisualError("takeover");
    if (
      !browser.visible(frame) ||
      (before.focus === frame.focus && before.jpeg === frame.jpeg)
    ) {
      previous = undefined;
      continue;
    }
    if (
      previous &&
      previous.application === frame.application &&
      (previous.windowRef ?? previous.windowToken) ===
        (frame.windowRef ?? frame.windowToken) &&
      areaKey(previous.bounds) === areaKey(frame.bounds)
    )
      return frame;
    previous = frame;
  } while (performance.now() < until);
}
