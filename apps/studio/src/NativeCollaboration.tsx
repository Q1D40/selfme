import { useState, type ReactNode } from "react";
import type { WorkItem } from "../../../packages/contracts/src/contracts.ts";
import { ActivityDisclosure } from "./ActivityDisclosure.tsx";
import {
  activityAction,
  activityDuration,
  activityRawText,
} from "./conversation-activity-model.ts";
import { nativeCollaboration } from "./native-collaboration-model.ts";
import { sourceAnchor, type SourceLocation } from "./source-navigation.ts";
import { useT } from "./localization.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";

const statusLabels: Record<string, string> = {
  inProgress: "进行中",
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
  cancelled: "已取消",
  canceled: "已取消",
  paused: "已暂停",
  unconfirmed: "状态待确认",
  unknown: "状态待确认",
};

/** Observe native tasks without presenting SelfMe controls as controls over CLI-owned agents. */
export function NativeCollaboration({
  conversationId,
  groupId,
  items,
  status,
  origin,
  sourceTarget,
  renderRecord,
  fullOutputs,
  onRead,
}: {
  conversationId: string;
  groupId: string;
  items: readonly WorkItem[];
  status?: string;
  origin?: string;
  sourceTarget?: SourceLocation | null;
  renderRecord: (item: WorkItem) => ReactNode;
  fullOutputs?: Record<string, WorkItem>;
  onRead?: (item: WorkItem) => Promise<void> | void;
}) {
  const tr = useT();
  const [reading, setReading] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const visible = items.map((item) => {
    const full = fullOutputs?.[item.runId + "/" + item.id];
    return full && full.totalLength === item.totalLength
      ? { ...item, text: full.text, truncated: false }
      : item;
  });
  const { tasks, coordination } = nativeCollaboration(visible, status);
  async function read(item: WorkItem, key: string) {
    setReading((previous) => ({ ...previous, [key]: true }));
    setErrors((previous) => ({ ...previous, [key]: "" }));
    try {
      await onRead?.(item);
    } catch (error) {
      setErrors((previous) => ({
        ...previous,
        [key]: error instanceof Error ? error.message : "读取失败，请重试。",
      }));
    } finally {
      setReading((previous) => ({ ...previous, [key]: false }));
    }
  }
  const located =
    sourceTarget?.type === "item" &&
    items.some(
      (item) =>
        item.runId === sourceTarget.runId && item.id === sourceTarget.id,
    )
      ? sourceTarget
      : undefined;
  const running = tasks.filter((task) => task.status === "inProgress").length;
  const coordinating = coordination.some(
    (item) => activityAction(item, status, tr).status === "inProgress",
  );
  const completed = tasks.filter((task) => task.status === "completed").length;
  const label = !tasks.length
    ? tr("原生协作记录")
    : running ||
        coordinating ||
        tasks.some((task) =>
          ["unknown", "unconfirmed", "paused"].includes(task.status),
        )
      ? tr("协作进展 · {0} 项工作", tasks.length)
      : tr("协作结果 · {0}/{1} 项完成", completed, tasks.length);
  return (
    <section
      className="conversation-activity-message native-collaboration"
      data-activity-id={groupId}
      data-status={status}
    >
      <ActivityDisclosure
        storageKey={JSON.stringify([conversationId, "group", groupId])}
        className="activity-disclosure native-collaboration-disclosure"
        label={label}
        origin={origin || tr("原生工具")}
        spinner={!!running || coordinating}
        revealRequest={located?.requestId}
      >
        {() => (
          <div className="native-collaboration-body">
            {tasks.map((task, index) => {
              const hit = task.events.some(
                (item) =>
                  item.id === located?.id && item.runId === located.runId,
              );
              const state = tr(statusLabels[task.status] || "状态待确认");
              const elapsed = activityDuration(task.durationMs, tr);
              const truncated = task.events
                .filter((item) => item.truncated)
                .at(-1);
              return (
                <div
                  className={"native-task" + (hit ? " source-message-hit" : "")}
                  key={task.key}
                  data-native-task={task.identity}
                  data-status={task.status}
                >
                  {task.events.map((item) => (
                    <span
                      key={item.id}
                      className="native-task-source"
                      tabIndex={-1}
                      onFocus={(event) =>
                        event.currentTarget.parentElement
                          ?.querySelector<HTMLElement>("summary")
                          ?.focus({ preventScroll: true })
                      }
                      id={sourceAnchor({
                        runId: item.runId,
                        type: "item",
                        id: item.id,
                      })}
                    />
                  ))}
                  <ActivityDisclosure
                    storageKey={JSON.stringify([
                      conversationId,
                      "native-task",
                      task.key,
                    ])}
                    className="activity-disclosure native-task-disclosure"
                    label={task.label || tr("子任务 {0}", index + 1)}
                    spinner={task.status === "inProgress"}
                    icon={
                      task.status === "completed"
                        ? "check-circle"
                        : ["failed", "unconfirmed", "unknown"].includes(
                              task.status,
                            )
                          ? "alert-circle"
                          : task.status === "interrupted" ||
                              task.status === "paused"
                            ? "pause"
                            : "branch"
                    }
                    meta={
                      <>
                        <span>{state}</span>
                        {elapsed && <span>{elapsed}</span>}
                      </>
                    }
                    revealRequest={hit ? located?.requestId : undefined}
                  >
                    {(open) =>
                      open && (
                        <div className="native-task-body">
                          {task.prompt && (
                            <p className="native-task-prompt">{task.prompt}</p>
                          )}
                          {task.result ? (
                            <p className="native-task-result">{task.result}</p>
                          ) : task.status === "completed" ? (
                            <p className="native-task-empty">
                              {tr("原生记录未附结果正文。")}
                            </p>
                          ) : null}
                          {truncated && onRead && (
                            <button
                              type="button"
                              className="text-button"
                              disabled={reading[task.key]}
                              onClick={() => void read(truncated, task.key)}
                            >
                              {tr(
                                reading[task.key]
                                  ? "正在读取…"
                                  : "读取完整输出",
                              )}
                            </button>
                          )}
                          {errors[task.key] && (
                            <ErrorNotice
                              error={errors[task.key]}
                              className="native-task-result"
                              role="alert"
                            />
                          )}
                          <ActivityDisclosure
                            storageKey={JSON.stringify([
                              conversationId,
                              "native-receipts",
                              task.key,
                            ])}
                            className="activity-disclosure activity-raw-details"
                            label={tr("原始记录 · {0} 项", task.events.length)}
                          >
                            {(show) =>
                              show && (
                                <div className="native-task-receipts">
                                  {task.events.map((item) => (
                                    <pre
                                      className="activity-output"
                                      key={item.id}
                                    >
                                      {activityRawText(
                                        item.details
                                          ? (() => {
                                              try {
                                                return JSON.parse(item.details);
                                              } catch {
                                                return item.details;
                                              }
                                            })()
                                          : item.text,
                                      )}
                                    </pre>
                                  ))}
                                </div>
                              )
                            }
                          </ActivityDisclosure>
                        </div>
                      )
                    }
                  </ActivityDisclosure>
                </div>
              );
            })}
            {!!coordination.length && (
              <ActivityDisclosure
                storageKey={JSON.stringify([
                  conversationId,
                  "native-coordination",
                  groupId,
                ])}
                label={tr("协调记录 · {0} 项", coordination.length)}
                className="activity-disclosure native-coordination"
                spinner={coordinating}
                revealRequest={
                  coordination.some(
                    (item) =>
                      item.id === located?.id && item.runId === located.runId,
                  )
                    ? located?.requestId
                    : undefined
                }
              >
                {(open) =>
                  open && (
                    <div className="activity-body">
                      {coordination.map(renderRecord)}
                    </div>
                  )
                }
              </ActivityDisclosure>
            )}
          </div>
        )}
      </ActivityDisclosure>
    </section>
  );
}
