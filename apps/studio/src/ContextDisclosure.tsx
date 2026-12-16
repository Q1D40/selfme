import { useT } from "./localization.tsx";
import { useId, useState } from "react";
import type {
  ContextSource,
  ProjectContextDecision,
  ProjectContextRecord,
} from "../../../packages/contracts/src/contracts.ts";
import { Icon } from "./components.tsx";

const expandedDisclosures = new Map<string, boolean>();
const selectedOptions = new Map<string, string>();

function recordLabel(record: ProjectContextRecord) {
  if (record.state === "retired")
    return record.retirement?.cause === "dependency" ? "待复核" : "已停用";
  if (record.memoryStatus === "superseded") return "历史版本";
  if (record.memoryStatus === "outdated") return "待复核";
  if (record.kind === "decision" && record.state === "active") return "已确认";
  if (record.kind === "question" || record.state === "open") return "待确定";
  if (record.kind === "proposal" || record.state === "tentative")
    return "待讨论";
  if (record.kind === "experience") return "经验参考";
  return "观察结果";
}

function recordPriority(record: ProjectContextRecord): number {
  if (record.kind === "decision") return 0;
  if (record.kind === "finding") return 1;
  return 2;
}

function recordScope(
  record: ProjectContextRecord,
  scope: "project" | "conversation" | undefined,
) {
  if (scope === "conversation" || record.scope === "conversation")
    return "仅本对话";
  if (scope === "project") return "项目内共享";
}

function ContextSourceActions({
  source,
  deleted,
  decision,
  onSource,
}: {
  source: ContextSource;
  deleted: boolean;
  decision: boolean;
  onSource: (source: ContextSource) => void;
}) {
  const tr = useT();
  const quoteId = useId();
  const [expanded, setExpanded] = useState(deleted);
  return (
    <>
      <div className="context-record-source">
        {deleted ? (
          <span className="context-source-status">{tr("来源对话已删除")}</span>
        ) : (
          <button
            type="button"
            className="text-button"
            onClick={() => onSource(source)}
          >
            <Icon name="link" />
            {tr(decision ? "查看决定" : "查看出处")}
          </button>
        )}
        {source.quote && (
          <button
            type="button"
            className="text-button"
            aria-controls={quoteId}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <Icon name="chevron" />
            {tr("原文引用")}
          </button>
        )}
      </div>
      {source.quote && (
        <blockquote id={quoteId} hidden={!expanded} className="context-quote">
          {source.quote}
        </blockquote>
      )}
    </>
  );
}

export function ContextDisclosure({
  variant = "background",
  scope,
  records,
  previous = [],
  currentRecords = [],
  notice,
  onSource,
  deletedSourceRunIds,
  cacheKey,
}: {
  variant?: "background" | "update";
  scope?: "project" | "conversation";
  records: ProjectContextRecord[];
  previous?: ProjectContextRecord[];
  currentRecords?: ProjectContextRecord[];
  notice?: string;
  onSource: (source: ContextSource) => void;
  deletedSourceRunIds?: readonly string[];
  cacheKey?: string;
}) {
  const tr = useT();
  const generatedKey = useId();
  const identity = cacheKey ?? generatedKey;
  const [expanded, setExpanded] = useState(
    () => expandedDisclosures.get(identity) ?? false,
  );
  if (!records.length && !notice) return null;
  const ordered = [...records].sort(
    (left, right) => recordPriority(left) - recordPriority(right),
  );
  const important =
    variant === "update" &&
    ordered.find(
      (record) =>
        record.state === "retired" ||
        record.memoryStatus === "outdated" ||
        (record.state === "active" && recordPriority(record) < 2),
    );
  const preview = important
    ? recordLabel(important) === "待复核"
      ? tr("「{0}」待复核", important.topic)
      : important.state === "retired"
        ? tr("「{0}」已停用", important.topic)
        : important.body.replace(/\s+/gu, " ").trim()
    : "";
  return (
    <details
      className="context-disclosure"
      open={expanded}
      onToggle={(event) => {
        const open = event.currentTarget.open;
        expandedDisclosures.set(identity, open);
        setExpanded(open);
      }}
    >
      <summary>
        <Icon name="chevron" />
        <span className="context-disclosure-title">
          {tr(variant === "update" ? "背景更新" : "本轮背景")}
        </span>
        {preview && (
          <span className="context-disclosure-preview">{preview}</span>
        )}
      </summary>
      <div className="context-records">
        {notice && <p className="context-delivery-note">{tr(notice)}</p>}
        {ordered.map((record) => {
          const before = previous.find((value) => value.id === record.id);
          const current = currentRecords.find(
            (value) => value.id === record.id,
          );
          const stopped =
            record.state === "retired" || current?.state === "retired";
          const historical = !!current && current.version !== record.version;
          const outdated =
            record.memoryStatus === "outdated" ||
            current?.memoryStatus === "outdated";
          const status = stopped
            ? recordLabel(current ?? record)
            : outdated
              ? "待复核"
              : historical
                ? "历史版本"
                : recordLabel(record);
          const reason = stopped
            ? (current?.retirement?.reason ?? record.retirement?.reason)
            : undefined;
          const changed =
            !!before &&
            before.version !== record.version &&
            (before.body !== record.body ||
              before.state !== record.state ||
              before.scope !== record.scope ||
              before.applicability !== record.applicability);
          const sourceDeleted =
            deletedSourceRunIds?.includes(record.source.runId) ?? false;
          const visibility = recordScope(record, scope);
          const oldVisibility = before && recordScope(before, scope);
          return (
            <div
              className="context-record"
              key={`${record.id}/${record.version}`}
            >
              {changed && (
                <div className="context-record-before">
                  <span>
                    {tr("之前 · ")}
                    {tr(recordLabel(before))}
                    {oldVisibility && " · " + tr(oldVisibility)}
                  </span>
                  <p>{before.body}</p>
                  {before.applicability !== record.applicability &&
                    before.applicability && (
                      <p className="context-memory-detail">
                        {tr("适用条件：")}
                        {before.applicability}
                      </p>
                    )}
                </div>
              )}
              <span className="context-record-state">
                {changed ? tr("现在 · ") : ""}
                {tr(status)}
                {visibility && " · " + tr(visibility)}
              </span>
              <p>{record.body}</p>
              {record.applicability && (
                <p className="context-memory-detail">
                  {tr("适用条件：")}
                  {record.applicability}
                </p>
              )}
              {reason && (
                <p className="context-memory-detail">
                  {tr("停止原因：")}
                  {reason}
                </p>
              )}
              <ContextSourceActions
                key={`${record.source.runId}/${record.source.id}/${sourceDeleted}`}
                source={record.source}
                deleted={sourceDeleted}
                decision={
                  record.kind === "decision" &&
                  record.state === "active" &&
                  !stopped &&
                  !historical &&
                  !outdated &&
                  record.source.type === "input"
                }
                onSource={onSource}
              />
            </div>
          );
        })}
      </div>
    </details>
  );
}

export function ContextDecision({
  decision,
  revision,
  busy,
  onResolve,
  onDefer,
  onDiscuss,
}: {
  decision: ProjectContextDecision;
  revision: number;
  busy: boolean;
  onResolve: (optionId: string) => void;
  onDefer: () => void;
  onDiscuss: () => void;
}) {
  const tr = useT();
  const identity = `${decision.id}/${decision.basisProjectRevision}`;
  const [selected, setSelected] = useState(
    () => selectedOptions.get(identity) ?? "",
  );
  const name = useId();
  const stale =
    decision.status === "stale" || decision.basisProjectRevision !== revision;
  const resolved = decision.status === "resolved";
  const choice = decision.options.find((option) => option.id === selected);
  if (resolved) {
    const adopted = decision.options.find(
      (option) => option.id === decision.selectedOptionId,
    );
    return (
      <p className="context-choice-result">
        <Icon name="check" />
        {tr("约定已确认")}
        {adopted ? `：${adopted.label}` : ""}
      </p>
    );
  }
  return (
    <section className="context-decision" aria-label={tr("项目约定的待定选择")}>
      <h3>{decision.title}</h3>
      {stale ? (
        <>
          <p className="quiet-copy">
            {tr("这项选择的依据或对话内容已变化，需要按最新信息重新核对。")}
          </p>
          <button className="text-button" onClick={onDiscuss}>
            <Icon name="message" />
            {tr("继续讨论")}
          </button>
        </>
      ) : (
        <>
          {decision.status === "deferred" && (
            <p className="context-choice-note">
              {tr("已暂缓，项目约定尚未改变。可以继续讨论，也可以在这里选择。")}
            </p>
          )}
          <fieldset disabled={busy}>
            <legend className="sr-only">{tr("处理方式")}</legend>
            {decision.options.map((option) => (
              <label className="decision-option" key={option.id}>
                <input
                  type="radio"
                  name={name}
                  value={option.id}
                  checked={selected === option.id}
                  onChange={() => {
                    selectedOptions.set(identity, option.id);
                    setSelected(option.id);
                  }}
                />
                <span>
                  <strong>{option.label}</strong>
                  <small>{option.description}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="context-choice-actions">
            <button
              className="ui-button ui-button--primary"
              disabled={busy || !choice}
              onClick={() => choice && onResolve(choice.id)}
            >
              {tr("按此处理")}
            </button>
            {decision.status === "pending" && (
              <button className="text-button" disabled={busy} onClick={onDefer}>
                {tr("暂缓")}
              </button>
            )}
            <button className="text-button" onClick={onDiscuss}>
              <Icon name="message" />
              {tr("补充想法")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
