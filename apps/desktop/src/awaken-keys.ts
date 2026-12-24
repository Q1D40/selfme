import {
  privateWindow,
  type AwakenReply,
} from "../../../packages/contracts/src/awaken.ts";
import type {
  Context,
  Decision,
  DesktopFrame,
  Position,
} from "./awaken-decision.ts";
import { suppliedValue } from "./awaken-execution.ts";
import { baseStep } from "./awaken-routes.ts";
import { hasKeyControls, verifiedKeySequence } from "./awaken-series.ts";
import type { Hit, VisualInput } from "./awaken-visual.ts";

const sensitive =
  /密码|验证码|令牌|密钥|登录|账号|转账|付款|支付|银行卡|收件人|发送|提交|发给|\b(?:password|security code|passcode|otp|log ?in|pin|credential|account|bank|payment|transfer|submit|send|secret|token|api key|recipient)\b/iu;
const ordinary = (f: DesktopFrame) =>
  !f.held &&
  !f.search &&
  !f.studio &&
  !privateWindow(f.application) &&
  !!f.windowBounds;
export function permittedField(hit: Hit) {
  return (
    hit.editable &&
    !hit.visual &&
    !hit.protected &&
    !hit.search &&
    !hit.launcher &&
    !hit.studio &&
    !sensitive.test(hit.label) &&
    !/网址|地址栏|命令|终端|URL|address bar|omnibox|terminal|shell|command line/iu.test(
      hit.label,
    )
  );
}
export function shortcutAllowed(c: Context, f: DesktopFrame, d: Decision) {
  if (d.kind !== "key" || !d.key) return false;
  if (
    [
      "Tab",
      "Escape",
      "Find",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
    ].includes(d.key) &&
    !d.text
  )
    return true;
  if (c.recheck || !ordinary(f) || c.intent?.pointerOnly) return false;
  if (d.key === "ClearEditor")
    return (
      c.intent?.effect === "clear" &&
      !d.text &&
      !!f.editing &&
      !!f.editorRef &&
      !f.menu?.length
    );
  if (d.key === "KeySequence") return !f.editing && verifiedKeySequence(d.text);
  if (
    d.text &&
    (!["Find", "Tab", "ShiftTab"].includes(d.key) ||
      !suppliedValue(c, d.text, d.key === "Tab" || d.key === "ShiftTab") ||
      d.text.length > 160 ||
      /[\x00-\x1f\x7f\u2028\u2029]/u.test(d.text))
  )
    return false;
  return !editingKey(d.key) || !!f.editing;
}
export function editingKey(k: string | undefined) {
  return (
    k === "Undo" || k === "Redo" || k === "SelectAll" || k === "ClearEditor"
  );
}
export function keyHitAllowed(action: VisualInput, h: Hit, f: DesktopFrame) {
  if (action.key === "KeySequence")
    return (
      h.role === "ControlGroup" &&
      !h.protected &&
      !h.studio &&
      !h.visual &&
      hasKeyControls(h.buttonLabels, action.text ?? "") &&
      !h.editable &&
      h.application === f.application &&
      !h.search &&
      !h.launcher
    );
  if (
    action.key === "ClearEditor" &&
    (!f.editing || !f.editorRef || !h.fence || h.findField)
  )
    return false;
  if (editingKey(action.key))
    return permittedField(h) && h.application === f.application;
  return true;
}
type Field = NonNullable<Decision["fields"]>[number] & {
  point: Position;
  fence: string;
};
export type FormRoute = {
  origin: DesktopFrame;
  fields: Field[];
  index: number;
  phase: "position" | "tab" | "clicked" | "verify";
  stamp: string;
};
export async function bindFields(
  c: Context,
  f: DesktopFrame,
  d: Decision,
  pointFor: (p: Position) => Position | undefined,
  inspect: (a: VisualInput) => Promise<Hit>,
): Promise<FormRoute | undefined> {
  if (
    !ordinary(f) ||
    c.recheck ||
    c.recovery ||
    c.intent?.pointerOnly ||
    !d.fields ||
    d.fields.length < 2 ||
    d.fields.length > 6
  )
    return;
  const fields: Field[] = [];
  for (const field of d.fields) {
    const p = pointFor(field);
    if (
      !p ||
      !inside(f.windowBounds, p) ||
      !suppliedValue(c, field.value, true) ||
      !field.value ||
      field.value.length > 160 ||
      /[\x00-\x1f\x7f\u2028\u2029]/u.test(field.value)
    )
      return;
    const hit = await inspect({ kind: "click", point: p, fieldCheck: "" });
    if (
      !permittedField(hit) ||
      !hit.fence ||
      hit.application !== f.application ||
      !hit.valueMatches ||
      fields.some((a) => a.fence === hit.fence)
    )
      return;
    fields.push({ ...field, point: p, fence: hit.fence });
  }
  return { origin: f, fields, index: 0, phase: "position", stamp: f.stamp };
}
function inside(rect: DesktopFrame["windowBounds"], p: Position) {
  return (
    !!rect &&
    p.x >= rect.x &&
    p.y >= rect.y &&
    p.x < rect.x + rect.width &&
    p.y < rect.y + rect.height
  );
}
function equalRect(
  a: DesktopFrame["windowBounds"],
  b: DesktopFrame["windowBounds"],
) {
  return !!(
    a &&
    b &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}
export function sameSurface(a: DesktopFrame, b: DesktopFrame) {
  return (
    ordinary(b) &&
    a.application === b.application &&
    a.windowRef === b.windowRef &&
    a.windowToken === b.windowToken &&
    (a.windowToken !== undefined || a.focus === b.focus) &&
    equalRect(a.windowBounds, b.windowBounds) &&
    equalRect(a.bounds, b.bounds)
  );
}
// After advancing with Tab, inspect where focus actually landed. A page can
// reorder controls or put a button first. Only the bound editor may receive text.
export async function fieldStep(
  form: FormRoute,
  f: DesktopFrame,
  inspect: (a: VisualInput) => Promise<Hit>,
): Promise<Decision | "finished" | undefined> {
  if (!sameSurface(form.origin, f) || form.stamp !== f.stamp) return;
  let field = form.fields[form.index];
  if (form.phase === "verify") {
    const verify = await inspect({
      kind: "click",
      point: field.point,
      fieldCheck: field.value,
    });
    if (
      verify.application !== f.application ||
      !verify.valueMatches ||
      verify.fence !== field.fence ||
      !permittedField(verify)
    )
      return;
    if (++form.index === form.fields.length) {
      // A reactive form can clear earlier inputs when a later value changes.
      for (const prior of form.fields.slice(0, -1)) {
        const h = await inspect({
          kind: "click",
          point: prior.point,
          fieldCheck: prior.value,
        });
        if (
          h.application !== f.application ||
          !permittedField(h) ||
          h.fence !== prior.fence ||
          !h.valueMatches
        )
          return;
      }
      return "finished";
    }
    const advance =
      f.editing &&
      inside(f.editorBounds, field.point) &&
      ["AXTextField", "AXComboBox", "ControlType.Edit"].includes(verify.role);
    field = form.fields[form.index];
    form.phase = "position";
    if (advance) return { ...baseStep("key", "Next field"), key: "Tab" };
  }
  const current = await inspect({
    kind: "click",
    point: field.point,
    fieldCheck: "",
  });
  if (
    current.application !== f.application ||
    !current.valueMatches ||
    current.fence !== field.fence ||
    !permittedField(current)
  )
    return;
  if (f.editing && inside(f.editorBounds, field.point))
    return { ...baseStep("type", "Form field"), text: field.value };
  if (form.phase === "clicked") return;
  return baseStep("click", "Form field", field);
}
export function deliveryReply(
  c: Context,
  d: Decision,
): AwakenReply | undefined {
  const check = c.deliveryCheck;
  if (!check) return;
  if (d.delivery === "visible") {
    if (
      (d.kind === "answer" || d.kind === "read") &&
      d.text.trim() &&
      c.intent?.report
    )
      return { ok: true, outcome: { kind: d.kind, text: d.text.trim() } };
    return { ok: true, outcome: { kind: "done" } };
  }
  const zh = c.locale === "zh-CN";
  if (d.delivery === "failed")
    return {
      ok: true,
      outcome: {
        kind: "answer",
        text: zh ? "消息发送失败。" : "The message failed to send.",
      },
    };
  if (check.retry)
    return {
      ok: true,
      outcome: {
        kind: "answer",
        text: zh
          ? "还没确认发送结果，未重复发送。"
          : "Delivery is unconfirmed. I haven’t sent it again.",
      },
    };
}
