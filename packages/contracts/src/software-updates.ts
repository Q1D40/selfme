import { z } from "zod";
import type { Reply, Snapshot } from "./contracts.ts";
import type { SoftwareUpdateView } from "./ui-services.ts";

export const softwareUpdateCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("read") }).strict(),
  z
    .object({
      type: z.literal("action"),
      action: z.enum([
        "check",
        "download",
        "cancel",
        "restart",
        "auto-download",
      ]),
      enabled: z.boolean().optional(),
    })
    .strict()
    .superRefine((c, ctx) => {
      if ((c.action === "auto-download") !== (c.enabled !== undefined))
        ctx.addIssue({
          code: "custom",
          message: "自动下载设置需要明确的开关值。",
        });
    }),
]);
export type SoftwareUpdateCommand = z.infer<typeof softwareUpdateCommandSchema>;
export interface SoftwareUpdateReply {
  view: SoftwareUpdateView;
  result: Reply<null>;
}
export function updateInstallBlocked(snapshot: Snapshot | null) {
  if (!snapshot) return "运行核心尚未准备就绪，请稍后重试。";
  if (
    snapshot.runs.some((r) =>
      ["starting", "running", "pausing", "awaiting_input"].includes(r.status),
    ) ||
    snapshot.productOutlines?.some((o) => o.status === "updating")
  )
    return "请先结束或暂停正在进行的工作，再重启更新。";
  return null;
}
export { emptySoftwareUpdateView } from "./ui-services.ts";
