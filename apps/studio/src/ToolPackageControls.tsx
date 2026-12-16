import { useState } from "react";
import type {
  AgentToolId,
  ToolPackageView,
} from "../../../packages/contracts/src/ui-services.ts";
import { toolInstallationGuide } from "../../../packages/contracts/src/tool-installation.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import { useAppClient } from "./runtime.tsx";

export function toolPackageBusy(view?: ToolPackageView) {
  return (
    view?.status === "checking" ||
    view?.status === "installing" ||
    view?.status === "updating"
  );
}

export function ToolPackageControls({
  id,
  version,
  view,
  missing,
  ready,
  setupInTerminal,
  manual,
  disabled,
}: {
  id: AgentToolId;
  version: string;
  view?: ToolPackageView;
  missing: boolean;
  ready: boolean;
  setupInTerminal: boolean;
  manual: boolean;
  disabled: boolean;
}) {
  const tr = useT();
  const client = useAppClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const working = pending || toolPackageBusy(view);
  const available =
    view?.status === "available" ||
    (view?.status === "failed" && !!view.canUpdate && !!view.latestVersion);
  const install = missing && !manual;
  const update = available && !!view.canUpdate && !manual;
  const guide = (missing && manual) || (available && !update);
  if (!client.toolSettings || (!version && !missing && !working && !view))
    return null;

  async function perform(action: "check" | "install" | "update" | "guide") {
    if (working) return;
    setError("");
    setPending(true);
    try {
      const reply =
        action === "guide"
          ? await client.openExternal(toolInstallationGuide[id])
          : await client.toolSettings?.package(id, action);
      if (reply && !reply.ok) setError(reply.error);
    } catch {
      setError("暂时未能完成操作，请重试。");
    } finally {
      setPending(false);
    }
  }

  const action = guide
    ? "guide"
    : install
      ? "install"
      : update
        ? "update"
        : "check";
  const label =
    view?.status === "installing"
      ? "正在安装…"
      : view?.status === "updating"
        ? "正在更新…"
        : view?.status === "checking"
          ? "正在检查…"
          : guide
            ? available
              ? "官方更新说明"
              : "官方安装说明"
            : install
              ? "安装"
              : update
                ? "更新"
                : "检查更新";
  const note =
    view?.stage === "download" && working
      ? "正在获取官方安装包…"
      : view?.stage === "verify" && working
        ? "正在验证工具版本与连接…"
        : view?.status === "installed"
          ? ready
            ? "已安装，可在对话中选择。"
            : setupInTerminal
              ? ""
              : "安装完成，请重新检测。"
          : view?.status === "updated"
            ? "已更新，可在对话中使用。"
            : available
              ? update
                ? "仅更新 SelfMe 使用的版本。"
                : "请通过原安装方式更新，再重新检测。"
              : view?.status === "current"
                ? "暂无更高版本。"
                : "";
  const showGuide =
    !guide &&
    !!(
      view?.error ||
      error ||
      (view?.status === "installed" && !ready && !setupInTerminal)
    );
  return (
    <div className="developer-tool-row developer-tool-package">
      <span className="ui-label">{tr("版本")}</span>
      <div className="developer-tool-package-content">
        <div className="developer-tool-package-line">
          <span className="developer-tool-package-versions" aria-live="polite">
            {version ? (
              <code className="developer-tool-version">{version}</code>
            ) : (
              <span className="ui-hint">{tr("尚未安装")}</span>
            )}
            {available && view?.latestVersion && (
              <span className="ui-badge" data-status="waiting">
                {tr("新版 {0}", view.latestVersion)}
              </span>
            )}
          </span>
          <button
            type="button"
            className={
              "ui-button developer-tool-package-button" +
              (action === "check" ? " ui-button--ghost" : "")
            }
            disabled={disabled || working}
            aria-busy={working}
            onClick={() => void perform(action)}
          >
            {working ? (
              <span className="ui-spinner" aria-hidden="true" />
            ) : (
              <DesignIcon
                name={
                  action === "guide"
                    ? "external"
                    : action === "check"
                      ? "refresh"
                      : "download"
                }
              />
            )}
            <span>{tr(label)}</span>
          </button>
        </div>
        {(error || view?.error || note || showGuide) && (
          <div className="developer-tool-package-note" aria-live="polite">
            {error || view?.error ? (
              <ErrorNotice className="ui-hint" error={error || view?.error} />
            ) : (
              note && <p className="ui-hint">{tr(note)}</p>
            )}
            {showGuide && (
              <button
                type="button"
                className="ui-button ui-button--ghost"
                disabled={working}
                onClick={() => void perform("guide")}
              >
                <DesignIcon name="external" />
                {tr("官方安装说明")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
