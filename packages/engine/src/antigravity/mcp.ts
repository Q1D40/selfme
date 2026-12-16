import { SessionMcp } from "../acp/mcp.ts";
export { ACP_QUESTION_TOOL as ANTIGRAVITY_QUESTION_TOOL } from "../acp/mcp.ts";
export class AntigravityMcp extends SessionMcp {
  constructor(
    tools: Record<string, unknown>[],
    call: (name: string, args: unknown) => Promise<unknown>,
  ) {
    super(
      tools,
      call,
      "Antigravity CLI 未加载本次会话的 SelfMe 工具，请检查本机 MCP 策略后重试。",
    );
  }
}
