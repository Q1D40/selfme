import type {
  AgentMessage,
  HarnessAgent,
} from "../../../packages/contracts/src/contracts.ts";
import type { SourceReference } from "./source-navigation.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { publishedOnly, type proposedChanges } from "./collaboration-review.ts";
import { useT, useLocale } from "./localization.tsx";

export function CollaborationDetails({
  task,
  actual,
  changes,
  messages,
  person,
  byId,
  model,
  onSource,
}: {
  task: HarnessAgent;
  actual?: HarnessAgent;
  changes: ReturnType<typeof proposedChanges>;
  messages: AgentMessage[];
  person: (id: string) => string;
  byId: Map<string, HarnessAgent>;
  model?: string;
  onSource?: (source: SourceReference) => void;
}) {
  const en = useLocale() === "en";
  const tr = useT();
  const receipts = actual ? [] : (task.result?.evidence ?? []);
  const limits = [
    ...new Set(
      (actual ? [] : (task.result?.assessments ?? []))
        .map((x) => x.limitations.trim())
        .filter(Boolean),
    ),
  ];
  const prerequisites = task.dependsOn.flatMap((id) => {
    const a = byId.get(id);
    return a ? [a.title] : [];
  });
  const workspace = task.workspace;
  const changed = workspace?.changed ?? [];
  const files =
    workspace?.status === "merged" ? changed : (task.outputFiles ?? []);
  const preserved =
    workspace && ["conflict", "rolledBack"].includes(workspace.status);
  return (
    <>
      {prerequisites.length > 0 && (
        <div className="review-detail-line">
          <span>{tr("前置工作")}</span>
          {prerequisites.join(en ? ", " : "、")}
        </div>
      )}
      {files.length > 0 && (
        <div className="review-detail-line">
          <span>
            {workspace?.status === "merged"
              ? tr("已合入")
              : workspace?.status === "recoveryRequired"
                ? tr("需核对的文件")
                : preserved
                  ? tr("未合入")
                  : tr("计划修改")}
          </span>
          <div>
            {files.map((f) => {
              const item = changes.get(f);
              return changes.size > 1 && item && onSource ? (
                <button
                  key={f}
                  type="button"
                  className="agent-result-source review-file-source"
                  title={tr("定位副本改动")}
                  onClick={() =>
                    onSource({ runId: item.runId, type: "item", id: item.id })
                  }
                >
                  {f}
                </button>
              ) : (
                <code key={f}>{f}</code>
              );
            })}
          </div>
        </div>
      )}
      {messages.length > 0 && (
        <div className="review-exchange">
          {messages.map((m) => {
            const r = publishedOnly(m) ? undefined : m.responseTo;
            const adoption = r?.adoption;
            const repliedTo = messages.some(
              (other) =>
                other.id === r?.messageId &&
                other.text.trim() === r.quote.trim(),
            );
            const verdict =
              adoption === "adopted"
                ? tr("已采纳")
                : adoption === "declined"
                  ? tr("未采纳")
                  : adoption === "deferred"
                    ? tr("暂缓采纳")
                    : r?.decision === "unresolved"
                      ? tr("仍有分歧")
                      : r?.decision === "changed"
                        ? tr("已调整判断")
                        : r?.decision === "maintained"
                          ? tr("保留原判断")
                          : undefined;
            const receipt = publishedOnly(m)
              ? tr("已公开动态，原消息未送达")
              : m.state === "recorded"
                ? tr("仅留存记录")
                : m.state === "acknowledged"
                  ? tr("已读")
                  : m.state === "delivered"
                    ? tr("已送达")
                    : undefined;
            return (
              <div key={m.id} className="review-message">
                <div className="review-message-meta">
                  <strong>{person(m.from)}</strong>
                  <span aria-hidden="true">→</span>
                  <strong>{person(m.to)}</strong>
                  {verdict && (
                    <span
                      className={
                        adoption === "adopted"
                          ? "review-good"
                          : adoption === "deferred" ||
                              r?.decision === "unresolved"
                            ? "review-warn"
                            : ""
                      }
                    >
                      {verdict}
                    </span>
                  )}
                  {receipt && <span className="review-receipt">{receipt}</span>}
                </div>
                {m.intendedRecipientId && (
                  <div className="review-note">
                    {tr("原收件人未收到，已转交{0}。", person(m.to))}
                  </div>
                )}
                {r && !repliedTo && <blockquote>{r.quote}</blockquote>}
                <p>{m.text}</p>
              </div>
            );
          })}
        </div>
      )}
      {receipts.length > 0 && (
        <div className="review-evidence">
          {receipts.map((e, i) => {
            const text = e.quote.trim();
            const content = (
              <>
                <DesignIcon name="link" />
                <span>{text}</span>
                {onSource && (
                  <span className="review-locate">{tr("查看出处")}</span>
                )}
              </>
            );
            return onSource ? (
              <button
                className="review-source"
                type="button"
                aria-label={
                  tr("查看出处") + " " + (i + 1) + " · " + text.slice(0, 100)
                }
                onClick={() => onSource(e)}
                key={i}
              >
                {content}
              </button>
            ) : (
              <div className="review-source" key={i}>
                {content}
              </div>
            );
          })}
        </div>
      )}
      {limits.map((limit) => (
        <p className="review-note" key={limit}>
          {limit}
        </p>
      ))}
      {model && (
        <div className="review-detail-line">
          <span>{tr("本轮模型")}</span>
          {model}
        </div>
      )}
    </>
  );
}
