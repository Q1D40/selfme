import { z } from "zod";
import { AGENT_TOOL_IDS } from "./ui-services.ts";

export const toolDefaultsSchema = z
  .object({
    model: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\s\u0000-\u001f\u007f-\u009f]+$/),
    effort: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/),
    speed: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/),
  })
  .strict();
export const toolSettingsCommandSchemas = [
  z
    .object({
      type: z.literal("tool.select"),
      id: z.enum([
        "codex",
        "claude",
        "antigravity",
        "grok",
        "qwen",
        "kimi",
        "minimax",
        "dsh",
      ]),
      conversationId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool.detect"),
      id: z.string().min(1).max(80),
      path: z.string().min(1).max(16000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool.package"),
      id: z.enum(AGENT_TOOL_IDS),
      action: z.enum(["check", "install", "update"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool.models.refresh"),
      id: z.string().min(1).max(80),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool.defaults"),
      id: z.string().min(1).max(80),
      defaults: toolDefaultsSchema,
    })
    .strict(),
] as const;
export {
  inheritedToolDefaults,
  emptyToolConfiguration,
} from "./ui-services.ts";
