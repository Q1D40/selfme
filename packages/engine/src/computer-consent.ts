import { z } from "zod";
import { formatAppText } from "../../contracts/src/localization.ts";
import type { AppLocale } from "../../contracts/src/language.ts";
import type { ServerRequest } from "./codex/rpc.ts";

const consent = z.object({
  field: z.enum(["cua-first-use", "cua-app-access", "cua-system-input"]),
  target: z.string().trim().max(512),
  choices: z
    .array(
      z.object({
        value: z.string().min(1),
        label: z.string(),
        allows: z.boolean(),
      }),
    )
    .min(1)
    .max(4),
});
const question = z.object({
  id: consent.shape.field,
  multiSelect: z.literal(false).optional(),
  options: z
    .array(z.object({ label: z.string().min(1) }))
    .min(1)
    .max(4),
  intent: z
    .object({
      kind: z.literal("approval"),
      approve: z.string().min(1),
      reject: z.string().min(1),
      remember: z
        .object({ approve: z.string().min(1), reject: z.string().min(1) })
        .optional(),
      subject: z.object({ name: z.string().trim().min(1).max(512) }).optional(),
    })
    .optional(),
});

// Convert only known structured requests. Preserve the exact CLI values and
// every offered duration, including a persistent refusal.
export function dshComputerConsent(raw: unknown) {
  const parsed = question.safeParse(raw);
  if (!parsed.success) return;
  const { id: field, options, intent } = parsed.data;
  if (field === "cua-first-use") {
    if (intent || options.length !== 1 || options[0].label !== "Got it") return;
    return {
      field,
      target: "",
      choices: [{ value: options[0].label, label: "知道了", allows: false }],
    };
  }
  if (!intent || (field === "cua-app-access" && !intent.subject)) return;
  // The approval intent tells us the effect, not necessarily its duration.
  // Keep unfamiliar scope labels verbatim rather than guessing their lifetime.
  const approve =
    intent.approve === "Allow for this session"
      ? "本次会话允许"
      : intent.approve === "Allow once"
        ? "仅本次"
        : intent.approve === "Allow"
          ? "允许"
          : intent.approve;
  const choices = [
    { value: intent.approve, label: approve, allows: true },
    {
      value: intent.reject,
      label: intent.reject === "Deny" ? "不允许" : intent.reject,
      allows: false,
    },
    ...(intent.remember
      ? [
          {
            value: intent.remember.approve,
            label:
              intent.remember.approve === "Always allow"
                ? "始终允许"
                : intent.remember.approve,
            allows: true,
          },
          {
            value: intent.remember.reject,
            label:
              intent.remember.reject === "Always deny"
                ? "始终拒绝"
                : intent.remember.reject,
            allows: false,
          },
        ]
      : []),
  ];
  if (
    options.length !== choices.length ||
    new Set(options.map((o) => o.label)).size !== choices.length ||
    choices.some((c) => !options.some((o) => o.label === c.value)) ||
    new Set(choices.map((c) => c.value)).size !== choices.length
  )
    return;
  return { field, target: intent.subject?.name ?? "", choices };
}

export function nativeConsent(request: ServerRequest) {
  if (
    request.method !== "mcpServer/elicitation/request" ||
    request.params.serverName !== "DeepSeek Harness" ||
    request.params.selfmeAgentSource !== "dsh"
  )
    return;
  return consent.safeParse(request.params.computerConsent).data;
}

export function computerDecisionDeclined(
  request: ServerRequest,
  decision?: string,
  content?: Record<string, unknown>,
) {
  if (decision !== "accept") return true;
  const descriptor = nativeConsent(request);
  if (!descriptor) return false;
  return !descriptor.choices.some(
    (c) => c.allows && c.value === content?.[descriptor.field],
  );
}

export function computerConsentCopy(
  info: z.infer<typeof consent>,
  locale: AppLocale,
) {
  const word = (s: string) => formatAppText(s, [info.target], locale);
  if (info.field === "cua-first-use")
    return {
      title: word("首次使用电脑操作"),
      summary: word(
        "DeepSeek Harness 会在操作应用前请求确认。使用系统鼠标和键盘还需单独允许。你可以随时停止操作。",
      ),
    };
  if (info.field === "cua-system-input")
    return {
      title: word("允许使用系统鼠标和键盘？"),
      summary: word(
        "指针会移动，键盘输入会发送到前台窗口，可能影响你正在进行的操作。",
      ),
    };
  return {
    title: word("允许操作「{0}」？"),
    summary: word(
      "DeepSeek Harness 可以打开此应用、读取和截取窗口画面，并操作其中的内容。",
    ),
  };
}
