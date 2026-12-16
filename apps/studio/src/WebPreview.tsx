import { useT } from "./localization.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useAppClient, useStudioRuntime } from "./runtime.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ResourceView,
  WebPreviewState,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { previewBounds, previewCovered } from "./web-preview-layout.ts";

export type WebPreviewDocument = Extract<ResourceView, { kind: "web" }> & {
  /** Stable document identity; URL changes do not create a second tab. */
  path: string;
};

interface WebPreviewProps {
  document: WebPreviewDocument;
  visible: boolean;
  onReload?: (document: WebPreviewDocument) => Promise<void>;
  onOpenExternal?: (url: string) => void | Promise<void>;
  onNotice?: (message: string, kind?: "error") => void;
  onLocationChange?: (id: string, url: string) => void;
}

function locationLabel(value: string): string {
  try {
    const url = new URL(value);
    return url.host + url.pathname + url.search + url.hash;
  } catch {
    return value;
  }
}

/** A native isolated guest paints only inside this placeholder; its lifetime is the tab's. */
export function WebPreview({
  document: tab,
  visible,
  onReload,
  onOpenExternal,
  onNotice,
  onLocationChange,
}: WebPreviewProps) {
  const tr = useT();
  const api = useAppClient();
  const { WebSurface } = useStudioRuntime();
  const stage = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<WebPreviewState>({
    id: tab.path,
    url: tab.url,
    status: "loading",
  });
  const [revision, setRevision] = useState(0);
  const [recovering, setRecovering] = useState(false);
  const [covered, setCovered] = useState(false);
  const opened = useRef("");
  const lastRevision = useRef(0);
  const previousService = useRef(tab.service?.state);
  const snapshot = useRef<string | undefined>(undefined);
  const current = useRef({ tab, visible, state });
  current.current = { tab, visible, state };
  if (state.snapshot) snapshot.current = state.snapshot;
  const serviceState = tab.service?.state;
  const displayState =
    serviceState === "stopped" && !recovering
      ? "stopped"
      : serviceState === "failed" && !recovering
        ? "failed"
        : recovering
          ? "loading"
          : state.status === "closed"
            ? "failed"
            : state.status;
  const location = state.status === "ready" ? state.url || tab.url : tab.url;
  useEffect(() => {
    onLocationChange?.(tab.path, location);
  }, [location, tab.path, onLocationChange]);
  useEffect(
    () => () => onLocationChange?.(tab.path, ""),
    [tab.path, onLocationChange],
  );

  useEffect(() => {
    if (!api?.onWebPreview) {
      setState({
        id: tab.path,
        url: tab.url,
        status: "failed",
        error: "网页预览连接不可用。",
      });
      return;
    }
    let mounted = true;
    const unsubscribe = api.onWebPreview((next) => {
      if (mounted && next.id === tab.path) setState(next);
    });
    return () => {
      mounted = false;
      unsubscribe();
      void api.webPreview({ type: "close", id: tab.path });
      opened.current = "";
    };
  }, [tab.path]);

  useEffect(() => {
    const node = stage.current;
    const priorService = previousService.current;
    previousService.current = serviceState;
    if (
      !api?.webPreview ||
      !node ||
      serviceState === "stopped" ||
      serviceState === "failed"
    )
      return;
    let active = true;
    const key = tab.path + "\n" + tab.url;
    const changed = opened.current !== key;
    const resumed = priorService === "stopped" || priorService === "failed";
    const refresh = revision !== lastRevision.current;
    lastRevision.current = revision;
    if (!changed && !resumed && !refresh) return;
    opened.current = key;
    setState((previous) => ({
      ...previous,
      id: tab.path,
      url: tab.url,
      status: "loading",
      error: undefined,
    }));
    const command = changed
      ? {
          type: "open" as const,
          id: tab.path,
          url: tab.url,
          title: tab.title,
          bounds: previewBounds(node.getBoundingClientRect()),
          visible: false,
        }
      : { type: "reload" as const, id: tab.path };
    void api.webPreview(command).then(
      (reply) => {
        if (!active) return;
        setState(
          reply.ok
            ? reply.value
            : {
                id: tab.path,
                url: tab.url,
                status: "failed",
                error: reply.error,
              },
        );
      },
      (error: unknown) => {
        if (active)
          setState({
            id: tab.path,
            url: tab.url,
            status: "failed",
            error:
              error instanceof Error ? error.message : "无法连接预览页面。",
          });
      },
    );
    return () => {
      active = false;
    };
  }, [tab.path, tab.url, tab.title, serviceState, revision]);

  useLayoutEffect(() => {
    const node = stage.current;
    if (!node || !api?.webPreview) return;
    let frame = 0,
      disposed = false,
      lastLayout = "";
    const measure = () => {
      frame = 0;
      if (disposed) return;
      const value = current.current;
      const rect = node.getBoundingClientRect();
      const blocked =
        value.visible && value.state.status === "ready" && previewCovered(node);
      setCovered((previous) => (previous === blocked ? previous : blocked));
      const showing =
        value.visible &&
        !recovering &&
        value.state.status === "ready" &&
        value.tab.service?.state !== "stopped" &&
        value.tab.service?.state !== "failed" &&
        !blocked &&
        !!node.getClientRects().length &&
        rect.width > 0 &&
        rect.height > 0;
      const command = {
        type: "layout" as const,
        id: value.tab.path,
        bounds: previewBounds(rect),
        visible: showing,
      };
      const key = JSON.stringify(command);
      if (lastLayout === key || !opened.current) return;
      lastLayout = key;
      void api.webPreview(command).then((reply) => {
        if (!disposed && reply.ok && reply.value.snapshot)
          snapshot.current = reply.value.snapshot;
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    const mutation = new MutationObserver(schedule);
    mutation.observe(window.document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "open",
        "hidden",
        "class",
        "style",
        "aria-expanded",
        "data-state",
        "data-preview",
      ],
    });
    window.addEventListener("resize", schedule);
    window.document.addEventListener("scroll", schedule, true);
    window.document.addEventListener("transitionrun", schedule, true);
    window.document.addEventListener("transitionend", schedule, true);
    measure();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", schedule);
      window.document.removeEventListener("scroll", schedule, true);
      window.document.removeEventListener("transitionrun", schedule, true);
      window.document.removeEventListener("transitionend", schedule, true);
      void api.webPreview({
        type: "layout",
        id: tab.path,
        bounds: previewBounds(node.getBoundingClientRect()),
        visible: false,
      });
    };
  }, [tab.path, visible, state.status, serviceState, recovering]);

  async function reload() {
    if (recovering) return;
    setRecovering(true);
    setState((previous) => ({
      ...previous,
      status: "loading",
      error: undefined,
    }));
    try {
      if (onReload) await onReload(tab);
      else if (tab.service && tab.service.state !== "running")
        throw new Error("预览服务尚未启动。");
      setRevision((value) => value + 1);
    } catch (error) {
      setState({
        id: tab.path,
        url: tab.url,
        status: "failed",
        error:
          error instanceof Error ? error.message : "预览尚未恢复，请重试。",
      });
    } finally {
      setRecovering(false);
    }
  }
  async function external() {
    const url = state.url || tab.url;
    try {
      if (onOpenExternal) {
        await onOpenExternal(url);
        return;
      }
      const result = await api.openExternal(url);
      if (result && !result.ok) onNotice?.(result.error, "error");
    } catch (error) {
      onNotice?.(
        error instanceof Error ? error.message : "暂时无法在浏览器打开。",
        "error",
      );
    }
  }
  const error = tab.service?.error || state.error;

  return (
    <section
      className="content-web-preview"
      data-web-state={displayState}
      aria-label={tab.title}
      aria-busy={displayState === "loading"}
    >
      <div className="content-web-toolbar">
        <DesignIcon name="globe" />
        <span className="content-web-location" title={state.url || tab.url}>
          {locationLabel(state.url || tab.url)}
        </span>
        <button
          className="ui-icon-button"
          type="button"
          aria-label={tr("刷新预览")}
          data-tooltip={tr("刷新预览")}
          disabled={recovering}
          onClick={() => void reload()}
        >
          <DesignIcon name="refresh" />
        </button>
      </div>
      <div className="content-web-stage">
        <div
          className="content-web-frame"
          ref={stage}
          aria-hidden={WebSurface ? undefined : true}
        >
          {WebSurface && (
            <WebSurface
              id={tab.path}
              title={tab.title}
              url={tab.url}
              visible={visible && displayState === "ready" && !covered}
            />
          )}
          {covered && snapshot.current && (
            <img
              className="content-web-snapshot"
              alt=""
              src={snapshot.current}
            />
          )}
        </div>
        {displayState !== "ready" && (
          <div
            className="content-web-notice"
            data-state={displayState}
            role="status"
            aria-live="polite"
          >
            <span className="content-web-notice-mark">
              {displayState === "loading" ? (
                <span className="ui-spinner" />
              ) : (
                <DesignIcon
                  name={displayState === "stopped" ? "pause" : "alert-circle"}
                />
              )}
            </span>
            <h3>
              {displayState === "loading"
                ? tr("正在打开预览")
                : displayState === "stopped"
                  ? tr("预览服务已停止")
                  : tr("暂时无法打开预览")}
            </h3>
            {displayState === "failed" && error ? (
              <ErrorNotice
                error={error}
                fallback="请检查页面地址或本地服务，然后重新加载。"
              />
            ) : (
              <p>
                {tr(
                  displayState === "loading"
                    ? "正在连接页面。"
                    : displayState === "stopped"
                      ? "页面依赖的服务当前未运行，恢复后可以重新加载。"
                      : "请检查页面地址或本地服务，然后重新加载。",
                )}
              </p>
            )}
            {displayState !== "loading" && (
              <div className="content-web-recovery">
                <button
                  className="ui-button ui-button--ghost"
                  type="button"
                  onClick={() => void reload()}
                >
                  {tr("重新加载")}
                </button>
                <button
                  className="collaboration-link"
                  type="button"
                  onClick={() => void external()}
                >
                  {tr("在浏览器打开")}
                  <DesignIcon name="external" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
