import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import { useId, useRef, useState, type ReactNode } from "react";
import type {
  PendingPrompt,
  RendererCommand,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { approvalPresentation } from "../../../packages/contracts/src/approval.ts";
import { promptApprovalContext } from "../../../packages/contracts/src/approval-context.ts";

type Answer = Omit<
  Extract<RendererCommand, { type: "prompt.answer" }>,
  "type" | "runId" | "promptId" | "commandId"
>;
type Choice = NonNullable<PendingPrompt["choices"]>[number];
export function approvalRule(choice?: Choice): string {
  if (choice?.scopeText) return choice.scopeText;
  const value = choice?.rule;
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  if (
    Array.isArray(value) &&
    value.length &&
    value.every((part) => typeof part === "string")
  )
    return value
      .map((part) =>
        /^[A-Za-z0-9_./:@+-]+$/.test(part) ? part : JSON.stringify(part),
      )
      .join(" ");
  try {
    return JSON.stringify(value, null, 2) || "";
  } catch {
    return "";
  }
}

/** Same structure and canonical CSS as the approved workbench permission card. */
export function ApprovalCard({
  prompt,
  busy,
  onAnswer,
  renderPlan,
  attribution,
}: {
  prompt: PendingPrompt;
  busy: boolean;
  onAnswer: (answer: Answer) => void | Promise<void>;
  renderPlan?: (text: string) => ReactNode;
  attribution?: string;
}) {
  const tr = useT();
  const cardId = useId();
  const { operation, command } = promptApprovalContext(prompt);
  const shortCommand =
    !!command && command.length <= 120 && !/[\r\n]/.test(command);
  const detail =
    prompt.detail !== prompt.summary && prompt.detail !== command
      ? prompt.detail
      : "";
  const planReview = !!prompt.choices?.some((c) =>
    c.nativeOptionId?.startsWith("plan_"),
  );
  const offered =
    prompt.choices
      ?.map((choice) => ({
        ...choice,
        ...approvalPresentation(choice, prompt.source),
      }))
      .filter((choice) => !["decline", "cancel"].includes(choice.kind)) ?? [];
  const [selected, setSelected] = useState(
    offered.find((choice) => choice.kind === "once")?.key ?? "",
  );
  const [sending, setSending] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false),
    last = useRef<Answer | null>(null);
  const choice = offered.find((option) => option.key === selected);
  const deny =
    prompt.choices?.find((option) => option.kind === "decline") ??
    prompt.choices?.find((option) => option.kind === "cancel");
  const planExits = planReview
    ? (prompt.choices?.filter((c) => ["decline", "cancel"].includes(c.kind)) ??
      [])
    : [];
  const rule = approvalRule(choice),
    failed = !!error;
  const permitted =
    !prompt.choices || (!!choice && (choice.kind !== "persistent" || !!rule));
  async function send(allowed: boolean, retry = false, decisionKey?: string) {
    if (busy || lock.current || (!retry && allowed && !permitted)) return;
    const answer: Answer =
      retry && last.current
        ? last.current
        : prompt.choices
          ? { decisionKey: decisionKey ?? (allowed ? choice!.key : deny!.key) }
          : { decision: allowed ? "accept" : "decline" };
    lock.current = true;
    last.current = answer;
    setSending(true);
    setError("");
    try {
      await onAnswer(answer);
    } catch (cause) {
      lock.current = false;
      setSending(false);
      setError(
        cause instanceof Error ? cause.message : "许可答复未发送，请重试。",
      );
    }
  }
  return (
    <section
      className="activity-approval"
      data-status={sending ? "sending" : failed ? "failed" : "open"}
      aria-labelledby={cardId}
    >
      <h3 className="activity-approval-title" id={cardId}>
        <DesignIcon name="lock" />
        <span>{tr(prompt.title)}</span>
      </h3>
      {(attribution || prompt.source) && (
        <div
          className="activity-approval-origin"
          data-approval-attribution={attribution}
        >
          {attribution ?? prompt.source}
        </div>
      )}
      {(prompt.summary || prompt.scope) && (
        <p className="activity-approval-reason">
          {prompt.releaseSetup
            ? tr(prompt.summary)
            : prompt.summary || prompt.scope}
        </p>
      )}
      {!planReview && shortCommand && command !== prompt.summary && (
        <pre
          className="activity-approval-command"
          aria-label={tr("请求执行的命令，只读")}
        >
          {command}
        </pre>
      )}
      {!planReview && !!operation?.targets.length && (
        <ul className="activity-approval-targets">
          {operation.targets.map((target, index) => (
            <li key={`${index}:${target}`}>
              <DesignIcon
                name={operation.kind === "web-read" ? "globe" : "file"}
              />
              <code>{target}</code>
            </li>
          ))}
        </ul>
      )}
      {planReview && prompt.detail && (
        <div className="activity-approval-plan">
          {renderPlan ? renderPlan(prompt.detail) : prompt.detail}
        </div>
      )}
      {prompt.releaseSetup ? null : !prompt.choices ||
        (offered.length === 1 &&
          offered[0].kind === "once" &&
          choice?.key === offered[0].key) ? (
        <div className="activity-approval-fixed-scope">
          <div className="activity-approval-fixed-scope-heading">
            <span>{planReview ? tr("继续方式") : tr("许可范围")}</span>
            <strong>
              {planReview
                ? tr(choice?.label)
                : tr(prompt.kind === "permissions" ? "当前执行回合" : "仅本次")}
            </strong>
          </div>
          <p>
            {choice?.detail
              ? tr(choice.detail)
              : tr(
                  prompt.kind === "permissions"
                    ? "仅在这位成员的当前执行回合内授予所列权限。"
                    : "仅允许当前请求列出的操作范围。",
                )}
          </p>
        </div>
      ) : (
        <fieldset className="activity-approval-scopes">
          <legend>
            {planReview ? tr("继续方式") : tr("许可范围")}
            {!choice && !!offered.length && (
              <span className="activity-approval-scope-prompt">
                {tr("请选择")}
              </span>
            )}
          </legend>
          {offered.map((option) => (
            <label
              className="activity-approval-scope"
              key={option.key}
              data-selected={selected === option.key}
            >
              <input
                type="radio"
                name={`approval-scope-${cardId}`}
                value={option.key}
                checked={selected === option.key}
                disabled={busy || sending || failed}
                onChange={() => setSelected(option.key)}
              />
              <span className="activity-approval-scope-copy">
                <strong>
                  {option.kind === "once" && !planReview
                    ? tr("仅本次")
                    : tr(option.label)}
                </strong>
                {option.detail && <small>{tr(option.detail)}</small>}
                {option.scopeText && option.kind !== "once" && (
                  <small
                    className="activity-approval-scope-target"
                    title={option.scopeText}
                  >
                    {tr(option.scopeText)}
                  </small>
                )}
              </span>
            </label>
          ))}
          {!offered.length && (
            <p className="activity-approval-hint">
              {tr("此请求未提供可选的许可范围。")}
            </p>
          )}
        </fieldset>
      )}
      {choice?.kind === "persistent" && (
        <div className="activity-approval-rule">
          <span>
            {rule
              ? choice.nativeLabel !== undefined
                ? tr("此许可按下列原生范围生效")
                : prompt.title.includes("网络") || choice.label.includes("网络")
                  ? tr("仅对匹配下列范围的访问生效")
                  : tr("仅对匹配下列范围的命令生效")
              : tr("尚未取得具体匹配规则，暂不能允许。")}
          </span>
          {rule && (
            <pre tabIndex={0} aria-label={tr("将保存的匹配规则，只读")}>
              {rule}
            </pre>
          )}
        </div>
      )}
      {!planReview && ((command && !shortCommand) || prompt.cwd || detail) && (
        <details className="activity-approval-disclosure">
          <summary>
            <DesignIcon name="chevron-right" />
            <span>{tr("操作详情")}</span>
          </summary>
          <div className="activity-approval-technical">
            {prompt.cwd && (
              <div className="activity-approval-location">
                <DesignIcon name="folder" />
                <code>{prompt.cwd}</code>
              </div>
            )}
            {command && !shortCommand && (
              <pre
                className="activity-approval-command"
                tabIndex={0}
                aria-label={tr("请求执行的命令，只读")}
              >
                {command}
              </pre>
            )}
            {detail && (
              <pre className="activity-approval-command">{detail}</pre>
            )}
          </div>
        </details>
      )}
      {error && (
        <ErrorNotice
          error={error}
          className="activity-approval-error"
          role="alert"
        />
      )}
      <div className="activity-approval-actions">
        <span className="activity-approval-hint">
          {sending
            ? tr("正在提交许可答复。")
            : failed
              ? tr("重试会使用刚才的答复与许可范围。")
              : ""}
        </span>
        {planReview ? (
          planExits.map((exit) => (
            <button
              key={exit.key}
              type="button"
              className="ui-button ui-button--ghost ui-button--small"
              disabled={busy || sending || failed}
              onClick={() => void send(false, false, exit.key)}
            >
              {tr(exit.label)}
            </button>
          ))
        ) : (
          <button
            type="button"
            className="ui-button ui-button--ghost ui-button--small"
            disabled={busy || sending || failed || (!!prompt.choices && !deny)}
            onClick={() => void send(false)}
          >
            {tr(
              prompt.releaseSetup
                ? "暂不安装"
                : deny?.kind === "cancel"
                  ? deny.label
                  : "不允许",
            )}
          </button>
        )}
        <button
          type="button"
          className="ui-button ui-button--primary ui-button--small"
          disabled={busy || sending || (!failed && !permitted)}
          onClick={() => void send(true, failed)}
        >
          {sending
            ? tr("正在发送")
            : failed
              ? tr("重新发送")
              : prompt.releaseSetup
                ? tr("安装并继续")
                : planReview
                  ? tr("继续")
                  : tr("允许")}
        </button>
      </div>
    </section>
  );
}
