import { useLayoutEffect, useRef, useState } from "react";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import { OrganizationModal, useConfirmation } from "./OrganizationDialogs.tsx";
import { SettingSelect } from "./SettingSelect.tsx";

import { ErrorNotice } from "./ErrorNotice.tsx";
import {
  preferenceLength,
  type PersonalEntry,
  type PersonalMemoryView,
  type PersonalMemoryCommand,
} from "../../../packages/contracts/src/personal-memory.ts";

type Change = PersonalMemoryCommand["change"];

export function PersonalMemorySettings({
  view,
  send,
}: {
  view: PersonalMemoryView;
  send: (command: PersonalMemoryCommand) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function change(value: Change, expectedRevision = view.revision) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      await send({
        type: "memory.personal.change",
        commandId: crypto.randomUUID(),
        change: value,
        expectedRevision,
      });
      return true;
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "暂时未能保存，请重试。",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  const tr = useT();
  const [open, setOpen] = useState(false);
  const { mode, entries } = view;
  return (
    <div className="ui-setting-row personal-memory-row">
      <div>
        <span className="ui-setting-title">{tr("个人记忆")}</span>
        <p className="ui-hint">
          {mode !== "off"
            ? tr("当前 AI 工具可跨项目和对话使用相关偏好。")
            : entries.length
              ? tr("关闭期间不使用或新增记忆，已保存的内容会保留。")
              : tr("开启后，当前 AI 工具可跨项目和对话沿用你的偏好。")}
        </p>
        {!open && error && <ErrorNotice error={error} role="alert" />}
      </div>
      <div className="personal-memory-actions">
        <SettingSelect
          label={tr("个人记忆")}
          value={mode}
          disabled={busy}
          popupClassName="personal-memory-options"
          options={[
            {
              value: "off",
              label: tr("关闭"),
              description: tr("不再使用或新增记忆，已有内容保留。"),
            },
            {
              value: "explicit",
              label: tr("仅记住我指定的内容"),
              description: tr("只在你明确要求时保存偏好。"),
            },
            {
              value: "auto",
              label: tr("自动学习"),
              description: tr("记住指定内容，也从今后的对话中学习偏好。"),
            },
          ]}
          onSelect={(value) => {
            if (value === "off" || value === "explicit" || value === "auto")
              void change({ action: "configure", mode: value });
          }}
        />
        <button
          type="button"
          className="ui-button ui-button--outline"
          aria-haspopup="dialog"
          disabled={busy}
          onClick={() => {
            setError("");
            setOpen(true);
          }}
        >
          {tr("管理记忆")}
        </button>
      </div>
      {open && (
        <MemoryManager
          view={view}
          busy={busy}
          change={change}
          error={error}
          clearError={() => setError("")}
          onClose={() => {
            setError("");
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function MemoryManager({
  view,
  change,
  busy,
  error,
  clearError,
  onClose,
}: {
  view: PersonalMemoryView;
  change: (value: Change, revision?: number) => Promise<boolean>;
  busy: boolean;
  error: string;
  clearError: () => void;
  onClose: () => void;
}) {
  const { mode, entries, revision } = view;
  const tr = useT();
  const { confirm, confirmation } = useConfirmation();
  const [draft, setDraft] = useState<{
    id: string;
    text: string;
    revision: number;
  }>();
  const editRow = useRef<HTMLLIElement | null>(null);
  useLayoutEffect(() => {
    if (!draft && editRow.current) {
      editRow.current.querySelector("button")?.focus({ preventScroll: true });
      editRow.current = null;
    }
  }, [draft]);

  function cancelEdit() {
    clearError();
    setDraft(undefined);
  }
  async function remove(entry?: PersonalEntry) {
    const accepted = await confirm({
      title: entry ? "删除这条记忆？" : "清空个人记忆？",
      subject: entry?.text,
      description: entry
        ? "删除后，SelfMe 不会再引用这条记忆。原对话会保留。"
        : "将删除所有个人记忆，原对话和项目记忆不受影响。此操作无法撤销。",
      confirm: entry ? "删除" : "全部清空",
      danger: true,
    });
    if (!accepted) return;
    await change(
      entry ? { action: "delete", id: entry.id } : { action: "clear" },
      revision,
    );
  }
  return (
    <>
      <OrganizationModal
        title="管理记忆"
        className="personal-memory-dialog"
        onClose={() => {
          if (!busy) {
            if (draft) cancelEdit();
            else onClose();
          }
        }}
      >
        {error && (
          <ErrorNotice error={error} className="dream-error" role="alert" />
        )}
        {entries.length ? (
          <>
            <ul className="personal-memory-list">
              {entries.map((entry) => (
                <li key={entry.id}>
                  {draft?.id === entry.id ? (
                    <form
                      onSubmit={async (event) => {
                        event.preventDefault();
                        if (!draft.text.trim()) return;
                        if (
                          await change(
                            {
                              action: "edit",
                              id: entry.id,
                              text: draft.text.trim(),
                            },
                            draft.revision,
                          )
                        )
                          cancelEdit();
                      }}
                    >
                      <textarea
                        aria-label={tr("编辑记忆")}
                        className="ui-textarea"
                        autoFocus
                        maxLength={preferenceLength}
                        disabled={busy}
                        value={draft.text}
                        onChange={(e) =>
                          setDraft({ ...draft, text: e.target.value })
                        }
                      />
                      <div className="personal-memory-editor-actions">
                        <button
                          className="ui-button ui-button--small"
                          type="button"
                          disabled={busy}
                          onClick={cancelEdit}
                        >
                          {tr("取消")}
                        </button>
                        <button
                          className="ui-button ui-button--small ui-button--primary"
                          type="submit"
                          disabled={
                            busy ||
                            !draft.text.trim() ||
                            draft.text.trim() === entry.text
                          }
                        >
                          {tr("保存")}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="ui-item-copy">
                        <span>{entry.text}</span>
                        <small>
                          {entry.source === "explicit"
                            ? tr("你指定的")
                            : tr("从对话中学到的")}
                        </small>
                      </div>
                      <div className="personal-memory-entry-actions">
                        <button
                          className="ui-icon-button"
                          type="button"
                          aria-label={tr("编辑记忆")}
                          data-tooltip={tr("编辑记忆")}
                          disabled={busy || !!draft}
                          onClick={(e) => {
                            editRow.current = e.currentTarget.closest("li");
                            clearError();
                            setDraft({
                              id: entry.id,
                              text: entry.text,
                              revision,
                            });
                          }}
                        >
                          <DesignIcon name="edit" />
                        </button>
                        <button
                          className="ui-icon-button"
                          type="button"
                          aria-label={tr("删除记忆")}
                          data-tooltip={tr("删除记忆")}
                          disabled={busy || !!draft}
                          onClick={() => void remove(entry)}
                        >
                          <DesignIcon name="trash" />
                        </button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <footer className="personal-memory-footer">
              <p className="ui-hint">
                {mode === "off"
                  ? tr("个人记忆已关闭，以上内容暂不使用。")
                  : mode === "explicit" &&
                      entries.some((e) => e.source === "learned")
                    ? tr("仅使用你指定的记忆。自动学到的内容会保留。")
                    : tr("对话只会使用与当前任务相关的个人记忆。")}
              </p>
              <button
                type="button"
                className="ui-button ui-button--small ui-button--ghost"
                disabled={busy || !!draft}
                onClick={() => void remove()}
              >
                {tr("全部清空")}
              </button>
            </footer>
          </>
        ) : (
          <div className="personal-memory-empty">
            <DesignIcon name="book" />
            <h3>{tr("暂无个人记忆")}</h3>
            <p className="ui-hint">
              {mode === "off"
                ? tr("开启个人记忆后，可以在对话中告诉 SelfMe 要记住什么。")
                : tr("在对话中告诉 SelfMe 你希望它记住的偏好。")}
            </p>
          </div>
        )}
      </OrganizationModal>
      {confirmation}
    </>
  );
}
