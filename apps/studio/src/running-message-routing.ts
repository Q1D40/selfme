import type {
  CommandResult,
  DesktopAPI,
  RendererCommand,
  Reply,
  RunningMessageAction,
  RunningMessageDraft,
  RunningMessageState,
} from "../../../packages/contracts/src/contracts.ts";

export type { RunningMessageAction, RunningMessageDraft, RunningMessageState };

export function runningMessageLabel(
  status: RunningMessageState,
  paused: boolean,
  permissionChanged?: boolean,
) {
  const labels: Record<RunningMessageState, string> = {
    queued: "已排队",
    "queue-blocked": permissionChanged ? "权限已变化，等待确认" : "等待开始",
    "adjustment-waiting": paused ? "继续后接入当前任务" : "等待接入当前任务",
    "adjustment-sending": "正在接入当前任务",
    "adjustment-unconfirmed": "未确认是否送达",
    "adjustment-ended": "任务已结束，未送达",
    "adjustment-delivered": "已送达当前任务",
  };
  return labels[status];
}

export interface RunningMessageRouting {
  send(
    command: Extract<RendererCommand, { type: "conversation.message" }>,
    afterRunId: string,
    draft: RunningMessageDraft,
  ): Promise<Reply<CommandResult>>;
  state?(inputId: string): RunningMessageState | undefined;
  change(
    runId: string,
    inputId: string,
    action: RunningMessageAction,
  ): Promise<Reply<CommandResult>>;
}

export function createDesktopMessageRouting(
  client: DesktopAPI,
): RunningMessageRouting {
  return {
    send(command, afterRunId, draft) {
      return client.send({
        type: "conversation.message.queue",
        conversationId: command.conversationId,
        commandId: command.commandId,
        text: command.text,
        afterRunId,
        draft,
      });
    },
    change(runId, inputId, action) {
      return client.send({
        type: "conversation.message.route",
        commandId: crypto.randomUUID(),
        runId,
        inputId,
        action,
      });
    },
  };
}
