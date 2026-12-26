import { migrateRoleOptions } from "./migrate-role-options.ts";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { searchWorkspace, registerSearchFunctions } from "./search.ts";
import { activityFor } from "./progress.ts";
import {
  hasNewConversationOutcome,
  type ConversationCompletion,
} from "../../contracts/src/conversation-completion.ts";
import { isInternalActivity } from "../../contracts/src/tool-identity.ts";
import {
  inspectPublicReply,
  missingPublicReply,
  publicReplyText,
} from "./public-reply.ts";
import {
  discussionScopeKey,
  discussionScopeSchema,
  type DiscussionNote,
  type DiscussionReference,
  type DiscussionScope,
} from "../../contracts/src/discussion-notes.ts";
import { conversationAfterMessage } from "../../contracts/src/contracts.ts";
import {
  agentRoles,
  directExpertId,
  migrateRoleToolDefaults,
  type AgentRoles,
} from "../../contracts/src/agent-roles.ts";
import {
  changeWorkbenches,
  readCustomWorkbenches,
  readWorkbenchComposition,
  type WorkbenchCommand,
} from "../../contracts/src/workbenches.ts";
import {
  isAgentToolId,
  type AgentToolId,
} from "../../contracts/src/ui-services.ts";
import type {
  Project,
  Conversation,
  Run,
  RunView,
  RunningMessageDraft,
  MessageRoleRouting,
  RunningMessageState,
  UserInput,
  WorkItem,
  OrganizationPreferences,
  SearchFilter,
  WorkspaceSearchPage,
} from "../../contracts/src/contracts.ts";
import type {
  ContextApplyResult,
  ContextBundle,
  PendingContextProposal,
  ProjectContextState,
} from "../../contracts/src/project-context.ts";

type Row = Record<string, unknown>;
type DiscussionStatus = Pick<
  DiscussionNote,
  "discussedAt" | "revision" | "decision" | "implementation"
>;
export type DiscussionExchange = {
  mode: "discussion" | "mixed";
  scope: DiscussionScope;
  text: string;
  openList: boolean;
  listedNoteIds?: string[];
  noteIds?: string[];
  runId: string;
  turnId: string;
};
const discussionNotesTable = `CREATE TABLE IF NOT EXISTS discussion_notes (
  id TEXT PRIMARY KEY,
  source_input_id TEXT NOT NULL,
  source_conversation_id TEXT NOT NULL REFERENCES conversations(id),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project','conversation')),
  scope_id TEXT NOT NULL,
  title TEXT NOT NULL,
  position INTEGER NOT NULL,
  discussed_at TEXT,
  outcome TEXT NOT NULL DEFAULT '{}'
);`;
const nonempty = (value: unknown) =>
  typeof value === "string" && !!value.trim();

// Inspect only returned content. Arguments, summaries and other native
// metadata can be present even when the tool delivered nothing.
function hasToolResult(text: unknown, details: unknown): boolean {
  if (nonempty(text)) return true;
  const result = JSON.parse(String(details))?.result;
  const content = result?.content;
  if ([result, content, result?.file?.content, result?.text].some(nonempty))
    return true;
  const structured = result?.structuredContent;
  if (
    structured &&
    typeof structured === "object" &&
    Object.keys(structured).length
  )
    return true;
  if (Array.isArray(content))
    for (const entry of content) {
      if (nonempty(entry)) return true;
      // ACP wraps MCP content blocks in { type: "content", content: ... }.
      for (const block of [entry, entry?.content])
        if ([block?.text, block?.data, block?.uri].some(nonempty)) return true;
    }
  return false;
}

function readRun(row: Row): Run {
  const run = JSON.parse(String(row.data)) as Run;
  if (run.summary) {
    const summary = inspectPublicReply(run.summary);
    run.summary = summary.text;
    // Older implicit completions copied the last native message into summary.
    // If it was entirely internal, keep the saved work available for recovery.
    if (
      summary.internalOnly &&
      run.status === "completed" &&
      run.turnId &&
      !run.handoff &&
      !run.error &&
      !run.localDiscussion &&
      !run.experience &&
      !run.agent
    ) {
      run.status = "recoverable";
      run.error = missingPublicReply;
    }
  }
  return run;
}

export type NativeItem = { id: string; type: string; [key: string]: unknown };
export type PendingRunningMessage = {
  id: string;
  afterRunId: string;
  text: string;
  draft: RunningMessageDraft;
  routing?: MessageRoleRouting;
  createdAt: string;
  state: Exclude<RunningMessageState, "adjustment-delivered">;
  computerRepeatItemId?: string;
  permissionChangedWhileQueued?: true;
};

/** Durable state is independent of the desktop window and the CLI process. */
export class Store {
  readonly db: DatabaseSync;
  readonly dataDirectory: string | null;
  private transactionDepth = 0;

  constructor(filename: string) {
    this.dataDirectory =
      filename === ":memory:" ? null : path.dirname(path.resolve(filename));
    if (filename !== ":memory:")
      mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    registerSearchFunctions(this.db);
    this.db.function(
      "selfme_internal_activity",
      { deterministic: true },
      (details) => {
        try {
          return Number(isInternalActivity(JSON.parse(String(details))));
        } catch {
          return 0;
        }
      },
    );
    this.db.function(
      "selfme_tool_result",
      { deterministic: true },
      (text, details) => Number(hasToolResult(text, details)),
    );
    this.db.function(
      "selfme_public_reply",
      { deterministic: true },
      (value, status) =>
        publicReplyText(String(value ?? ""), status === "inProgress"),
    );
    if (filename !== ":memory:") chmodSync(filename, 0o600);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
    );
    const version = Number(
      (this.db.prepare("PRAGMA user_version").get() as Row).user_version,
    );
    if (version > 12) {
      this.db.close();
      throw new Error("这份数据来自更高版本的 SelfMe，请使用相应版本打开。");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS attachment_grants (
        path TEXT PRIMARY KEY, target TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('file','folder'))
      );
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), data TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS inputs (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pending_running_messages (id TEXT PRIMARY KEY, after_run_id TEXT NOT NULL REFERENCES runs(id), data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS pending_running_messages_by_run ON pending_running_messages(after_run_id);
      CREATE TABLE IF NOT EXISTS items (
        run_id TEXT NOT NULL REFERENCES runs(id), id TEXT NOT NULL, turn_id TEXT NOT NULL,
        type TEXT NOT NULL, status TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', command TEXT, cwd TEXT,
        exit_code INTEGER, details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, id)
      );
      CREATE TABLE IF NOT EXISTS events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, kind TEXT NOT NULL,
        data TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, kind TEXT NOT NULL, run_id TEXT NOT NULL, request_hash TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS inputs_by_run ON inputs(run_id);
      CREATE INDEX IF NOT EXISTS items_by_run ON items(run_id);
      CREATE INDEX IF NOT EXISTS compactions_by_native_id ON items(id) WHERE type='contextCompaction';
      CREATE INDEX IF NOT EXISTS runs_by_project_updated ON runs(project_id, updated_at);
      CREATE INDEX IF NOT EXISTS active_items_by_turn ON items(run_id,turn_id,status);
      CREATE INDEX IF NOT EXISTS events_by_run_sequence ON events(run_id,sequence);
      CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), data TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS conversations_by_project ON conversations(project_id);
      CREATE TABLE IF NOT EXISTS workbench_assignments (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        workbench_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workflow_by_conversation ON workbench_assignments(conversation_id,workbench_id);
      CREATE TABLE IF NOT EXISTS creation_drafts (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        summary TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS creation_drafts_by_conversation ON creation_drafts(conversation_id);
      CREATE TABLE IF NOT EXISTS workbench_evaluations (
        id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL REFERENCES workbench_assignments(id) ON DELETE CASCADE,
        step_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS evaluations_by_assignment ON workbench_evaluations(assignment_id);
      ${discussionNotesTable}
      CREATE TABLE IF NOT EXISTS discussion_exchanges (
        input_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        scope_key TEXT NOT NULL,
        run_id TEXT NOT NULL REFERENCES runs(id),
        turn_id TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS discussion_exchanges_by_conversation ON discussion_exchanges(conversation_id,scope_key);
      CREATE INDEX IF NOT EXISTS discussion_exchanges_by_turn ON discussion_exchanges(run_id,turn_id);
      CREATE TABLE IF NOT EXISTS conversation_completions (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        turn_id TEXT, sequence INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_contexts (project_id TEXT PRIMARY KEY REFERENCES projects(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS project_outlines (project_id TEXT PRIMARY KEY REFERENCES projects(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS project_outline_sources (
        project_id TEXT NOT NULL REFERENCES projects(id),
        source_version TEXT NOT NULL, path TEXT NOT NULL, root TEXT NOT NULL,
        content TEXT NOT NULL, content_hash TEXT NOT NULL,
        PRIMARY KEY(project_id, source_version, path)
      );
      CREATE TABLE IF NOT EXISTS context_proposals (id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),hash TEXT NOT NULL,status TEXT NOT NULL,data TEXT NOT NULL,result TEXT,UNIQUE(run_id,hash));
      CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS context_bundles (bundle_id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),conversation_id TEXT NOT NULL REFERENCES conversations(id),data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS context_bundles_by_conversation ON context_bundles(conversation_id);
      CREATE TABLE IF NOT EXISTS capability_definitions (id TEXT NOT NULL, revision TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id,revision));
      CREATE TABLE IF NOT EXISTS capability_sessions (id TEXT PRIMARY KEY, work_id TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS capability_sessions_by_work ON capability_sessions(work_id,state);
      CREATE TABLE IF NOT EXISTS capability_bindings (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES capability_sessions(id), definition_id TEXT NOT NULL, definition_revision TEXT NOT NULL, data TEXT NOT NULL, FOREIGN KEY(definition_id,definition_revision) REFERENCES capability_definitions(id,revision));
      CREATE INDEX IF NOT EXISTS capability_bindings_by_session ON capability_bindings(session_id);
      CREATE TABLE IF NOT EXISTS capability_invocations (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES capability_sessions(id), binding_id TEXT NOT NULL REFERENCES capability_bindings(id), status TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS capability_invocations_by_session ON capability_invocations(session_id);
      CREATE INDEX IF NOT EXISTS capability_invocations_by_status ON capability_invocations(status);
      CREATE TABLE IF NOT EXISTS capability_assemblies (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES capability_sessions(id), data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS capability_assemblies_by_session ON capability_assemblies(session_id);
      CREATE TABLE IF NOT EXISTS harness_actions (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), action_key TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(run_id,action_key));
      CREATE INDEX IF NOT EXISTS harness_actions_by_run ON harness_actions(run_id);
      CREATE TABLE IF NOT EXISTS harness_agents (id TEXT PRIMARY KEY,root_run_id TEXT NOT NULL REFERENCES runs(id),execution_run_id TEXT NOT NULL UNIQUE,parent_id TEXT,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS harness_agents_by_root ON harness_agents(root_run_id);
      CREATE TABLE IF NOT EXISTS agent_messages (id TEXT PRIMARY KEY,root_run_id TEXT NOT NULL REFERENCES runs(id),data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS agent_messages_by_root ON agent_messages(root_run_id);
    `);
    // Read public assistant replies consistently in conversations, search and context.
    // Original event and item records stay available in the underlying tables.
    this.db.exec(`
      CREATE TEMP VIEW visible_work_items AS
      SELECT i.rowid,i.run_id,i.id,i.turn_id,i.type,i.status,i.command,i.cwd,i.exit_code,i.details,i.created_at,
        CASE WHEN i.type='agentMessage' AND (
          ltrim(i.text,char(9,10,13,32)) GLOB '<*' OR instr(i.text,'::')>0
          OR instr(i.text,'｜')>0 OR instr(i.text,'<|')>0 OR instr(i.text,'</|')>0
          OR (i.status='inProgress' AND substr(i.text,-1)=':')
        ) THEN selfme_public_reply(i.text,i.status) ELSE i.text END AS text
      FROM items i
      WHERE i.type<>'agentMessage' OR NOT EXISTS (
        SELECT 1 FROM discussion_exchanges d WHERE d.run_id=i.run_id AND d.turn_id=i.turn_id
          AND json_extract(d.data,'$.mode')='discussion'
      );
    `);
    if (version < 3)
      this.transaction(() => {
        // Keep the old indexed column as a unique storage key; actual peer
        // directories live in the record and may be shared by logical projects.
        for (const project of this.projects())
          this.putProject({
            ...project,
            directories:
              project.directories ?? (project.path ? [project.path] : []),
            updatedAt: project.updatedAt ?? project.createdAt,
          });
        if (version < 2) for (const run of this.runs()) this.putRun(run);
        for (const conversation of this.conversations())
          this.putConversation({
            ...conversation,
            scopeId:
              conversation.scopeId ?? conversation.projectId ?? undefined,
            cwd:
              conversation.cwd ??
              (conversation.projectId
                ? this.project(conversation.projectId).path
                : ""),
          });
        this.db.exec("PRAGMA user_version=3");
      });
    // Metadata migration also runs for existing databases. Soft deletion
    // retains rows, so the high-water identity is never recycled.
    this.transaction(() => {
      for (const project of this.projects())
        if (
          !project.internal &&
          (!Number.isSafeInteger(project.displayNumber) ||
            project.displayNumber! < 1)
        )
          this.putProject(project);
      for (const conversation of this.conversations())
        if (
          !Number.isSafeInteger(conversation.displayNumber) ||
          conversation.displayNumber! < 1
        )
          this.putConversation(conversation);
      // Schema 4 distinguishes internal agent runs from the public conversation.
      // Older cores must not select a delegated run as the user's latest work.
      if (version < 4) this.db.exec("PRAGMA user_version=4");
      if (version < 5) this.retireGeminiTool();
      if (version < 7) this.migrateDiscussionNotes();
      // Older cores could interpret an ended task as resumable.
      if (version < 8) this.db.exec("PRAGMA user_version=8");
      if (version < 9) {
        const saved = this.preference("agent.roles.v1");
        if (saved) {
          const defaults = migrateRoleToolDefaults(
            saved,
            this.preferredAgentTool(),
          );
          if (defaults.migrated) {
            this.putPreference("agent.default", defaults.selectedTool);
            this.putPreference("agent.roles.v1", defaults.roles);
          }
        }
        this.db.exec("PRAGMA user_version=9");
      }
      if (version < 11) {
        const roles = this.agentRoles();
        const capabilities = this.preference("capabilities") as {
          custom?: { id: string; name: string }[];
        } | null;
        const skills = Array.isArray(capabilities?.custom)
          ? capabilities.custom
          : [];
        const saved = this.preference("workbenches.v1");
        if (saved)
          this.putPreference(
            "workbenches.v1",
            readCustomWorkbenches(saved, roles, skills),
          );
        // Keep the instruction the user accepted for this conversation, even if its template was edited or removed.
        const snapshots = this.db
          .prepare(`SELECT id, json_extract(data,'$.workbench.composition') AS composition FROM conversations
          WHERE json_type(data,'$.workbench.composition')='object' AND json_type(data,'$.workbench.composition.instructions') IS NULL`);
        const save = this.db.prepare(
          "UPDATE conversations SET data=json_set(data,'$.workbench.composition',json(?)) WHERE id=?",
        );
        for (const row of snapshots.all()) {
          const composition = readWorkbenchComposition(
            JSON.parse(String(row.composition)),
            roles,
            skills,
          );
          save.run(JSON.stringify(composition), row.id);
        }
        this.db.exec("PRAGMA user_version=11");
      }
      if (version < 12) this.db.exec("PRAGMA user_version=12");
      migrateRoleOptions(this);
    });
  }

  private migrateDiscussionNotes(): void {
    const columns = this.db
      .prepare("PRAGMA table_info(discussion_notes)")
      .all();
    if (!columns.some((column) => column.name === "source_input_id")) {
      this.db.exec(`
        ALTER TABLE discussion_notes RENAME TO discussion_notes_v6;
        ${discussionNotesTable}
        INSERT INTO discussion_notes(id,source_input_id,source_conversation_id,scope_kind,scope_id,title,position,discussed_at)
        SELECT n.id,n.id,c.id,n.scope_kind,n.scope_id,n.title,n.position,n.discussed_at
        FROM discussion_notes_v6 n JOIN inputs i ON i.id=n.id JOIN runs r ON r.id=i.run_id
        JOIN conversations c ON c.id=COALESCE(json_extract(r.data,'$.conversationId'),r.id) ORDER BY n.rowid;
        DROP TABLE discussion_notes_v6;
      `);
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS discussion_notes_by_scope ON discussion_notes(scope_kind,scope_id,position);
      CREATE INDEX IF NOT EXISTS discussion_notes_by_source ON discussion_notes(source_input_id);
      PRAGMA user_version=7;
    `);
  }

  private retireGeminiTool() {
    const replaced = "gemini";
    const replacement = "antigravity";
    const oldThread = (id: string | null | undefined) =>
      id?.startsWith(`${replaced}:`);
    if (this.preference("agent.default") === replaced)
      this.putPreference("agent.default", replacement);
    for (const conversation of this.conversations()) {
      const sessions: Record<string, string> = {
        ...conversation.nativeSessions,
      };
      const permissions = { ...conversation.nativePermissions } as Record<
        string,
        Conversation["permissions"]
      >;
      const wasSelected =
        String(conversation.toolId) === replaced ||
        oldThread(conversation.threadId);
      if (!wasSelected && !(replaced in sessions) && !(replaced in permissions))
        continue;
      delete sessions[replaced];
      delete permissions[replaced];
      this.putConversation({
        ...conversation,
        nativeSessions: sessions,
        nativePermissions: permissions,
        ...(wasSelected
          ? {
              toolId: replacement,
              threadId: sessions[replacement] ?? null,
              permissions: permissions[replacement],
            }
          : {}),
      });
    }
    for (const run of this.runs()) {
      if (
        String(run.toolId ?? run.configuration?.tool) !== replaced &&
        !oldThread(run.threadId)
      )
        continue;
      const finished = run.status === "completed" || run.status === "failed";
      this.putRun({
        ...run,
        toolId: replacement,
        retiredTool: "Gemini CLI",
        threadId: null,
        nativeSessionIssue: undefined,
        nativeSessionRecovery: undefined,
        configuration: run.configuration && {
          ...run.configuration,
          tool: replacement,
        },
        prompts: [],
        question: null,
        userQuestions: run.userQuestions?.map((q) =>
          q.status === "open" ? { ...q, status: "cancelled" } : q,
        ),
        permissionSnapshot: undefined,
        ...(finished
          ? {}
          : {
              status: "failed",
              error: "Gemini CLI 已停用。请发送新消息，使用当前工具接续。",
              pausedForScreenLock: undefined,
              computerPause: undefined,
            }),
      });
    }
    this.db.exec("PRAGMA user_version=5");
  }

  transaction<T>(fn: () => T): T {
    const nested = this.transactionDepth > 0,
      savepoint = `selfme_${this.transactionDepth}`;
    this.db.exec(nested ? `SAVEPOINT ${savepoint}` : "BEGIN IMMEDIATE");
    this.transactionDepth++;
    try {
      const result = fn();
      this.db.exec(nested ? `RELEASE SAVEPOINT ${savepoint}` : "COMMIT");
      return result;
    } catch (error) {
      this.db.exec(nested ? `ROLLBACK TO SAVEPOINT ${savepoint}` : "ROLLBACK");
      if (nested) this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }

  event(runId: string | null, kind: string, data: unknown): void {
    this.db
      .prepare(
        "INSERT INTO events(run_id,kind,data,created_at) VALUES(?,?,?,?)",
      )
      .run(runId, kind, JSON.stringify(data), new Date().toISOString());
  }

  preference(key: string): unknown {
    const row = this.db
      .prepare("SELECT data FROM preferences WHERE key=?")
      .get(key);
    if (!row || typeof row.data !== "string") return null;
    try {
      return JSON.parse(row.data);
    } catch {
      return null;
    }
  }

  agentRoles(): AgentRoles {
    return agentRoles(this.preference("agent.roles.v1"));
  }

  workbenches() {
    return readCustomWorkbenches(this.preference("workbenches.v1"));
  }

  changeWorkbenches(command: WorkbenchCommand) {
    this.transaction(() => {
      const next = changeWorkbenches(
        this.workbenches(),
        command,
        this.agentRoles(),
      );
      this.putPreference("workbenches.v1", next);
      this.event(null, command.type, {
        workbenchId:
          command.type === "workbench.remove"
            ? command.id
            : command.workbench.id,
        revision: next.revision,
      });
    });
  }

  preferredAgentTool(): AgentToolId {
    const value = this.preference("agent.default");
    return isAgentToolId(value) ? value : "codex";
  }

  putPreference(key: string, value: unknown): void {
    this.db
      .prepare(
        "INSERT INTO preferences(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      )
      .run(key, JSON.stringify(value));
  }

  fileObservationCheckpoint(runId: string): unknown {
    const row = this.db
      .prepare("SELECT data FROM preferences WHERE key=?")
      .get("file-observation:" + runId);
    if (
      !row ||
      typeof row.data !== "string" ||
      row.data.length > 40 * 1024 * 1024
    )
      return null;
    try {
      return JSON.parse(row.data);
    } catch {
      return null;
    }
  }

  putFileObservationCheckpoint(runId: string, checkpoint: unknown): void {
    this.db
      .prepare(
        "INSERT INTO preferences(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      )
      .run("file-observation:" + runId, JSON.stringify(checkpoint));
  }

  clearFileObservationCheckpoint(runId: string): void {
    this.db
      .prepare("DELETE FROM preferences WHERE key=?")
      .run("file-observation:" + runId);
  }

  search(
    query: string,
    filter: SearchFilter = "all",
    offset = 0,
    limit = 60,
  ): WorkspaceSearchPage {
    return searchWorkspace(this.db, query, filter, offset, limit);
  }

  sequence(): number {
    return Number(
      (
        this.db
          .prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM events")
          .get() as Row
      ).n,
    );
  }

  projects(): Project[] {
    return this.db
      .prepare("SELECT data FROM projects ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.data)) as Project);
  }

  project(id: string): Project {
    const row = this.db.prepare("SELECT data FROM projects WHERE id=?").get(id);
    if (!row) throw new Error("项目不存在。");
    return JSON.parse(String(row.data)) as Project;
  }

  private displayNumber(
    table: "projects" | "conversations",
    id: string,
    proposed?: number,
  ): number {
    const existing = this.db
      .prepare(`SELECT data FROM ${table} WHERE id=?`)
      .get(id);
    const saved = existing
      ? JSON.parse(String(existing.data)).displayNumber
      : undefined;
    const valid = (value: unknown): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value > 0;
    if (valid(saved)) return saved;
    const rows = this.db
      .prepare(
        `SELECT id,json_extract(data,'$.displayNumber') AS number FROM ${table}${table === "projects" ? " WHERE COALESCE(json_extract(data,'$.internal'),0)=0" : ""}`,
      )
      .all();
    if (
      valid(proposed) &&
      !rows.some((row) => row.id !== id && Number(row.number) === proposed)
    )
      return proposed;
    const next =
      rows.reduce(
        (max, row) => (valid(row.number) ? Math.max(max, row.number) : max),
        0,
      ) + 1;
    if (!Number.isSafeInteger(next))
      throw new Error("记录编号已达到安全上限。");
    return next;
  }

  putProject(project: Project): void {
    if (!project.internal)
      project = {
        ...project,
        displayNumber: this.displayNumber(
          "projects",
          project.id,
          project.displayNumber,
        ),
      };
    this.db
      .prepare(
        "INSERT INTO projects(id,path,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET path=excluded.path,data=excluded.data",
      )
      .run(project.id, project.id, JSON.stringify(project));
  }

  conversations(projectId?: string | null): Conversation[] {
    const rows =
      projectId === undefined
        ? this.db.prepare("SELECT data FROM conversations ORDER BY rowid").all()
        : this.db
            .prepare(
              "SELECT data FROM conversations WHERE json_extract(data,'$.projectId') IS ? ORDER BY rowid",
            )
            .all(projectId);
    return rows.map((row) => JSON.parse(String(row.data)) as Conversation);
  }

  conversation(id: string): Conversation {
    const row = this.db
      .prepare("SELECT data FROM conversations WHERE id=?")
      .get(id);
    if (!row) throw new Error("对话不存在。");
    return JSON.parse(String(row.data)) as Conversation;
  }

  isRunSourceDeleted(runId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT json_extract(c.data,'$.deletedAt') AS deleted_at
         FROM runs r JOIN conversations c
         ON c.id=COALESCE(json_extract(r.data,'$.conversationId'),r.id)
         WHERE r.id=?`,
      )
      .get(runId);
    return !!row?.deleted_at;
  }

  createConversation(conversation: Conversation): void {
    this.saveConversationMessage(conversation, conversation.updatedAt);
  }

  saveConversationMessage(conversation: Conversation, sentAt: string): void {
    const peers = conversation.pinnedAt
      ? []
      : this.conversations(conversation.projectId);
    this.putConversation(conversationAfterMessage(conversation, peers, sentAt));
  }

  putConversation(conversation: Conversation): void {
    conversation = {
      ...conversation,
      displayNumber: this.displayNumber(
        "conversations",
        conversation.id,
        conversation.displayNumber,
      ),
    };
    const scopeId = conversation.scopeId ?? conversation.projectId;
    if (!scopeId) throw new Error("对话缺少独立的执行作用域。");
    this.project(scopeId);
    const previous = this.db
      .prepare("SELECT project_id,data FROM conversations WHERE id=?")
      .get(conversation.id);
    if (
      previous &&
      (String(previous.project_id) !== scopeId ||
        (JSON.parse(String(previous.data)) as Conversation).projectId !==
          conversation.projectId)
    )
      throw new Error("不能通过保存对话改变项目归属。");
    this.db
      .prepare(
        `INSERT INTO conversations(id,project_id,data,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
      )
      .run(
        conversation.id,
        scopeId,
        JSON.stringify(conversation),
        conversation.updatedAt,
      );
  }

  /** Only the validated organization command may rebind a conversation scope. */
  moveConversation(conversation: Conversation): void {
    conversation = {
      ...conversation,
      displayNumber: this.displayNumber(
        "conversations",
        conversation.id,
        conversation.displayNumber,
      ),
    };
    const scopeId = conversation.scopeId ?? conversation.projectId;
    if (!scopeId) throw new Error("对话缺少执行作用域。");
    this.project(scopeId);
    this.conversation(conversation.id);
    this.db
      .prepare(
        "UPDATE conversations SET project_id=?,data=?,updated_at=? WHERE id=?",
      )
      .run(
        scopeId,
        JSON.stringify(conversation),
        conversation.updatedAt,
        conversation.id,
      );
  }

  organization(): OrganizationPreferences {
    const row = this.db
      .prepare("SELECT data FROM preferences WHERE key='organization'")
      .get();
    return row
      ? (JSON.parse(String(row.data)) as OrganizationPreferences)
      : {
          sort: {
            pinned: "manual",
            projects: "manual",
            conversations: "manual",
          },
        };
  }

  putOrganization(value: OrganizationPreferences): void {
    this.db
      .prepare(
        "INSERT INTO preferences(key,data) VALUES('organization',?) ON CONFLICT(key) DO UPDATE SET data=excluded.data",
      )
      .run(JSON.stringify(value));
  }

  /** Freeze pre-switch records in place without replaying run or conversation lifecycle events. */
  freezeConversationWorkbench(
    c: Conversation,
    legacyRouting: () => MessageRoleRouting,
  ) {
    this.db
      .prepare(
        `UPDATE runs SET data=json_set(data,'$.workbench',json(?))
      WHERE COALESCE(json_extract(data,'$.conversationId'),id)=? AND json_type(data,'$.workbench') IS NULL`,
      )
      .run(JSON.stringify(c.workbench ?? null), c.id);
    const pending = this.db
      .prepare(
        `SELECT data FROM pending_running_messages
      WHERE after_run_id IN (SELECT id FROM runs WHERE COALESCE(json_extract(data,'$.conversationId'),id)=?)
      AND json_type(data,'$.routing.workbench') IS NULL`,
      )
      .all(c.id);
    for (const row of pending) {
      const message = JSON.parse(String(row.data)) as PendingRunningMessage;
      this.putPendingRunningMessage({
        ...message,
        routing: {
          ...(message.routing ?? legacyRouting()),
          workbench: c.workbench ?? null,
        },
      });
    }
  }

  runsByConversation(
    conversationId: string,
    includeDiscussions = false,
  ): Run[] {
    return this.db
      .prepare(
        `SELECT data FROM runs WHERE json_extract(data,'$.conversationId')=?
         ${includeDiscussions ? "" : "AND json_extract(data,'$.localDiscussion') IS NULL"} ORDER BY rowid`,
      )
      .all(conversationId)
      .map(readRun)
      .filter((run) => !run.agent);
  }

  projectContext(projectId: string): ProjectContextState {
    this.project(projectId);
    const row = this.db
      .prepare("SELECT data FROM project_contexts WHERE project_id=?")
      .get(projectId);
    return row
      ? (JSON.parse(String(row.data)) as ProjectContextState)
      : { projectId, revision: 0, records: [], decisions: [] };
  }

  putProjectContext(context: ProjectContextState): void {
    this.db
      .prepare(
        "INSERT INTO project_contexts(project_id,data) VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET data=excluded.data",
      )
      .run(context.projectId, JSON.stringify(context));
  }

  pendingContext(runId: string): PendingContextProposal | null {
    const row = this.db
      .prepare(
        "SELECT data FROM context_proposals WHERE run_id=? AND status='pending' ORDER BY rowid DESC LIMIT 1",
      )
      .get(runId);
    return row
      ? (JSON.parse(String(row.data)) as PendingContextProposal)
      : null;
  }

  contextProposal(
    runId: string,
    hash: string,
  ): {
    proposal: PendingContextProposal;
    status: string;
    result: ContextApplyResult | null;
  } | null {
    const row = this.db
      .prepare(
        "SELECT data,status,result FROM context_proposals WHERE run_id=? AND (hash=? OR EXISTS(SELECT 1 FROM json_each(context_proposals.data,'$.hashes') WHERE value=?)) ORDER BY rowid DESC LIMIT 1",
      )
      .get(runId, hash, hash);
    return row
      ? {
          proposal: JSON.parse(String(row.data)) as PendingContextProposal,
          status: String(row.status),
          result:
            row.result == null
              ? null
              : (JSON.parse(String(row.result)) as ContextApplyResult),
        }
      : null;
  }

  putContextProposal(proposal: PendingContextProposal): void {
    this.db
      .prepare(
        "INSERT INTO context_proposals(id,run_id,hash,status,data) VALUES(?,?,?,'pending',?)",
      )
      .run(
        proposal.id,
        proposal.runId,
        proposal.hash,
        JSON.stringify(proposal),
      );
  }

  updateContextProposal(proposal: PendingContextProposal): void {
    this.db
      .prepare(
        "UPDATE context_proposals SET data=? WHERE id=? AND status='pending'",
      )
      .run(JSON.stringify(proposal), proposal.id);
  }

  finishContextProposal(
    id: string,
    status: "applied" | "discarded",
    result?: ContextApplyResult,
  ): void {
    this.db
      .prepare(
        "UPDATE context_proposals SET status=?,result=? WHERE id=? AND status='pending'",
      )
      .run(status, result ? JSON.stringify(result) : null, id);
  }

  discardPendingContext(runId: string): void {
    this.db
      .prepare(
        "UPDATE context_proposals SET status='discarded' WHERE run_id=? AND status='pending'",
      )
      .run(runId);
  }

  contextBundles(
    conversationId?: string,
    agentRunId?: string,
  ): ContextBundle[] {
    const rows =
      conversationId === undefined
        ? this.db
            .prepare("SELECT data FROM context_bundles ORDER BY rowid")
            .all()
        : this.db
            .prepare(
              "SELECT data FROM context_bundles WHERE conversation_id=? ORDER BY rowid",
            )
            .all(conversationId);
    return rows
      .map((row) => JSON.parse(String(row.data)) as ContextBundle)
      .filter(
        (bundle) =>
          conversationId === undefined ||
          (agentRunId
            ? bundle.runId === agentRunId
            : !this.run(bundle.runId).agent),
      );
  }

  contextBundle(bundleId: string): ContextBundle {
    const row = this.db
      .prepare("SELECT data FROM context_bundles WHERE bundle_id=?")
      .get(bundleId);
    if (!row) throw new Error("上下文交付记录不存在。");
    return JSON.parse(String(row.data)) as ContextBundle;
  }

  putContextBundle(bundle: ContextBundle): void {
    this.db
      .prepare(
        "INSERT INTO context_bundles(bundle_id,run_id,conversation_id,data) VALUES(?,?,?,?) ON CONFLICT(bundle_id) DO UPDATE SET data=excluded.data",
      )
      .run(
        bundle.bundleId,
        bundle.runId,
        bundle.conversationId,
        JSON.stringify(bundle),
      );
  }

  runs(projectId?: string, includeDiscussions = false): Run[] {
    return this.db
      .prepare(
        `SELECT data FROM runs WHERE ${projectId ? "project_id=? AND " : ""}
         ${includeDiscussions ? "1=1" : "json_extract(data,'$.localDiscussion') IS NULL"}
         ORDER BY updated_at DESC, rowid DESC`,
      )
      .all(...(projectId ? [projectId] : []))
      .map(readRun);
  }

  findRun(id: string): Run | undefined {
    const row = this.db.prepare("SELECT data FROM runs WHERE id=?").get(id);
    return row ? readRun(row) : undefined;
  }

  run(id: string): Run {
    const run = this.findRun(id);
    if (!run) throw new Error("这次工作不存在。");
    return run;
  }

  runsForNativeTurn(threadId: string, turnId: string): Run[] {
    const rows = this.db
      .prepare(
        `
      SELECT r.data FROM runs r WHERE json_extract(r.data,'$.threadId')=?
      AND (json_extract(r.data,'$.turnId')=? OR EXISTS (
        SELECT 1 FROM events e WHERE e.run_id=r.id AND e.kind IN ('cli.turn.started','turn.accepted')
        AND json_extract(e.data,'$.turnId')=?
      ))
    `,
      )
      .all(threadId, turnId, turnId);
    return rows.map(readRun);
  }

  putRun(run: Run): void {
    run = { ...run, conversationId: run.conversationId || run.id };
    const row = this.db.prepare("SELECT data FROM runs WHERE id=?").get(run.id);
    const previous = row && (JSON.parse(String(row.data)) as Run);
    if (previous) {
      if (previous.workbench !== undefined) run.workbench = previous.workbench;
      if (
        previous.projectId !== run.projectId ||
        (previous.conversationId &&
          previous.conversationId !== run.conversationId)
      )
        throw new Error("不能通过保存工作改变其项目或对话归属。");
    }
    let conversation = this.conversations().find(
      (c) => c.id === run.conversationId,
    );
    const currentScope =
      conversation && (conversation.scopeId ?? conversation.projectId);
    const currentEpoch = conversation?.executionEpoch ?? 0;
    if (
      conversation &&
      (currentScope !== run.projectId ||
        currentEpoch !== (run.executionEpoch ?? 0)) &&
      !previous
    )
      throw new Error("新的工作必须使用对话当前的执行作用域。");
    if (!conversation) {
      this.putConversation({
        id: run.conversationId!,
        projectId: run.projectId,
        title: run.goal.split(/\n/)[0].slice(0, 160),
        threadId: directExpertId(run) ? null : run.threadId,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
      });
    } else if (
      currentScope === run.projectId &&
      currentEpoch === (run.executionEpoch ?? 0) &&
      !conversation.threadId &&
      run.threadId &&
      run.status !== "ended" &&
      !run.experience &&
      !run.agent &&
      !directExpertId(run)
    ) {
      conversation = {
        ...conversation,
        threadId: run.threadId,
        updatedAt: run.updatedAt,
      };
      this.putConversation(conversation);
    }
    const settlesActivities =
      previous &&
      previous.status !== run.status &&
      ["paused", "completed", "ended", "failed", "recoverable"].includes(
        run.status,
      );
    const save = () => {
      this.db
        .prepare(
          `INSERT INTO runs(id,project_id,data,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
        )
        .run(run.id, run.projectId, JSON.stringify(run), run.updatedAt);
      if (settlesActivities) this.settleContextCompactions(run.id);
    };
    if (
      conversation &&
      !conversation.deletedAt &&
      hasNewConversationOutcome(previous, run)
    ) {
      this.transaction(() => {
        save();
        this.event(run.id, "conversation.completion", {
          conversationId: conversation.id,
          turnId: run.turnId,
        });
        this.db
          .prepare(
            `INSERT INTO conversation_completions(conversation_id,run_id,turn_id,sequence) VALUES(?,?,?,?)
          ON CONFLICT(conversation_id) DO UPDATE SET run_id=excluded.run_id,turn_id=excluded.turn_id,sequence=excluded.sequence`,
          )
          .run(conversation.id, run.id, run.turnId, this.sequence());
      });
    } else if (settlesActivities) this.transaction(save);
    else save();
  }

  conversationCompletions(): Record<string, ConversationCompletion> {
    return Object.fromEntries(
      this.db
        .prepare(
          `SELECT marker.* FROM conversation_completions marker JOIN conversations owner ON owner.id=marker.conversation_id
      WHERE json_extract(owner.data,'$.deletedAt') IS NULL`,
        )
        .all()
        .map((row) => [
          String(row.conversation_id),
          {
            runId: String(row.run_id),
            turnId: row.turn_id === null ? null : String(row.turn_id),
            sequence: Number(row.sequence),
          },
        ]),
    );
  }

  seeConversationCompletion(conversationId: string, sequence: number): boolean {
    return this.transaction(() => {
      const row = this.db
        .prepare(
          "DELETE FROM conversation_completions WHERE conversation_id=? AND sequence=? RETURNING run_id",
        )
        .get(conversationId, sequence);
      if (!row) return false;
      this.event(String(row.run_id), "conversation.completion.seen", {
        conversationId,
        sequence,
      });
      return true;
    });
  }

  receipt(id: string): { kind: string; runId: string; hash: string } | null {
    const row = this.db
      .prepare("SELECT kind,run_id,request_hash FROM receipts WHERE id=?")
      .get(id);
    return row
      ? {
          kind: String(row.kind),
          runId: String(row.run_id),
          hash: String(row.request_hash),
        }
      : null;
  }

  putReceipt(id: string, kind: string, runId: string, hash: string): void {
    this.db
      .prepare("INSERT INTO receipts VALUES(?,?,?,?)")
      .run(id, kind, runId, hash);
  }

  pendingRunningMessage(id: string): PendingRunningMessage | null {
    const row = this.db
      .prepare("SELECT data FROM pending_running_messages WHERE id=?")
      .get(id);
    return row ? (JSON.parse(String(row.data)) as PendingRunningMessage) : null;
  }

  pendingRunningMessages(runId?: string): PendingRunningMessage[] {
    const rows = runId
      ? this.db
          .prepare(
            "SELECT data FROM pending_running_messages WHERE after_run_id=? ORDER BY rowid",
          )
          .all(runId)
      : this.db
          .prepare("SELECT data FROM pending_running_messages ORDER BY rowid")
          .all();
    return rows.map(
      (row) => JSON.parse(String(row.data)) as PendingRunningMessage,
    );
  }

  putPendingRunningMessage(message: PendingRunningMessage): void {
    this.db
      .prepare(
        `INSERT INTO pending_running_messages(id,after_run_id,data) VALUES(?,?,?)
         ON CONFLICT(id) DO UPDATE SET after_run_id=excluded.after_run_id,data=excluded.data`,
      )
      .run(message.id, message.afterRunId, JSON.stringify(message));
  }

  deletePendingRunningMessage(id: string): void {
    this.db.prepare("DELETE FROM pending_running_messages WHERE id=?").run(id);
  }

  inputs(runId: string): UserInput[] {
    return this.db
      .prepare("SELECT data FROM inputs WHERE run_id=? ORDER BY rowid")
      .all(runId)
      .map((row) => JSON.parse(String(row.data)) as UserInput);
  }

  input(id: string): UserInput | null {
    const row = this.db.prepare("SELECT data FROM inputs WHERE id=?").get(id);
    return row ? (JSON.parse(String(row.data)) as UserInput) : null;
  }

  inputPrecedes(first: string, second: string): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM inputs a, inputs b WHERE a.id=? AND b.id=? AND a.rowid<b.rowid",
      )
      .get(first, second);
  }

  putInput(input: UserInput): void {
    this.db
      .prepare(
        `INSERT INTO inputs(id,run_id,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`,
      )
      .run(input.id, input.runId, JSON.stringify(input));
  }

  deleteInput(id: string): void {
    this.db.prepare("DELETE FROM inputs WHERE id=?").run(id);
  }

  discussionNotes(scope?: DiscussionScope): DiscussionNote[] {
    const rows = this.db
      .prepare(
        `
      SELECT n.id,n.scope_kind,n.scope_id,n.title,n.discussed_at,n.outcome,n.source_input_id,
        c.id AS conversation_id, COALESCE(json_extract(n.outcome,'$.selection.runId'),i.run_id,q.after_run_id) AS run_id,
        CASE WHEN json_extract(c.data,'$.deletedAt') IS NULL AND
          (n.scope_kind='conversation' OR json_extract(c.data,'$.projectId')=n.scope_id)
          THEN COALESCE(json_extract(n.outcome,'$.selection.text'),json_extract(i.data,'$.text'),json_extract(q.data,'$.text'),'') ELSE '' END AS source_text
      FROM discussion_notes n
      JOIN conversations c ON c.id=n.source_conversation_id
      LEFT JOIN inputs i ON i.id=n.source_input_id
      LEFT JOIN pending_running_messages q ON q.id=n.source_input_id
      LEFT JOIN projects p ON n.scope_kind='project' AND p.id=n.scope_id
      WHERE (
        (p.id IS NOT NULL AND COALESCE(json_extract(p.data,'$.internal'),0)=0 AND json_extract(p.data,'$.removedAt') IS NULL)
        OR (n.scope_kind='conversation' AND c.id=n.scope_id AND json_extract(c.data,'$.deletedAt') IS NULL AND json_extract(c.data,'$.projectId') IS NULL)
      ) ${scope ? "AND n.scope_kind=? AND n.scope_id=?" : ""}
      ORDER BY n.position,n.rowid
    `,
      )
      .all(...(scope ? [scope.kind, scope.id] : []));
    return rows.map((row) => {
      const owner = {
        kind: row.scope_kind as DiscussionScope["kind"],
        id: String(row.scope_id),
      };
      const outcome = JSON.parse(String(row.outcome)) as Omit<
        DiscussionStatus,
        "discussedAt"
      > & { selection?: DiscussionReference & { text: string } };
      const selected = outcome.selection;
      return {
        id: String(row.id),
        scope: owner,
        title: String(row.title),
        discussedAt: row.discussed_at == null ? null : String(row.discussed_at),
        revision: outcome.revision ?? 0,
        ...(outcome.decision && {
          decision: {
            ...outcome.decision,
            source: this.discussionReference(owner, outcome.decision.source),
          },
        }),
        ...(outcome.implementation && {
          implementation: {
            ...outcome.implementation,
            source: this.discussionReference(
              owner,
              outcome.implementation.source,
            ),
          },
        }),
        source: {
          conversationId: String(row.conversation_id),
          runId: String(row.run_id ?? ""),
          inputId: String(row.source_input_id),
          ...(selected && {
            selection: {
              type: selected.type,
              id: selected.id,
              runId: selected.runId,
            },
          }),
          text: String(row.source_text ?? ""),
        },
      };
    });
  }

  private discussionReference(
    scope: DiscussionScope,
    source?: DiscussionReference,
  ): DiscussionReference | undefined {
    if (!source) return;
    const runId =
      source.type === "item"
        ? source.runId
        : (this.input(source.id)?.runId ??
          this.pendingRunningMessage(source.id)?.afterRunId);
    if (!runId) return;
    const row = this.db
      .prepare(
        `
      SELECT json_extract(c.data,'$.projectId') AS project_id,c.id FROM runs r
      JOIN conversations c ON c.id=COALESCE(json_extract(r.data,'$.conversationId'),r.id)
      WHERE r.id=? AND json_extract(c.data,'$.deletedAt') IS NULL
    `,
      )
      .get(runId);
    if (
      !row ||
      (scope.kind === "project"
        ? row.project_id !== scope.id
        : row.id !== scope.id || row.project_id !== null)
    )
      return;
    return { ...source, runId };
  }

  addDiscussionNote(
    id: string,
    scope: DiscussionScope,
    title: string,
    inputId: string,
    conversationId: string,
    selection?: DiscussionReference & { text: string },
  ): void {
    this.db
      .prepare(
        `
      INSERT INTO discussion_notes(id,scope_kind,scope_id,title,source_input_id,source_conversation_id,outcome,position)
      VALUES(?,?,?,?,?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM discussion_notes WHERE scope_kind=? AND scope_id=?))
    `,
      )
      .run(
        id,
        scope.kind,
        scope.id,
        title,
        inputId,
        conversationId,
        JSON.stringify({ selection }),
        scope.kind,
        scope.id,
      );
  }

  setDiscussionStatus(
    id: string,
    { discussedAt, revision, decision, implementation }: DiscussionStatus,
  ): void {
    this.db
      .prepare(
        // Preserve human-selected source metadata across all status transitions.
        `UPDATE discussion_notes SET discussed_at=?,
         outcome=json_patch(json_object('selection',json_extract(outcome,'$.selection')),json(?))
         WHERE id=?`,
      )
      .run(
        discussedAt,
        JSON.stringify({ revision, decision, implementation }),
        id,
      );
  }

  orderDiscussionNotes(ids: readonly string[]): void {
    const write = this.db.prepare(
      "UPDATE discussion_notes SET position=? WHERE id=?",
    );
    ids.forEach((id, index) => write.run(index + 1, id));
  }

  discussionExchange(inputId: string): DiscussionExchange | undefined {
    const row = this.db
      .prepare("SELECT data FROM discussion_exchanges WHERE input_id=?")
      .get(inputId);
    return row
      ? (JSON.parse(String(row.data)) as DiscussionExchange)
      : undefined;
  }

  putDiscussionExchange(
    inputId: string,
    conversationId: string,
    exchange: DiscussionExchange,
  ) {
    this.db
      .prepare("INSERT INTO discussion_exchanges VALUES(?,?,?,?,?,?)")
      .run(
        inputId,
        conversationId,
        discussionScopeKey(exchange.scope),
        exchange.runId,
        exchange.turnId,
        JSON.stringify(exchange),
      );
  }

  turnDiscussionExchange(
    runId: string,
    turnId: string,
  ): DiscussionExchange | undefined {
    const row = this.db
      .prepare(
        "SELECT data FROM discussion_exchanges WHERE run_id=? AND turn_id=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(runId, turnId);
    return row
      ? (JSON.parse(String(row.data)) as DiscussionExchange)
      : undefined;
  }

  lastDiscussionExchange(
    conversationId: string,
    scope: DiscussionScope,
    executionEpoch: number,
  ): DiscussionExchange | undefined {
    const row = this.db
      .prepare(
        `
      SELECT e.data FROM discussion_exchanges e JOIN runs r ON r.id=e.run_id
      WHERE e.conversation_id=? AND e.scope_key=?
        AND COALESCE(json_extract(r.data,'$.executionEpoch'),0)=?
      ORDER BY e.rowid DESC LIMIT 1
    `,
      )
      .get(conversationId, discussionScopeKey(scope), executionEpoch);
    return row
      ? (JSON.parse(String(row.data)) as DiscussionExchange)
      : undefined;
  }

  lastDiscussionListing(
    conversationId: string,
    scope: DiscussionScope,
  ): string[] | undefined {
    const last = this.db
      .prepare(
        `
      SELECT json_extract(data,'$.listedNoteIds') AS ids FROM discussion_exchanges
      WHERE conversation_id=? AND scope_key=? AND json_type(data,'$.listedNoteIds')='array'
      ORDER BY rowid DESC LIMIT 1
    `,
      )
      .get(conversationId, discussionScopeKey(scope));
    if (typeof last?.ids === "string") return JSON.parse(last.ids) as string[];
    // Preserve the numbering of a listing recently seen before upgrading.
    const old = this.db
      .prepare(
        `
      SELECT json_extract(data,'$.localDiscussion.listedNoteIds') AS ids FROM runs
      WHERE json_extract(data,'$.conversationId')=?
        AND json_extract(data,'$.localDiscussion.scope.kind')=? AND json_extract(data,'$.localDiscussion.scope.id')=?
        AND json_type(data,'$.localDiscussion.listedNoteIds')='array'
      ORDER BY rowid DESC LIMIT 1
    `,
      )
      .get(conversationId, scope.kind, scope.id);
    return typeof old?.ids === "string"
      ? (JSON.parse(old.ids) as string[])
      : undefined;
  }

  putItem(
    runId: string,
    turnId: string,
    item: NativeItem,
    completed = false,
  ): boolean {
    const previous = this.db
      .prepare(
        "SELECT type,turn_id,status,details FROM items WHERE run_id=? AND id=?",
      )
      .get(runId, item.id);
    let earlier: Record<string, unknown> = {};
    try {
      if (previous) earlier = JSON.parse(String(previous.details));
    } catch {
      /* A legacy malformed optional detail must not discard a new event. */
    }
    const output =
      typeof item.text === "string"
        ? item.text
        : typeof item.aggregatedOutput === "string"
          ? item.aggregatedOutput
          : null;
    const { text: _text, aggregatedOutput: _output, ...details } = item;
    // A completion can omit the start metadata; retain the native values,
    // without fabricating elapsed time from when a history page was loaded.
    const recorded = { ...earlier, ...details };
    const state = String(
      item.status ?? (completed ? "completed" : "inProgress"),
    );
    if (item.type === "contextCompaction" && previous) {
      if (
        previous.type !== item.type ||
        previous.turn_id !== turnId ||
        previous.status === state ||
        ["completed", "failed", "interrupted", "cancelled"].includes(
          String(previous.status),
        ) ||
        (previous.status === "unknown" && state === "inProgress")
      )
        return false;
    }
    recorded.status = state;
    this.db
      .prepare(
        `INSERT INTO items(run_id,id,turn_id,type,status,text,command,cwd,exit_code,details,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id,id) DO UPDATE SET
      status=excluded.status,type=excluded.type,text=COALESCE(?,items.text),command=COALESCE(excluded.command,items.command),
      cwd=COALESCE(excluded.cwd,items.cwd),exit_code=COALESCE(excluded.exit_code,items.exit_code),details=excluded.details`,
      )
      .run(
        runId,
        item.id,
        turnId,
        item.type,
        state,
        output ?? "",
        typeof item.command === "string" ? item.command : null,
        typeof item.cwd === "string" ? item.cwd : null,
        typeof item.exitCode === "number" ? item.exitCode : null,
        JSON.stringify(recorded),
        new Date().toISOString(),
        output,
      );
    return true;
  }

  putNativeCompaction(
    runId: string,
    threadId: string,
    turnId: string,
    id: string,
    status: string,
  ): boolean {
    // A replayed session event can arrive labelled with the adapter's new active turn.
    const elsewhere = this.db
      .prepare(
        `
      SELECT 1 FROM items i JOIN runs r ON i.run_id=r.id
      WHERE i.type='contextCompaction' AND i.id=? AND (i.run_id<>? OR i.turn_id<>?)
      AND COALESCE(CASE WHEN json_valid(i.details) THEN json_extract(i.details,'$.nativeThreadId') END,
        json_extract(r.data,'$.threadId'))=?
      LIMIT 1
    `,
      )
      .get(id, runId, turnId, threadId);
    if (elsewhere) return false;
    return this.putItem(runId, turnId, {
      id,
      type: "contextCompaction",
      status,
      nativeThreadId: threadId,
    });
  }

  // Closing a turn without a compaction result only establishes that it is no longer in progress.
  settleContextCompactions(runId: string, turnId?: string): void {
    this.db
      .prepare(
        `UPDATE items SET status='unknown',
      details=json_set(CASE WHEN json_valid(details) THEN details ELSE '{}' END,'$.status','unknown')
      WHERE run_id=? AND type='contextCompaction' AND status='inProgress' AND (? IS NULL OR turn_id=?)`,
      )
      .run(runId, turnId ?? null, turnId ?? null);
  }

  appendText(
    runId: string,
    turnId: string,
    itemId: string,
    type: string,
    delta: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO items(run_id,id,turn_id,type,status,text,created_at) VALUES(?,?,?,?,'inProgress',?,?)
      ON CONFLICT(run_id,id) DO UPDATE SET text=items.text || excluded.text`,
      )
      .run(runId, itemId, turnId, type, delta, new Date().toISOString());
  }

  private itemRow(row: Row): WorkItem {
    const discussion =
      row.type === "discussionReply"
        ? discussionScopeSchema.safeParse(
            JSON.parse(String(row.details)).discussionScope,
          )
        : undefined;
    return {
      id: String(row.id),
      runId: String(row.run_id),
      turnId: String(row.turn_id),
      type: String(row.type),
      status: String(row.status),
      text: String(row.text),
      command: row.command == null ? null : String(row.command),
      cwd: row.cwd == null ? null : String(row.cwd),
      exitCode: row.exit_code == null ? null : Number(row.exit_code),
      details: String(row.details),
      createdAt: String(row.created_at),
      totalLength: Number(row.total_length),
      truncated: Number(row.truncated ?? 0) === 1,
      ...(discussion?.success && { discussionList: discussion.data }),
    };
  }

  items(runId: string, all = false): WorkItem[] {
    const rows = this.db
      .prepare(
        `SELECT run_id,id,turn_id,type,status,command,cwd,exit_code,details,created_at,length(text) AS total_length,
      ${all ? "0" : "length(text)>65536"} AS truncated,
      ${all ? "text" : "substr(text,-65536)"} AS text FROM visible_work_items WHERE run_id=? ORDER BY rowid ${all ? "" : "DESC LIMIT 150"}`,
      )
      .all(runId);
    return (all ? rows : rows.reverse()).map((row) => this.itemRow(row));
  }

  item(runId: string, id: string): WorkItem {
    const row = this.db
      .prepare(
        "SELECT *,length(text) AS total_length FROM visible_work_items WHERE run_id=? AND id=?",
      )
      .get(runId, id);
    if (!row) throw new Error("执行记录不存在。");
    return this.itemRow(row);
  }

  lastCompletedReply(runId: string): Pick<WorkItem, "id" | "text"> | null {
    const row = this.db
      .prepare(
        `SELECT id,substr(text,1,6000) AS text FROM visible_work_items
       WHERE run_id=? AND type='agentMessage' AND status='completed' AND trim(text)<>''
       ORDER BY rowid DESC LIMIT 1`,
      )
      .get(runId);
    return row ? { id: String(row.id), text: String(row.text) } : null;
  }

  hasCompletedFileChanges(runId: string): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM items WHERE run_id=? AND type='fileChange' AND status='completed' LIMIT 1",
      )
      .get(runId);
  }

  recentDeliveryEvidence(runId: string) {
    return this.db
      .prepare(
        `SELECT id,turn_id,type,
         CASE WHEN json_valid(details) THEN json_extract(details,'$.arguments.operation') END AS operation
       FROM items WHERE run_id=? AND status='completed' AND
         (type='fileChange' OR (type='commandExecution' AND exit_code=0)
         OR (type='dynamicToolCall' AND CASE WHEN json_valid(details) THEN
           json_extract(details,'$.source')='selfme.browser'
           AND json_extract(details,'$.success')=1 AND length(trim(text))>0 END))
       ORDER BY rowid DESC LIMIT 8`,
      )
      .all(runId)
      .reverse()
      .map((row) => ({
        source: { runId, type: "item", id: String(row.id) },
        turnId: String(row.turn_id),
        type: String(row.type),
        ...(typeof row.operation === "string" && { operation: row.operation }),
      }));
  }

  finalReply(
    runId: string,
    turnId: string,
  ): { text: string; internalOnly: boolean; itemId?: string } {
    const discussion = this.turnDiscussionExchange(runId, turnId);
    if (discussion?.mode === "discussion")
      return { text: discussion.text, internalOnly: false };
    const replies = this.db
      .prepare(
        "SELECT id, text FROM items WHERE run_id=? AND turn_id=? AND type='agentMessage' AND text<>'' ORDER BY rowid DESC",
      )
      .iterate(runId, turnId);
    for (const row of replies) {
      const reply = inspectPublicReply(String(row.text));
      if (reply.text.trim()) return { ...reply, itemId: String(row.id) };
      if (reply.internalOnly) return reply;
    }
    return { text: "", internalOnly: false };
  }

  // Native end_turn can contain only bookkeeping (including an empty
  // tool envelope). A prior turn's successful action cannot fill that gap.
  hasTurnOutput(runId: string, turnId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM items
       WHERE run_id=? AND turn_id=? AND status='completed' AND (
         (type='commandExecution' AND exit_code=0) OR
         CASE WHEN json_valid(details) THEN
           (type='fileChange' AND json_array_length(details,'$.changes')>0) OR
           (type IN ('dynamicToolCall','mcpToolCall')
             AND COALESCE(json_extract(details,'$.success'),1)=1
             AND COALESCE(json_extract(details,'$.result.isError'),0)=0
             AND COALESCE(json_extract(details,'$.isError'),0)=0
             AND json_extract(details,'$.error') IS NULL
             AND selfme_tool_result(text,details))
         END)
       UNION ALL SELECT 1 FROM events WHERE run_id=? AND kind='artifacts.presented'
         AND json_extract(data,'$.turnId')=? LIMIT 1`,
      )
      .get(runId, turnId, runId, turnId);
  }

  hasRepeatedMissingReplies(runId: string, turnId: string): boolean {
    // Read the recorded outcomes so an app restart does not reset the streak.
    const [latest, prior] = this.db
      .prepare(
        `SELECT sequence, json_extract(data,'$.turnId') AS turnId,
          json_extract(data,'$.status') AS status
        FROM events WHERE run_id=? AND kind='cli.turn.completed'
        AND sequence > COALESCE((
          SELECT MAX(sequence) FROM events WHERE run_id=? AND kind='thread.connected'
        ), 0)
        ORDER BY sequence DESC LIMIT 2`,
      )
      .all(runId, runId);
    if (
      latest?.turnId !== turnId ||
      latest.status !== "completed" ||
      prior?.status !== "completed" ||
      typeof prior.turnId !== "string" ||
      prior.turnId === turnId
    )
      return false;
    const priorFailure = this.db
      .prepare(
        `SELECT 1 FROM events WHERE run_id=? AND kind='work.failed'
         AND sequence>? AND sequence<? AND json_extract(data,'$.message')=?
         LIMIT 1`,
      )
      .get(runId, prior.sequence, latest.sequence, missingPublicReply);
    return (
      !!priorFailure &&
      !this.finalReply(runId, prior.turnId).text.trim() &&
      !this.finalReply(runId, turnId).text.trim()
    );
  }

  views(): RunView[] {
    const verification = new Map(
      this.db
        .prepare(
          `SELECT run_id,
          count(*) FILTER (WHERE status='verified') AS passed,
          count(*) FILTER (WHERE status='failed') AS failed
        FROM harness_actions WHERE status IN ('verified','failed') GROUP BY run_id`,
        )
        .all()
        .map(
          (row) =>
            [
              String(row.run_id),
              { passed: Number(row.passed), failed: Number(row.failed) },
            ] as const,
        ),
    );
    return this.runs(undefined, true).map((run) => ({
      ...run,
      ...(run.status === "completed" &&
      !run.summary &&
      !run.error &&
      run.turnId &&
      this.finalReply(run.id, run.turnId).internalOnly
        ? { error: missingPublicReply }
        : {}),
      deliveryVerification: verification.get(run.id),
      ...(run.userQuestions
        ? {
            userQuestions: run.userQuestions.map((question) => ({
              ...question,
              ...(question.answer
                ? {
                    answer: {
                      ...question.answer,
                      delivery:
                        this.input(question.answer.inputId)?.delivery ??
                        question.answer.delivery,
                    },
                  }
                : {}),
            })),
          }
        : {}),
      inputs: this.inputs(run.id),
      items: this.items(run.id).map((item) =>
        run.localDiscussion?.openList && item.type === "agentMessage"
          ? { ...item, discussionList: run.localDiscussion.scope }
          : item,
      ),
      itemCount: Number(
        (
          this.db
            .prepare(
              "SELECT count(*) AS n FROM visible_work_items WHERE run_id=?",
            )
            .get(run.id) as Row
        ).n,
      ),
      activity: this.activity(run),
    }));
  }

  private activity(run: Run) {
    const row = this.db
      .prepare(
        "SELECT *,length(text) AS total_length FROM items WHERE run_id=? AND turn_id=? AND status='inProgress' ORDER BY rowid DESC LIMIT 1",
      )
      .get(run.id, run.turnId ?? "");
    const event = this.db
      .prepare(
        `SELECT created_at, kind FROM events WHERE run_id=? AND (
           kind LIKE 'cli.item/%' OR kind LIKE 'prompt.%' OR kind IN (
             'cli.retrying','browser.action.started','browser.action.progress','browser.action.finished','computer.action',
             'cli.turn.started','cli.turn.completed','cli.turn/plan/updated','cli.turn/diff/updated',
             'turn.dispatching','turn.accepted','turn.dequeued','input.delivered','resume.requested',
             'input.adjustment.accepted','question.answer.received','question.answer.recorded'
           )
         ) ORDER BY sequence DESC LIMIT 1`,
      )
      .get(run.id);
    return activityFor(
      run,
      row ? this.itemRow(row) : undefined,
      String(event?.created_at ?? run.updatedAt),
      event?.kind === "cli.retrying",
    );
  }

  finishInterruptedComputerCalls(runId: string, turnId: string) {
    this.db
      .prepare(
        `UPDATE items SET status='interrupted',details=json_set(details,'$.status','interrupted')
      WHERE run_id=? AND turn_id=? AND status='inProgress' AND type='mcpToolCall'
      AND json_valid(details) AND json_extract(details,'$.server') IN ('cua_repl','computer_use')`,
      )
      .run(runId, turnId);
  }

  lastDesktopRepeat(runId: string, turnId: string): string | undefined {
    // Only the latest input in the interrupted turn can be resumed. A close or
    // later action supersedes earlier batches. Do not scan transcript text.
    const row = this.db
      .prepare(
        `SELECT id, json_extract(details,'$.arguments.operation') AS op
      FROM items WHERE run_id=? AND turn_id=? AND id LIKE 'selfme-computer:%'
      AND json_valid(details) AND json_extract(details,'$.source')='selfme.computer'
      AND json_extract(details,'$.arguments.operation') IN ('open','act','repeat','closeWindow','close')
      ORDER BY rowid DESC LIMIT 1`,
      )
      .get(runId, turnId);
    return row?.op === "repeat" ? String(row.id) : undefined;
  }

  activeItem(runId: string, type: string): WorkItem | undefined {
    const row = this.db
      .prepare(
        "SELECT *,length(text) AS total_length FROM items WHERE run_id=? AND type=? AND status='inProgress' ORDER BY rowid DESC LIMIT 1",
      )
      .get(runId, type);
    return row ? this.itemRow(row) : undefined;
  }

  close(): void {
    this.db.close();
  }
}
