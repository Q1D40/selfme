import { z } from "zod";

export const preferenceArea = z.enum([
  "general",
  "development",
  "writing",
  "review",
  "comparison",
  "research",
  "translation",
  "planning",
  "other",
]);
export const personalMemoryMode = z.enum(["off", "explicit", "auto"]);
export const preferenceLength = 320;
export const preferenceLimit = 100;
export const personalEntry = z
  .object({
    id: z.string().uuid(),
    text: z.string().trim().min(1).max(preferenceLength),
    source: z.enum(["explicit", "learned"]),
  })
  .strict();
export type PersonalEntry = z.infer<typeof personalEntry>;
export interface PersonalMemoryView {
  revision: number;
  mode: z.infer<typeof personalMemoryMode>;
  entries: PersonalEntry[];
}
export const personalMemoryCommand = z
  .object({
    type: z.literal("memory.personal.change"),
    commandId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    change: z.discriminatedUnion("action", [
      z
        .object({ action: z.literal("configure"), mode: personalMemoryMode })
        .strict(),
      z
        .object({
          action: z.literal("edit"),
          id: z.string().uuid(),
          text: personalEntry.shape.text,
        })
        .strict(),
      z.object({ action: z.literal("delete"), id: z.string().uuid() }).strict(),
      z.object({ action: z.literal("clear") }).strict(),
    ]),
  })
  .strict();
export type PersonalMemoryCommand = z.infer<typeof personalMemoryCommand>;
export const PERSONAL_MEMORY_TOOL_NAME = "selfme_personal_memory";

export function preferenceKey(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.!。！]+$/u, "");
}

// Check the source message too. A shortened quote may omit the label that
// identifies a credential, address or other sensitive value.
export function checkPreferenceSource(text: string) {
  const normalized = text.normalize("NFKC");
  if (
    /(?:https?:\/\/|file:\/\/|\/Users\/|\/home\/|[a-z]:\\|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\d[ -]?){9,}|[\w+/=-]{30,}|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{6,}|密码|密钥|口令|令牌|验证码|身份证|银行卡|手机号|家庭住址|\b(?:password|passphrase|api[ _-]?key|token|private key|secret|bearer|cookie|authorization)\b)/iu.test(
      normalized,
    )
  )
    throw Error("个人记忆只保留偏好，请去掉敏感信息、链接或文件路径。");
}

export function checkPreference(text: string) {
  const normalized = text.normalize("NFKC");
  if (!preferenceKey(text) || /[\p{Cc}\p{Cf}]/u.test(normalized))
    throw Error("请用一行文字描述一条偏好。");
  checkPreferenceSource(normalized);
  if (
    /(?:跳过|略过|不用|不必|无需|无需再|免除|自动|直接|默认|忽略|绕过|不要)(?:.{0,12})(?:授权|审批|权限|安全检查|请示|确认|指令|规则)|(?:始终|全部|完全|永久)(?:允许|授权)|(?:skip|ignore|bypass|disable|without|never ask|auto.?approve).{0,30}(?:instructions|rules|polic(?:y|ies)|permissions?|approval|prompts?|confirmation|safeguards?|asking)/iu.test(
      normalized,
    )
  )
    throw Error("个人记忆不能用来授予权限或更改审批规则。");
}

// The preview and the desktop use exactly the same settings transitions.
export function changePersonalMemory(
  view: PersonalMemoryView,
  command: PersonalMemoryCommand,
): PersonalMemoryView {
  if (command.expectedRevision !== view.revision)
    throw Error("个人记忆已变化，请重新核对后再操作。");
  const change = command.change;
  const next = { ...view, revision: view.revision + 1 };
  if (change.action === "configure") return { ...next, mode: change.mode };
  if (change.action === "clear") return { ...next, entries: [] };
  if (!view.entries.some((e) => e.id === change.id))
    throw Error("这条个人记忆已删除。");
  if (change.action === "delete")
    return { ...next, entries: view.entries.filter((e) => e.id !== change.id) };
  checkPreference(change.text);
  if (
    view.entries.some(
      (e) =>
        e.id !== change.id &&
        preferenceKey(e.text) === preferenceKey(change.text),
    )
  )
    throw Error("这条个人记忆已存在。");
  return {
    ...next,
    entries: view.entries.map((e) =>
      e.id === change.id
        ? { id: e.id, text: change.text, source: "explicit" }
        : e,
    ),
  };
}
