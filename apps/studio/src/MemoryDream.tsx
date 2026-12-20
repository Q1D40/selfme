import { ErrorNotice } from "./ErrorNotice.tsx";
import { useEffect, useId, useRef, useState } from "react";
import type { MemoryDreamView } from "../../../packages/contracts/src/memory-dream.ts";
import { agentToolName } from "../../../packages/contracts/src/ui-services.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { useAppClient } from "./runtime.tsx";
import { useT, useLocale } from "./localization.tsx";
import { formatAppDate } from "../../../packages/contracts/src/localization.ts";
import "./memory-dream.css";

function useDreamActions(view: MemoryDreamView) {
  const client = useAppClient(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function perform(action: "start" | "pause" | "resume" | boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const reply = await client.send(
        typeof action === "boolean"
          ? {
              type: "memory.dream.configure",
              enabled: action,
              expectedRevision: view.revision,
              commandId: crypto.randomUUID(),
            }
          : {
              type: "memory.dream.control",
              action,
              jobId: action === "start" ? null : (view.job?.id ?? null),
              projectId: action === "start" ? (view.project?.id ?? null) : null,
              commandId: crypto.randomUUID(),
            },
      );
      if (!reply.ok) setError(reply.error);
    } catch {
      setError("暂时未能保存，请重试。");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, perform };
}

export function DreamPreference({
  view,
  includePersonal = false,
}: {
  view?: MemoryDreamView;
  includePersonal?: boolean;
}) {
  if (!view) return null;
  return (
    <DreamPreferenceControl view={view} includePersonal={includePersonal} />
  );
}
function DreamPreferenceControl({
  view,
  includePersonal,
}: {
  view: MemoryDreamView;
  includePersonal: boolean;
}) {
  const tr = useT(),
    { busy, error, perform } = useDreamActions(view);
  return (
    <div className="ui-setting-row dream-preference">
      <div>
        <span className="ui-setting-title">{tr("自动做梦")}</span>
        <p className="ui-hint">
          {includePersonal
            ? tr("空闲时整理项目和个人记忆，使用本机 AI 工具额度。")
            : tr("空闲时整理项目记忆，使用本机 AI 工具额度。")}
        </p>
        {error && (
          <ErrorNotice error={error} className="dream-error" role="alert" />
        )}
      </div>
      <button
        type="button"
        className="ui-switch"
        role="switch"
        aria-label={tr("自动做梦")}
        aria-checked={view.enabled}
        disabled={busy}
        onClick={() => void perform(!view.enabled)}
      />
    </div>
  );
}

export function MemoryDream({ view }: { view?: MemoryDreamView }) {
  if (!view) return null;
  return <MemoryDreamControl view={view} />;
}
function MemoryDreamControl({ view }: { view: MemoryDreamView }) {
  const locale = useLocale();
  const tr = useT(),
    root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLElement>(null),
    id = useId();
  const [open, setOpen] = useState(false),
    [showEffects, setShowEffects] = useState(false);
  const { busy, error, perform } = useDreamActions(view);
  const job =
      view.job ??
      view.history.find((j) => j.projectId === view.project?.id) ??
      null,
    running = job?.status === "running",
    waiting = job?.status === "waiting",
    paused = job?.status === "paused",
    failed = job?.status === "failed",
    complete = job?.status === "completed";
  const title = running
    ? "SelfMe 正在做梦"
    : waiting
      ? "等待空闲"
      : paused
        ? "做梦已暂停"
        : failed
          ? "这次未完成"
          : complete
            ? "这次梦醒了"
            : "让经历成为经验";
  const phase = job
    ? ["reading", "consolidating", "checking"].indexOf(job.phase)
    : -1;
  const counts = job?.effects.reduce(
    (r, e) => {
      r[e.action]++;
      return r;
    },
    { learned: 0, refined: 0, merged: 0, forgotten: 0 },
  ) ?? { learned: 0, refined: 0, merged: 0, forgotten: 0 };
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    panel.current?.focus({ preventScroll: true });
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => setShowEffects(false), [job?.id]);
  return (
    <div
      className="rail-dream-slot"
      ref={root}
      data-dream-state={job?.status ?? "idle"}
    >
      <button
        ref={trigger}
        className="icon-button rail-item dream-trigger"
        aria-label={tr(running ? "SelfMe 正在做梦" : "记忆与做梦")}
        aria-expanded={open}
        aria-controls={id}
        data-tooltip={
          open ? undefined : tr(running ? "SelfMe 正在做梦" : "记忆与做梦")
        }
        data-tooltip-side="right"
        onClick={() => setOpen((v) => !v)}
      >
        <DesignIcon name="moon" />
        {running && <span className="dream-orbit" aria-hidden="true" />}
      </button>
      {open && (
        <section
          ref={panel}
          id={id}
          tabIndex={-1}
          className="dream-popover"
          role="dialog"
          aria-label={tr("记忆与做梦")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
            }
          }}
        >
          <header className="dream-heading">
            <div className="dream-emblem" data-running={running}>
              <DesignIcon name="moon" />
              <span aria-hidden="true" />
            </div>
            <div>
              <h2>{tr(title)}</h2>
              <p>
                {job?.projectName ?? view.project?.name ?? tr("项目记忆")}
                {job ? (
                  <>
                    <span className="dream-separator">·</span>
                    {agentToolName(job.toolId)}
                  </>
                ) : null}
              </p>
            </div>
            <button
              className="icon-button dream-close"
              aria-label={tr("关闭")}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <DesignIcon name="x" />
            </button>
          </header>
          <div className="dream-body">
            {!job && (
              <p className="dream-intro">
                {tr("消化近期工作，串起有关线索，让下一次配合更顺。")}
              </p>
            )}
            {(running || waiting || paused) && (
              <ol className="dream-phases" aria-label={tr("整理进展")}>
                {["回看近期经历", "整合记忆与经验", "核对依据并保存"].map(
                  (label, index) => (
                    <li
                      key={label}
                      data-state={
                        index < phase
                          ? "done"
                          : index === phase
                            ? running
                              ? "active"
                              : "held"
                            : "next"
                      }
                    >
                      <span className="dream-phase-mark">
                        {index < phase ? <DesignIcon name="check" /> : <span />}
                      </span>
                      <div>
                        <span>{tr(label)}</span>
                        {index === phase && (
                          <small>
                            {tr(
                              waiting
                                ? "前台工作优先，空闲后继续"
                                : paused
                                  ? "已保留进度，等待继续"
                                  : [
                                      "读取这次新增的材料",
                                      "提炼关联，保留适用条件",
                                      "复核来源与当前项目版本",
                                    ][index],
                            )}
                          </small>
                        )}
                      </div>
                    </li>
                  ),
                )}
              </ol>
            )}
            {complete && (
              <>
                <p className="dream-intro">
                  {tr(
                    job.personalCount
                      ? "已整理个人偏好，可在设置中管理记忆。"
                      : total
                        ? "有用的经历已融入项目记忆。"
                        : "近期记忆已经清楚，这次无需调整。",
                  )}
                </p>
                {!!total && (
                  <div className="dream-results">
                    {[
                      ["learned", "新经验"],
                      ["refined", "已完善"],
                      ["merged", "已合并"],
                      ["forgotten", "已遗忘"],
                    ]
                      .filter(([key]) => counts[key as keyof typeof counts] > 0)
                      .map(([key, label]) => (
                        <div key={key}>
                          <strong>{counts[key as keyof typeof counts]}</strong>
                          <span>{tr(label)}</span>
                        </div>
                      ))}
                  </div>
                )}
                <p className="dream-completed-note">
                  <DesignIcon name="check" />
                  {tr("已核对来源，原始记录保留")}
                </p>
                {job?.finishedAt && (
                  <time className="dream-finished-at" dateTime={job.finishedAt}>
                    {formatAppDate(job.finishedAt, locale, {
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                )}
              </>
            )}
            {!!job?.reason &&
              !complete &&
              (failed ? (
                <ErrorNotice
                  error={job.reason}
                  className="dream-reason"
                  role="status"
                />
              ) : (
                <p className="dream-reason">{tr(job.reason)}</p>
              ))}
            {complete && !!total && (
              <>
                <button
                  className="dream-details-toggle text-button"
                  aria-expanded={showEffects}
                  onClick={() => setShowEffects((v) => !v)}
                >
                  <DesignIcon
                    name="chevron-right"
                    className={showEffects ? "is-open" : ""}
                  />
                  {tr("看看这次整理")}
                </button>
                {showEffects && (
                  <ul className="dream-effects">
                    {job.effects.map((effect, i) => (
                      <li key={i}>
                        <DesignIcon
                          name={
                            effect.action === "forgotten"
                              ? "history"
                              : effect.action === "merged"
                                ? "layers"
                                : "book"
                          }
                        />
                        <span>{effect.topic}</span>
                        <small>
                          {tr(
                            {
                              learned: "新经验",
                              refined: "已完善",
                              merged: "已合并",
                              forgotten: "已遗忘",
                            }[effect.action],
                          )}
                        </small>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {!job && view.blockedReason && (
              <p className="dream-reason">{tr(view.blockedReason)}</p>
            )}
            {job &&
              !running &&
              view.blockedReason &&
              view.blockedReason !== job.reason && (
                <p className="dream-reason">{tr(view.blockedReason)}</p>
              )}
            {error && (
              <ErrorNotice error={error} role="alert" className="dream-error" />
            )}
            <div className="dream-actions">
              <span className="dream-budget-note">
                <DesignIcon name="moon" />
                {tr("空闲时，慢慢整理")}
              </span>
              <button
                className="ui-button ui-button--ghost ui-button--small"
                disabled={
                  busy ||
                  (!running && !paused && !waiting && !!view.blockedReason) ||
                  ((paused || waiting) && !!view.blockedReason)
                }
                onClick={() =>
                  void perform(
                    running ? "pause" : paused || waiting ? "resume" : "start",
                  )
                }
              >
                <DesignIcon name={running ? "pause" : "play"} />
                {tr(running ? "暂停" : paused || waiting ? "继续" : "现在整理")}
              </button>
            </div>
          </div>
          <footer className="dream-footer">
            <div>
              <span>{tr("自动做梦")}</span>
              <small>{tr("使用本机 AI 工具额度")}</small>
            </div>
            <button
              className="ui-switch"
              role="switch"
              aria-label={tr("自动做梦")}
              aria-checked={view.enabled}
              disabled={busy}
              onClick={() => void perform(!view.enabled)}
            />
          </footer>
        </section>
      )}
    </div>
  );
}
