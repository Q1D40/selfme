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
