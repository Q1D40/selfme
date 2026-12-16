import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import {
  isRunFinished,
  type RunStatus,
} from "../../../packages/contracts/src/contracts.ts";
import type {
  RunningMessageAction,
  RunningMessageState,
} from "./running-message-routing.ts";
import "./running-message-receipt.css";

export function RunningMessageReceipt({
  status,
  permissionChanged,
  waiting,
  taskStatus,
  paused,
  canJoin,
  canStart,
  onAction,
}: {
  status?: RunningMessageState;
  permissionChanged?: boolean;
  waiting: boolean;
  taskStatus: RunStatus;
  paused: boolean;
  canJoin: boolean;
  canStart: boolean;
  onAction?: (action: RunningMessageAction) => void;
}) {
  const tr = useT();
  if (!status)
    return waiting && taskStatus !== "ended" ? (
      <small>{tr("已收到，等待接入")}</small>
    ) : null;
  if (status === "adjustment-delivered" && isRunFinished(taskStatus))
    return null;

  const labels: Record<RunningMessageState, string> = {
    queued: "已排队",
    "queue-blocked": permissionChanged ? "权限已变化，等待确认" : "等待开始",
    "adjustment-waiting": paused ? "继续后接入当前任务" : "等待接入当前任务",
    "adjustment-sending": "正在接入当前任务",
    "adjustment-unconfirmed": "未确认是否送达",
    "adjustment-ended": "任务已结束，未送达",
    "adjustment-delivered": "已送达当前任务",
  };
  return (
    <div className="running-message-receipt">
      <span role="status">{tr(labels[status])}</span>
      {status === "queued" && canJoin && onAction && (
        <button
          type="button"
          className="collaboration-link running-message-action"
          onClick={() => onAction("join")}
        >
          {tr("加入当前任务")}
        </button>
      )}
      {status === "queue-blocked" && canStart && onAction && (
        <button
          type="button"
          className="collaboration-link running-message-action"
          onClick={() => onAction("start")}
        >
          {tr("开始任务")}
        </button>
      )}
      {(status === "queued" || status === "queue-blocked") && onAction && (
        <button
          type="button"
          className="icon-button running-message-cancel"
          aria-label={tr("取消排队")}
          data-tooltip={tr("取消排队")}
          onClick={() => onAction("cancel")}
        >
          <DesignIcon name="x" />
        </button>
      )}
      {status === "adjustment-waiting" && onAction && (
        <button
          type="button"
          className="collaboration-link running-message-action"
          onClick={() => onAction("requeue")}
        >
          {tr("改回排队")}
        </button>
      )}
    </div>
  );
}
