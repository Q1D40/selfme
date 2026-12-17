import { useLocale, useT } from "./localization.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { presentError } from "../../../packages/contracts/src/error-presentation.ts";
import type { AppLocale } from "../../../packages/contracts/src/language.ts";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type {
  ConversationPermissionView,
  DesktopAPI,
  PermissionMode,
  PermissionOption,
  Snapshot,
} from "../../../packages/contracts/src/contracts.ts";
import { PERMISSION_MODES } from "../../../packages/contracts/src/permission-modes.ts";
import type { AgentToolId } from "../../../packages/contracts/src/ui-services.ts";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import type { Confirmation } from "./OrganizationDialogs.tsx";
import { captureAppFocus, restoreAppFocus } from "./focus-modality.ts";
import {
  permissionNeedsConfirmation,
  PermissionSelectionError,
  readPermissions,
  selectPermissions,
} from "./permission-client.ts";

const modeIds = new Set<PermissionMode>(PERMISSION_MODES);
const iconNames = new Set<DesignIconName>([
  "lock",
  "eye",
  "settings",
  "sparkles",
  "alert-circle",
  "edit",
  "list",
]);
const icon = (value?: string): DesignIconName =>
  iconNames.has(value as DesignIconName) ? (value as DesignIconName) : "lock";

export function permissionTooltip(
  view: ConversationPermissionView | null,
  label: string,
  error: string,
  tr: (source: string) => string = (source) => source,
  locale: AppLocale = "zh-CN",
): string {
  const failure = error || view?.error || "";
  return (
    tr("对话权限") +
    " · " +
    tr(label) +
    (view?.pending
      ? "; " + tr("待生效 · 下一次执行") + ": " + tr(view.pending.label)
      : "") +
    (failure ? "; " + presentError(failure, locale).text : "")
  );
}

/** Core owns the conversation policy and any restrictions on the available options. */
export function PermissionMenuContents({
  view,
  error,
  loading,
  changing,
  running,
  onChoose,
  onRetry,
}: {
  view: ConversationPermissionView | null;
  error: string;
  loading: boolean;
  changing: boolean;
  running: boolean;
  onChoose: (option: PermissionOption) => void;
  onRetry: () => void;
}) {
  const tr = useT();
  const failure = error || view?.error || "";
  const pending = view?.pending;
  const message =
    failure ||
    (changing
      ? "正在核对权限…"
      : pending
        ? tr(
            "下一次开始工作时使用“{0}”。当前工作与待确认操作保持原权限。",
            tr(pending.label),
          )
        : loading
          ? "正在读取实际权限…"
          : running
            ? "调整将在下一次执行时生效。"
            : "");
  return (
    <>
      <div className="permission-menu-header">
        <strong>{tr("对话权限")}</strong>
      </div>
      {view && (
        <p className="permission-menu-context">
          {tr("当前：")}
          {tr(view.active.label)}
        </p>
      )}
      {failure ? (
        <div className="permission-menu-status" data-tone="warning">
          <ErrorNotice
            error={failure}
            fallback="未能取得当前权限，请重试。"
            role="status"
          />
        </div>
      ) : (
        !!message && (
          <p className="permission-menu-status" role="status">
            {tr(message)}
          </p>
        )
      )}
      {view?.options.map((option, index) => (
        <Fragment key={option.id}>
          {option.id === "inherited" && index > 0 && (
            <div className="ui-popup-separator" role="separator" />
          )}
          <button
            className="ui-popup-item permission-menu-item"
            type="button"
            role="menuitemradio"
            data-permission-mode={option.id}
            aria-checked={
              option.id === (view.pendingSelection ?? view.selection)
            }
            disabled={
              changing || loading || !view.editable || !option.available
            }
            onClick={() => onChoose(option)}
          >
            <DesignIcon name={icon(option.icon)} />
            <span className="permission-option-copy">
              <strong>{tr(option.label)}</strong>
              <small>{tr(option.description)}</small>
              {(option.reason || option.id === view.pendingSelection) && (
                <small className="permission-option-reason">
                  {tr(option.reason || tr("待生效 · 下一次执行"))}
                </small>
              )}
            </span>
            <DesignIcon name="check" className="ui-check" />
          </button>
        </Fragment>
      ))}
      {!!failure && (
        <button
          className="ui-popup-item"
          type="button"
          role="menuitem"
          disabled={loading || changing}
          onClick={onRetry}
        >
          <DesignIcon name="refresh" />
          <span>{tr("重新读取权限")}</span>
        </button>
      )}
      <p className="permission-menu-footer">
        {tr("适用于 SelfMe 和本对话的所有专家。")}
      </p>
    </>
  );
}

/** Key this component by the draft/conversation scope so late replies cannot cross owners. */
export function PermissionPicker({
  scopeKey,
  draftAssistantTool,
  targetToolId,
  conversationId,
  projectId,
  refreshKey,
  disabled = false,
  running = false,
  draftMode,
  draftConfirmed,
  send,
  confirm,
  onDraftChange,
  onSnapshot,
  onChanging,
}: {
  scopeKey: string;
  draftAssistantTool?: AgentToolId;
  targetToolId?: AgentToolId;
  conversationId?: string;
  projectId?: string | null;
  refreshKey: string;
  disabled?: boolean;
  running?: boolean;
  draftMode?: PermissionMode;
  draftConfirmed?: boolean;
  send?: DesktopAPI["send"];
  confirm: (value: Confirmation) => Promise<boolean>;
  onDraftChange: (mode: PermissionMode, confirmed: boolean) => void;
  onSnapshot: (snapshot: Snapshot) => void;
  onChanging: (scopeKey: string, changing: boolean) => void;
}) {
  const tr = useT();
  const locale = useLocale();
  const menuId = useId();
  const [view, setView] = useState<ConversationPermissionView | null>(null),
    [open, setOpen] = useState(false),
    [loading, setLoading] = useState(!!send),
    [changing, setChanging] = useState(false),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0),
    [position, setPosition] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null),
    life = useRef(0),
    reads = useRef(0),
    changingNow = useRef(false),
    callbacks = useRef({ onDraftChange, onSnapshot, onChanging }),
    draft = useRef({ mode: draftMode, confirmed: draftConfirmed });
  const latest = useRef({ disabled, loading, send, view });
  latest.current = { disabled, loading, send, view };
  callbacks.current = { onDraftChange, onSnapshot, onChanging };
  draft.current = { mode: draftMode, confirmed: draftConfirmed };
  const scope = {
    ...(conversationId ? { conversationId } : projectId ? { projectId } : {}),
    ...(targetToolId ? { targetToolId } : {}),
    ...(!conversationId && draftAssistantTool
      ? { toolId: draftAssistantTool }
      : {}),
  };
  useEffect(() => {
    life.current++;
    return () => {
      life.current++;
      reads.current++;
      callbacks.current.onChanging(scopeKey, false);
    };
  }, [scopeKey]);
  useEffect(() => {
    if (!send || changingNow.current) return;
    const owner = life.current,
      request = ++reads.current;
    let cancelled = false;
    const current = () =>
      !cancelled && life.current === owner && reads.current === request;
    setLoading(true);
    const validatingDraft =
      !conversationId &&
      !!draft.current.mode &&
      draft.current.mode !== "inherited";
    if (validatingDraft) callbacks.current.onChanging(scopeKey, true);
    setError("");
    void (async () => {
      try {
        const value = await readPermissions(send, scope, {
          isCurrent: current,
          draftMode: draft.current.mode,
          draftConfirmed: draft.current.confirmed,
          onBase: setView,
        });
        if (!value || !current()) return;
        if (
          validatingDraft &&
          draft.current.mode === "full-access" &&
          value.permissions.selection === "inherited"
        ) {
          callbacks.current.onDraftChange("inherited", false);
          setError("当前工具未提供完全访问，已恢复为沿用本机配置。");
        }
        setView(value.permissions);
        callbacks.current.onSnapshot(value.snapshot);
      } catch (cause) {
        if (current()) {
          if (cause instanceof PermissionSelectionError) {
            setView(cause.result.permissions);
            callbacks.current.onSnapshot(cause.result.snapshot);
          }
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        if (current()) {
          setLoading(false);
          if (validatingDraft) callbacks.current.onChanging(scopeKey, false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // The saved draft value changes only after this component receives a successful
    // select reply; it must not trigger a duplicate read of that reply.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, conversationId, projectId, refreshKey, send, retry]);
  const locked = disabled || !send || (!!view && !view.editable);
  useEffect(() => {
    if (locked) setOpen(false);
  }, [locked]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !menu.current?.contains(event.target)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const locate = () => {
      if (!trigger.current || !menu.current) return;
      setPosition(
        window.SelfMeUIRuntime.popupPosition(
          trigger.current.getBoundingClientRect(),
          menu.current.getBoundingClientRect(),
          { width: innerWidth, height: innerHeight },
          false,
        ),
      );
    };
    locate();
    window.addEventListener("resize", locate);
    return () => window.removeEventListener("resize", locate);
  }, [open, view, error, loading, changing]);
  function close(focus = false) {
    setOpen(false);
    if (focus && trigger.current)
      restoreAppFocus(captureAppFocus(trigger.current), {
        target: trigger.current,
      });
  }
  async function choose(option: PermissionOption) {
    if (
      !view ||
      !send ||
      locked ||
      loading ||
      changingNow.current ||
      !option.available ||
      !modeIds.has(option.id as PermissionMode)
    )
      return;
    const owner = life.current,
      chosen = option.id as PermissionMode;
    const maySelect = () => {
      const now = latest.current;
      return (
        owner === life.current &&
        !now.disabled &&
        !now.loading &&
        !!now.send &&
        !!now.view?.editable &&
        now.view.executionEpoch === view.executionEpoch &&
        (now.view.pendingSelection ?? now.view.selection) ===
          (view.pendingSelection ?? view.selection) &&
        now.view.options.some(
          (candidate) => candidate.id === chosen && candidate.available,
        )
      );
    };
    let confirmed =
      !conversationId &&
      chosen === "full-access" &&
      view.selection === "full-access" &&
      draft.current.confirmed === true;
    if (permissionNeedsConfirmation(view, option)) {
      close(true);
      confirmed = await confirm({
        title: "允许完全访问？",
        subject: tr("对话权限"),
        description:
          "SelfMe 和本对话的所有专家都将请求使用完全访问权限，可能访问项目外的文件和网络，并跳过常规审批。各工具和系统仍可限制访问。",
        confirm: "启用完全访问",
        cancel: "取消",
        danger: true,
      });
      if (!confirmed || !maySelect()) return;
    }
    if (!maySelect()) return;
    reads.current++;
    changingNow.current = true;
    setChanging(true);
    setLoading(false);
    callbacks.current.onChanging(scopeKey, true);
    setError("");
    try {
      const value = await selectPermissions(
        send,
        scope,
        chosen,
        confirmed,
        view.executionEpoch,
        maySelect,
        view.pendingSelection ?? view.selection,
      );
      if (!value || !maySelect()) return;
      setView(value.permissions);
      if (!conversationId) callbacks.current.onDraftChange(chosen, confirmed);
      callbacks.current.onSnapshot(value.snapshot);
      close(true);
    } catch (cause) {
      if (maySelect()) {
        if (cause instanceof PermissionSelectionError) {
          setView(cause.result.permissions);
          callbacks.current.onSnapshot(cause.result.snapshot);
        }
        setError(cause instanceof Error ? cause.message : String(cause));
        setOpen(true);
      }
    } finally {
      if (owner === life.current) {
        changingNow.current = false;
        setChanging(false);
        callbacks.current.onChanging(scopeKey, false);
      }
    }
  }
  function keys(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      if (open) close();
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || locked)
      return;
    event.preventDefault();
    setOpen(true);
    requestAnimationFrame(() => {
      const items = Array.from(
        menu.current?.querySelectorAll<HTMLButtonElement>(
          '[role^="menuitem"]:not(:disabled)',
        ) ?? [],
      );
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      items[
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : index < 0
              ? event.key === "ArrowUp"
                ? items.length - 1
                : 0
              : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) %
                items.length
      ]?.focus({ preventScroll: true });
    });
  }
  const label = view?.active.label ?? (loading ? "读取权限…" : "权限未读取");
  const tooltip = permissionTooltip(view, label, error, tr, locale);
  return (
    <div className="composer-permission-picker" ref={root}>
      <button
        className="collaboration-permission"
        type="button"
        ref={trigger}
        disabled={locked || (loading && !view)}
        aria-label={tooltip}
        data-tooltip={tooltip}
        data-pending={!!view?.pending}
        data-unavailable={view?.supported === false}
        aria-haspopup="menu"
        aria-controls={menuId}
        aria-expanded={open}
        onKeyDown={keys}
        onClick={() => setOpen((value) => !value)}
      >
        <DesignIcon name={icon(view?.active.icon)} />
        <span className="permission-trigger-label">
          {locale === "en" ? tr("权限") : tr("对话权限")}
        </span>
        <span className="permission-pending-mark" aria-hidden="true" />
        <DesignIcon name="chevron-down" />
      </button>
      {open &&
        createPortal(
          <div
            className="ui-popup conversation-permissions-menu"
            id={menuId}
            role="menu"
            aria-label={tr("当前对话权限")}
            ref={menu}
            style={position}
            onKeyDown={keys}
          >
            <PermissionMenuContents
              view={view}
              error={error}
              loading={loading}
              changing={changing}
              running={running}
              onChoose={(option) => void choose(option)}
              onRetry={() => setRetry((value) => value + 1)}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}
