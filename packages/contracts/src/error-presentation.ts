import type { AppLocale } from "./language.ts";
import { translateAppText } from "./localization.ts";
import { diagnosticText } from "./diagnostic-text.ts";

const commonCauses: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\b(?:authentication[_ ]required|authentication failed|unauthenticated|unauthorized|invalid_grant|invalid[_ ]api[_ ]key|no api key|(?:api[_ ]key|access token).{0,40}(?:missing|not configured|invalid|expired)|missing api key|not (?:signed|logged) in|please (?:log|sign) in|login required)\b/i,
    "认证未通过。请检查登录状态或服务配置。",
  ],
  [
    /\b(?:insufficient_quota|insufficient (?:credits|balance|quota)|quota (?:exceeded|exhausted)|(?:out of|no) credits|payment required|billing limit|usage limit reached)\b/i,
    "服务额度不足。请检查账号余额或用量限制。",
  ],
  [
    /\b(?:rate[_ ]limit(?:ed|[_ ]exceeded)?|too many requests|resource_exhausted)\b/i,
    "请求过于频繁。请稍后再试。",
  ],
  [
    /\b(?:model_not_found|unsupported_model|unsupported model|unknown model|model.{0,120}(?:not found|does not exist|is not supported)|could not resolve model name)\b/i,
    "当前模型不可用。请在 AI 工具设置中刷新列表或选择其他模型。",
  ],
  [
    /\b(?:ENOSPC|no space left|disk (?:is )?full)\b/i,
    "可用磁盘空间不足，请清理后重试。",
  ],
  [
    /\b(?:spawn|execFile|executable).{0,220}\bENOENT\b|\b(?:command not found|executable (?:not found|does not exist)|application bundle was not found)\b/i,
    "未找到要启动的程序。请检查安装位置或可执行文件路径。",
  ],
  [
    /\b(?:ENOENT|no such file or directory|file not found|ERR_FILE_NOT_FOUND)\b/i,
    "找不到文件或目录。请确认它仍在原来的位置。",
  ],
  [
    /\b(?:EACCES|EPERM|permission denied|access is denied|operation not permitted)\b/i,
    "当前操作缺少所需权限。请检查访问权限后再继续。",
  ],
  [
    /\b(?:timeout|timed out|ETIMEDOUT|DEADLINE_EXCEEDED|ERR_TIMED_OUT)\b/i,
    "等待超时。请先确认刚才的操作是否已生效。",
  ],
  [
    /\bserialization error:\s*missing field\s*[`'"]?(?:input|output)_tokens_details\b/i,
    "模型服务返回的用量数据不完整，本轮未正常结束。",
  ],
  [
    /\b(?:EPIPE|ECONNRESET|EAI_AGAIN|ENOTFOUND|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|network error|network request failed|fetch failed|socket hang up)\b/i,
    "连接中断。请检查网络或服务状态后再继续。",
  ],
  [
    /\b(?:ECONNREFUSED|ERR_CONNECTION_REFUSED|connection refused)\b/i,
    "无法连接服务。请确认服务正在运行，地址和端口正确。",
  ],
  [
    /\b(?:service unavailable|temporarily overloaded|overloaded_error|server overloaded|bad gateway|upstream gateway error|gateway timeout)\b/i,
    "服务暂时不可用。请稍后再试。",
  ],
];

const httpStatusCauses: Readonly<Record<string, string>> = {
  "401": "服务未通过身份验证。请检查登录或服务配置。",
  "402": "服务额度不足。请检查账号余额或用量限制。",
  "403": "服务拒绝访问。请检查账号权限或服务配置。",
  "429": "请求过于频繁。请稍后再试。",
  "500": "服务暂时不可用。请稍后再试。",
  "502": "服务暂时不可用。请稍后再试。",
  "503": "服务暂时不可用。请稍后再试。",
  "504": "等待超时。请先确认刚才的操作是否已生效。",
  "524": "等待超时。请先确认刚才的操作是否已生效。",
};

export function presentError(
  error: string | null | undefined,
  locale: AppLocale,
  options: { detail?: string; fallback?: string } = {},
): { text: string; detail?: string } {
  const clean = diagnosticText(error ?? "").trim();
  if (!clean) return { text: "" };
  const original = options.detail
    ? diagnosticText(options.detail).trim() || clean
    : clean;
  const localize = (source: string) => translateAppText(source, locale);
  const show = (source: string) => ({
    text: localize(source),
    ...(original !== source
      ? {
          detail:
            original.length > 6000 ? original.slice(0, 6000) + "\n…" : original,
        }
      : {}),
  });

  const line = clean.split(/\r?\n/, 1)[0].trim();
  // A known summary may precede a raw native error on the same line in old records.
  const sentence = line.match(/^[^。]{2,140}。(?=\s*[A-Za-z])/)?.[0];
  const authored = [line, sentence].find(
    (source) =>
      source &&
      source.length <= 240 &&
      translateAppText(source, "en") !== source,
  );
  if (authored) return show(authored);

  const cause = commonCauses.find(([pattern]) => pattern.test(clean))?.[1];
  const code =
    clean.match(
      /\b(?:HTTP(?:\/[\d.]+)?(?:\s+(?:status|error))?|status(?:[_ ]code)?|error[_ ]code|response(?:[_ ]status)?)["']?\s*[:=]?\s*["']?([45]\d\d)\b/i,
    )?.[1] ?? line.match(/^\[?([45]\d\d)(?:\b|:)/)?.[1];
  const reason = cause ?? (code ? httpStatusCauses[code] : undefined);
  if (reason) return show(reason);
  // A terminated process alone does not imply that a provider connection failed.
  if (
    /\b(?:upstream(?: (?:response|connection|request|stream))? error\s*:\s*terminated|stream disconnected before completion|(?:connection|stream) (?:was )?(?:closed (?:prematurely|unexpectedly)|reset by peer)|disconnect\/reset before headers)\b/i.test(
      clean,
    )
  )
    return show("连接中断。请检查网络或服务状态后再继续。");

  // Keep meaningful SelfMe guidance in its source language even for older records.
  if (
    locale === "zh-CN" &&
    /^[^{}]{1,180}[。！？]$/.test(line) &&
    /[\u3400-\u9fff]/.test(line)
  )
    return show(line);
  return show(
    options.fallback ?? "这次操作未能完成。可以查看原始错误了解原因。",
  );
}
