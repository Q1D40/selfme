import { useEffect, useRef, useState } from "react";
import {
  githubAppPage,
  githubDevicePage,
  githubInstallPage,
  type GitHubConnectionView,
  type GitHubConnectorAction,
} from "../../../packages/contracts/src/github-connector.ts";
import type { CommandResult } from "../../../packages/contracts/src/contracts.ts";
import { useAppClient } from "./runtime.tsx";
import { useT } from "./localization.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { copyResourceText } from "./ResourceMenu.tsx";
import type { Confirmation } from "./OrganizationDialogs.tsx";

type Send = (
  action: GitHubConnectorAction,
) => Promise<CommandResult | undefined>;
const pages = {
  authorize: githubDevicePage,
  install: githubInstallPage,
  manage: githubAppPage,
};

export function useGitHubActions(
  active: boolean,
  send: Send,
  confirm: (request: Confirmation) => Promise<boolean>,
  setError: (text: string) => void,
) {
  const api = useAppClient();
  const checkOnReturn = useRef(false);
  useEffect(() => {
    if (!active) return;
    const onFocus = () => {
      if (!checkOnReturn.current) return;
      checkOnReturn.current = false;
      void send("refresh");
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, send]);
  return async (action: GitHubConnectorAction) => {
    if (
      action === "disconnect" &&
      !(await confirm({
        title: "断开 GitHub？",
        subject: "GitHub",
        description:
          "此设备会清除 GitHub 登录。可以在 GitHub 管理应用的仓库权限。",
        confirm: "断开连接",
      }))
    )
      return;
    const page = (await send(action))?.githubBrowserPage;
    if (!page) return;
    try {
      checkOnReturn.current = page !== "authorize";
      const opened = await api.openExternal(pages[page]);
      if (!opened.ok) throw Error(opened.error);
    } catch {
      checkOnReturn.current = false;
      setError("无法打开 GitHub 网页，请重试。");
    }
  };
}

export function GitHubConnection({
  view,
  busy,
  action,
}: {
  view: GitHubConnectionView;
  busy: boolean;
  action: (value: GitHubConnectorAction) => Promise<void>;
}) {
  const tr = useT();
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);
  async function copy() {
    if (!view.code) return;
    setCopyError(false);
    try {
      await copyResourceText(view.code);
      setCopied(view.code);
    } catch {
      setCopyError(true);
    }
  }
  return (
    <div className="github-connection" data-github-status={view.status}>
      {view.status === "authorizing" && view.code && (
        <section className="capability-section">
          <h3>{tr("GitHub 授权码")}</h3>
          <div className="github-device-code">
            <code>{view.code}</code>
            <button
              type="button"
              className="ui-button ui-button--ghost ui-button--small"
              onClick={() => void copy()}
            >
              {tr(copied === view.code ? "已复制" : "复制授权码")}
            </button>
          </div>
          <p>{tr("在 GitHub 输入这组代码，授权完成后回到 SelfMe。")}</p>
          {copyError && (
            <ErrorNotice error="请手动复制 GitHub 授权码。" role="alert" />
          )}
        </section>
      )}
      {view.login && (
        <div className="github-account">
          <span>{tr("GitHub 账号")}</span>
          <strong>@{view.login}</strong>
        </div>
      )}
      {view.status === "disconnected" && (
        <p>{tr("在 GitHub 登录并授权，然后选择要连接的仓库。")}</p>
      )}
      {view.status === "checking" && (
        <p role="status">{tr("正在核对 GitHub 授权和仓库。")}</p>
      )}
      {view.status === "reauthorize" && (
        <p>{tr("GitHub 授权已失效，请重新连接。")}</p>
      )}
      {view.status === "select-repositories" && (
        <p>{tr("在 GitHub 选择允许 SelfMe 访问的仓库，然后回到这里。")}</p>
      )}
      {view.login &&
        (view.status === "connected" ||
          view.status === "select-repositories") && (
          <section className="capability-section github-repositories">
            <div className="github-repositories-heading">
              <h3>{tr("可访问的仓库（{0}）", view.repositoryCount)}</h3>
              <button
                type="button"
                className="ui-icon-button"
                title={tr("刷新仓库")}
                aria-label={tr("刷新仓库")}
                disabled={busy}
                onClick={() => void action("refresh")}
              >
                <DesignIcon name="refresh" />
              </button>
            </div>
            {view.repositories.length > 0 && (
              <ul>
                {view.repositories.map((repo) => (
                  <li key={repo.name}>
                    <DesignIcon name="folder" />
                    <span title={repo.name}>{repo.name}</span>
                    <small>{tr(repo.private ? "私有" : "公开")}</small>
                  </li>
                ))}
              </ul>
            )}
            {view.repositoryCount > view.repositories.length && (
              <p>
                {tr(
                  "另有 {0} 个仓库，可在对话中查找。",
                  view.repositoryCount - view.repositories.length,
                )}
              </p>
            )}
          </section>
        )}
      {view.error && (
        <ErrorNotice error={view.error} className="ui-error" role="alert" />
      )}
    </div>
  );
}

export function GitHubConnectionButtons({
  view,
  busy,
  action,
}: {
  view: GitHubConnectionView;
  busy: boolean;
  action: (value: GitHubConnectorAction) => Promise<void>;
}) {
  const tr = useT();
  const status = view.status;
  const authorized = status === "connected" || status === "select-repositories";
  const primary: [GitHubConnectorAction, string] =
    status === "authorizing"
      ? ["authorize", "打开 GitHub 授权"]
      : status === "connected"
        ? ["repositories", "管理仓库"]
        : status === "select-repositories"
          ? ["repositories", "选择仓库"]
          : status === "reauthorize"
            ? ["connect", "重新连接"]
            : status === "unavailable"
              ? ["connect", "重试连接"]
              : ["connect", "连接 GitHub"];
  return (
    <>
      {(authorized || status === "unavailable") && (
        <button
          type="button"
          className="ui-button ui-button--ghost"
          disabled={busy}
          onClick={() => void action("disconnect")}
        >
          {tr("断开连接")}
        </button>
      )}
      {status === "authorizing" && (
        <button
          type="button"
          className="ui-button ui-button--ghost"
          disabled={busy}
          onClick={() => void action("cancel")}
        >
          {tr("取消授权")}
        </button>
      )}
      <span className="capability-footer-spacer" />
      <button
        type="button"
        className="ui-button ui-button--primary ui-button--small"
        disabled={busy || status === "checking"}
        onClick={() => void action(primary[0])}
      >
        {tr(busy || status === "checking" ? "处理中…" : primary[1])}
      </button>
    </>
  );
}
