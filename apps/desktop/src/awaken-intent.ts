import type { DesktopFrame, Decision } from "./awaken-decision.ts";

// Native helpers report counters, never key codes or typed text. A click or
// changed modifier invalidates coordinates, but is not by itself a takeover.
export function inputChange(before: DesktopFrame, after: DesktopFrame) {
  if (after.held) return "held";
  // Windows also fences editable controls with the caret position. Unlike
  // focus alone, a cursor change inside an already focused field can be typing.
  if (before.stamp === after.stamp) {
    if (
      before.editing &&
      after.editing &&
      before.caret &&
      after.caret &&
      before.caret !== after.caret &&
      before.application === after.application
    )
      return "input";
    return "same";
  }
  const a = /^v2:(\d+):(\d+):(\d+):(\d+)$/.exec(before.stamp);
  const b = /^v2:(\d+):(\d+):(\d+):(\d+)$/.exec(after.stamp);
  if (!a || !b || a[1] !== b[1] || a[3] !== b[3] || a[4] !== b[4])
    return "input";
  if (a[2] === b[2]) return "same";
  if (Number(b[2]) - Number(a[2]) !== 1) return "input";
  if (
    before.application !== after.application ||
    before.search !== after.search
  )
    return "input";
  // A single primary click in this window's editor can move the caret
  // without typing. Discard the pending coordinates and observe anew.
  if (
    after.editing &&
    !after.search &&
    (!before.editing ||
      before.editorRef !== after.editorRef ||
      before.caret !== after.caret) &&
    (before.windowRef || before.windowToken || before.focus) ===
      (after.windowRef || after.windowToken || after.focus)
  )
    return "observe";
  // Don't replay any action computed before a focus-only click. The fresh
  // frame and its hit test must still agree before new input is sent.

  return before.focus === after.focus && before.jpeg === after.jpeg
    ? "observe"
    : "changed";
}

// Classify a *native button label* only. The planner interprets user
// language. Permission grants cannot inherit an exception for cookie UI.
export function cookieControl(label: string) {
  const button = label.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  if (
    /^(?:(?:use|allow|accept)?(?:only(?:strictly)?(?:necessary|essential|required)cookies|(?:necessary|essential|required)cookiesonly)|(?:decline|reject|refuse)(?:all|optional|nonessential)cookies|(?:仅|只)(?:接受|使用|保留|允许|同意)(?:必需|必要)(?:的)?cookies?|拒绝(?:全部|所有|非必要|可选)(?:的)?cookies?)$/.test(
      button,
    )
  )
    return "minimal";
  if (
    /^(?:(?:accept|allow)(?:all|optional)?cookies|(?:同意|接受|允许)(?:全部|所有|可选)?(?:的)?cookies?)$/.test(
      button,
    )
  )
    return "consent";
}
export type SessionAction = Extract<
  Decision["kind"],
  "showStudio" | "hideStudio" | "endAwaken" | "quitStudio"
>;
export function namesStudio(text: string) {
  return /(?:^|[^a-z0-9])self\s*me(?![a-z0-9])/i.test(text.normalize("NFKC"));
}
function normalized(s: string) {
  return s
    .normalize("NFKC")
    .replace(/\.(app|exe)\b/gi, "")
    .replace(/[\s“”"'‘’…&]/g, "")
    .toLowerCase();
}
// Validate a native Quit command for the model-selected application.
export function quitControl(
  app: string,
  label: string,
  role: string,
  aliases: string[] = [],
) {
  const name = normalized(app),
    item = normalized(label).replace(/\([a-z]\)$/, "");
  if (
    !/^[\p{L}\p{M}\p{N}._+()-]{1,80}$/u.test(name) ||
    ["desktop", "dock", "finder", "explorer"].includes(name) ||
    namesStudio(app) ||
    !/menuitem/i.test(role)
  )
    return false;
  if (
    ![
      "退出",
      "退出应用",
      "结束应用",
      "quit",
      "exit",
      "退出" + name,
      "quit" + name,
      "exit" + name,
      ...aliases.flatMap((a) =>
        ["退出", "quit", "exit"].map((prefix) => prefix + normalized(a)),
      ),
    ].includes(item)
  )
    return false;
  return true;
}
export function isSendControl(label: string) {
  return /^(?:发送(?:消息|信息|问题|提问|给助手|内容)?|提问|send(?:message|prompt|question)?|submitprompt|ask|↑|➤)(?:[\[(（](?:enter|return|回车|↵|s)[\])）])?$/i.test(
    normalized(label),
  );
}

// For clarification, target is a stable description of the missing fact,
// independent of the language or wording of the question.
export function questionSubject(d: Decision) {
  return normalized(d.target || d.text).replace(/[?？,.。!！、，]/gu, "");
}
