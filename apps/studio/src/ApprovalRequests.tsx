import { ErrorNotice } from "./ErrorNotice.tsx";
import { useRef, useState } from "react";
import type {
  PendingPrompt,
  RendererCommand,
} from "../../../packages/contracts/src/contracts.ts";
import {
  approvalGroups,
  promptApprovalContext,
  webApprovalGroupKey,
} from "../../../packages/contracts/src/approval-context.ts";
import { PromptCard } from "./components.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import { answerWebApprovalBatch } from "./approval-batch.ts";

type Answer = Omit<
  Extract<RendererCommand, { type: "prompt.answer" }>,
  "type" | "runId" | "promptId" | "commandId"
>;
type Props = {
  prompts: PendingPrompt[];
  busy: boolean;
  attribution?: string;
  onAnswer: (prompt: PendingPrompt, value: Answer) => void | Promise<void>;
};

export function isApprovalRequest(prompt: PendingPrompt) {
  return (
    prompt.kind === "command" ||
    prompt.kind === "file" ||
    prompt.kind === "permissions"
  );
}

export type ApprovalSource = Props & { runId: string; title?: string };

/** Each page belongs to one execution. An identical native request ID in another
 * session must never reuse its selection, retry state or answer callback. */
export function ApprovalQueue({ sources }: { sources: ApprovalSource[] }) {
  const tr = useT();
  const [selected, select] = useState("");
  const pages = sources.flatMap((source) => {
    const batches = new Map<string, number>();
    return approvalGroups(source.prompts).map((prompts) => {
      const first = prompts[0];
      const group = webApprovalGroupKey(first);
      const ordinal = group ? (batches.get(group) ?? 0) : 0;
      if (group) batches.set(group, ordinal + 1);
      const key = group
        ? [source.runId, "batch", group, ordinal]
        : [source.runId, "prompt", first.turnId, first.revision, first.id];
      return { source, prompts, key: JSON.stringify(key) };
    });
  });
  const index = Math.max(
    0,
    pages.findIndex((page) => page.key === selected),
  );
  return (
    <>
      {pages.length > 1 && (
        <nav className="approval-pagination" aria-label={tr("待处理的审批")}>
          <span aria-live="polite">
            {tr("审批 {0} / {1}", index + 1, pages.length)}
          </span>
          <button
            type="button"
            className="icon-button"
            disabled={index === 0}
            aria-label={tr("上一项审批")}
            onClick={() => select(pages[index - 1].key)}
          >
            <DesignIcon name="chevron-left" />
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={index === pages.length - 1}
            aria-label={tr("下一项审批")}
            onClick={() => select(pages[index + 1].key)}
          >
            <DesignIcon name="chevron-right" />
          </button>
        </nav>
      )}
      {pages.map(({ source, prompts, key }, i) => (
        <div key={key} hidden={i !== index}>
          {source.title && (
            <p className="agent-task-request-origin">
              <DesignIcon name="branch" />
              {source.title}
            </p>
          )}
          <ApprovalRequests {...source} prompts={prompts} />
        </div>
      ))}
    </>
  );
}

export function ApprovalRequests(props: Props) {
  return (
    <>
      {approvalGroups(props.prompts).map((group, index) =>
        webApprovalGroupKey(group[0]) ? (
          <WebApprovalBatch
            key={`${webApprovalGroupKey(group[0])}:${index}`}
            {...props}
            prompts={group}
          />
        ) : (
          <PromptCard
            key={group[0].id}
            prompt={group[0]}
            attribution={props.attribution}
            busy={props.busy}
            onAnswer={(value) => props.onAnswer(group[0], value)}
          />
        ),
      )}
    </>
  );
}

function WebApprovalBatch({ prompts, busy, onAnswer, attribution }: Props) {
  const tr = useT();
  const [separate, setSeparate] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  if (separate || (prompts.length === 1 && !sending && !error))
    return (
      <>
        {prompts.map((prompt) => (
          <PromptCard
            key={prompt.id}
            prompt={prompt}
            attribution={attribution}
            busy={busy}
            onAnswer={(value) => onAnswer(prompt, value)}
          />
        ))}
      </>
    );
  async function send(allowed: boolean) {
    if (busy || lock.current) return;
    lock.current = true;
    setSending(true);
    setError("");
    try {
      await answerWebApprovalBatch(prompts, allowed, onAnswer);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "许可答复未发送，请重试。",
      );
    } finally {
      lock.current = false;
      setSending(false);
    }
  }
  return (
    <section
      className="activity-approval activity-approval-batch"
      data-status={sending ? "sending" : error ? "failed" : "open"}
      aria-label={tr("网页读取许可")}
    >
      <h3 className="activity-approval-title">
        <DesignIcon name="lock" />
        <span>{tr("允许读取这些网页？")}</span>
      </h3>
      {(attribution || prompts[0].source) && (
        <div
          className="activity-approval-origin"
          data-approval-attribution={attribution}
        >
          {attribution ?? prompts[0].source}
        </div>
      )}
      <p className="activity-approval-reason">
        {tr("仅允许下列当前请求；后续请求仍按原有权限处理。")}
      </p>
      <ul className="activity-approval-targets">
        {prompts.map((prompt) => (
          <li key={prompt.id}>
            <DesignIcon name="globe" />
            <div>
              {promptApprovalContext(prompt).operation!.targets.map(
                (target, i) => (
                  <code key={`${i}:${target}`}>{target}</code>
                ),
              )}
              {prompt.summary && <small>{prompt.summary}</small>}
            </div>
          </li>
        ))}
      </ul>
      {error && (
        <ErrorNotice
          error={error}
          className="activity-approval-error"
          role="alert"
        />
      )}
      <div className="activity-approval-actions">
        <button
          type="button"
          className="text-button activity-approval-batch-separate"
          disabled={busy || sending}
          onClick={() => setSeparate(true)}
        >
          {tr("逐项处理")}
        </button>
        <button
          type="button"
          className="ui-button ui-button--ghost ui-button--small"
          disabled={busy || sending}
          onClick={() => void send(false)}
        >
          {tr("不允许")}
        </button>
        <button
          type="button"
          className="ui-button ui-button--primary ui-button--small"
          disabled={busy || sending}
          onClick={() => void send(true)}
        >
          {sending ? tr("正在发送") : tr("允许本次 {0} 项", prompts.length)}
        </button>
      </div>
    </section>
  );
}
