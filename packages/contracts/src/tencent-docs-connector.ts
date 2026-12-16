import { z } from "zod";

export const tencentDocsTokenPage = "https://docs.qq.com/open/auth/mcp.html";
export const tencentDocsMcpEndpoint = "https://docs.qq.com/openapi/mcp";
export const tencentDocsGuide =
  "https://developer.cloud.tencent.com/mcp/server/11803";

export const tencentDocsToken = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .regex(/^[\x21-\x7e]+$/, "请输入腾讯文档个人 Token。");

export const tencentDocsConnectorCommand = z
  .object({
    type: z.literal("capabilities.tencentDocs"),
    action: z.enum(["connect", "refresh", "disconnect"]),
    token: tencentDocsToken.optional(),
  })
  .strict()
  .refine((value) => (value.action === "connect") === !!value.token, {
    path: ["token"],
    message: "请输入腾讯文档个人 Token。",
  });

export type TencentDocsConnectorCommand = z.infer<
  typeof tencentDocsConnectorCommand
>;

export interface TencentDocsConnectionView {
  status:
    "disconnected" | "checking" | "connected" | "reauthorize" | "unavailable";
  toolCount: number;
  hasToken?: boolean;
  error?: string;
}

export const disconnectedTencentDocs: TencentDocsConnectionView = {
  status: "disconnected",
  toolCount: 0,
};

export function tencentDocsAvailability(view: TencentDocsConnectionView) {
  return {
    available: view.status === "connected",
    label: {
      disconnected: "未连接",
      checking: "正在检查",
      connected: "已连接",
      reauthorize: "需要重新授权",
      unavailable: "连接失败",
    }[view.status],
    ...(view.error ? { reason: view.error } : {}),
  };
}
