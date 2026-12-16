import { z } from "zod";

export const githubDevicePage = "https://github.com/login/device";
export const githubAppPage = "https://github.com/apps/selfme-app";
export const githubInstallPage = `${githubAppPage}/installations/new`;

export interface GitHubRepository {
  name: string;
  private: boolean;
}

export interface GitHubConnectionView {
  status:
    | "disconnected"
    | "checking"
    | "authorizing"
    | "select-repositories"
    | "connected"
    | "reauthorize"
    | "unavailable";
  login?: string;
  code?: string;
  repositoryCount: number;
  repositories: GitHubRepository[];
  error?: string;
}

export const githubConnectorCommand = z
  .object({
    type: z.literal("capabilities.github"),
    action: z.enum([
      "connect",
      "authorize",
      "cancel",
      "repositories",
      "refresh",
      "disconnect",
    ]),
  })
  .strict();

export type GitHubConnectorAction = z.infer<
  typeof githubConnectorCommand
>["action"];
export type GitHubBrowserPage = "authorize" | "install" | "manage";

export function githubAvailability(view: GitHubConnectionView) {
  const labels = {
    disconnected: "未连接",
    checking: "正在检查",
    authorizing: "等待 GitHub 授权",
    "select-repositories": "待选择仓库",
    connected: "已连接",
    reauthorize: "需要重新授权",
    unavailable: "连接失败",
  } as const;
  return {
    available: view.status === "connected",
    label: labels[view.status],
    ...(view.error ? { reason: view.error } : {}),
  };
}
