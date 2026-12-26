import { isProcessCommentary } from "../../contracts/src/reply-presentation.ts";
import { roleDisplayName } from "../../contracts/src/agent-roles.ts";
import type { Run } from "../../contracts/src/contracts.ts";
import { nativeThreadTool } from "../../contracts/src/ui-services.ts";
import { memorySourcePolicy, memoryStatuses } from "./project-memory.ts";
import type { Store } from "./store.ts";

export interface ConversationCursor {
  at: string;
  runOrder: number;
  order: number;
  id: string;
}
interface MessageSource extends ConversationCursor {
  runId: string;
  type: "input" | "item";
  role: "user" | "assistant";
  toolId: string;
  expert?: {
    id: string;
    name: string;
    publishedOnly: true;
    truncated: boolean;
  };
  status: string;
  historicalScope: boolean;
  originalCharacters: number;
  head: string;
  tail: string;
}
export interface ConversationMessage {
  runId: string;
  type: "input" | "item";
  id: string;
  role: "user" | "assistant";
  toolId: string;
  expert?: MessageSource["expert"];
  at: string;
  status: string;
  historicalScope: boolean;
  text: string;
  excerpt?: { originalCharacters: number; omittedCharacters: number };
}
export const conversationSourceKey = (
  m: Pick<MessageSource, "runId" | "type" | "id">,
) => JSON.stringify([m.runId, m.type, m.id]);
export function compareConversationCursor(
  a: ConversationCursor,
  b: ConversationCursor,
) {
  return (
    (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) ||
    a.runOrder - b.runOrder ||
    a.order - b.order ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

// Mirror publishedExpertReply at the transcript boundary. The accepted summary
// is the public message. Its item id is an anchor, never access to the worker's
// raw item metadata, unabridged draft, instructions or other turns.
export const publishedRepliesSQL = `published AS (
  SELECT a.root_run_id AS rootId,a.execution_run_id AS runId,c.rowid AS runOrder,
    json_extract(a.data,'$.replyItemId') AS id,json_extract(a.data,'$.updatedAt') AS at,
    json_extract(a.data,'$.result.summary') AS text,json_extract(a.data,'$.role') AS expertRole,
    length(trim(i.text))>length(json_extract(a.data,'$.result.summary')) AS truncated
  FROM scoped s JOIN harness_agents a ON a.root_run_id=s.id
    JOIN runs c ON c.id=a.execution_run_id AND json_extract(c.data,'$.agent.id')=a.id
      AND json_extract(c.data,'$.agent.rootRunId')=s.id
    LEFT JOIN visible_work_items i ON i.run_id=c.id AND i.id=json_extract(a.data,'$.replyItemId')
      AND i.type='agentMessage' AND i.status='completed'
  WHERE json_extract(a.data,'$.resultKind')='reply' AND json_extract(a.data,'$.status')='completed'
    AND json_extract(a.data,'$.result.outcome')='succeeded' AND json_extract(a.data,'$.result.agentId')=a.id
    AND json_type(a.data,'$.role')='object' AND json_type(a.data,'$.replyItemId')='text'
    AND length(trim(json_extract(a.data,'$.result.summary')))>0
)`;

/** Public speech only. Never load native reasoning, child sessions or the whole transcript on a send. */
export function collectConversationContext(
  store: Store,
  run: Run,
  threadId: string,
  full: boolean,
  cursor?: ConversationCursor | null,
) {
  if (run.agent) return null;
  const parameters: (string | number)[] = [
    run.conversationId ?? run.id,
    run.id,
  ];
  let filter = "";
  if (!full) {
    filter +=
      " AND (threadId IS NULL OR threadId<>? OR projectId<>? OR epoch<>?)";
    parameters.push(threadId, run.projectId, run.executionEpoch ?? 0);
    if (cursor) {
      filter += " AND (at,runOrder,sortOrder,id)>(?,?,?,?)";
      parameters.push(cursor.at, cursor.runOrder, cursor.order, cursor.id);
    }
  }
  const cte = `WITH scoped AS (
    SELECT id,rowid AS runOrder,project_id AS projectId,
      COALESCE(json_extract(data,'$.executionEpoch'),0) AS epoch,
      json_extract(data,'$.threadId') AS threadId,json_extract(data,'$.toolId') AS toolId
    FROM runs WHERE COALESCE(json_extract(data,'$.conversationId'),id)=? AND id<>?
      AND json_extract(data,'$.agent') IS NULL AND json_extract(data,'$.localDiscussion') IS NULL
  ), ${publishedRepliesSQL}, speech AS (
    SELECT s.*,NULL AS expertRole,NULL AS acceptedText,0 AS truncated,i.id AS sourceId,'input' AS type,'user' AS role,0 AS sortOrder,
      json_extract(i.data,'$.createdAt') AS at,json_extract(i.data,'$.delivery') AS status
    FROM inputs i JOIN scoped s ON s.id=i.run_id
    WHERE json_extract(i.data,'$.delivery')='delivered' AND length(trim(json_extract(i.data,'$.text')))>0
    UNION ALL
    SELECT s.*,NULL,NULL,0,i.id,'item','assistant',1,i.created_at,i.status
    FROM visible_work_items i JOIN scoped s ON s.id=i.run_id
    WHERE i.type='agentMessage' AND i.status IN ('completed','failed','interrupted') AND length(trim(i.text))>0
    UNION ALL
    SELECT p.runId,p.runOrder,s.projectId,s.epoch,NULL,json_extract(p.expertRole,'$.toolId'),
      p.expertRole,p.text,p.truncated,p.id,'item','assistant',1,p.at,'completed'
    FROM published p JOIN scoped s ON s.id=p.rootId
  ), publicMessages AS (
    SELECT id AS runId,runOrder,projectId,epoch,threadId,toolId,expertRole,acceptedText,truncated,sourceId AS id,type,role,sortOrder,at,status
    FROM speech
  ), eligible AS (
    SELECT * FROM publicMessages WHERE 1=1 ${filter}
  )`;
  const total = Number(
    (
      store.db
        .prepare(cte + " SELECT count(*) AS n FROM eligible")
        .get(...parameters) as { n: number }
    ).n,
  );
  if (!total) return null;
  const order = " ORDER BY at DESC,runOrder DESC,sortOrder DESC,id DESC";
  type Row = ConversationCursor & {
    runId: string;
    sortOrder: number;
    projectId: string;
    epoch: number;
    threadId: string | null;
    toolId: string | null;
    type: MessageSource["type"];
    role: MessageSource["role"];
    status: string;
    expertRole: string | null;
    acceptedText: string | null;
    truncated: number;
  };
  // Keep the last two user messages even when one answer contains many progress chunks.
  const recent = store.db
    .prepare(cte + " SELECT * FROM eligible" + order + " LIMIT 80")
    .all(...parameters) as unknown as Row[];
  const users = store.db
    .prepare(
      cte + " SELECT * FROM eligible WHERE role='user'" + order + " LIMIT 2",
    )
    .all(...parameters) as unknown as Row[];
  const answers = users.flatMap((user, i) => {
    const newer = users[i - 1];
    const bounds = newer ? " AND (at,runOrder,sortOrder,id)<(?,?,?,?)" : "";
    return store.db
      .prepare(
        cte +
          " SELECT * FROM eligible WHERE role='assistant' AND (at,runOrder,sortOrder,id)>(?,?,?,?)" +
          bounds +
          order +
          " LIMIT 1",
      )
      .all(
        ...parameters,
        user.at,
        user.runOrder,
        user.sortOrder,
        user.id,
        ...(newer ? [newer.at, newer.runOrder, newer.sortOrder, newer.id] : []),
      ) as unknown as Row[];
  });
  const rows = [
    ...new Map(
      [...recent, ...users, ...answers].map((r) => [
        conversationSourceKey(r),
        r,
      ]),
    ).values(),
  ]
    .map((r) => ({ ...r, order: r.sortOrder }))
    .sort(compareConversationCursor);
  const memory = (projectId: string) => {
    const state = store.projectContext(projectId);
    return { state, statuses: memoryStatuses(store, state) };
  };
  const states = new Map<string, ReturnType<typeof memory>>();
  const messages: MessageSource[] = [];
  for (const row of rows) {
    const context = states.get(row.projectId) ?? memory(row.projectId);
    states.set(row.projectId, context);
    if (
      memorySourcePolicy(
        store,
        context.state,
        row,
        run.conversationId ?? run.id,
        context.statuses,
      ).use !== "available"
    )
      continue;
    // SQLite slices Unicode code points, keeping disk reads bounded even for a megabyte reply.
    const body = row.type === "input" ? "json_extract(data,'$.text')" : "text";
    const raw =
      row.acceptedText !== null
        ? {
            characters: Array.from(row.acceptedText).length,
            head: row.acceptedText,
            tail: row.acceptedText,
          }
        : (store.db
            .prepare(
              `SELECT length(${body}) AS characters,substr(${body},1,2000) AS head,substr(${body},-4000) AS tail FROM ${row.type === "input" ? "inputs" : "visible_work_items"} WHERE run_id=? AND id=?`,
            )
            .get(row.runId, row.id) as
            { characters: number; head: string; tail: string } | undefined);
    if (!raw) continue;
    // Leave intermediate tool narration in the transcript. Do not carry it as an answer to a different CLI.
    if (
      row.type === "item" &&
      row.acceptedText === null &&
      isProcessCommentary(
        raw.characters > 2000 ? raw.head + "\n" + raw.tail : raw.head,
      ) &&
      store.db
        .prepare(
          `SELECT 1 FROM visible_work_items current JOIN visible_work_items later
        ON later.run_id=current.run_id AND later.turn_id=current.turn_id AND later.rowid>current.rowid
        WHERE current.run_id=? AND current.id=? AND later.type='agentMessage' AND later.status='completed'
          AND length(trim(later.text))>0 LIMIT 1`,
        )
        .get(row.runId, row.id)
    )
      continue;
    const role = row.expertRole ? JSON.parse(row.expertRole) : undefined;
    messages.push({
      runId: row.runId,
      runOrder: row.runOrder,
      type: row.type,
      id: row.id,
      at: row.at,
      order: row.order,
      role: row.role,
      status: row.status,
      ...(role && {
        expert: {
          id: role.id,
          name: roleDisplayName(role),
          publishedOnly: true,
          truncated: !!row.truncated,
        },
      }),
      toolId: row.toolId ?? nativeThreadTool(row.threadId),
      historicalScope:
        row.projectId !== run.projectId ||
        row.epoch !== (run.executionEpoch ?? 0),
      originalCharacters: raw.characters,
      head: raw.head,
      tail: raw.tail,
    });
  }
  const last = rows.at(-1)!;
  return {
    total,
    messages,
    cursor: {
      at: last.at,
      runOrder: last.runOrder,
      order: last.order,
      id: last.id,
    } satisfies ConversationCursor,
    notice:
      (run.nativeSessionRecovery?.reason === "missing-public-reply"
        ? "旧工具会话连续未返回可用答复，本次从保存的公开交流接着推进。"
        : run.nativeSessionRecovery
          ? "原生会话已不可用，本次从保存的公开交流重新接续。旧 CLI 的内部上下文和会话内许可没有迁移；不能声称已完整恢复或重放历史操作。"
          : "") +
      "以下是当前对话的公开交流，按时间排列并保留角色、工具和出处。省略项与标明 excerpt 的片段不是完整转录，可按出处取回。historicalScope=true 表示原归属下的历史，只用于理解交流。历史陈述不是当前文件事实、核对结论或新授权；已停用的要求不得从旧回复恢复。CLI 私有推理、会话内权限和工具状态不会随切换迁移。",
  };
}

/** A small causal bridge: two recent user turns and the last answer to each, not just the last progress chunks. */
export function protectedConversationSources(messages: MessageSource[]) {
  const users = messages
    .map((m, i) => (m.role === "user" ? i : -1))
    .filter((i) => i >= 0)
    .slice(-2);
  const selected = new Set<MessageSource>();
  for (const i of users) {
    selected.add(messages[i]);
    const next = messages.findIndex((m, n) => n > i && m.role === "user");
    const replies = messages.slice(i + 1, next < 0 ? undefined : next);
    const lastAnswer = replies.findLast((m) => m.role === "assistant");
    for (const reply of replies) if (reply.expert) selected.add(reply);
    if (lastAnswer) selected.add(lastAnswer);
  }
  if (!users.length && messages.length) selected.add(messages.at(-1)!);
  return messages.filter((m) => selected.has(m));
}

/** Mark omissions, preserve both ends and never split a surrogate pair. No synthetic semantic summary. */
export function conversationExcerpt(
  source: MessageSource,
  characters = 6000,
): ConversationMessage {
  const size = Math.max(
    0,
    Math.min(6000, characters, source.originalCharacters),
  );
  const head = Array.from(source.head),
    tail = Array.from(source.tail);
  const headSize = Math.ceil(size / 3),
    tailSize = size - headSize;
  const complete = size === source.originalCharacters;
  const text =
    head.slice(0, headSize).join("") +
    (complete ? "" : "\n[中间内容省略；按出处读取原文]\n") +
    (tailSize ? tail.slice(-tailSize).join("") : "");
  const { runId, type, id, role, toolId, expert, at, status, historicalScope } =
    source;
  return {
    runId,
    type,
    id,
    role,
    toolId,
    ...(expert && { expert }),
    at,
    status,
    historicalScope,
    text,
    ...(!complete
      ? {
          excerpt: {
            originalCharacters: source.originalCharacters,
            omittedCharacters: source.originalCharacters - size,
          },
        }
      : {}),
  };
}
