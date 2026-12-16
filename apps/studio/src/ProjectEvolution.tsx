import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type {
  Project,
  RendererCommand,
  CommandResult,
  EvolutionReceipt,
  RunView,
} from "../../../packages/contracts/src/contracts.ts";
import {
  EVOLUTION_SCOPE,
  evolutionIcon,
  evolutionLabel,
  type EvolutionMode,
  type EvolutionTrigger,
} from "../../../packages/contracts/src/project-evolution.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { captureAppFocus, restoreAppFocus } from "./focus-modality.ts";

const triggerLabels: Record<EvolutionTrigger, string> = {
  enabled: "开启后的首次检查",
  delivery: "有了新的交付",
  files: "项目文件发生变化",
  context: "项目目标或背景已更新",
  change: "发现项目变化",
  manual: "你发起了检查",
  schedule: "到了约定的检查时间",
};

export function EvolutionRound({ owner }: { owner: RunView }) {
  const tr = useT();
  const { evolution, experience } = owner;
  if (evolution?.kind !== "cycle" || !experience) return null;
  return (
    <div
      className="evolution-round"
      id={`evolution-round-${owner.id}`}
      data-reading-anchor=""
    >
      <DesignIcon name="refresh" />
      <div className="evolution-round-copy">
        <strong>
          {evolution.round
            ? tr("持续改进 · 第 {0} 轮", evolution.round)
            : tr("持续改进")}
        </strong>
        <span>
          {evolution.trigger && <>{tr(triggerLabels[evolution.trigger])} · </>}
          {experience.intent
            ? tr("核对现有目标与资料")
            : tr("检查「{0}」", experience.title)}
        </span>
      </div>
      <span className="evolution-round-mode">
        {tr(experience.mode === "automatic" ? "自动改进" : "先确认")}
      </span>
    </div>
  );
}

export function EvolutionStatus({
  project,
  onManage,
}: {
  project: Project;
  onManage: () => void;
}) {
  const tr = useT();
  const e = project.evolution;
  if (!e?.enabled) return null;
  return (
    <button
      id="project-evolution-status"
      type="button"
      className="evolution-status"
      data-status={e.status}
      aria-label={tr("管理持续改进，{0}", tr(evolutionLabel(e)))}
      data-tooltip={tr("持续改进 · {0}", tr(evolutionLabel(e)))}
      onClick={onManage}
    >
      <DesignIcon name={evolutionIcon(e.status)} />
      <span>
        {tr("持续改进 · ")}
        {tr(evolutionLabel(e))}
      </span>
    </button>
  );
}

export function EvolutionOffer({
  disabled,
  onOpen,
  onDismiss,
}: {
  disabled: boolean;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const tr = useT();
  return (
    <article className="assistant-message">
      <div className="evolution-receipt evolution-offer">
        <div className="evolution-receipt-summary">
          <DesignIcon name="refresh" />
          <span>{tr("有新的交付或变化时，可以继续检查这个项目。")}</span>
        </div>
        <div className="experience-actions">
          <button
            type="button"
            className="collaboration-link experience-link"
            onClick={onOpen}
            disabled={disabled}
          >
            <DesignIcon name="settings" />
            <span>{tr("设置持续改进")}</span>
          </button>
          <button
            type="button"
            className="collaboration-link experience-link"
            onClick={onDismiss}
            disabled={disabled}
          >
            {tr("暂不")}
          </button>
        </div>
      </div>
    </article>
  );
}

export function EvolutionResult({
  receipt,
  project,
  busy,
  readOnly,
  onManage,
  onControl,
}: {
  receipt: EvolutionReceipt;
  project: Project;
  busy: boolean;
  readOnly: boolean;
  onManage: () => void;
  onControl: (action: "check" | "resume" | "extend") => void;
}) {
  const tr = useT();
  const e = project.evolution;
  if (!e) return null;
  const current =
    e.receipts.at(-1)?.id === receipt.id && e.enabled && !readOnly;
  const result = receipt.result;
  const summary = result
    ? result.deferred
      ? tr("本轮暂缓处理")
      : result.verified
        ? tr(
            result.implemented ? "已实施并复验 {0} 项" : "已修复并复验 {0} 项",
            result.verified,
          )
        : result.opportunity
          ? tr(
              result.opportunity === "capability"
                ? "发现一项新增机会"
                : "发现一处可简化的流程",
            )
          : result.rechecked
            ? tr("已重新核对 {0} 项问题", result.rechecked)
            : result.suggestions
              ? tr("留下 {0} 条改进建议", result.suggestions)
              : tr("本轮检查完成")
    : tr(
        {
          waiting: "本轮已收尾 · 新的变化到来后继续",
          limit: "本次工作上限已到",
          deferred: "决定已保留",
          paused: "已有进度保留",
          configured: "设置已保存",
          blocked: "需要处理",
          enabled: "持续改进已开启",
        }[receipt.kind],
      );
  const details = result
    ? [
        result.open ? tr("{0} 项已复现问题保留待处理", result.open) : "",
        result.verified && result.suggestions
          ? tr("{0} 条建议已保留", result.suggestions)
          : "",
        result.next === "limit"
          ? tr("已达本次上限，等你决定是否继续。")
          : result.next === "queued"
            ? tr("已记录新的变化，将接着检查。")
            : tr("有新的交付或变化时再检查。"),
      ].filter(Boolean)
    : [];
  return (
    <article
      className="assistant-message"
      id={`evolution-${receipt.id}`}
      data-reading-anchor=""
    >
      {!result && <p>{tr(receipt.text)}</p>}
      <div
        className={`evolution-receipt${result ? " evolution-outcome" : ""}`}
        data-evolution-receipt={receipt.kind}
      >
        <div className="evolution-receipt-summary">
          <DesignIcon
            name={evolutionIcon(
              receipt.kind === "waiting"
                ? "waiting"
                : receipt.kind === "limit"
                  ? "limit"
                  : receipt.kind === "paused"
                    ? "paused"
                    : "checking",
            )}
          />
          <span>{summary}</span>
        </div>
        {!!details.length && (
          <p className="evolution-outcome-detail">{details.join(" · ")}</p>
        )}
        {current && (
          <div className="experience-actions">
            {e.status === "waiting" ? (
              <button
                type="button"
                className="collaboration-link experience-link"
                disabled={busy}
                onClick={() => onControl("check")}
              >
                <DesignIcon name="refresh" />
                <span>{tr("检查一次")}</span>
              </button>
            ) : (
              ["paused", "blocked", "limit"].includes(e.status) && (
                <button
                  type="button"
                  className="collaboration-link experience-link"
                  disabled={busy}
                  onClick={() =>
                    onControl(e.status === "limit" ? "extend" : "resume")
                  }
                >
                  <DesignIcon name="play" />
                  <span>
                    {e.status === "limit" ? tr("继续一轮") : tr("继续")}
                  </span>
                </button>
              )
            )}
            <button
              type="button"
              className="collaboration-link experience-link"
              disabled={busy}
              onClick={onManage}
            >
              <DesignIcon name="settings" />
              <span>{tr("管理持续改进")}</span>
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

export function EvolutionDialog({
  project,
  conversationId,
  requestInputId,
  busy,
  onClose,
  onProgress,
  onCommand,
}: {
  project: Project;
  conversationId?: string;
  requestInputId?: string;
  busy: boolean;
  onClose: () => void;
  onProgress: () => void;
  onCommand: (command: RendererCommand) => Promise<CommandResult | null>;
}) {
  const tr = useT();
  const e = project.evolution,
    enabled = !!e?.enabled,
    readOnly = !!project.archivedAt;
  const [periodic, setPeriodic] = useState(!!e?.schedule?.enabled);
  const [mode, setMode] = useState<EvolutionMode>(e?.mode ?? "confirm"),
    [error, setError] = useState("");
  const ref = useRef<HTMLDialogElement>(null),
    lock = useRef(false),
    titleId = useId(),
    name = useId();
  useLayoutEffect(() => {
    const opener = captureAppFocus(),
      node = ref.current;
    node?.showModal();
    return () => {
      node?.close();
      restoreAppFocus(opener);
    };
  }, []);
  const changed =
    enabled && (mode !== e!.mode || periodic !== !!e!.schedule?.enabled);
  const primary = !enabled
    ? "开启持续改进"
    : changed
      ? "保存设置"
      : e!.status === "limit"
        ? "继续一轮"
        : ["paused", "blocked"].includes(e!.status)
          ? "继续"
          : e!.status === "review"
            ? "查看待确认问题"
            : e!.status === "awaiting-product"
              ? "回到对话"
              : e!.status === "waiting"
                ? "检查一次"
                : "暂停";
  const secondary = enabled
    ? ["waiting", "review", "awaiting-product"].includes(e!.status)
      ? "暂停"
      : "完成"
    : "取消";
  async function send(command: RendererCommand) {
    if (lock.current || busy || readOnly) return;
    lock.current = true;
    setError("");
    try {
      const result = await onCommand(command);
      if (!result) {
        setError("操作未能完成，请重试。");
        return;
      }
      onClose();
      if (
        result.snapshot.projects.find((p) => p.id === project.id)?.evolution
          ?.status === "review"
      )
        onProgress();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      lock.current = false;
    }
  }
  function control(
    action: "pause" | "resume" | "check" | "disable" | "extend",
  ) {
    if (e)
      void send({
        type: "evolution.control",
        projectId: project.id,
        expectedRevision: e.revision,
        action,
        commandId: crypto.randomUUID(),
      });
  }
  function submit() {
    if (!enabled || changed) {
      void send({
        type: "evolution.configure",
        projectId: project.id,
        ...(conversationId ? { conversationId } : {}),
        ...(requestInputId ? { requestInputId } : {}),
        mode,
        periodic,
        ...(e ? { expectedRevision: e.revision } : {}),
        commandId: crypto.randomUUID(),
      });
      return;
    }
    if (primary === "回到对话" || primary === "查看待确认问题") {
      onClose();
      onProgress();
      return;
    }
    control(
      primary === "继续一轮"
        ? "extend"
        : primary === "继续"
          ? "resume"
          : primary === "检查一次"
            ? "check"
            : "pause",
    );
  }
  return (
    <dialog
      id="project-evolution-dialog"
      className="ui-dialog evolution-dialog"
      ref={ref}
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || busy) return;
        const b = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < b.left ||
          event.clientX > b.right ||
          event.clientY < b.top ||
          event.clientY > b.bottom
        )
          onClose();
      }}
    >
      <header className="ui-dialog-header">
        <h2 id={titleId}>{tr("持续改进")}</h2>
        <button
          className="ui-icon-button"
          type="button"
          aria-label={tr("关闭窗口")}
          disabled={busy}
          onClick={onClose}
        >
          <DesignIcon name="x" />
        </button>
      </header>
      <div className="evolution-dialog-body">
        <p className="evolution-dialog-project">{project.name}</p>
        <p className="evolution-dialog-scope">{tr(EVOLUTION_SCOPE)}</p>
        {enabled && (
          <div className="evolution-current">
            <DesignIcon name={evolutionIcon(e!.status)} />
            <div className="evolution-current-copy">
              <strong>{tr(evolutionLabel(e!))}</strong>
              <span>
                {tr(e!.reason) ||
                  (e!.status === "waiting"
                    ? tr("完成一轮后等待变化，需要时可主动再检查。")
                    : tr("进展与需要决定的事项保留在所属对话中。"))}
              </span>
            </div>
            <button
              className="collaboration-link experience-link"
              type="button"
              onClick={() => {
                onClose();
                onProgress();
              }}
            >
              <DesignIcon name="chevron-right" />
              <span>{tr("查看进展")}</span>
            </button>
          </div>
        )}
        <fieldset className="evolution-options">
          <legend>{tr("复现问题后如何处理")}</legend>
          {(
            [
              [
                "confirm",
                "message",
                tr("先确认"),
                tr("复现问题后，由你选择是否修复。"),
              ],
              [
                "automatic",
                "refresh",
                tr("自动改进"),
                tr("自行修复已有范围内的问题，并检查修复结果。"),
              ],
            ] as const
          ).map(([value, icon, label, description]) => (
            <label className="evolution-option" key={value}>
              <DesignIcon name={icon} />
              <span className="evolution-option-copy">
                <strong>{tr(label)}</strong>
                <small>{tr(description)}</small>
              </span>
              <input
                type="radio"
                name={name}
                value={value}
                checked={mode === value}
                disabled={busy || readOnly}
                onChange={() => setMode(value)}
              />
            </label>
          ))}
        </fieldset>
        {enabled && (
          <p className="evolution-mode-note">
            {tr("方式调整用于下一轮，本轮已经取得的授权保持不变。")}
          </p>
        )}
        <details className="evolution-boundaries">
          <summary>
            <DesignIcon name="chevron-right" />
            {tr("运行边界")}
          </summary>
          <p>
            {tr(
              "在交付、产物变化或出现新线索时检查；同一产物与条件不反复检查。",
            )}
          </p>
          <p>{tr("持续费用、删除重要数据和对外发布分别确认。")}</p>
          <p>
            {e?.enabled
              ? tr(
                  "已运行 {0} 轮，本次最多 {1} 轮。达到上限后等你决定是否继续。",
                  e.cycles,
                  e.allowance,
                )
              : tr(
                  "本次最多推进 3 轮，达到上限后先停下。没有值得做的改进时等待变化。",
                )}
          </p>
          <label className="evolution-periodic">
            <input
              type="checkbox"
              checked={periodic}
              disabled={busy || readOnly}
              onChange={(event) => setPeriodic(event.target.checked)}
            />
            {tr("每周检查一次")}
          </label>
          <p>{tr("应用运行时检查，到期错过的检查合并为一次。")}</p>
          <p>
            {tr(
              "新增方向、持续费用、删除重要数据与对外发布，沿用单独的确认和权限要求。",
            )}
          </p>
        </details>
        {error && (
          <ErrorNotice error={error} className="ui-error" role="alert" />
        )}
      </div>
      <footer className="evolution-dialog-footer">
        {enabled && !readOnly && (
          <button
            type="button"
            className="collaboration-link evolution-disable"
            disabled={busy}
            onClick={() => control("disable")}
          >
            {tr("关闭持续改进")}
          </button>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="ui-button ui-button--ghost"
            disabled={busy}
            onClick={() =>
              secondary === "暂停" ? control("pause") : onClose()
            }
          >
            {tr(secondary)}
          </button>
          <button
            type="button"
            className="ui-button ui-button--primary"
            disabled={busy || readOnly}
            onClick={submit}
          >
            {tr(primary)}
          </button>
        </div>
      </footer>
    </dialog>
  );
}
