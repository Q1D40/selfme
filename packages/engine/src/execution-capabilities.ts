import { PERSONAL_MEMORY_TOOL_NAME } from "../../contracts/src/personal-memory.ts";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
import { EVOLUTION_INTENT_TOOL_NAME } from "../../contracts/src/project-evolution.ts";
import { CREATION_TOOL_NAME } from "../../contracts/src/creation-drafts.ts";

/** Adapter support, not a claim about a CLI's entire feature set. Session receipts still verify enforcement. */
export interface ExecutionCapabilities {
  independentSessions: boolean;
  dynamicTools: boolean;
  resume: boolean;
  interrupt: boolean;
  readOnly: {
    mechanism:
      "native-sandbox" | "native-plan" | "tool-allowlist" | "unavailable";
    limitation?: string;
  };
  // An external workspace mode is not evidence of native write confinement.
  workspaceWriteReceipt?: boolean;
  toolOnlySession: boolean;
}
const common = {
  independentSessions: true,
  dynamicTools: true,
  resume: true,
  interrupt: true,
};
export const QWEN_READ_TOOLS = ["Read", "Glob", "Grep", "WebFetch"] as const;
export const READONLY_SELFME_TOOLS = new Set([
  "selfme_browser",
  "selfme_web",
  "selfme_computer",
  "selfme_context_read",
  "selfme_discussions",
  PERSONAL_MEMORY_TOOL_NAME,
  CREATION_TOOL_NAME,
  "selfme_workflow",
  "selfme_release_analysis",
  EVOLUTION_INTENT_TOOL_NAME,
  "selfme_context_source",
  "selfme_context_history",
  "selfme_context_checkpoint",
  "selfme_context_propose",
  "selfme_project_state",
  "selfme_handoff",
  "selfme_present",
  "selfme_agents_delegate",
  "selfme_agents_state",
  "selfme_agent_message",
  "selfme_agent_ack",
  "selfme_agent_result",
  "selfme_capabilities",
  "selfme_capability_read",
  "selfme_github",
  "selfme_tencent_docs",
  "selfme_action_result",
  "selfme_discovery_propose",
  "selfme_experience_state",
  "selfme_experience_report",
  "selfme_outline_state",
  "selfme_outline_source",
  "selfme_outline_report",
  "selfme_outline_check_state",
  "selfme_outline_check_report",
  "selfme_ask_user",
]);
export const executionCapabilities = {
  codex: {
    ...common,
    workspaceWriteReceipt: true,
    readOnly: { mechanism: "native-sandbox" },
    toolOnlySession: true,
  },
  claude: {
    ...common,
    readOnly: { mechanism: "native-plan" },
    toolOnlySession: true,
  },
  antigravity: {
    ...common,
    readOnly: { mechanism: "native-plan" },
    toolOnlySession: false,
  },
  grok: {
    ...common,
    readOnly: { mechanism: "native-plan" },
    toolOnlySession: false,
  },
  qwen: {
    ...common,
    readOnly: {
      mechanism: "tool-allowlist",
      limitation:
        "独立只读会话仅开放 Read、Glob、Grep、WebFetch 与 SelfMe 的只读协作接口；不运行命令、不加载其他 MCP 或磁盘 hooks。",
    },
    toolOnlySession: false,
  },
  kimi: {
    ...common,
    readOnly: { mechanism: "native-plan" },
    toolOnlySession: false,
  },
  minimax: {
    ...common,
    readOnly: { mechanism: "native-plan" },
    toolOnlySession: false,
  },
  dsh: {
    ...common,
    workspaceWriteReceipt: true,
    readOnly: { mechanism: "native-sandbox" },
    toolOnlySession: false,
  },
} as const satisfies Record<AgentToolId, ExecutionCapabilities>;
export const unknownExecutionCapabilities: ExecutionCapabilities = {
  independentSessions: false,
  dynamicTools: false,
  resume: false,
  interrupt: false,
  readOnly: {
    mechanism: "unavailable",
    limitation: "当前适配器未声明已接入的独立只读执行能力。",
  },
  toolOnlySession: false,
};
