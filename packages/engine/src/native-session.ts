import {
  agentToolName,
  type AgentToolId,
} from "../../contracts/src/ui-services.ts";

export class NativeSessionUnavailable extends Error {
  constructor(
    readonly toolId: AgentToolId,
    readonly threadId: string,
    readonly detail: string,
  ) {
    super(
      `${agentToolName(toolId)} 本机已找不到这段原生会话。SelfMe 中的对话与项目记录仍然保留，可重新接续。`,
    );
    this.name = "NativeSessionUnavailable";
  }
}
