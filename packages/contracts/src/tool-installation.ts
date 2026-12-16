import type { AgentToolId } from "./ui-services.ts";

export const toolInstallationGuide: Record<AgentToolId, string> = {
  codex: "https://developers.openai.com/codex/cli/",
  claude: "https://code.claude.com/docs/en/setup",
  antigravity: "https://antigravity.google/docs/getting-started?tab=cli",
  grok: "https://docs.x.ai/build/overview",
  qwen: "https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/",
  kimi: "https://www.kimi.com/code/docs/en/",
  minimax: "https://github.com/MiniMax-AI/minimax-code#quick-start",
  dsh: "https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.md",
};
