import {
  projectMeta,
  conversationHint,
} from "../../contracts/src/display-identity.ts";
import type { UserInput } from "../../contracts/src/contracts.ts";
import type { DatabaseSync } from "node:sqlite";
import type {
  SearchFilter,
  WorkspaceSearchPage,
  WorkspaceSearchResult,
} from "../../contracts/src/contracts.ts";

const lower = (value: unknown) => String(value ?? "").toLocaleLowerCase();
const words = (query: string) =>
  lower(query).trim().split(/\s+/).filter(Boolean);
export function searchSnippet(value: string, query: string): string {
  const line = value.replace(/\s+/g, " ").trim(),
    normalized = lower(line);
  const positions = words(query)
    .map((word) => normalized.indexOf(word))
    .filter((index) => index >= 0);
  const start = Math.max(
      0,
      (positions.length ? Math.min(...positions) : 0) - 32,
    ),
    end = Math.min(line.length, start + 160);
  return `${start ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
}
export function registerSearchFunctions(db: DatabaseSync): void {
  db.function("selfme_search_all", { deterministic: true }, (value, query) => {
    const text = lower(value);
    return words(String(query)).every((word) => text.includes(word)) ? 1 : 0;
  });
  db.function("selfme_search_any", { deterministic: true }, (value, query) => {
    const text = lower(value);
    return words(String(query)).some((word) => text.includes(word)) ? 1 : 0;
  });
  db.function(
    "selfme_search_snippet",
    { deterministic: true },
    (value, query) => searchSnippet(String(value ?? ""), String(query ?? "")),
  );
}

/** Reads every durable input/assistant message; result pagination never changes search coverage. */
export function searchWorkspace(
  db: DatabaseSync,
  query: string,
  filter: SearchFilter,
  offset: number,
  limit: number,
): WorkspaceSearchPage {
  query = query.trim();
  const page: WorkspaceSearchPage = {
    query,
    filter,
    offset,
    total: 0,
    results: [],
    nextOffset: null,
  };
  if (!query) return page;
  const eligible = `
    visible_projects AS (
      SELECT id,data,rowid AS number FROM projects
      WHERE COALESCE(json_extract(data,'$.internal'),0)=0 AND json_extract(data,'$.removedAt') IS NULL
    ),
    visible_conversations AS (
      SELECT c.id,c.data,c.rowid AS number,p.data AS owner,
        COALESCE(json_extract(c.data,'$.archivedAt'),json_extract(p.data,'$.archivedAt')) AS archived
      FROM conversations c LEFT JOIN visible_projects p ON p.id=json_extract(c.data,'$.projectId')
      WHERE json_extract(c.data,'$.deletedAt') IS NULL
        AND (json_extract(c.data,'$.projectId') IS NULL OR p.id IS NOT NULL)
        AND EXISTS (SELECT 1 FROM runs r JOIN inputs i ON i.run_id=r.id WHERE COALESCE(json_extract(r.data,'$.conversationId'),r.id)=c.id)
    ),
    messages AS (
      SELECT c.id AS conversation_id,i.id AS message_id,r.id AS run_id,'input' AS target_type,'你' AS speaker,
        json_extract(i.data,'$.text') AS body,json_extract(i.data,'$.createdAt') AS created_at
      FROM inputs i JOIN runs r ON r.id=i.run_id JOIN visible_conversations c ON c.id=COALESCE(json_extract(r.data,'$.conversationId'),r.id)
      WHERE json_extract(r.data,'$.agent') IS NULL
      UNION ALL
      SELECT c.id,i.id,r.id,'item','AI',i.text,i.created_at
      FROM visible_work_items i JOIN runs r ON r.id=i.run_id JOIN visible_conversations c ON c.id=COALESCE(json_extract(r.data,'$.conversationId'),r.id)
      WHERE i.type='agentMessage' AND json_extract(r.data,'$.agent') IS NULL
    ),
    matching_messages AS (
      SELECT m.*,ROW_NUMBER() OVER(PARTITION BY conversation_id ORDER BY created_at,target_type,message_id) AS position
      FROM messages m JOIN visible_conversations c ON c.id=m.conversation_id
      WHERE length(trim(m.body))>0 AND ${filter === "content" ? "selfme_search_all(m.body,:query)" : "selfme_search_all(COALESCE(json_extract(c.data,'$.title'),'') || ' ' || m.body,:query) AND selfme_search_any(m.body,:query)"}
    )`;
  const projectRows = `SELECT 'projects' AS result_group,'project:' || p.id AS key,'project' AS kind,
    p.id AS project_id,NULL AS conversation_id,COALESCE(json_extract(p.data,'$.name'),'未命名项目') AS title,
    p.data AS project_data,NULL AS conversation_data,p.number AS record_number,
    NULL AS run_id,NULL AS target_type,NULL AS message_id,NULL AS speaker,NULL AS snippet,
    json_extract(p.data,'$.archivedAt') AS archived,0 AS priority,COALESCE(json_extract(p.data,'$.updatedAt'),json_extract(p.data,'$.createdAt'),'') AS updated
    FROM visible_projects p WHERE selfme_search_all(COALESCE(json_extract(p.data,'$.name'),'') || ' ' || COALESCE(json_extract(p.data,'$.directories'),json_extract(p.data,'$.path'),''),:query)`;
  const conversationRows = `SELECT 'conversations' AS result_group,'conversation:' || c.id AS key,
    CASE WHEN m.message_id IS NOT NULL THEN 'message' ELSE 'conversation' END AS kind,
    json_extract(c.data,'$.projectId') AS project_id,c.id AS conversation_id,COALESCE(NULLIF(json_extract(c.data,'$.title'),''),'新对话') AS title,
    c.owner AS project_data,c.data AS conversation_data,c.number AS record_number,
    m.run_id,m.target_type,m.message_id,m.speaker,CASE WHEN m.message_id IS NOT NULL THEN selfme_search_snippet(m.body,:query) END AS snippet,
    c.archived,1 AS priority,json_extract(c.data,'$.updatedAt') AS updated
    FROM visible_conversations c LEFT JOIN matching_messages m ON m.conversation_id=c.id AND m.position=1 ${filter === "conversations" ? "AND 0" : ""}
    WHERE ${filter === "conversations" ? "selfme_search_all(COALESCE(json_extract(c.data,'$.title'),''),:query)" : "m.message_id IS NOT NULL OR selfme_search_all(COALESCE(json_extract(c.data,'$.title'),''),:query)"}`;
  const contentRows = `SELECT 'content' AS result_group,'message:' || m.run_id || ':' || m.target_type || ':' || m.message_id AS key,'message' AS kind,
    json_extract(c.data,'$.projectId') AS project_id,c.id AS conversation_id,COALESCE(NULLIF(json_extract(c.data,'$.title'),''),'新对话') AS title,
    c.owner AS project_data,c.data AS conversation_data,c.number AS record_number,
    m.run_id,m.target_type,m.message_id,m.speaker,selfme_search_snippet(m.body,:query) AS snippet,
    c.archived,2 AS priority,m.created_at AS updated
    FROM matching_messages m JOIN visible_conversations c ON c.id=m.conversation_id`;
  const selected =
    filter === "projects"
      ? projectRows
      : filter === "content"
        ? contentRows
        : filter === "conversations"
          ? conversationRows
          : `${projectRows} UNION ALL ${conversationRows}`;
  const sql = `WITH ${eligible}, results AS (${selected}) SELECT *,COUNT(*) OVER() AS total FROM results ORDER BY priority,updated DESC,key LIMIT :limit OFFSET :offset`;
  const rows = db.prepare(sql).all({ query, limit, offset }) as Array<
    Record<string, unknown>
  >;
  page.total = rows.length
    ? Number(rows[0].total)
    : offset
      ? Number(
          (
            db
              .prepare(
                `WITH ${eligible},results AS (${selected}) SELECT COUNT(*) AS total FROM results`,
              )
              .get({ query }) as { total: number }
          ).total,
        )
      : 0;
  const sameProjects = db
    .prepare(
      "SELECT data,rowid AS number FROM projects WHERE COALESCE(json_extract(data,'$.internal'),0)=0 AND json_extract(data,'$.removedAt') IS NULL",
    )
    .all()
    .map((row) => ({
      ...JSON.parse(String(row.data)),
      number: Number(row.number),
    }));
  page.results = rows.map((row) => {
    const owner = row.project_data
      ? JSON.parse(String(row.project_data))
      : null;
    const conversation = row.conversation_data
      ? JSON.parse(String(row.conversation_data))
      : null;
    const locations: string[] = owner
      ? (owner.directories ?? (owner.path ? [owner.path] : []))
      : [];
    let meta =
      row.kind === "project"
        ? locations.join(" · ") || "暂无关联目录"
        : (owner?.name ?? "未加入项目");
    if (owner) {
      const distinction = projectMeta(owner, sameProjects);
      if (row.kind === "project") {
        const suffix = distinction.match(/ · #\d+$/)?.[0];
        if (suffix) meta += suffix;
      } else if (distinction) meta += " · " + distinction;
    }
    if (conversation) {
      const peers = db
        .prepare(
          "SELECT data FROM conversations WHERE json_extract(data,'$.deletedAt') IS NULL AND json_extract(data,'$.title')=? AND json_extract(data,'$.projectId') IS ?",
        )
        .all(conversation.title, conversation.projectId)
        .map((value) => JSON.parse(String(value.data)));
      if (peers.length > 1) {
        const ids = JSON.stringify(peers.map((value) => value.id));
        const inputRows = db
          .prepare(
            "SELECT r.id AS run_id,json_extract(r.data,'$.conversationId') AS conversation_id,i.data FROM runs r JOIN inputs i ON i.run_id=r.id WHERE COALESCE(json_extract(r.data,'$.conversationId'),r.id) IN (SELECT value FROM json_each(?)) ORDER BY i.rowid",
          )
          .all(ids);
        const identityRuns = new Map<
          string,
          { id: string; conversationId: string; inputs: UserInput[] }
        >();
        for (const input of inputRows) {
          const runId = String(input.run_id);
          const value = identityRuns.get(runId) ?? {
            id: runId,
            conversationId: String(input.conversation_id ?? runId),
            inputs: [],
          };
          value.inputs.push(JSON.parse(String(input.data)));
          identityRuns.set(runId, value);
        }
        const detail = conversationHint(conversation, peers, [
          ...identityRuns.values(),
        ]);
        if (detail) meta += " · " + detail;
      }
    }
    if (row.speaker) meta += " · " + row.speaker;
    const result: WorkspaceSearchResult = {
      key: String(row.key),
      group: row.result_group as WorkspaceSearchResult["group"],
      kind: row.kind as WorkspaceSearchResult["kind"],
      title: String(row.title),
      meta,
      archived: !!row.archived,
    };
    if (row.project_id) result.projectId = String(row.project_id);
    if (row.conversation_id)
      result.conversationId = String(row.conversation_id);
    if (row.snippet) result.snippet = String(row.snippet);
    if (row.message_id)
      result.message = {
        conversationId: String(row.conversation_id),
        runId: String(row.run_id),
        type: row.target_type as "input" | "item",
        id: String(row.message_id),
      };
    return result;
  });
  page.nextOffset =
    offset + rows.length < page.total ? offset + rows.length : null;
  return page;
}
