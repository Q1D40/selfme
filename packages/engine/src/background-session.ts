import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { AgentRouter } from "./agent-client.ts";
import type {
  AgentToolId,
  ExecutionConfiguration,
} from "../../contracts/src/ui-services.ts";
import { configurationValues } from "./tool-settings.ts";
import type { Notification } from "./codex/rpc.ts";
import { publicReplyText } from "./public-reply.ts";

export async function createBackgroundWorkspace(root: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const cwd = path.join(root, randomUUID());
  await mkdir(cwd, { mode: 0o700 });
  return cwd;
}

/** Collect public reply text and reject native activity outside a text-only job. */
export class BackgroundTextOutput {
  private messages = new Map<string, string>();

  observe({ method, params }: Notification): void {
    if (method === "item/agentMessage/delta") {
      const id = String(params.itemId ?? "message");
      this.messages.set(
        id,
        (this.messages.get(id) ?? "") + String(params.delta ?? ""),
      );
    } else if (method === "item/started" || method === "item/completed") {
      this.observeItem(params.item);
    } else if (method === "turn/completed") {
      const turn = params.turn as { items?: unknown[] } | undefined;
      for (const item of turn?.items ?? []) this.observeItem(item);
    }
    let size = 0;
    for (const value of this.messages.values()) size += value.length;
    if (size > 50_000) throw Error("output-limit");
  }

  private observeItem(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const item = raw as Record<string, unknown>;
    if (item.type === "agentMessage") {
      const text =
        typeof item.text === "string"
          ? item.text
          : Array.isArray(item.content)
            ? item.content
                .map((part: unknown) =>
                  part &&
                  typeof part === "object" &&
                  "text" in part &&
                  typeof part.text === "string"
                    ? part.text
                    : "",
                )
                .join("")
            : "";
      if (text) this.messages.set(String(item.id ?? "message"), text);
    } else if (
      item.type &&
      !["userMessage", "reasoning", "plan", "contextCompaction"].includes(
        String(item.type),
      )
    ) {
      throw Error(`unexpected-native-activity:${String(item.type)}`);
    }
  }

  text(): string {
    return publicReplyText([...this.messages.values()].at(-1) ?? "");
  }
}

/** Per-session overlays only; CLI-owned global authentication/configuration stays in place. */
export async function backgroundSessionConfig(
  client: AgentRouter,
  tool: AgentToolId,
  cwd: string,
  configuration: ExecutionConfiguration,
) {
  const config: Record<string, unknown> = {
    ...configurationValues(configuration),
  };
  if (tool !== "codex") return config;
  const native = await client.request<{
    config: { mcp_servers?: Record<string, unknown> };
  }>("config/read", { agentTool: tool, cwd, includeLayers: false }, 10000);
  if (!native.config || typeof native.config !== "object")
    throw Error("未能核对本机工具配置，这次暂不启动后台整理。");
  for (const name of Object.keys(native.config.mcp_servers ?? {})) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name))
      throw Error(
        "当前扩展名称暂不支持独立后台配置，已有记忆与普通对话仍可使用。",
      );
    config[`mcp_servers.${name}.enabled`] = false;
  }
  Object.assign(config, {
    "features.apps": false,
    "features.shell_tool": false,
    "features.view_image": false,
    "features.multi_agent": false,
    "features.goals": false,
    "features.hooks": false,
    "features.memories": false,
    "features.code_mode.enabled": false,
    "features.skill_mcp_dependency_install": false,
    web_search: "disabled",
    "memories.use_memories": false,
    "memories.generate_memories": false,
  });
  return config;
}
