import type { Reply } from "./contracts.ts";

export interface SoftwareUpdateView {
  revision?: number;
  currentVersion?: string;
  status:
    | "idle"
    | "checking"
    | "current"
    | "available"
    | "downloading"
    | "ready"
    | "unpublished"
    | "installing"
    | "install-error"
    | "check-error"
    | "download-error";
  manual?: boolean;
  autoDownload: boolean;
  version: string;
  publishedAt: string;
  summary: string;
  notes: string;
  progress: number;
  sizeMB: number;
  transferred?: number;
  total?: number;
  error: string;
  errorDetail?: string;
}
export interface SoftwareUpdateClient {
  read(): SoftwareUpdateView;
  onChange(listener: (view: SoftwareUpdateView) => void): () => void;
  action(
    action: "check" | "download" | "cancel" | "restart" | "auto-download",
    enabled?: boolean,
  ): Promise<Reply<null>>;
}
export interface ToolModelChoice {
  value: string;
  label: string;
  effortLabel?: string;
  efforts?: Array<{ value: string; label: string; description?: string }>;
  speeds?: Array<{ value: string; label: string; description?: string }>;
  default?: boolean;
  source?: "catalog";
  aliases?: string[];
}
export interface ToolDefaults {
  model: string;
  effort: string;
  speed: string;
}
export const AGENT_TOOL_IDS = [
  "codex",
  "claude",
  "antigravity",
  "grok",
  "qwen",
  "kimi",
  "minimax",
  "dsh",
] as const;
export type AgentToolId = (typeof AGENT_TOOL_IDS)[number];
export function isAgentToolId(value: unknown): value is AgentToolId {
  return AGENT_TOOL_IDS.includes(value as AgentToolId);
}
export const supportsAcknowledgedInterjection = (tool: AgentToolId) =>
  ["codex", "antigravity", "grok", "minimax", "dsh"].includes(tool);

export function agentToolName(
  value?: AgentToolId,
):
  | "Codex"
  | "Claude Code"
  | "Antigravity CLI"
  | "Grok Build"
  | "Qwen Code"
  | "Kimi Code"
  | "MiniMax Code"
  | "DeepSeek Harness" {
  return value === "dsh"
    ? "DeepSeek Harness"
    : value === "claude"
      ? "Claude Code"
      : value === "antigravity"
        ? "Antigravity CLI"
        : value === "grok"
          ? "Grok Build"
          : value === "qwen"
            ? "Qwen Code"
            : value === "minimax"
              ? "MiniMax Code"
              : value === "kimi"
                ? "Kimi Code"
                : "Codex";
}
export function nativeThreadTool(id?: unknown): AgentToolId {
  return typeof id === "string" && id.startsWith("dsh:")
    ? "dsh"
    : typeof id === "string" && id.startsWith("claude:")
      ? "claude"
      : typeof id === "string" && id.startsWith("antigravity:")
        ? "antigravity"
        : typeof id === "string" && id.startsWith("grok:")
          ? "grok"
          : typeof id === "string" && id.startsWith("qwen:")
            ? "qwen"
            : typeof id === "string" && id.startsWith("minimax:")
              ? "minimax"
              : typeof id === "string" && id.startsWith("kimi:")
                ? "kimi"
                : "codex";
}
export interface ExecutionConfiguration {
  tool: AgentToolId;
  path: string;
  version: string;
  requested: ToolDefaults;
  effective: {
    model?: string;
    effort?: string | null;
    speed?: string | null;
    provider?: string;
  };
}
export interface ToolConfigurationView {
  revision?: number;
  status:
    "ready" | "checking" | "unconfigured" | "missing" | "failed" | "planned";
  path: string;
  version: string;
  error: string;
  mode?: "auto" | "manual";
  needsSetup?: boolean;
  modelStatus?: "idle" | "loading" | "ready" | "failed";
  modelError?: string;
  effective?: ExecutionConfiguration["effective"];
  defaults: ToolDefaults;
  models: ToolModelChoice[];
  package?: ToolPackageView;
}

export interface ToolPackageView {
  status:
    | "checking"
    | "current"
    | "available"
    | "installing"
    | "updating"
    | "installed"
    | "updated"
    | "failed";
  latestVersion?: string;
  stage?: "download" | "verify";
  /** Indicates that an update can be staged without replacing a custom launcher. */
  canUpdate?: boolean;
  error?: string;
}
export interface ToolSettingsClient {
  read(id: string): ToolConfigurationView;
  onChange(listener: () => void): () => void;
  detect(id: string, path?: string): Promise<Reply<null>>;
  openTerminal?(id: AgentToolId): Promise<Reply<null>>;
  package(
    id: AgentToolId,
    action: "check" | "install" | "update",
  ): Promise<Reply<null>>;
  refreshModels(id: string): Promise<Reply<null>>;
  saveDefaults(
    id: string,
    defaults: ToolConfigurationView["defaults"],
  ): Promise<Reply<null>>;
}

export const inheritedToolDefaults = () => ({
  model: "inherit",
  effort: "inherit",
  speed: "inherit",
});
export function emptyToolConfiguration(id: string): ToolConfigurationView {
  return {
    status: isAgentToolId(id) ? "unconfigured" : "planned",
    path: "",
    version: "",
    error: "",
    mode: "auto",
    modelStatus: "idle",
    modelError: "",
    defaults: inheritedToolDefaults(),
    models: [],
  };
}

export function emptySoftwareUpdateView(
  currentVersion?: string,
): SoftwareUpdateView {
  return {
    revision: 0,
    currentVersion,
    status: "idle",
    autoDownload: true,
    version: "",
    publishedAt: "",
    summary: "",
    notes: "",
    progress: 0,
    sizeMB: 0,
    transferred: 0,
    total: 0,
    error: "",
  };
}
