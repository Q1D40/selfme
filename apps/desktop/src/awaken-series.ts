import { privateWindow } from "../../../packages/contracts/src/awaken.ts";
import type { Decision, DesktopFrame, Position } from "./awaken-decision.ts";
import type { Hit, VisualInput } from "./awaken-visual.ts";
import { baseStep } from "./awaken-routes.ts";

// A group is a proposal, never a list of native commands. Bind every member
// before the first click. Its original frame and fences live in this turn only.
type Button = NonNullable<Decision["buttons"]>[number];
type Bound = {
  step: Decision;
  point: Position;
  fence: string;
  role: string;
  label: string;
};
export type PressSeries = { origin: DesktopFrame; remaining: Bound[] };
const tidy = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
const symbols: Record<string, string> = {
  ...Object.fromEntries(
    [
      "zero",
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "eight",
      "nine",
    ].map((s, i) => [s, String(i)]),
  ),
  ...Object.fromEntries(
    Array.from("零一二三四五六七八九", (s, i) => [s, String(i)]),
  ),
  两: "2",
  〇: "0",
  times: "*",
  乘以: "*",
  除以: "/",
  等于号: "=",
  加: "+",
  加号: "+",
  plus: "+",
  add: "+",
  subtract: "-",
  multiplyby: "*",
  divideby: "/",
  equal: "=",
  decimalpoint: ".",
  decimalseparator: ".",
  减: "-",
  减号: "-",
  minus: "-",
  "−": "-",
  "×": "*",
  乘: "*",
  乘号: "*",
  multiply: "*",
  除: "/",
  除号: "/",
  "÷": "/",
  divide: "/",
  等于: "=",
  等号: "=",
  equals: "=",
  小数点: ".",
  decimal: ".",
};
function key(s: string) {
  const name = tidy(s);
  return Object.hasOwn(symbols, name) ? symbols[name] : name;
}
export function sameSeriesWindow(a: DesktopFrame, f: DesktopFrame) {
  const same = (
    r: DesktopFrame["windowBounds"],
    s: DesktopFrame["windowBounds"],
  ) =>
    r &&
    s &&
    r.x === s.x &&
    r.y === s.y &&
    r.width === s.width &&
    r.height === s.height;
  return !!(
    same(a.bounds, f.bounds) &&
    same(a.windowBounds, f.windowBounds) &&
    a.application === f.application &&
    !privateWindow(f.application) &&
    a.focus === f.focus &&
    a.windowToken === f.windowToken &&
    f.width === a.width &&
    f.height === a.height &&
    !f.held &&
    !f.editing &&
    !f.search &&
    !f.studio
  );
}
export async function bindSeries(
  f: DesktopFrame,
  buttons: Button[],
  pointFor: (b: Button) => Position | undefined,
  inspect: (action: VisualInput, step: Decision) => Promise<Hit | undefined>,
) {
  if (
    !sameSeriesWindow(f, f) ||
    !f.windowBounds ||
    buttons.length < 2 ||
    buttons.length > 6
  )
    return;
  const numbers = buttons.every((b) => /^[0-9+\-*/.=]$/u.test(key(b.label)));
  const remaining: Bound[] = [];
  for (const b of buttons) {
    const point = pointFor(b);
    if (
      !point ||
      point.x < f.windowBounds.x ||
      point.y < f.windowBounds.y ||
      point.x >= f.windowBounds.x + f.windowBounds.width ||
      point.y >= f.windowBounds.y + f.windowBounds.height
    )
      return;
    const step = baseStep("click", b.label, b);
    const hit = await inspect({ kind: "click", point }, step);
    if (
      !hit ||
      !hit.fence ||
      hit.application !== f.application ||
      hit.editable ||
      hit.protected ||
      hit.visual ||
      hit.launcher ||
      hit.search ||
      hit.studio
    )
      return;
    if (numbers) {
      if (
        !/^(?:AXButton|ControlType\.Button|Button)$/iu.test(hit.role) ||
        key(hit.label) !== key(b.label)
      )
        return;
    } else if (
      !/^(?:AXTab|AXTabButton|ControlType\.TabItem)$/iu.test(hit.role) ||
      tidy(hit.label) !== tidy(b.label)
    )
      return;
    remaining.push({
      step,
      point,
      fence: hit.fence,
      role: hit.role,
      label: hit.label,
    });
  }
  return { origin: f, remaining };
}

// A finite input alphabet, bound again to buttons in the active window.
export function verifiedKeySequence(input: string) {
  return /^[0-9][0-9.+*/=-]{0,47}$/u.test(input) && !/[\r\n]/u.test(input);
}

// Match visible controls against the user's exact sequence. Group labels
// never leave the local hit test. The OS rechecks their identity at dispatch.
export function hasKeyControls(
  labels: readonly string[] | undefined,
  text: string,
) {
  if (!labels?.length || !text) return false;
  if (
    labels.some((label) =>
      /密码|口令|验证码|支付|付款|登录|授权|转账|交易|\b(?:pin|password|otp|passcode|pay|payment|login|transfer|authorize|security code|verify)\b/iu.test(
        label,
      ),
    )
  )
    return false;
  const keys = new Set(labels.map(key));
  return Array.from(text).every((c) => keys.has(c));
}
