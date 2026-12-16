import { useEffect, useId, useRef, useState } from "react";
import type {
  CapabilityEntry,
  CommandResult,
  RendererCommand,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import {
  OrganizationModal,
  type Confirmation,
} from "./OrganizationDialogs.tsx";

type ConnectorSave = Extract<
  RendererCommand,
  { type: "capabilities.connector.save" }
>;

export function ConnectorEditor({
  entry,
  needsAuthorization,
  revision,
  send,
  openExternal,
  close,
  saved,
  confirm,
}: {
  entry?: CapabilityEntry;
  needsAuthorization?: boolean;
  revision: number;
  send(command: RendererCommand): Promise<CommandResult>;
  openExternal(url: string): Promise<void>;
  close(): void;
  saved(id: string): void;
  confirm(value: Confirmation): Promise<boolean>;
}) {
  const tr = useT(),
    id = useId();
  const [address, setAddress] = useState(entry?.source?.location ?? "");
  const [name, setName] = useState(entry?.name ?? "");
  const [summary, setSummary] = useState(entry?.summary ?? "");
  const [pending, setPending] = useState(false);
  const [awaitingBrowser, setAwaitingBrowser] = useState(false);
  const [authorization, setAuthorization] = useState<
    "none" | "optional" | "required" | "token"
  >(needsAuthorization ? "required" : "none");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const named = useRef(!!entry),
    busy = useRef(false),
    attempt = useRef<string | undefined>(undefined);
  const active = useRef(true),
    sendLatest = useRef(send);
  sendLatest.current = send;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (attempt.current)
        void sendLatest
          .current({
            type: "capabilities.connector.authorization",
            attemptId: attempt.current,
            action: "cancel",
          })
          .catch(() => {});
    };
  }, []);
  const changedAddress = address.trim() !== entry?.source?.location;
  const dirty =
    changedAddress ||
    name !== (entry?.name ?? "") ||
    summary !== (entry?.summary ?? "") ||
    !!token;
  const confirmConnection =
    !entry || changedAddress || authorization === "token";

  function updateAddress(value: string) {
    setAddress(value);
    setError("");
    setAuthorization("none");
    setToken("");
    if (!named.current) {
      try {
        setName(new URL(value.trim()).hostname.slice(0, 100));
      } catch {
        setName("");
      }
    }
  }
  async function cancelAuthorization() {
    const attemptId = attempt.current;
    attempt.current = undefined;
    setAwaitingBrowser(false);
    if (attemptId)
      await sendLatest
        .current({
          type: "capabilities.connector.authorization",
          attemptId,
          action: "cancel",
        })
        .catch(() => {});
  }
  async function submit(auth?: ConnectorSave["authorization"]) {
    if (busy.current || !address.trim() || !name.trim()) return;
    if (auth?.kind === "token" && !auth.token) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const result = await send({
        type: "capabilities.connector.save",
        id: entry?.id,
        expectedRevision: revision,
        details: {
          name: name.trim(),
          summary: summary.trim(),
          address: address.trim(),
        },
        authorization: auth,
      });
      let status = result.connectorCheck;
      if (!active.current) {
        if (status?.state === "authorizing")
          void sendLatest
            .current({
              type: "capabilities.connector.authorization",
              attemptId: status.attemptId,
              action: "cancel",
            })
            .catch(() => {});
        return;
      }
      if (status?.state === "authorization") {
        setAuthorization(auth?.kind === "token" ? "token" : "required");
        if (auth?.kind === "token") setError("服务未接受这份访问令牌。");
        return;
      }
      if (status?.state === "authorizing") {
        const attemptId = status.attemptId;
        attempt.current = attemptId;
        setAwaitingBrowser(true);
        await openExternal(status.url);
        do {
          await new Promise((resolve) => setTimeout(resolve, 550));
          if (attempt.current !== attemptId || !active.current) return;
          status = (
            await sendLatest.current({
              type: "capabilities.connector.authorization",
              attemptId,
              action: "status",
            })
          ).connectorCheck;
          if (attempt.current !== attemptId || !active.current) return;
        } while (status?.state === "pending");
        attempt.current = undefined;
      }
      if (status?.state !== "connected" && status?.state !== "saved")
        throw Error("操作未能完成，请重试。");
      if (active.current) saved(status.id);
    } catch (cause) {
      await cancelAuthorization();
      if (active.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busy.current = false;
      if (active.current) {
        setPending(false);
        setAwaitingBrowser(false);
      }
    }
  }
  async function dismiss() {
    if (awaitingBrowser) {
      await cancelAuthorization();
      return;
    }
    if (busy.current) return;
    if (
      !dirty ||
      (await confirm({
        title: "放弃未保存的修改？",
        description: "",
        confirm: "放弃修改",
        cancel: "继续编辑",
        danger: true,
      }))
    )
      close();
  }
  return (
    <OrganizationModal
      configuration
      className="workbench-editor-dialog connector-editor-dialog"
      busy={pending && !awaitingBrowser}
      title={entry ? "编辑连接器" : "添加连接器"}
      onClose={() => void dismiss()}
    >
      <form
        className="workbench-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(
            authorization === "token"
              ? { kind: "token", token: token.trim() }
              : undefined,
          );
        }}
      >
        <div className="workbench-editor-body">
          <label
            className="workbench-input-field ui-label"
            htmlFor={id + "-address"}
          >
            {tr("MCP 服务地址")}
            <input
              id={id + "-address"}
              className="ui-input"
              type="url"
              required
              disabled={pending}
              data-dialog-initial-focus
              autoComplete="off"
              spellCheck={false}
              maxLength={8192}
              placeholder="https://example.com/mcp"
              value={address}
              onChange={(event) => updateAddress(event.target.value)}
            />
          </label>
          <label
            className="workbench-input-field ui-label"
            htmlFor={id + "-name"}
          >
            {tr("名称")}
            <input
              id={id + "-name"}
              className="ui-input"
              type="text"
              required
              disabled={pending}
              maxLength={100}
              value={name}
              onChange={(event) => {
                named.current = true;
                setName(event.target.value);
              }}
            />
          </label>
          <label
            className="workbench-input-field ui-label"
            htmlFor={id + "-purpose"}
          >
            {tr("用途（可选）")}
            <textarea
              id={id + "-purpose"}
              className="ui-input"
              rows={2}
              disabled={pending}
              maxLength={1200}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
            />
          </label>
          {entry && !entry.authenticated && authorization === "none" && (
            <button
              type="button"
              className="workbench-add-link creation-source-picker"
              disabled={pending}
              onClick={() => {
                setAuthorization("optional");
                setError("");
              }}
            >
              {tr("配置访问授权")}
            </button>
          )}
          {(authorization !== "none" ||
            (entry?.authenticated && !changedAddress)) && (
            <section className="creation-resource-section connector-editor-authorization">
              <div className="workbench-section-line">
                <h3>{tr("访问授权")}</h3>
                {authorization === "none" && (
                  <span className="ui-hint">{tr("已配置")}</span>
                )}
              </div>
              {awaitingBrowser ? (
                <p role="status">{tr("正在等你在浏览器中完成授权。")}</p>
              ) : (
                <>
                  {authorization === "required" && (
                    <p>{tr("此 MCP 服务需要授权。")}</p>
                  )}
                  <div className="connector-editor-auth-actions">
                    <button
                      className="ui-button"
                      type="button"
                      disabled={pending}
                      onClick={() => void submit({ kind: "browser" })}
                    >
                      <DesignIcon name="globe" />
                      {tr("在浏览器授权")}
                    </button>
                    {authorization !== "token" && (
                      <button
                        className="ui-button"
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          setAuthorization("token");
                          setError("");
                        }}
                      >
                        {tr("填写访问令牌")}
                      </button>
                    )}
                    {entry?.authenticated && authorization === "none" && (
                      <button
                        className="ui-button ui-button--ghost"
                        type="button"
                        disabled={pending}
                        onClick={() => void submit({ kind: "none" })}
                      >
                        {tr("清除授权并重新检测")}
                      </button>
                    )}
                  </div>
                  {authorization === "token" && (
                    <label
                      className="workbench-input-field ui-label"
                      htmlFor={id + "-token"}
                    >
                      {tr("访问令牌")}
                      <input
                        id={id + "-token"}
                        className="ui-input"
                        type="password"
                        autoComplete="new-password"
                        autoFocus
                        maxLength={2048}
                        required
                        value={token}
                        disabled={pending}
                        onChange={(event) => {
                          setToken(event.target.value);
                          setError("");
                        }}
                      />
                    </label>
                  )}
                </>
              )}
            </section>
          )}
          {error && <ErrorNotice error={error} role="alert" />}
        </div>
        <footer className="dialog-actions">
          <button
            type="button"
            className="ui-button"
            disabled={pending && !awaitingBrowser}
            onClick={() => void dismiss()}
          >
            {tr(awaitingBrowser ? "取消授权" : "取消")}
          </button>
          <button
            className="ui-button ui-button--primary"
            type="submit"
            disabled={
              pending ||
              !address.trim() ||
              !name.trim() ||
              !dirty ||
              authorization === "required" ||
              (authorization === "token" && !token.trim())
            }
          >
            {tr(
              pending
                ? "正在检测连接…"
                : confirmConnection
                  ? entry
                    ? "检测并保存"
                    : "检测并添加"
                  : "保存修改",
            )}
          </button>
        </footer>
      </form>
    </OrganizationModal>
  );
}
