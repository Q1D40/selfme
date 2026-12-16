import { nativeConsent, computerConsentCopy } from "./computer-consent.ts";
import { agentToolName } from "../../contracts/src/ui-services.ts";
import { approvalPresentation } from "../../contracts/src/approval.ts";
import { approvalContext } from "../../contracts/src/approval-context.ts";
import { randomUUID } from "node:crypto";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type {
  PendingPrompt,
  PermissionMode,
  Run,
  WorkItem,
} from "../../contracts/src/contracts.ts";
import { formFields } from "../../contracts/src/elicitation.ts";
import type { ServerRequest } from "./codex/rpc.ts";
import { commandLabel, compact, itemDetails, toolLabel } from "./progress.ts";

interface ApprovalChoice {
  kind: "once" | "session" | "persistent" | "decline" | "cancel";
  key: string;
  label: string;
  detail: string;
  rule?: unknown;
  nativeOptionId?: string;
  nativeLabel?: string;
  scopeText?: string;
  native: unknown;
}
export function approvalChoices(
  request: ServerRequest,
  selection?: PermissionMode,
): ApprovalChoice[] {
  const available = Array.isArray(request.params.availableDecisions)
    ? request.params.availableDecisions
    : request.method === "item/fileChange/requestApproval"
      ? ["accept", "acceptForSession", "decline", "cancel"]
      : ["accept", "decline", "cancel"];
  const choices = available.flatMap<ApprovalChoice>((native, index) => {
    const key = String(index);
    if (native && typeof native === "object" && "nativeApproval" in native) {
      const value = (
        native as {
          nativeApproval: {
            label: string;
            detail: string;
            kind: ApprovalChoice["kind"];
            id: string;
            nativeOptionId?: string;
            nativeLabel?: string;
            scopeText?: string;
          };
        }
      ).nativeApproval;
      if (
        typeof value.id === "string" &&
        typeof value.label === "string" &&
        ["once", "session", "persistent", "decline", "cancel"].includes(
          value.kind,
        )
      )
        return [
          {
            key,
            ...approvalPresentation(
              {
                kind: value.kind,
                label: value.label,
                detail: value.detail,
                nativeOptionId: value.id,
                nativeLabel: value.nativeLabel,
                scopeText: value.scopeText,
              },
              String(request.params.source || ""),
            ),
            ...(value.kind === "persistent"
              ? {
                  rule: {
                    optionId: value.id,
                    scope: value.nativeLabel || value.detail,
                  },
                }
              : {}),
            native,
          },
        ];
      return [];
    }
    if (native === "accept")
      return [
        {
          key,
          kind: "once" as const,
          label: "仅本次",
          detail: "仅同意当前请求。",
          native,
        },
      ];
    if (native === "acceptForSession")
      return [
        {
          key,
          kind: "session" as const,
          label: "本会话",
          detail: "在当前 CLI 会话中按此请求的范围授权。",
          ...(request.params.sessionRules
            ? { rule: request.params.sessionRules }
            : {}),
          native,
        },
      ];
    if (native === "decline")
      return [
        {
          key,
          kind: "decline" as const,
          label: "不允许",
          detail: "拒绝当前请求，让 CLI 调整后续工作。",
          native,
        },
      ];
    if (native === "cancel")
      return [
        {
          key,
          kind: "cancel" as const,
          label: "取消请求",
          detail: "按原生接口取消当前请求。",
          native,
        },
      ];
    if (
      native &&
      typeof native === "object" &&
      "acceptWithExecpolicyAmendment" in native
    ) {
      const amendment = (
        native as {
          acceptWithExecpolicyAmendment: { execpolicy_amendment: unknown };
        }
      ).acceptWithExecpolicyAmendment.execpolicy_amendment;
      return [
        {
          key,
          kind: "persistent" as const,
          label: "记住此命令规则",
          detail: "以后匹配这条命令规则的请求无需重复确认。",
          rule: amendment,
          native,
        },
      ];
    }
    if (
      native &&
      typeof native === "object" &&
      "applyNetworkPolicyAmendment" in native
    ) {
      const amendment = (
        native as {
          applyNetworkPolicyAmendment: { network_policy_amendment: unknown };
        }
      ).applyNetworkPolicyAmendment.network_policy_amendment;
      return [
        {
          key,
          kind: "persistent" as const,
          label: "保存此网络访问规则",
          detail: "以后按下列范围处理网络访问请求。",
          rule: amendment,
          native,
        },
      ];
    }
    return [];
  });
  // Some native plan dialogs offer to change the entire session mode alongside
  // ordinary one-time decisions. Do not turn an action approval into a broader
  // policy than the user chose for this conversation. Keep native indexes intact.
  if (!selection || selection === "inherited" || selection === "full-access")
    return choices;
  return choices.filter((choice) => {
    const id = choice.nativeOptionId;
    if (id === "yolo") return false;
    if (id === "acceptEdits" || id === "allow-edits-session")
      return selection === "auto-edit";
    return true;
  });
}

export function scopedApprovalChoices(request: ServerRequest, run: Run) {
  const snapshot = run.permissionSnapshot;
  // The effective grant for a delegated writer may be narrower than its parent's selection.
  const delegatedReview =
    run.agent?.access === "write" &&
    snapshot?.policy.approvalPolicy === "on-request" &&
    snapshot.policy.approvalsReviewer === "user";
  return approvalChoices(
    request,
    delegatedReview ? "on-request" : snapshot?.selection,
  );
}

export function buildPrompt(
  request: ServerRequest,
  run: Run,
  activeTool?: WorkItem,
): PendingPrompt | null {
  const p = request.params;
  const source = agentToolName(run.toolId ?? run.configuration?.tool);
  const base = {
    id: randomUUID(),
    revision: run.revision,
    turnId: String(p.turnId ?? run.turnId ?? ""),
  };
  if (
    request.method === "item/commandExecution/requestApproval" ||
    request.method === "item/tool/requestApproval"
  ) {
    const network = p.networkApprovalContext as
      { host?: string; protocol?: string } | undefined;
    const choices = scopedApprovalChoices(request, run);
    if (!choices.length) return null;
    const context = approvalContext(p);
    const planReview = choices.some((choice) =>
      choice.nativeOptionId?.startsWith("plan_"),
    );
    return {
      ...base,
      kind: "command",
      title: planReview
        ? "确认执行计划"
        : network
          ? "允许访问这个网络地址？"
          : p.kind === "stdin"
            ? "允许向运行进程发送输入？"
            : context.operation?.kind === "web-read"
              ? "允许读取这个网页？"
              : context.operation?.name === "selfme_web"
                ? "允许查阅公开资料？"
                : context.operation?.name === "selfme_browser"
                  ? "允许使用浏览器？"
                  : "允许执行这项操作？",
      summary: planReview
        ? ""
        : network
          ? `${network.protocol ?? ""} ${network.host ?? ""}`.trim()
          : context.operation?.name === "selfme_web"
            ? context.operation.targets[0] || "搜索或读取公开网页"
            : context.operation?.name === "selfme_browser"
              ? context.operation.targets[0] || "在当前任务中操作网页"
              : compact(p.reason) ||
                compact(p.summary) ||
                commandLabel(context.command, p.commandActions),
      detail: planReview
        ? String(p.detail ?? "")
        : [
            p.reason,
            p.detail,
            typeof p.additionalPermissions === "object" &&
            p.additionalPermissions
              ? JSON.stringify(p.additionalPermissions, null, 2)
              : null,
          ]
            .filter(Boolean)
            .join("\n"),
      source,
      ...context,
      cwd: typeof p.cwd === "string" ? p.cwd : undefined,
      scope: network
        ? "本次请求涉及网络访问。"
        : p.additionalPermissions
          ? "本次请求包含额外访问权限，请展开核对。"
          : undefined,
      options: choices
        .map((c) => (typeof c.native === "string" ? c.native : ""))
        .filter(Boolean),
      choices: choices.map(({ native: _native, ...choice }) => choice),
    };
  }
  if (request.method === "item/fileChange/requestApproval") {
    const choices = scopedApprovalChoices(request, run);
    return {
      ...base,
      kind: "file",
      title: "允许修改这些文件？",
      summary: compact(p.reason) || `${source} 需要获得本次文件修改许可。`,
      detail: typeof p.grantRoot === "string" ? p.grantRoot : "",
      scope: "确认本次原生文件修改请求。",
      source,
      options: choices.map((c) => String(c.native)),
      choices: choices.map(({ native: _native, ...c }) => c),
    };
  }
  if (request.method === "item/permissions/requestApproval")
    return {
      ...base,
      kind: "permissions",
      title: "允许这轮工作使用额外权限？",
      summary: compact(p.reason) || "当前工作需要扩大访问范围。",
      detail: JSON.stringify(p.permissions, null, 2),
      scope: "仅对当前原生执行回合授予请求中列出的权限。",
      source,
      options: ["accept", "decline"],
    };
  if (request.method === "item/tool/requestUserInput") {
    const questions = Array.isArray(p.questions)
      ? (p.questions as Array<Record<string, unknown>>)
      : [];
    return {
      ...base,
      kind: "input",
      blocking: p.isBlocking !== false,
      title: "有几项内容需要你回答",
      detail: "",
      source,
      questions: questions.map((q) => ({
        id: String(q.id),
        question: String(q.question),
        secret: q.isSecret === true,
        ...(q.multiSelect === true ? { multiple: true } : {}),
        options: Array.isArray(q.options)
          ? (q.options as Array<{ label: string; description: string }>)
          : [],
      })),
    };
  }
  if (request.method === "mcpServer/elicitation/request") {
    if (p.mode === "openai/userVerification") return null;
    const schema =
      p.requestedSchema && typeof p.requestedSchema === "object"
        ? (p.requestedSchema as Record<string, unknown>)
        : undefined;
    if (!schema && typeof p.url !== "string") return null;
    if (schema && !formFields(schema)) return null;
    const desktop = nativeConsent(request);
    if (desktop && source === "DeepSeek Harness" && schema && !p.url) {
      const fields = formFields(schema);
      const single = fields?.length === 1 ? fields[0] : undefined;
      if (
        !single?.required ||
        single.name !== desktop.field ||
        single.type !== "string" ||
        single.options?.length !== desktop.choices.length ||
        !desktop.choices.every((c) =>
          single.options?.some((o) => o.value === c.value),
        )
      )
        return null;
      return {
        ...base,
        kind: "elicitation",
        source,
        ...computerConsentCopy(desktop, run.executionLocale ?? "zh-CN"),
        detail: [single.title, p.message].filter(Boolean).join("\n\n"),
        operation: {
          kind: "tool",
          name: desktop.field,
          targets: desktop.target ? [desktop.target] : [],
        },
        schema,
        computerChoices: desktop.choices.map(({ value, label }) => ({
          value,
          label,
        })),
      };
    }
    const details = itemDetails(activeTool);
    const args = details.arguments as Record<string, unknown> | undefined;
    const matches = details.server === p.serverName;
    const friendly = toolLabel(p.serverName);
    const nativeSource =
      (p.selfmeAgentSource === "minimax" && source === "MiniMax Code") ||
      (p.selfmeAgentSource === "antigravity" && source === "Antigravity CLI")
        ? source
        : "";
    const message =
      p.selfmeAgentSource === "antigravity" &&
      p.message === "The agent has a question."
        ? ""
        : p.message;
    return {
      ...base,
      kind: "elicitation",
      title:
        p.serverName === "cua_repl"
          ? "界面操作需要你确认"
          : p.mode === "url"
            ? "外部工具需要完成页面操作"
            : nativeSource
              ? "需要补充信息"
              : "外部工具有一项请求",
      summary: matches
        ? compact(args?.title) || compact(message, 240)
        : compact(message, 240),
      detail: [
        message,
        p.serverName ? `工具来源：${String(p.serverName)}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      source: nativeSource || friendly,
      ...(p.serverName === "cua_repl"
        ? {
            operation: { kind: "tool", name: "cua_repl", targets: [] } as const,
          }
        : {}),
      schema,
      url:
        typeof p.url === "string" && /^https?:\/\//.test(p.url)
          ? p.url
          : undefined,
      scope:
        p.mode === "url" ? "打开工具提供的页面，完成后返回继续。" : undefined,
      options: ["accept", "decline", "cancel"],
    };
  }
  return null;
}

export function validatePromptContent(
  schema: Record<string, unknown>,
  content: Record<string, unknown>,
): void {
  if (JSON.stringify(schema).length > 64000)
    throw new Error("工具请求的表单过大，暂时无法处理。");
  const validator = String(schema.$schema ?? "").includes("2020-12")
    ? new Ajv2020({ strict: false, ownProperties: true })
    : new Ajv({ strict: false, ownProperties: true });
  addFormats(validator);
  let validate;
  try {
    validate = validator.compile(schema);
  } catch {
    throw new Error("工具提供的表单规则无法验证，请取消这项请求后调整。");
  }
  if (!validate(content)) {
    const error = validate.errors?.[0];
    const field =
      error?.instancePath ||
      (error?.params as { missingProperty?: string })?.missingProperty ||
      "当前表单";
    throw new Error(`请检查 ${field}，回答不符合工具请求的格式或范围。`);
  }
}
