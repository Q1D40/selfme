import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  Conversation,
  Project,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { captureAppFocus, restoreAppFocus } from "./focus-modality.ts";

export type Confirmation = {
  title: string;
  subject?: string;
  description: string;
  confirm?: string;
  cancel?: string;
  danger?: boolean;
};
export function useConfirmation() {
  const tr = useT();
  const [request, setRequest] = useState<
    (Confirmation & { resolve: (yes: boolean) => void }) | null
  >(null);
  const pending = useRef<((yes: boolean) => void) | null>(null),
    descriptionId = useId();
  useEffect(() => () => pending.current?.(false), []);
  const confirm = (value: Confirmation) =>
    new Promise<boolean>((resolve) => {
      pending.current?.(false);
      pending.current = resolve;
      setRequest({ ...value, resolve });
    });
  const settle = (yes: boolean) => {
    pending.current = null;
    request?.resolve(yes);
    setRequest(null);
  };
  return {
    confirm,
    confirmation: request && (
      <OrganizationModal
        title={tr(request.title)}
        onClose={() => settle(false)}
        confirmation
        tone={request.danger ? "danger" : "neutral"}
        descriptionId={descriptionId}
      >
        <div className="ui-confirm-body">
          {request.subject && (
            <p className="ui-confirm-subject">{request.subject}</p>
          )}
          <p className="ui-confirm-description" id={descriptionId}>
            {tr(request.description)}
          </p>
        </div>
        <footer className="ui-confirm-footer dialog-actions">
          <button
            className="ui-button"
            type="button"
            data-dialog-initial-focus
            onClick={() => settle(false)}
          >
            {tr(request.cancel ?? "取消")}
          </button>
          <button
            className={`ui-button ${request.danger ? "ui-button--danger" : "ui-button--primary"}`}
            type="button"
            onClick={() => settle(true)}
          >
            {tr(request.confirm ?? "确认")}
          </button>
        </footer>
      </OrganizationModal>
    ),
  };
}

export function OrganizationModal({
  title,
  translateTitle = true,
  back = false,
  onClose,
  children,
  confirmation = false,
  tone = "neutral",
  configuration = false,
  descriptionId,
  busy = false,
  className,
}: {
  title: string;
  translateTitle?: boolean;
  back?: boolean;
  onClose: () => void;
  children: ReactNode;
  confirmation?: boolean;
  tone?: "danger" | "neutral";
  configuration?: boolean;
  descriptionId?: string;
  busy?: boolean;
  className?: string;
}) {
  const tr = useT();
  const ref = useRef<HTMLDialogElement>(null),
    prefix = useId(),
    callback = useRef(onClose),
    outside = useRef(false);
  callback.current = onClose;
  useLayoutEffect(() => {
    const opener = captureAppFocus(),
      node = ref.current;
    node?.showModal();
    const initial = node?.querySelector<HTMLElement>(
      "[data-dialog-initial-focus]",
    );
    if (initial) restoreAppFocus(opener, { target: initial });
    if (
      initial instanceof HTMLInputElement &&
      initial.hasAttribute("data-dialog-select-initial")
    )
      initial.select();
    return () => {
      node?.close();
      restoreAppFocus(opener);
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`ui-dialog organization-dialog${confirmation ? "" : ` project-dialog project-edit-dialog${configuration ? " project-config-dialog" : ""}`}${className ? " " + className : ""}`}
      data-confirmation={confirmation ? tone : undefined}
      aria-labelledby={prefix}
      aria-describedby={descriptionId}
      aria-busy={busy || undefined}
      role={confirmation ? "alertdialog" : "dialog"}
      onCancel={(event) => {
        event.preventDefault();
        callback.current();
      }}
      onPointerDown={(event) => {
        const b = event.currentTarget.getBoundingClientRect();
        outside.current =
          event.target === event.currentTarget &&
          (event.clientX < b.left ||
            event.clientX > b.right ||
            event.clientY < b.top ||
            event.clientY > b.bottom);
      }}
      onClick={() => {
        if (outside.current) callback.current();
        outside.current = false;
      }}
    >
      <header className="ui-dialog-header">
        {back && (
          <button
            type="button"
            className="ui-icon-button"
            data-return-to-editor
            aria-label={tr("返回")}
            onClick={onClose}
          >
            <DesignIcon name="chevron-left" />
          </button>
        )}
        <h2 id={prefix}>{translateTitle ? tr(title) : title}</h2>
        {!confirmation && !back && (
          <button
            className="ui-icon-button"
            type="button"
            aria-label={tr("关闭窗口")}
            disabled={busy}
            onClick={onClose}
          >
            <DesignIcon name="x" className="ui-icon--small" />
          </button>
        )}
      </header>
      {children}
    </dialog>
  );
}

const validName = (value: string) =>
  value.length > 0 &&
  value.length <= 60 &&
  !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value);
const leaf = (value: string) =>
  value
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || value;
const directoryKey = (value: string) => {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith("//")
    ? normalized.toLocaleLowerCase()
    : normalized;
};
function directoryParent(value: string) {
  const display = value.replace(/\\/g, "/").replace(/\/+$/, "") || "/",
    name = leaf(display),
    parent =
      name === display ? "" : display.slice(0, display.lastIndexOf("/")) || "/",
    split = parent.lastIndexOf("/");
  return {
    name,
    parent,
    prefix: split > 0 ? parent.slice(0, split) : "",
    tail: split > 0 ? parent.slice(split) : "",
  };
}

export function ProjectEditor({
  project,
  onClose,
  onSave,
  confirm,
  chooseDirectories,
  defaultDirectory,
  errorMessage,
}: {
  project?: Project;
  errorMessage?: string | null;
  onClose: () => void;
  onSave: (
    name: string,
    directories: string[],
    createPath?: string,
  ) => Promise<boolean>;
  confirm: (value: Confirmation) => Promise<boolean>;
  chooseDirectories: () => Promise<string[] | null>;
  defaultDirectory: () => Promise<string>;
}) {
  const tr = useT();
  const [name, setName] = useState(project?.name ?? ""),
    [directories, setDirectories] = useState<string[]>(
      project?.directories ?? (project?.path ? [project.path] : []),
    ),
    [error, setError] = useState(errorMessage ?? ""),
    [invalidName, setInvalidName] = useState(false),
    [saving, setSaving] = useState(false),
    [choosing, setChoosing] = useState(false);
  const nameId = useId(),
    errorId = useId(),
    input = useRef<HTMLInputElement>(null),
    initial = useRef(JSON.stringify([name, directories])),
    composing = useRef(false),
    alive = useRef(true),
    savingRef = useRef(false),
    choosingRef = useRef(false),
    closing = useRef(false),
    directoriesRef = useRef(directories);
  directoriesRef.current = directories;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    setError(errorMessage ?? "");
  }, [errorMessage]);
  async function close() {
    if (savingRef.current || closing.current) return;
    closing.current = true;
    try {
      if (
        initial.current !== JSON.stringify([name, directories]) &&
        !(await confirm({
          title: "放弃未保存的修改？",
          description: "本次填写不会保存。",
          confirm: "放弃修改",
          cancel: "继续编辑",
          danger: true,
        }))
      )
        return;
      if (alive.current) onClose();
    } finally {
      closing.current = false;
    }
  }
  function nameError(message: string) {
    setError(message);
    setInvalidName(true);
    input.current?.focus({ preventScroll: true });
  }
  return (
    <OrganizationModal
      title={project ? tr("项目设置") : tr("新建项目")}
      onClose={() => void close()}
      configuration
      descriptionId={error ? errorId : undefined}
      busy={saving}
    >
      <form
        className="project-dialog-body"
        noValidate
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (composing.current ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229)
          )
            event.preventDefault();
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onSubmit={async (event) => {
          event.preventDefault();
          if (savingRef.current || choosingRef.current || composing.current)
            return;
          const trimmed = name.trim();
          if (!validName(trimmed)) {
            nameError("请填写 1 到 60 个字符的项目名称。");
            return;
          }
          savingRef.current = true;
          setSaving(true);
          setError("");
          setInvalidName(false);
          try {
            let createPath: string | undefined;
            if (!project && !directories.length) {
              // A logical project name is not necessarily a valid new directory name.
              if (
                /[\\/]/.test(trimmed) ||
                trimmed === "." ||
                trimmed === ".."
              ) {
                nameError(
                  "这个项目名称不能直接用作文件夹名，请选择已有文件夹，或调整名称。",
                );
                return;
              }
              const parent = await defaultDirectory();
              if (!alive.current) return;
              createPath = `${parent.replace(/[\\/]+$/, "")}/${trimmed}`;
              if (
                !(await confirm({
                  title: "创建项目目录？",
                  subject: trimmed,
                  description: `将在以下位置创建文件夹：\n${createPath}`,
                  confirm: "创建并继续",
                  cancel: "取消",
                }))
              )
                return;
              if (!alive.current) return;
            }
            if (await onSave(trimmed, directories, createPath)) {
              if (alive.current) onClose();
            } else if (alive.current)
              input.current?.focus({ preventScroll: true });
          } catch (cause) {
            if (alive.current)
              setError(cause instanceof Error ? cause.message : String(cause));
          } finally {
            savingRef.current = false;
            if (alive.current) {
              setSaving(false);
              requestAnimationFrame(() => {
                const field = input.current,
                  dialog = field?.closest("dialog");
                if (
                  field &&
                  (document.activeElement === dialog ||
                    document.activeElement === document.body)
                )
                  field.focus({ preventScroll: true });
              });
            }
          }
        }}
      >
        <div className="project-dialog-content">
          <div className="ui-field-stack">
            <label className="ui-label" htmlFor={nameId}>
              {tr("项目名称")}
            </label>
            <input
              ref={input}
              id={nameId}
              className="ui-input"
              data-dialog-initial-focus
              value={name}
              maxLength={60}
              placeholder={tr("给项目起个名字")}
              disabled={saving}
              aria-invalid={invalidName || undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setInvalidName(false);
                setError("");
              }}
            />
          </div>
          <div className="organization-directory-fields">
            <div className="organization-directory-heading">
              <span className="ui-label">{tr("项目目录")}</span>
            </div>
            <div className="organization-directory-group">
              <div
                className="organization-directory-list"
                hidden={!directories.length}
              >
                {directories.map((directory) => {
                  const location = directoryParent(directory);
                  return (
                    <div className="organization-directory-row" key={directory}>
                      <DesignIcon name="folder" />
                      <div
                        className="organization-directory-copy"
                        title={directory}
                        aria-label={directory}
                      >
                        <span>{location.name}</span>
                        {location.parent && (
                          <small className="organization-directory-parent">
                            {location.prefix ? (
                              <>
                                <span className="organization-directory-parent-prefix">
                                  {location.prefix}
                                </span>
                                <span className="organization-directory-parent-tail">
                                  {location.tail}
                                </span>
                              </>
                            ) : (
                              location.parent
                            )}
                          </small>
                        )}
                      </div>
                      <button
                        className="ui-icon-button"
                        type="button"
                        aria-label={tr("移除目录 {0}", directory)}
                        title={tr("移除关联，不删除本地文件")}
                        disabled={saving || !!project?.archivedAt}
                        onClick={() => {
                          setDirectories((values) =>
                            values.filter((value) => value !== directory),
                          );
                          setError("");
                        }}
                      >
                        <DesignIcon name="x" />
                      </button>
                    </div>
                  );
                })}
              </div>
              <button
                className="organization-directory-action"
                type="button"
                disabled={saving || choosing || !!project?.archivedAt}
                onClick={async () => {
                  if (choosingRef.current) return;
                  choosingRef.current = true;
                  setChoosing(true);
                  try {
                    const paths = await chooseDirectories();
                    if (!alive.current || !paths?.length) return;
                    const known = new Set(
                        directoriesRef.current.map(directoryKey),
                      ),
                      additions = paths.filter((value) => {
                        const key = directoryKey(value);
                        if (known.has(key)) return false;
                        known.add(key);
                        return true;
                      });
                    if (!additions.length) {
                      setError("这个目录已经添加。");
                      return;
                    }
                    setDirectories((previous) => [...previous, ...additions]);
                    if (!project)
                      setName((previous) =>
                        previous.trim() ? previous : leaf(additions[0]),
                      );
                    setInvalidName(false);
                    setError("");
                  } catch (cause) {
                    if (alive.current)
                      setError(
                        cause instanceof Error ? cause.message : String(cause),
                      );
                  } finally {
                    choosingRef.current = false;
                    if (alive.current) setChoosing(false);
                  }
                }}
              >
                <DesignIcon name="folder-open" />
                <span>
                  {directories.length ? tr("添加文件夹…") : tr("选择文件夹…")}
                </span>
                <DesignIcon
                  name="chevron-right"
                  className="organization-directory-action-next"
                />
              </button>
            </div>
          </div>
          {project?.archivedAt && (
            <p className="ui-hint">{tr("项目已归档，恢复后可调整目录。")}</p>
          )}
        </div>
        <ErrorNotice
          error={error}
          className="ui-error project-dialog-error"
          id={errorId}
          role="alert"
        />
        <div className="dialog-actions">
          <button
            className="ui-button ui-button--ghost"
            type="button"
            disabled={saving}
            onClick={() => void close()}
          >
            {tr("取消")}
          </button>
          <button
            className="ui-button ui-button--primary"
            type="submit"
            disabled={saving || choosing}
          >
            {saving ? tr("正在保存…") : project ? tr("保存") : tr("创建项目")}
          </button>
        </div>
      </form>
    </OrganizationModal>
  );
}

export function RenameConversation({
  conversation,
  onClose,
  onSave,
  confirm,
  errorMessage,
}: {
  conversation: Conversation;
  errorMessage?: string | null;
  onClose: () => void;
  onSave: (title: string) => Promise<boolean>;
  confirm: (value: Confirmation) => Promise<boolean>;
}) {
  const tr = useT();
  const [title, setTitle] = useState(conversation.title),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(errorMessage ?? ""),
    [invalid, setInvalid] = useState(false);
  const nameId = useId(),
    errorId = useId(),
    field = useRef<HTMLInputElement>(null),
    composing = useRef(false),
    savingRef = useRef(false),
    closing = useRef(false),
    alive = useRef(true),
    initial = useRef(conversation.title);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    setError(errorMessage ?? "");
  }, [errorMessage]);
  async function close() {
    if (savingRef.current || closing.current) return;
    closing.current = true;
    try {
      if (
        title !== initial.current &&
        !(await confirm({
          title: "放弃未保存的修改？",
          description: "本次填写不会保存。",
          confirm: "放弃修改",
          cancel: "继续编辑",
          danger: true,
        }))
      )
        return;
      if (alive.current) onClose();
    } finally {
      closing.current = false;
    }
  }
  return (
    <OrganizationModal
      title={tr("重命名对话")}
      onClose={() => void close()}
      descriptionId={error ? errorId : undefined}
      busy={saving}
    >
      <form
        className="project-dialog-body"
        noValidate
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (composing.current ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229)
          )
            event.preventDefault();
        }}
        onSubmit={async (event) => {
          event.preventDefault();
          if (savingRef.current || composing.current) return;
          const name = title.trim();
          if (!validName(name)) {
            setError("请填写 1 到 60 个字符的名称。");
            setInvalid(true);
            field.current?.focus({ preventScroll: true });
            return;
          }
          savingRef.current = true;
          setSaving(true);
          setError("");
          setInvalid(false);
          try {
            if (await onSave(name)) {
              if (alive.current) onClose();
            }
          } catch (cause) {
            if (alive.current)
              setError(cause instanceof Error ? cause.message : String(cause));
          } finally {
            savingRef.current = false;
            if (alive.current) setSaving(false);
          }
        }}
      >
        <div className="project-dialog-content">
          <div className="ui-field-stack">
            <label className="ui-label" htmlFor={nameId}>
              {tr("对话名称")}
            </label>
            <input
              ref={field}
              id={nameId}
              className="ui-input"
              data-dialog-initial-focus
              data-dialog-select-initial
              value={title}
              maxLength={60}
              placeholder={tr("对话名称")}
              disabled={saving}
              aria-invalid={invalid || undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setTitle(event.target.value);
                setInvalid(false);
                setError("");
              }}
            />
          </div>
        </div>
        <ErrorNotice
          error={error}
          className="ui-error project-dialog-error"
          id={errorId}
          role="alert"
        />
        <div className="dialog-actions">
          <button
            className="ui-button ui-button--ghost"
            type="button"
            disabled={saving}
            onClick={() => void close()}
          >
            {tr("取消")}
          </button>
          <button
            className="ui-button ui-button--primary"
            type="submit"
            disabled={saving}
          >
            {saving ? tr("正在保存…") : tr("保存")}
          </button>
        </div>
      </form>
    </OrganizationModal>
  );
}
