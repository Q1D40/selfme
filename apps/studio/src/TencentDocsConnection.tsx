import { useId, useState, type ReactNode } from "react";
import {
  tencentDocsToken,
  tencentDocsTokenPage,
  type TencentDocsConnectionView,
  type TencentDocsConnectorCommand,
} from "../../../packages/contracts/src/tencent-docs-connector.ts";
import { useAppClient } from "./runtime.tsx";
import { useT } from "./localization.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import type { Confirmation } from "./OrganizationDialogs.tsx";

export function TencentDocsConnection({
  view,
  busy,
  error,
  onEdit,
  send,
  confirm,
  children,
}: {
  view: TencentDocsConnectionView;
  busy: boolean;
  error: string;
  onEdit: () => void;
  send: (command: TencentDocsConnectorCommand) => Promise<boolean>;
  confirm: (request: Confirmation) => Promise<boolean>;
  children: ReactNode;
}) {
  const tr = useT();
  const client = useAppClient();
  const inputId = useId();
  const [token, setToken] = useState("");
  const [replaceToken, setReplaceToken] = useState(false);
  const [localError, setLocalError] = useState("");
  const connected = view.status === "connected";
  const checking = view.status === "checking";
  const editing =
    replaceToken || (!connected && !(checking && view.toolCount > 0));
  const disabled = busy || checking;
  const problem = localError || error || (!connected && view.error);
  async function openTokenPage() {
    setLocalError("");
    const result = await client
      .openExternal(tencentDocsTokenPage)
      .catch(() => null);
    if (!result?.ok) setLocalError("无法打开腾讯文档授权页，请重试。");
  }
  async function connect() {
    if (disabled || !editing) return;
    const parsed = tencentDocsToken.safeParse(token);
    if (!parsed.success) {
      setLocalError("请输入腾讯文档个人 Token。");
      return;
    }
    setLocalError("");
    if (
      await send({
        type: "capabilities.tencentDocs",
        action: "connect",
        token: parsed.data,
      })
    ) {
      setToken("");
      setReplaceToken(false);
    }
  }
  async function disconnect() {
    if (
      !(await confirm({
        title: "断开腾讯文档？",
        subject: "腾讯文档",
        description: "此设备会清除保存的腾讯文档 Token。",
        confirm: "断开连接",
      }))
    )
      return;
    await send({ type: "capabilities.tencentDocs", action: "disconnect" });
  }
  const checkConnection = () => {
    setLocalError("");
    void send({ type: "capabilities.tencentDocs", action: "refresh" });
  };
  return (
    <form
      className="capability-add-form"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <div className="capability-detail-body tencent-docs-connection">
        {children}
        {editing && (
          <section className="capability-section tencent-docs-credentials">
            <div className="capability-form-label-row">
              <label className="ui-label" htmlFor={inputId}>
                {tr("个人 Token")}
              </label>
              <button
                className="ui-button ui-button--outline ui-button--small"
                type="button"
                disabled={disabled}
                onClick={() => void openTokenPage()}
              >
                {tr("获取 Token")}
                <DesignIcon name="external" />
              </button>
            </div>
            <input
              id={inputId}
              className="ui-input tencent-docs-token"
              type="password"
              value={token}
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              placeholder={tr("粘贴个人 Token")}
              onChange={(event) => {
                setToken(event.target.value);
                setLocalError("");
                onEdit();
              }}
            />
          </section>
        )}
        {problem && (
          <ErrorNotice error={problem} className="ui-error" role="alert" />
        )}
      </div>
      <footer className="ui-dialog-footer tencent-docs-footer">
        {view.hasToken && !replaceToken && (
          <button
            type="button"
            className="ui-button ui-button--ghost"
            disabled={disabled}
            onClick={() => void disconnect()}
          >
            {tr("断开连接")}
          </button>
        )}
        <div className="tencent-docs-actions">
          {!editing ? (
            <>
              <button
                type="button"
                className="ui-button ui-button--ghost"
                disabled={disabled}
                onClick={() => {
                  setLocalError("");
                  onEdit();
                  setReplaceToken(true);
                }}
              >
                {tr("更换 Token")}
              </button>
              <button
                type="button"
                className="ui-button ui-button--outline"
                disabled={disabled}
                onClick={checkConnection}
              >
                {tr("检查连接")}
              </button>
            </>
          ) : (
            <>
              {replaceToken && (
                <button
                  type="button"
                  className="ui-button ui-button--ghost"
                  disabled={disabled}
                  onClick={() => {
                    setToken("");
                    setReplaceToken(false);
                    setLocalError("");
                    onEdit();
                  }}
                >
                  {tr("取消")}
                </button>
              )}
              {!replaceToken &&
                view.hasToken &&
                view.status === "unavailable" && (
                  <button
                    type="button"
                    className="ui-button ui-button--outline"
                    disabled={disabled}
                    onClick={checkConnection}
                  >
                    {tr("检查连接")}
                  </button>
                )}
              <button
                type="submit"
                className="ui-button ui-button--primary"
                disabled={disabled || !token.trim()}
              >
                {tr(replaceToken ? "保存" : "连接")}
              </button>
            </>
          )}
        </div>
      </footer>
    </form>
  );
}
