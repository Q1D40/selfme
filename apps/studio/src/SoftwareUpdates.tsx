import { selfMeRepository } from "../../../packages/contracts/src/desktop-release.ts";
import { useLocale, useT } from "./localization.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import "./software-updates.css";
import { useMemo, useEffect, useRef, useState } from "react";
import { useAppClient } from "./runtime.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import ReactMarkdown from "react-markdown";
import { updateCopy } from "../../../packages/contracts/src/update-copy.ts";
import { useConfirmation } from "./OrganizationDialogs.tsx";
import type {
  SoftwareUpdateClient,
  SoftwareUpdateView,
} from "../../../packages/contracts/src/ui-services.ts";
import { emptySoftwareUpdateView } from "../../../packages/contracts/src/ui-services.ts";

const initial: SoftwareUpdateView = emptySoftwareUpdateView();
export function useSoftwareUpdateView(service?: SoftwareUpdateClient) {
  const [view, setView] = useState(() => service?.read() ?? initial);
  useEffect(() => {
    setView(service?.read() ?? initial);
    return service?.onChange(setView);
  }, [service]);
  return view;
}

export function SoftwareUpdateNotice({
  onOpen,
  onUpdatePage = false,
}: {
  onOpen: () => void;
  onUpdatePage?: boolean;
}) {
  const tr = useT();
  const view = useSoftwareUpdateView(useAppClient().updates),
    [dismissed, setDismissed] = useState<string | null>(null);
  const visible = [
    "available",
    "ready",
    "download-error",
    "install-error",
  ].includes(view.status);
  const noticeKey = `${view.version}:${view.status === "ready" ? "ready" : view.status.endsWith("-error") ? view.status : "available"}`;
  useEffect(() => {
    if (!visible) setDismissed(null);
    else if (onUpdatePage) setDismissed(noticeKey);
  }, [visible, onUpdatePage, noticeKey]);
  if (onUpdatePage || !visible || dismissed === noticeKey) return null;
  return (
    <aside className="update-notice" aria-label={tr("软件更新")}>
      <span className="update-notice-mark" aria-hidden="true">
        <DesignIcon name="download" />
      </span>
      <div className="update-notice-copy">
        <h2>
          {view.status === "ready"
            ? tr("更新已准备就绪")
            : view.status === "install-error"
              ? tr("更新未能安装")
              : view.status === "download-error"
                ? tr("未能下载更新")
                : tr("SelfMe 有新版本")}
        </h2>
        <p>
          {view.status === "ready"
            ? tr("可以在方便时重启安装。")
            : view.status === "install-error"
              ? tr("当前版本保持不变，可稍后重试。")
              : view.status === "download-error"
                ? tr("可以重试下载，或前往 GitHub 手动安装。")
                : tr("版本 ") + view.version}
        </p>
        <div className="update-notice-actions">
          <button
            type="button"
            className="ui-button ui-button--small"
            onClick={() => {
              onOpen();
              setDismissed(noticeKey);
            }}
          >
            {tr("查看更新")}
          </button>
        </div>
      </div>
      <button
        type="button"
        className="ui-icon-button update-notice-dismiss"
        aria-label={tr("关闭更新提醒")}
        onClick={() => setDismissed(noticeKey)}
      >
        <DesignIcon name="x" />
      </button>
    </aside>
  );
}

export function SoftwareUpdates({
  version,
  onUnavailable,
}: {
  version: string;
  onUnavailable: (feature: string) => void;
}) {
  const tr = useT();
  const service = useAppClient().updates,
    view = useSoftwareUpdateView(service),
    [notes, setNotes] = useState(false),
    [actionError, setActionError] = useState(""),
    dialog = useRef<HTMLDialogElement>(null);
  const locale = useLocale();
  const { platform } = useAppClient();
  const { body, summary } = useMemo(
    () => updateCopy(view.notes, locale, platform),
    [view.notes, locale, platform],
  );
  const date =
    view.publishedAt &&
    /^\d{4}-\d{2}-\d{2}$/.test(view.publishedAt) &&
    Number.isFinite(Date.parse(view.publishedAt))
      ? new Intl.DateTimeFormat(locale, {
          year: "numeric",
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        }).format(new Date(view.publishedAt))
      : view.publishedAt;
  const exactRelease = /^\d+\.\d+\.\d+$/.test(view.version)
    ? selfMeRepository + "/releases/tag/v" + view.version
    : selfMeRepository + "/releases";
  const { confirm, confirmation } = useConfirmation();
  useEffect(() => {
    if (notes) {
      dialog.current?.showModal();
      dialog.current?.querySelector(".ui-dialog-body")?.scrollTo(0, 0);
    } else dialog.current?.close();
  }, [notes]);
  const verifying = view.status === "downloading" && view.progress >= 100;
  const loading = ["checking", "downloading", "installing"].includes(
      view.status,
    ),
    hasRelease = [
      "available",
      "downloading",
      "ready",
      "download-error",
      "installing",
      "install-error",
    ].includes(view.status);
  async function action(
    kind: "check" | "download" | "cancel" | "restart" | "auto-download",
    enabled?: boolean,
  ) {
    if (!service)
      return onUnavailable(
        kind === "check"
          ? "软件更新检查"
          : kind === "auto-download"
            ? "自动下载更新"
            : "软件更新",
      );
    if (
      kind === "restart" &&
      !(await confirm({
        title: "重启并安装更新？",
        subject: "SelfMe " + view.version,
        description: "重启后恢复已有项目与对话。请先结束或暂停正在进行的工作。",
        confirm: "重启更新",
        cancel: "稍后",
      }))
    )
      return;
    setActionError("");
    try {
      const result = await service.action(kind, enabled);
      if (!result.ok) setActionError(result.error);
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : "未能连接更新服务，请稍后重试。",
      );
    }
  }
  const title =
    view.status === "unpublished" || (view.manual && view.status === "current")
      ? "暂无可用更新"
      : view.status === "installing"
        ? "正在准备重启"
        : view.status === "install-error"
          ? "未能安装更新"
          : view.status === "checking"
            ? "正在检查更新"
            : view.status === "current"
              ? "已是最新版本"
              : view.status === "available"
                ? "发现新版本"
                : view.status === "downloading"
                  ? verifying
                    ? "正在校验更新"
                    : "正在下载更新"
                  : view.status === "ready"
                    ? "更新已准备就绪"
                    : view.status === "check-error"
                      ? "未能检查更新"
                      : view.status === "download-error"
                        ? "下载未完成"
                        : "";
  const label =
    view.status === "available"
      ? view.manual
        ? "在浏览器下载"
        : "下载更新"
      : view.status === "ready" || view.status === "install-error"
        ? "重启更新"
        : view.status === "installing"
          ? "正在准备重启"
          : view.status === "download-error"
            ? "重新下载"
            : view.status === "checking"
              ? "正在检查"
              : view.status === "downloading"
                ? verifying
                  ? "正在校验更新"
                  : "正在下载"
                : view.status === "check-error"
                  ? "重试"
                  : "检查更新";
  return (
    <>
      <section className="update-settings" aria-label={tr("软件更新设置")}>
        <div className="ui-group update-card" data-state={view.status}>
          <header className="update-card-header">
            <div className="update-app">
              <img src="./brand/logo.svg" alt="" width="32" height="32" />
              <div>
                <h2>SelfMe</h2>
                <p className="ui-hint">
                  {tr("当前版本 ")}
                  <code>{view.currentVersion || version}</code>
                </p>
              </div>
            </div>
            <button
              type="button"
              className="ui-button update-action"
              disabled={loading}
              aria-busy={loading}
              onClick={() =>
                void action(
                  view.status === "available" ||
                    view.status === "download-error"
                    ? "download"
                    : view.status === "ready" || view.status === "install-error"
                      ? "restart"
                      : "check",
                )
              }
            >
              {loading ? (
                <span className="ui-spinner" aria-hidden="true" />
              ) : (
                <DesignIcon
                  name={
                    view.status === "ready" || view.status === "install-error"
                      ? "refresh"
                      : hasRelease
                        ? "download"
                        : "refresh"
                  }
                />
              )}
              <span>{tr(label)}</span>
            </button>
          </header>
          {view.status !== "idle" && (
            <div className="update-details">
              <div className="update-status" aria-live="polite">
                <span className="update-status-mark" aria-hidden="true">
                  {loading ? (
                    <span className="ui-spinner" />
                  ) : (
                    <DesignIcon
                      name={
                        view.status === "unpublished"
                          ? "info"
                          : view.status.endsWith("error")
                            ? "alert-circle"
                            : "check-circle"
                      }
                    />
                  )}
                </span>
                <div>
                  <h3>{tr(title)}</h3>
                  {view.error ? (
                    <ErrorNotice
                      className="ui-hint"
                      error={view.error}
                      detail={view.errorDetail}
                      role="status"
                    />
                  ) : view.status === "downloading" ? null : (
                    <p className="ui-hint">
                      {view.status === "unpublished"
                        ? tr("发布新版本后，可在这里检查与获取更新。")
                        : view.status === "installing"
                          ? tr("正在保存当前记录并准备安装。")
                          : view.status === "current"
                            ? view.manual
                              ? tr("未找到版本号更高的正式版。")
                              : tr("当前已安装最新版本。")
                            : view.status === "ready"
                              ? tr("安装将在你选择重启后开始。")
                              : view.manual
                                ? tr(
                                    "浏览器会下载正式版安装包，开发版保持不变。",
                                  )
                                : summary ||
                                  tr("下载完成后，可在方便时重启更新。")}
                    </p>
                  )}
                  {(view.status.endsWith("-error") ||
                    (view.manual &&
                      (view.status === "available" ||
                        view.status === "unpublished"))) && (
                    <a
                      className="update-github"
                      href={selfMeRepository + "/releases/latest"}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {tr("前往 GitHub 查看发布版本")}
                      <DesignIcon name="external" />
                    </a>
                  )}
                </div>
              </div>
              {hasRelease && (
                <div className="update-release">
                  <div className="update-release-meta">
                    <code>SelfMe {view.version}</code>
                    <span>{date}</span>
                    {view.sizeMB > 0 && <span>{view.sizeMB} MB</span>}
                  </div>
                  {view.manual && summary && <p>{summary}</p>}
                  <button
                    type="button"
                    className="ui-button ui-button--ghost ui-button--small update-notes-link"
                    onClick={() => setNotes(true)}
                  >
                    {tr("查看更新内容")}
                    <DesignIcon name="chevron-right" />
                  </button>
                </div>
              )}
              {view.status === "downloading" && (
                <div className="update-download">
                  <progress
                    className="ui-progress"
                    max={100}
                    value={view.progress}
                    aria-label={tr("更新下载进度")}
                  />
                  <div className="update-download-meta">
                    <span>
                      <b>{Math.floor(view.progress)}%</b>
                      {Math.round(
                        (view.transferred ??
                          (view.sizeMB * 1024 * 1024 * view.progress) / 100) /
                          1024 /
                          1024,
                      )}{" "}
                      MB /{" "}
                      {view.total
                        ? Math.round(view.total / 1024 / 1024)
                        : view.sizeMB}{" "}
                      MB
                    </span>
                    <button
                      type="button"
                      className="ui-button ui-button--ghost ui-button--small"
                      onClick={() => void action("cancel")}
                    >
                      {tr("取消下载")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        {!view.manual && (
          <div className="ui-group settings-group">
            <div className="ui-setting-row">
              <div>
                <span className="ui-setting-title" id="app-update-auto-label">
                  {tr("自动下载更新")}
                </span>
                <p className="ui-hint" id="app-update-auto-hint">
                  {tr("发现新版本后在后台下载，准备就绪后提示重启。")}
                </p>
              </div>
              <button
                className="ui-switch"
                type="button"
                role="switch"
                aria-checked={view.autoDownload}
                aria-labelledby="app-update-auto-label"
                aria-describedby="app-update-auto-hint"
                onClick={() => void action("auto-download", !view.autoDownload)}
              />
            </div>
          </div>
        )}
        <p className="ui-hint update-policy">
          {tr(
            view.manual
              ? "开发版仅在你点击「检查更新」时查询正式版。"
              : "每次启动时检查新版本。安装与重启由你选择，不会自动中断正在进行的任务。",
          )}
        </p>
        <ErrorNotice
          className="ui-hint ui-setting-error"
          error={actionError}
          role="alert"
        />
      </section>
      <dialog
        className="ui-dialog release-notes-dialog"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            const box = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < box.left ||
              event.clientX > box.right ||
              event.clientY < box.top ||
              event.clientY > box.bottom
            )
              setNotes(false);
          }
        }}
        ref={dialog}
        aria-labelledby="update-notes-title"
        onCancel={(e) => {
          e.preventDefault();
          setNotes(false);
        }}
      >
        <header className="ui-dialog-header">
          <div>
            <h2 id="update-notes-title">SelfMe {view.version}</h2>
            {date && <time dateTime={view.publishedAt}>{date}</time>}
          </div>
          <button
            type="button"
            className="ui-icon-button"
            aria-label={tr("关闭更新内容")}
            onClick={() => setNotes(false)}
          >
            <DesignIcon name="x" />
          </button>
        </header>
        <div className="ui-dialog-body release-notes-content" tabIndex={0}>
          {notes && (
            <ReactMarkdown
              skipHtml
              allowedElements={[
                "p",
                "strong",
                "em",
                "code",
                "ul",
                "ol",
                "li",
                "h2",
                "h3",
                "h4",
                "br",
                "blockquote",
              ]}
              unwrapDisallowed
            >
              {body || summary || view.summary}
            </ReactMarkdown>
          )}
        </div>
        <footer>
          <a
            className="update-github"
            href={exactRelease}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tr("在 GitHub 查看完整说明")}
            <DesignIcon name="external" />
          </a>
        </footer>
      </dialog>
      {confirmation}
    </>
  );
}
