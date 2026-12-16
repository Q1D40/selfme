/** Names, commands and artwork copied from the approved workbench CLI registry. */
export const APP_AI_TOOLS = [
  {
    id: "codex",
    name: "Codex",
    officialName: "Codex",
    command: "codex",
    icon: "./brand/codex.png",
  },
  {
    id: "claude",
    name: "Claude Code",
    officialName: "Claude Code",
    command: "claude",
    icon: "./ai-tools/claude-code.png",
  },
  {
    id: "antigravity",
    name: "Antigravity CLI",
    officialName: "Antigravity CLI",
    command: "agy",
    icon: "./ai-tools/antigravity.png",
  },
  {
    id: "grok",
    name: "Grok Build",
    officialName: "Grok Build",
    command: "grok",
    icon: "./ai-tools/grok-build.png",
  },
  {
    id: "kimi",
    name: "Kimi Code",
    officialName: "Kimi Code CLI",
    command: "kimi",
    icon: "./ai-tools/kimi-code.png",
  },
  {
    id: "qwen",
    name: "Qwen Code",
    officialName: "Qwen Code",
    command: "qwen",
    icon: "./ai-tools/qwen-code.png",
  },
  {
    id: "minimax",
    name: "MiniMax Code",
    officialName: "MiniMax Code CLI",
    command: "mcode",
    icon: "./ai-tools/minimax-code.png",
  },
  {
    id: "dsh",
    name: "DeepSeek Harness",
    officialName: "DeepSeek Harness",
    command: "dsh",
    icon: "./ai-tools/deepseek-harness.svg",
  },
] as const;
export type AppAITool = (typeof APP_AI_TOOLS)[number];
export type AppAIToolId = AppAITool["id"];
