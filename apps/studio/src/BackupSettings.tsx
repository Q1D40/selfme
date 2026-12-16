import { useEffect, useRef, useState } from "react";
import type {
  BackupDirectory,
  BackupPreview,
  BackupState,
} from "../../../packages/contracts/src/data-backup.ts";
import type { Reply } from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useLocale, useT } from "./localization.tsx";
import { OrganizationModal, useConfirmation } from "./OrganizationDialogs.tsx";
import { readBackupUI } from "./backup-ui-state.ts";
import { useAppClient, useAppStorage } from "./runtime.tsx";

type Operation = "export" | "inspect" | "restore" | "locate" | "undo";
const defaultState: BackupState = { directories: [] };

export function BackupSettings() {
  const backups = useAppClient().backups;
  const storage = useAppStorage();
  const tr = useT();
  const locale = useLocale();
  const [state, setState] = useState(defaultState);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [pending, setPending] = useState<Operation>();
  const [error, setError] = useState("");
  const [exported, setExported] = useState("");
  const working = useRef(false);
  const previewId = useRef<string>(undefined);
  const { confirm, confirmation } = useConfirmation();

  async function refresh() {
    const reply = await backups?.read();
    if (reply?.ok) setState(reply.value);
    else if (reply) setError(reply.error);
  }
  useEffect(() => {
    void refresh().catch(() => setError("无法读取备份状态，请重试。"));
    return () => {
      if (previewId.current)
        void backups?.cancel(previewId.current).catch(() => {});
    };
  }, [backups]);
  if (!backups) return null;
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const busy = !!pending;
  async function perform<T>(
    operation: Operation,
    run: () => Promise<Reply<T>>,
    complete: (value: T) => void | Promise<void>,
  ) {
    if (working.current) return;
    working.current = true;
    setPending(operation);
    setError("");
    setExported("");
    try {
      const reply = await run();
      if (reply.ok) await complete(reply.value);
      else setError(reply.error);
    } catch {
      setError("暂时未能完成备份操作，请重试。");
    } finally {
      working.current = false;
      setPending(undefined);
    }
  }
  const showPreview = (value: BackupPreview | null) => {
    if (value) {
      const localDrafts = readBackupUI(storage).drafts;
      previewId.current = value.id;
      setPreview({
        ...value,
        replacesData:
          value.replacesData ||
          Object.values(localDrafts).some(
            (draft) => !!draft.text || !!draft.submission,
          ),
      });
    }
  };
  function closePreview() {
    if (working.current || !preview) return;
    void backups!.cancel(preview.id).catch(() => {});
    previewId.current = undefined;
    setPreview(null);
    setError("");
  }
  async function restorePrevious() {
    if (
      !(await confirm({
        title: "恢复上一份本地数据",
        description:
          "应用会切换到上一次恢复前的数据，并保存当前数据，以便再次切换。",
        confirm: "恢复上一份数据",
      }))
    )
      return;
    await perform("undo", () => backups!.undo(readBackupUI(storage)), refresh);
  }
  function locate(entry: BackupDirectory) {
    if (preview)
      return perform(
        "locate",
        () => backups!.locate(preview.id, entry.id),
        showPreview,
      );
    return perform(
      "locate",
      () => backups!.relink(entry.id, readBackupUI(storage)),
      refresh,
    );
  }
  function directoryRows(value: BackupDirectory[]) {
    return (
      <ul className="backup-directories">
        {value.map((entry) => (
          <li key={entry.id}>
            <DesignIcon name="folder-open" />
            <div className="backup-directory-copy">
              {entry.projects.length > 0 && (
                <strong title={entry.projects.join(" · ")}>
                  {entry.projects.join(" · ")}
                </strong>
              )}
              <code title={entry.replacement ?? entry.path}>
                {entry.replacement ?? entry.path}
              </code>
            </div>
            <button
              type="button"
              className="ui-button ui-button--ghost"
              disabled={busy}
              onClick={() => void locate(entry)}
            >
              {tr(entry.replacement ? "重新选择" : "定位文件夹")}
            </button>
          </li>
        ))}
      </ul>
    );
  }
  function actionIcon(operation: Operation, icon: DesignIconName) {
    return pending === operation ? (
      <span className="ui-spinner" aria-hidden="true" />
    ) : (
      <DesignIcon name={icon} />
    );
  }
  return (
    <section className="ui-group backup-settings" aria-label={tr("备份与恢复")}>
      <div className="ui-setting-row backup-settings-row">
        <div>
          <h3 className="ui-setting-title">{tr("备份与恢复")}</h3>
          <p className="ui-hint">
            {tr("备份对话、项目记录和 SelfMe 保存的文件。")}
          </p>
        </div>
        <div className="backup-actions">
          <button
            type="button"
            className="ui-button ui-button--ghost"
            disabled={busy}
            onClick={() =>
              void perform(
                "export",
                () => backups.export(readBackupUI(storage)),
                (reply) => setExported(reply?.name ?? ""),
              )
            }
          >
            {actionIcon("export", "download")}
            {tr("导出备份")}
          </button>
          <button
            type="button"
            className="ui-button"
            disabled={busy}
            onClick={() =>
              void perform("inspect", backups.inspect, showPreview)
            }
          >
            {actionIcon("inspect", "folder-open")}
            {tr("从备份恢复")}
          </button>
        </div>
      </div>
      <div className="backup-settings-details" aria-live="polite">
        {pending === "export" && (
          <p className="ui-hint">{tr("正在导出备份…")}</p>
        )}
        {pending === "inspect" && (
          <p className="ui-hint">{tr("正在检查备份…")}</p>
        )}
        {exported && (
          <p className="ui-hint" title={exported}>
            {tr("已导出 {0}", exported)}
          </p>
        )}
        {!preview && error && <ErrorNotice className="ui-hint" error={error} />}
        {state.recoveryPoint && (
          <div className="backup-recovery-row">
            <p className="ui-hint">
              {tr("上次恢复于 {0}", date.format(new Date(state.recoveryPoint)))}
            </p>
            <button
              type="button"
              className="ui-button ui-button--ghost"
              disabled={busy}
              onClick={() => void restorePrevious()}
            >
              {actionIcon("undo", "refresh")}
              {tr("恢复上一份数据")}
            </button>
          </div>
        )}
        {state.directories.length > 0 && (
          <details className="backup-directory-disclosure">
            <summary>
              {tr("{0} 个目录需要定位", state.directories.length)}
            </summary>
            {directoryRows(state.directories)}
          </details>
        )}
      </div>
      {preview && (
        <OrganizationModal
          title="从备份恢复"
          onClose={closePreview}
          busy={busy}
          className="backup-review-dialog"
        >
          <div className="ui-dialog-body backup-review">
            <div className="backup-file">
              <DesignIcon name="archive" />
              <div className="backup-directory-copy">
                <strong title={preview.name}>{preview.name}</strong>
                <span className="ui-hint">
                  {date.format(new Date(preview.createdAt))}
                </span>
              </div>
            </div>
            <dl className="backup-contents">
              <div>
                <dt>{tr("项目")}</dt>
                <dd>{preview.projects}</dd>
              </div>
              <div>
                <dt>{tr("对话")}</dt>
                <dd>{preview.conversations}</dd>
              </div>
              <div>
                <dt>{tr("随附文件")}</dt>
                <dd>{preview.files}</dd>
              </div>
            </dl>
            {preview.replacesData && (
              <p className="backup-review-note">
                {tr(
                  "恢复后会使用备份中的数据。当前数据将保存在这台设备上，可以从设置恢复。",
                )}
              </p>
            )}
            {preview.localDirectories > 0 && (
              <p className="ui-hint">
                {tr(
                  "{0} 个外部目录保留原引用，文件由你单独迁移。",
                  preview.localDirectories,
                )}
              </p>
            )}
            {preview.skippedLinks > 0 && (
              <p className="ui-hint">
                {tr("{0} 个链接或特殊文件需要单独恢复。", preview.skippedLinks)}
              </p>
            )}
            {preview.directories.length > 0 && (
              <details className="backup-directory-disclosure">
                <summary>
                  {tr("{0} 个目录需要定位", preview.directories.length)}
                </summary>
                {directoryRows(preview.directories)}
              </details>
            )}
            <p className="ui-hint">
              {tr(
                "工具登录和系统授权沿用这台设备的设置。未完的工作会等你确认后继续。",
              )}
            </p>
            {error && (
              <ErrorNotice className="ui-hint" error={error} role="alert" />
            )}
          </div>
          <footer className="dialog-actions">
            <button
              type="button"
              className="ui-button"
              data-dialog-initial-focus
              disabled={busy}
              onClick={closePreview}
            >
              {tr("取消")}
            </button>
            <button
              type="button"
              className="ui-button ui-button--primary"
              disabled={busy}
              onClick={() =>
                void perform(
                  "restore",
                  () => backups.restore(preview.id, readBackupUI(storage)),
                  async () => {
                    previewId.current = undefined;
                    setPreview(null);
                    await refresh();
                  },
                )
              }
            >
              {pending === "restore" && (
                <span className="ui-spinner" aria-hidden="true" />
              )}
              {tr(pending === "restore" ? "正在恢复…" : "恢复备份")}
            </button>
          </footer>
        </OrganizationModal>
      )}
      {confirmation}
    </section>
  );
}
