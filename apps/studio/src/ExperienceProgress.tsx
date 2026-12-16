import { useT, useLocale } from "./localization.tsx";
import { useLayoutEffect, useRef, useState } from "react";
import type {
  RunView,
  WorkItem,
  ExperienceEvidence,
} from "../../../packages/contracts/src/contracts.ts";
import type { ExperienceBinding } from "./experience-bindings.ts";
import {
  experienceProgressRows,
  type ExperienceProgressRow,
} from "./experience-progress.ts";
import { DesignIcon } from "./DesignIcon.tsx";

const preferences = new Map<string, boolean>();
export function ExperienceProgress({
  binding,
  owner,
  items = [],
  readOnly,
  onSource,
}: {
  binding: ExperienceBinding;
  owner?: RunView;
  items?: readonly WorkItem[];
  readOnly: boolean;
  onSource: (source: ExperienceEvidence) => void;
}) {
  const tr = useT();
  const locale = useLocale();
  const rows = experienceProgressRows(
      binding,
      owner ?? {
        id: binding.runId,
        status: ["review", "completed", "deferred"].includes(
          binding.state.status,
        )
          ? "completed"
          : binding.state.status === "paused"
            ? "paused"
            : binding.state.status === "failed"
              ? "failed"
              : "running",
      },
      items,
      tr,
    ),
    current = binding.current && !readOnly;
  const defaultOpen =
    current && ["running", "paused", "failed"].includes(binding.state.status);
  const key = `${binding.runId}:${binding.state.turnId ?? binding.key}:progress`;
  const openDefault = preferences.get(key) ?? defaultOpen;
  const [open, setOpen] = useState(openDefault),
    [earlier, setEarlier] = useState(false);
  const initial = useRef(openDefault);
  useLayoutEffect(() => {
    initial.current = preferences.get(key) ?? defaultOpen;
    setOpen(initial.current);
    setEarlier(false);
  }, [key, defaultOpen]);
  if (!rows.length) return null;
  const recent = rows.filter(
      (row, index) => index >= rows.length - 5 || row.status === "running",
    ),
    visible = earlier ? rows : recent,
    hidden = rows.length - recent.length,
    latestAt = rows
      .map((row) => row.at)
      .filter((at) => Number.isFinite(Date.parse(at)))
      .sort()
      .at(-1);
  function renderRow(row: ExperienceProgressRow) {
    const spinning = row.status === "running" && current;
    return (
      <div
        className="experience-check"
        data-status={row.status}
        aria-current={spinning ? "step" : undefined}
        key={row.id}
        data-progress-item={row.id}
      >
        {spinning ? (
          <span className="ui-spinner" aria-hidden="true" />
        ) : (
          <DesignIcon
            name={
              row.status === "completed" || row.status === "passed"
                ? "check"
                : row.status === "failed"
                  ? "alert-circle"
                  : row.status === "paused"
                    ? "pause"
                    : row.status === "unavailable"
                      ? "minus"
                      : "clock"
            }
          />
        )}
        <div className="experience-check-copy">
          <span>{row.label}</span>
          {row.detail && <small>{row.detail}</small>}
          {row.evidence.map((source, index) => (
            <button
              type="button"
              className="collaboration-link experience-link"
              key={index}
              onClick={() => onSource(source)}
            >
              <DesignIcon name="link" />
              <span>{source.label || tr("查看原始记录")}</span>
            </button>
          ))}
        </div>
        <span className="experience-check-state">
          {row.status === "running" && !current
            ? tr("当时进行中")
            : tr(row.statusLabel)}
        </span>
      </div>
    );
  }
  return (
    <details
      className={`experience-details${defaultOpen ? " experience-progress" : ""}`}
      data-status={binding.state.status}
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next !== initial.current || preferences.has(key))
          preferences.set(key, next);
        setOpen(next);
      }}
    >
      <summary data-reading-anchor>
        <DesignIcon name="chevron-right" />
        <span>{defaultOpen ? tr("检查过程") : tr("查看体验与检查记录")}</span>
        {defaultOpen && (
          <span className="experience-progress-count">
            {binding.state.status === "paused"
              ? tr("已暂停")
              : owner && owner.itemCount > items.length
                ? tr("最近记录")
                : tr("已记录 {0} 项", rows.length)}
          </span>
        )}
      </summary>
      {open && (
        <>
          <div className="experience-checks">
            {hidden > 0 && (
              <button
                type="button"
                className="collaboration-link experience-link"
                onClick={() => setEarlier((value) => !value)}
              >
                <DesignIcon name={earlier ? "chevron-up" : "chevron-down"} />
                <span>
                  {earlier
                    ? tr("收起较早记录")
                    : tr("更早的 {0} 项记录", hidden)}
                </span>
              </button>
            )}
            {visible.map(renderRow)}
          </div>
          {current && latestAt && (
            <p className="experience-progress-updated">
              {tr("最近操作")}{" "}
              <time dateTime={latestAt}>
                {new Date(latestAt).toLocaleTimeString(locale, {
                  hour12: false,
                })}
              </time>
            </p>
          )}
        </>
      )}
    </details>
  );
}
