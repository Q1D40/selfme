import { useRef, useState, type DragEvent } from "react";
import {
  discussionNoteStatus,
  discussionStatusLabels,
  type DiscussionCommand,
  type DiscussionNote,
  type DiscussionReference,
  type DiscussionScope,
} from "../../../packages/contracts/src/discussion-notes.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { OrganizationModal } from "./OrganizationDialogs.tsx";
import { useT } from "./localization.tsx";
import { sidebarDropBefore } from "./sidebar-organization.ts";

type MoveTarget = { id: string; after: boolean };

export function DiscussionNotesDialog({
  scope,
  name,
  notes,
  readOnly = false,
  onClose,
  onCommand,
  canReadSource,
  onSource,
  onReference,
  onContinue,
}: {
  scope: DiscussionScope;
  name: string;
  notes: readonly DiscussionNote[];
  readOnly?: boolean;
  onClose: () => void;
  onCommand: (command: DiscussionCommand) => Promise<unknown>;
  canReadSource: (note: DiscussionNote) => boolean;
  onSource: (note: DiscussionNote) => void;
  onReference: (reference: DiscussionReference) => void;
  onContinue: (note: DiscussionNote) => string | void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<MoveTarget | null>(null);
  const dragging = useRef<string | null>(null);
  const pending = notes.filter((note) => !note.discussedAt);
  const discussed = notes
    .filter((note) => note.discussedAt)
    .sort((left, right) =>
      (right.implementation?.at ?? right.discussedAt!).localeCompare(
        left.implementation?.at ?? left.discussedAt!,
      ),
    );

  async function change(command: DiscussionCommand) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onCommand(command);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "未能保存讨论事项，请重试。",
      );
    } finally {
      setBusy(false);
    }
  }

  function move(noteId: string, destination: MoveTarget) {
    if (noteId === destination.id) return;
    const ids = pending.map((note) => note.id);
    const beforeId = sidebarDropBefore(
      ids,
      noteId,
      destination.id,
      destination.after,
    );
    if (beforeId === (ids[ids.indexOf(noteId) + 1] ?? null)) return;
    void change({
      type: "discussion.move",
      scope,
      noteId,
      beforeId,
      commandId: crypto.randomUUID(),
    });
  }

  function dropTarget(
    event: DragEvent<HTMLElement>,
    id: string,
  ): MoveTarget | null {
    if (!dragging.current || dragging.current === id) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    return { id, after: event.clientY >= (rect.top + rect.bottom) / 2 };
  }

  function endDrag() {
    dragging.current = null;
    setTarget(null);
  }

  function source(note: DiscussionNote) {
    return canReadSource(note) ? (
      <button
        className="text-button discussion-source"
        type="button"
        onClick={() => onSource(note)}
      >
        <DesignIcon name="link" />
        {tr("查看原话")}
      </button>
    ) : (
      <small className="discussion-source-unavailable">
        {tr("原话当前不可读取")}
      </small>
    );
  }

  function setDiscussed(noteId: string, value: boolean) {
    void change({
      type: "discussion.set-discussed",
      scope,
      noteId,
      discussed: value,
      commandId: crypto.randomUUID(),
    });
  }

  return (
    <OrganizationModal
      title="待讨论"
      onClose={onClose}
      className="discussion-dialog"
    >
      <div
        className="ui-dialog-body discussion-body"
        aria-busy={busy || undefined}
      >
        <div className="discussion-scope">
          <DesignIcon name={scope.kind === "project" ? "folder" : "message"} />
          <span title={name}>{name}</span>
        </div>
        {pending.length ? (
          <ol className="discussion-notes" aria-label={tr("待讨论事项")}>
            {pending.map((note, index) => (
              <li
                key={note.id}
                className="discussion-note"
                data-note-id={note.id}
                data-drop={
                  target?.id === note.id
                    ? target.after
                      ? "after"
                      : "before"
                    : undefined
                }
                onDragOver={(event) => {
                  const destination = dropTarget(event, note.id);
                  if (!destination) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setTarget((old) =>
                    old?.id === note.id && old.after === destination.after
                      ? old
                      : destination,
                  );
                }}
                onDrop={(event) => {
                  const id = dragging.current;
                  const destination = dropTarget(event, note.id);
                  if (!id || !destination) return;
                  event.preventDefault();
                  endDrag();
                  move(id, destination);
                }}
              >
                {!readOnly && pending.length > 1 && (
                  <button
                    className="ui-icon-button discussion-grip"
                    type="button"
                    draggable={!busy}
                    disabled={busy}
                    aria-label={tr("调整「{0}」的顺序", note.title)}
                    title={tr("拖动排序或使用上下方向键")}
                    onDragStart={(event) => {
                      dragging.current = note.id;
                      event.dataTransfer.setData(
                        "application/x-selfme-discussion",
                        note.id,
                      );
                      event.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={endDrag}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                        return;
                      event.preventDefault();
                      const after = event.key === "ArrowDown";
                      const neighbor = pending[index + (after ? 1 : -1)];
                      if (neighbor) move(note.id, { id: neighbor.id, after });
                    }}
                  />
                )}
                <div className="discussion-note-copy">
                  <strong>{note.title}</strong>
                  {source(note)}
                </div>
                {!readOnly && (
                  <div className="discussion-actions">
                    <button
                      className="text-button discussion-continue"
                      type="button"
                      disabled={busy}
                      onClick={() => setError(onContinue(note) ?? "")}
                    >
                      {tr("继续讨论")}
                    </button>
                    <button
                      className="ui-icon-button discussion-resolve"
                      type="button"
                      disabled={busy}
                      aria-label={tr("标为已讨论")}
                      title={tr("标为已讨论")}
                      onClick={() => setDiscussed(note.id, true)}
                    >
                      <DesignIcon name="check" />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="discussion-empty">{tr("暂无待讨论事项")}</p>
        )}
        {discussed.length > 0 && (
          <details className="discussion-history">
            <summary>
              <DesignIcon name="chevron-right" />
              {tr("讨论记录")}
              <span>{discussed.length}</span>
            </summary>
            <ul className="discussion-notes">
              {discussed.map((note) => (
                <li className="discussion-note" key={note.id}>
                  <div className="discussion-note-copy">
                    <div className="discussion-history-title">
                      <strong>{note.title}</strong>
                      <span
                        data-implemented={!!note.implementation || undefined}
                      >
                        {tr(discussionStatusLabels[discussionNoteStatus(note)])}
                      </span>
                    </div>
                    {(note.implementation?.summary ||
                      note.decision?.summary) && (
                      <p className="discussion-outcome">
                        {note.implementation?.summary ?? note.decision?.summary}
                      </p>
                    )}
                    <div className="discussion-history-links">
                      {source(note)}
                      {note.decision?.source && (
                        <button
                          type="button"
                          className="text-button discussion-source"
                          onClick={() => onReference(note.decision!.source!)}
                        >
                          {tr("查看决定")}
                        </button>
                      )}
                      {note.implementation?.source && (
                        <button
                          type="button"
                          className="text-button discussion-source"
                          onClick={() =>
                            onReference(note.implementation!.source!)
                          }
                        >
                          {tr("查看落实结果")}
                        </button>
                      )}
                    </div>
                  </div>
                  {!readOnly && (
                    <button
                      className="text-button discussion-restore"
                      type="button"
                      disabled={busy}
                      onClick={() => setDiscussed(note.id, false)}
                    >
                      {tr("移回待讨论")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
        {error && (
          <p className="ui-error" role="alert">
            {tr(error)}
          </p>
        )}
      </div>
    </OrganizationModal>
  );
}
