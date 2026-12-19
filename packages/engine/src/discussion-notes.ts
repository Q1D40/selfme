import { expertUpdateMessageId } from "../../contracts/src/collaboration.ts";
import { randomUUID } from "node:crypto";
import type {
  Conversation,
  CoreCommand,
  Run,
  WorkItem,
} from "../../contracts/src/contracts.ts";
import {
  changeDiscussionNotes,
  sameDiscussionSelection,
  selectedDiscussionNote,
  discussionScopeKey,
  type DiscussionSelectionCommand,
  discussionNoteStatus,
  discussionPlainText as plain,
  discussionScopeOf,
  discussionStatusLabels,
  discussionStatusReply,
  type DiscussionCommand,
  type DiscussionFocus,
  type DiscussionNote,
  type DiscussionScope,
} from "../../contracts/src/discussion-notes.ts";
import type {
  DiscussionPlan,
  DiscussionTarget,
  DiscussionToolCall,
} from "../../contracts/src/discussion-intent.ts";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
import { type Organization, scopeOf } from "./organization.ts";
import type {
  DiscussionExchange,
  PendingRunningMessage,
  Store,
} from "./store.ts";

export type DiscussionMessage = Extract<
  CoreCommand,
  {
    type:
      | "conversation.start"
      | "conversation.message"
      | "conversation.message.queue";
  }
>;
type Source = { id: string; runId: string; text: string };
type Action = Exclude<DiscussionToolCall, { operation: "read" }>;
const at = () => new Date().toISOString();

export class DiscussionNotes {
  constructor(
    private store: Store,
    private organization: Organization,
  ) {}

  private owner(run: Run) {
    const owner = this.organization.conversation(run.conversationId ?? run.id);
    this.organization.assertEditable(owner);
    if (
      run.projectId !== scopeOf(owner) ||
      (run.executionEpoch ?? 0) !== (owner.executionEpoch ?? 0)
    )
      throw Error("对话归属已变化，请重新发送。");
    return owner;
  }

  private target(
    owner: Conversation,
    scope: DiscussionScope,
    notes: DiscussionNote[],
    target: DiscussionTarget,
  ) {
    const id =
      target.by === "id"
        ? target.id
        : this.store.lastDiscussionListing(owner.id, scope)?.[
            target.number - 1
          ];
    const note = notes.find((item) => item.id === id);
    if (!note) throw Error("请先核对待讨论清单，或明确指出是哪一条。");
    return note;
  }

  read(
    owner: Conversation | null,
    scope: DiscussionScope | null,
    focus?: DiscussionFocus,
    offset = 0,
  ) {
    const notes = scope ? this.store.discussionNotes(scope) : [];
    const page = [
      ...notes.filter((note) => !note.discussedAt),
      ...notes.filter((note) => note.discussedAt),
    ];
    return {
      ...(scope && owner
        ? {
            lastListedNoteIds: this.store.lastDiscussionListing(
              owner.id,
              scope,
            ),
            focusedNote: focus
              ? notes.find((note) => note.id === focus.noteId)?.id
              : undefined,
            recentReceipt: this.recentReceipt(owner, scope),
          }
        : {}),
      total: page.length,
      nextOffset: offset + 40 < page.length ? offset + 40 : null,
      notes: page.slice(offset, offset + 40).map((note) => ({
        id: note.id,
        title: note.title,
        status: discussionNoteStatus(note),
        decision: note.decision?.summary,
        result: note.implementation?.summary,
      })),
    };
  }

  recentReceipt(owner: Conversation, scope = discussionScopeOf(owner)) {
    const latest = this.store.lastDiscussionExchange(
      owner.id,
      scope,
      owner.executionEpoch ?? 0,
    );
    if (latest)
      return { text: latest.text.slice(0, 1600), noteIds: latest.noteIds };
  }

  recent(owner: Conversation | null, excludeInputId: string | null = null) {
    if (!owner) return [];
    return this.store.db
      .prepare(
        "WITH scoped AS (SELECT id FROM runs WHERE json_extract(data,'$.conversationId')=? AND COALESCE(json_extract(data,'$.executionEpoch'),0)=? AND json_extract(data,'$.agent') IS NULL), " +
          "speech AS (SELECT 'user' AS role,json_extract(i.data,'$.createdAt') AS at,substr(json_extract(i.data,'$.text'),1,2000) AS text " +
          "FROM inputs i JOIN scoped s ON s.id=i.run_id WHERE i.id IS NOT ? AND json_extract(i.data,'$.kind') IN ('goal','supplement') UNION ALL " +
          "SELECT 'assistant',v.created_at,substr(v.text,1,2000) FROM visible_work_items v JOIN scoped s ON s.id=v.run_id " +
          "WHERE v.type IN ('agentMessage','discussionReply') AND v.status='completed') " +
          "SELECT role,text FROM speech WHERE length(trim(text))>0 ORDER BY at DESC LIMIT 12",
      )
      .all(owner.id, owner.executionEpoch ?? 0, excludeInputId)
      .reverse();
  }

  focus(owner: Conversation) {
    const row = this.store.db
      .prepare(
        "SELECT json_extract(i.data,'$.discussionFocus.noteId') AS id FROM inputs i JOIN runs r ON r.id=i.run_id " +
          "WHERE json_extract(r.data,'$.conversationId')=? AND COALESCE(json_extract(r.data,'$.executionEpoch'),0)=? " +
          "AND json_extract(i.data,'$.discussionFocus.noteId') IS NOT NULL ORDER BY i.rowid DESC LIMIT 1",
      )
      .get(owner.id, owner.executionEpoch ?? 0);
    return typeof row?.id === "string" ? { noteId: row.id } : undefined;
  }

  apply(
    owner: Conversation,
    source: Source,
    turnId: string,
    plan: DiscussionPlan,
  ): DiscussionExchange {
    const input = this.store.input(source.id);
    const queued = input ? null : this.store.pendingRunningMessage(source.id);
    const originRunId = input?.runId ?? queued?.afterRunId;
    if (
      originRunId !== source.runId ||
      (input?.text ?? queued?.text) !== source.text ||
      this.store.run(source.runId).conversationId !== owner.id
    )
      throw Error("这项操作需要来自本轮用户消息的明确请求。");
    const prior = this.store.discussionExchange(source.id);
    if (prior) return prior;
    this.organization.assertEditable(owner);
    const scope = discussionScopeOf(owner);
    if (!source.text.includes(plan.quote))
      throw Error("请用当前消息的准确原话作为记录依据。");
    return this.store.transaction(() => {
      const notes = this.store.discussionNotes(scope);
      const english = plan.language === "en";
      const messages: string[] = [];
      const noteIds = new Set<string>();
      let listedNoteIds: string[] | undefined;
      const origin = {
        runId: source.runId,
        type: "input" as const,
        id: source.id,
      };
      for (const action of plan.actions) {
        if (action.action === "save") {
          const id = randomUUID();
          const title = action.title.replace(/\s+/gu, " ");
          this.store.addDiscussionNote(id, scope, title, source.id, owner.id);
          noteIds.add(id);
          notes.push({
            id,
            scope,
            title,
            discussedAt: null,
            source: {
              conversationId: owner.id,
              inputId: source.id,
              text: source.text,
              runId: source.runId,
            },
          });
          messages.push(
            english
              ? "Saved “" + plain(title) + "”."
              : "已记下「" + plain(title) + "」。",
          );
        } else if (action.action === "list") {
          const rows = [
            ...notes.filter((note) => !note.discussedAt),
            ...(action.includeHistory
              ? notes.filter((note) => note.discussedAt)
              : []),
          ];
          const shown = rows.slice(0, 20);
          listedNoteIds = shown.map((note) => note.id);
          const labels = english
            ? {
                implemented: "Implemented",
                discussed: "Discussed",
                "awaiting implementation": "Awaiting implementation",
              }
            : discussionStatusLabels;
          const lines = shown.map((note, index) => {
            const state = discussionNoteStatus(note);
            return (
              index +
              1 +
              ". " +
              plain(note.title) +
              (state === "pending" ? "" : " · " + labels[state])
            );
          });
          const more = rows.length - shown.length;
          if (more)
            lines.push(
              "",
              english
                ? "Open the list to see the other " + more + " items."
                : "还有 " + more + " 条，可打开清单查看。",
            );
          messages.push(
            lines.join("\n") ||
              (english
                ? "There are no pending discussions here."
                : "这边暂时没有待讨论事项。"),
          );
        } else if (action.action === "clarify") {
          messages.push(plain(action.question));
        } else {
          const note = this.target(owner, scope, notes, action.target);
          noteIds.add(note.id);
          if (action.action === "explain") {
            messages.push(discussionStatusReply(note, plan.language, true));
            continue;
          }
          const title = plain(note.title);
          const next: DiscussionNote = {
            ...note,
            revision: (note.revision ?? 0) + 1,
          };
          if (action.action === "settle") {
            if (
              note.implementation ||
              (note.discussedAt &&
                !action.summary &&
                !action.needsImplementation)
            ) {
              messages.push(discussionStatusReply(note, plan.language));
              continue;
            }
            next.discussedAt ??= at();
            next.decision = {
              summary: action.summary,
              needsImplementation: action.needsImplementation,
              source: origin,
            };
            messages.push(discussionStatusReply(next, plan.language));
          } else if (action.action === "reopen") {
            next.discussedAt = null;
            next.decision = undefined;
            next.implementation = undefined;
            messages.push(
              english
                ? "Moved “" + title + "” back to pending."
                : "已把「" + title + "」移回待讨论。",
            );
          } else {
            next.discussedAt ??= at();
            next.implementation = {
              summary: action.summary,
              source: origin,
              at: at(),
            };
            messages.push(discussionStatusReply(next, plan.language));
          }
          this.store.setDiscussionStatus(note.id, next);
          Object.assign(note, next);
        }
      }
      const exchange: DiscussionExchange = {
        mode: plan.mode,
        scope,
        text: messages.join("\n\n"),
        openList: notes.length > 0,
        ...(listedNoteIds && { listedNoteIds }),
        ...(noteIds.size && { noteIds: [...noteIds] }),
        runId: source.runId,
        turnId,
      };
      this.store.putDiscussionExchange(source.id, owner.id, exchange);
      this.store.putItem(
        source.runId,
        turnId,
        {
          id: "discussion:" + source.id,
          type: "discussionReply",
          text: exchange.text,
          ...(exchange.openList ? { discussionScope: scope } : {}),
        },
        true,
      );
      this.store.event(source.runId, "discussion.applied", {
        inputId: source.id,
        actions: plan.actions.map(({ action }) => action),
        scope,
      });
      return exchange;
    });
  }

  userApprovedAction(
    run: Run,
    call: Action,
    source: Source | undefined,
    turnId: string,
  ) {
    const owner = this.owner(run);
    if (call.operation === "reportImplementation") {
      const work = run.discussionWork;
      if (!work?.links.some((reference) => reference.noteId === call.noteId))
        throw Error("只有关联到当前实际工作后才能登记落实结果。");
      run.discussionWork = {
        links: work.links,
        reports: [
          ...work.reports.filter(({ noteId }) => noteId !== call.noteId),
          {
            noteId: call.noteId,
            turnId,
            summary: call.summary,
            resultItemIds: call.resultItemIds,
            verificationItemIds: call.verificationItemIds,
          },
        ],
      };
      this.store.putRun(run);
      return { recordedForVerification: true };
    }
    if (!source || source.id !== call.inputId)
      throw Error("这项操作需要来自本轮用户消息的明确请求。");
    if (call.operation === "apply") {
      const receipt = this.apply(owner, source, turnId, call.plan);
      return { applied: true, mode: receipt.mode, shownToUser: true };
    }
    if (!source.text.includes(call.quote))
      throw Error("请用当前消息的准确原话作为落实依据。");
    const scope = discussionScopeOf(owner);
    const note = this.target(
      owner,
      scope,
      this.store.discussionNotes(scope),
      call.target,
    );
    const work = run.discussionWork ?? { links: [], reports: [] };
    if (note.implementation)
      throw Error("这条事项已落实，恢复待讨论后可继续。");
    if (
      work.links.some(
        (link) =>
          link.noteId === note.id && link.revision === (note.revision ?? 0),
      )
    )
      return { noteId: note.id, linked: true };
    this.store.transaction(() => {
      const revision = (note.revision ?? 0) + 1;
      this.store.setDiscussionStatus(note.id, {
        discussedAt: note.discussedAt ?? at(),
        revision,
        decision: {
          summary: note.decision?.summary,
          needsImplementation: true,
          source: note.decision?.source ?? {
            runId: source.runId,
            type: "input",
            id: source.id,
          },
        },
      });
      run.discussionWork = {
        reports: work.reports.filter(({ noteId }) => noteId !== note.id),
        links: [
          ...work.links.filter(({ noteId }) => noteId !== note.id),
          { noteId: note.id, revision, inputId: source.id },
        ],
      };
      this.store.putRun(run);
      this.store.event(run.id, "discussion.implementation.linked", {
        noteId: note.id,
        inputId: source.id,
      });
    });
    return { noteId: note.id, linked: true };
  }

  evidence(run: Run) {
    const activity = this.store
      .items(run.id, true)
      .filter((item) => item.status === "completed");
    const actual = new Set(
      (run.artifacts ?? []).map((item) => item.sourceItemId).filter(Boolean),
    );
    return {
      results: activity
        .filter((item) => item.type === "fileChange" || actual.has(item.id))
        .slice(-20)
        .map(({ id, type }) => ({ id, type })),
      checks: activity
        .filter((item) => this.verified(item))
        .slice(-20)
        .map(({ id, type, command }) => ({
          id,
          type,
          command: command?.slice(0, 160),
        })),
    };
  }

  private verified(item: WorkItem) {
    if (item.status !== "completed") return false;
    if (item.type === "commandExecution") return item.exitCode === 0;
    const details = JSON.parse(item.details) as {
      source?: string;
      verified?: boolean;
    };
    return details.source === "selfme.computer" && details.verified === true;
  }

  completeImplementation(run: Run) {
    if (
      run.status !== "completed" ||
      run.error ||
      !run.discussionWork ||
      !run.turnId
    )
      return;
    const owner = this.owner(run);
    const scope = discussionScopeOf(owner);
    const notes = this.store.discussionNotes(scope);
    const items = new Map(
      this.store.items(run.id, true).map((item) => [item.id, item]),
    );
    const artifacts = new Set(
      (run.artifacts ?? []).map((item) => item.sourceItemId),
    );
    const reports = run.discussionWork.reports.filter(
      (report) => report.turnId === run.turnId,
    );
    for (const report of reports) {
      const note = notes.find((item) => item.id === report.noteId);
      const link = run.discussionWork.links.find(
        (item) => item.noteId === report.noteId,
      );
      if (
        !note ||
        note.implementation ||
        !link ||
        note.revision !== link.revision
      )
        continue;
      const results = report.resultItemIds.map((id) => items.get(id));
      const checks = report.verificationItemIds.map((id) => items.get(id));
      const accepted = this.store.input(link.inputId)?.createdAt;
      if (
        !accepted ||
        !results.every(
          (item) =>
            item &&
            item.createdAt >= accepted &&
            item.status === "completed" &&
            (item.type === "fileChange" || artifacts.has(item.id)),
        ) ||
        !checks.every(
          (item) =>
            item &&
            item.createdAt >= accepted &&
            !report.resultItemIds.includes(item.id) &&
            this.verified(item),
        )
      )
        continue;
      const result = results[0]!;
      this.store.transaction(() => {
        this.store.setDiscussionStatus(note.id, {
          discussedAt: note.discussedAt ?? at(),
          revision: (note.revision ?? 0) + 1,
          decision: note.decision,
          implementation: {
            summary: report.summary,
            at: at(),
            source: { runId: run.id, type: "item", id: result.id },
          },
        });
        this.store.event(run.id, "discussion.implementation.verified", {
          noteId: note.id,
          resultItemIds: report.resultItemIds,
          verificationItemIds: report.verificationItemIds,
        });
      });
    }
  }

  // A local exchange owns only the note receipt. It never changes an active native task.
  async acceptLocal(
    command: DiscussionMessage,
    plan: DiscussionPlan,
    tool: AgentToolId,
    hash: string,
    expectedOwner?: Conversation,
  ) {
    const existing =
      "conversationId" in command
        ? this.organization.conversation(command.conversationId)
        : null;
    if (existing) this.organization.assertEditable(existing);
    if (
      expectedOwner &&
      (!existing ||
        scopeOf(existing) !== scopeOf(expectedOwner) ||
        existing.executionEpoch !== expectedOwner.executionEpoch ||
        existing.toolId !== expectedOwner.toolId)
    )
      throw Error("对话归属或工具已变化，请重新发送。");
    const id = existing?.id ?? randomUUID();
    const projectId = existing
      ? existing.projectId
      : command.type === "conversation.start"
        ? (command.projectId ?? null)
        : null;
    const project = projectId ? this.organization.project(projectId) : null;
    if (project?.archivedAt) throw Error("项目已归档，请先恢复。");
    let cwd =
      existing?.cwd ?? (project?.directories ?? [project?.path]).find(Boolean);
    if (!existing && command.type === "conversation.start" && command.cwd) {
      const [selected] = await this.organization.validateDirectories([
        command.cwd,
      ]);
      if (
        !project ||
        !(project.directories ?? [project.path]).includes(selected)
      )
        throw Error("请选择项目已关联的目录。");
      cwd = selected;
    }
    const privateProject =
      !existing && !project ? await this.organization.privateScope(id) : null;
    const time = at();
    const firstTitle = plan.actions.find(
      (action) => action.action === "save",
    )?.title;
    const owner: Conversation = existing ?? {
      id,
      projectId,
      scopeId: project?.id ?? privateProject!.id,
      cwd: cwd ?? privateProject?.path,
      title: (firstTitle ?? command.text.split("\n", 1)[0]).slice(0, 100),
      threadId: null,
      toolId: tool,
      createdAt: time,
      updatedAt: time,
    };
    const focus =
      command.type === "conversation.message.queue"
        ? command.draft.discussionFocus
        : command.discussionFocus;
    return this.store.transaction(() => {
      if (project) this.organization.assertEditable(owner);
      if (privateProject) this.store.putProject(privateProject);
      if (existing) this.store.saveConversationMessage(owner, time);
      else this.store.createConversation(owner);
      const run = this.localRun(
        owner,
        command.commandId,
        command.text,
        time,
        focus,
      );
      const exchange = this.apply(
        owner,
        { id: command.commandId, runId: run.id, text: command.text },
        run.id,
        plan,
      );
      this.store.putRun({ ...run, summary: exchange.text });
      this.store.putReceipt(command.commandId, command.type, run.id, hash);
      return { runId: run.id, conversationId: id };
    });
  }

  preserveQueuedSource(owner: Conversation, message: PendingRunningMessage) {
    if (this.store.discussionExchange(message.id))
      this.localRun(
        owner,
        message.id,
        message.text,
        message.createdAt,
        message.draft.discussionFocus,
      );
  }

  private localRun(
    owner: Conversation,
    inputId: string,
    text: string,
    time: string,
    focus?: DiscussionFocus,
  ) {
    const run: Run = {
      id: randomUUID(),
      conversationId: owner.id,
      projectId: scopeOf(owner),
      executionEpoch: owner.executionEpoch ?? 0,
      cwd: owner.cwd,
      goal: text,
      revision: 1,
      status: "completed",
      threadId: null,
      turnId: null,
      createdAt: time,
      updatedAt: time,
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
      localDiscussion: { scope: discussionScopeOf(owner), openList: false },
    };
    this.store.putRun(run);
    this.store.putInput({
      id: inputId,
      runId: run.id,
      text,
      kind: "goal",
      revision: 1,
      delivery: "delivered",
      createdAt: time,
      ...(focus ? { discussionFocus: focus } : {}),
    });
    return run;
  }

  addSelection(command: DiscussionSelectionCommand, hash: string) {
    const { source, scope, conversationId } = command;
    const owner = this.organization.conversation(conversationId);
    this.organization.assertEditable(owner);
    const run = this.store.run(source.runId);
    if (
      (run.conversationId ?? run.id) !== owner.id ||
      discussionScopeKey(discussionScopeOf(owner)) !== discussionScopeKey(scope)
    )
      throw Error("对话归属已变化，请重新选择原文。");
    if (source.type === "input") {
      const input = this.store.input(source.id);
      if (input?.runId !== run.id || input.delivery !== "delivered")
        throw Error("请在消息送达后重新选择原文。");
    } else {
      const publicId = expertUpdateMessageId(source.id);
      if (publicId) {
        const available = this.store.db
          .prepare(
            `SELECT 1 FROM agent_messages WHERE root_run_id=? AND id=?
          AND json_extract(data,'$.publicAt') IS NOT NULL AND length(json_extract(data,'$.publicUpdate'))>0`,
          )
          .get(run.id, publicId);
        if (!available) throw Error("这条消息已无法引用。");
      } else {
        const item = this.store.item(run.id, source.id);
        if (!["agentMessage", "discussionReply"].includes(item.type))
          throw Error("这条消息已无法引用。");
      }
    }
    this.store.transaction(() => {
      const existing = this.store
        .discussionNotes(scope)
        .find((n) => sameDiscussionSelection(n, command));
      const note = existing ?? selectedDiscussionNote(command);
      if (!existing) {
        this.store.addDiscussionNote(
          note.id,
          scope,
          note.title,
          note.source.inputId,
          owner.id,
          { ...source, text: command.text },
        );
        this.store.event(null, command.type, { scope, noteId: note.id });
      }
      this.store.putReceipt(command.commandId, command.type, note.id, hash);
    });
  }

  change(command: DiscussionCommand, hash: string): void {
    const { scope } = command;
    if (scope.kind === "conversation") {
      const conversation = this.organization.conversation(scope.id);
      if (conversation.projectId) throw Error("这条待讨论事项已不可用。");
      this.organization.assertEditable(conversation);
    } else if (this.organization.project(scope.id).archivedAt) {
      throw Error("项目已归档，请先恢复。");
    }
    this.store.transaction(() => {
      const notes = this.store.discussionNotes(scope);
      const next = changeDiscussionNotes(notes, command, at());
      if (next !== notes) {
        if (command.type === "discussion.move")
          this.store.orderDiscussionNotes(next.map((note) => note.id));
        else
          this.store.setDiscussionStatus(
            command.noteId,
            next.find((note) => note.id === command.noteId)!,
          );
        this.store.event(null, command.type, { scope, noteId: command.noteId });
      }
      this.store.putReceipt(
        command.commandId,
        command.type,
        command.noteId,
        hash,
      );
    });
  }
}
