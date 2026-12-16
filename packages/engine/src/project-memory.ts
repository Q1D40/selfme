import {
  ownedToolName,
  isSelfMeBridge,
  isSelfMeExecutionActivity,
} from "../../contracts/src/tool-identity.ts";
import { createHash } from "node:crypto";
import {
  availableContextRecord,
  isConfirmedProjectAgreement,
  type ContextSource,
  type ProjectContextRecord,
  type ProjectContextState,
} from "../../contracts/src/project-context.ts";
import type { Store } from "./store.ts";

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const memoryText = (text: string) =>
  text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\s\p{P}]/gu, "");
export const sameMemorySource = (
  a: Pick<ContextSource, "runId" | "type" | "id">,
  b: Pick<ContextSource, "runId" | "type" | "id">,
) => a.runId === b.runId && a.type === b.type && a.id === b.id;
export const latestMemories = (state: ProjectContextState) => [
  ...new Map(state.records.map((r) => [r.id, r])).values(),
];

/** Invalidate in-flight work based on shared records whose provenance just changed. */
export function reviseMemorySourceAvailability(
  store: Store,
  conversationId: string,
): string[] {
  const sources = new Map(
    store
      .runs()
      .filter((run) => (run.conversationId ?? run.id) === conversationId)
      .map((run) => [run.id, run.projectId]),
  );
  const changed: string[] = [];
  for (const projectId of new Set(sources.values())) {
    const state = store.projectContext(projectId);
    if (
      !latestMemories(state).some(
        (record) =>
          record.scope === "project" &&
          record.state !== "retired" &&
          !isConfirmedProjectAgreement(record) &&
          [record.source, ...(record.evidence ?? [])].some((source) =>
            sources.has(source.runId),
          ),
      )
    )
      continue;
    if (state.revision >= Number.MAX_SAFE_INTEGER)
      throw Error("项目记录修订已达到安全上限。");
    state.revision++;
    store.putProjectContext(state);
    changed.push(projectId);
  }
  return changed;
}

/** Memory/report tool calls cannot certify themselves; actual owned browser execution is public evidence. */
export function isMemoryMaintenanceActivity(details: Record<string, unknown>) {
  if (
    isSelfMeBridge(
      details.tool,
      (details.arguments as { code?: unknown } | null)?.code,
    )
  )
    return true;
  const tool = ownedToolName(details.tool);
  return (
    (!!tool || /^(selfme_|mcp__selfme__)/.test(String(details.tool ?? ""))) &&
    !isSelfMeExecutionActivity(details)
  );
}

/** Only SelfMe-owned public evidence, never a CLI's private memory files. */
export function memorySource(store: Store, source: ContextSource) {
  try {
    if (source.type === "input") {
      const input = store.input(source.id);
      if (!input || input.runId !== source.runId) return null;
      const row = store.db
        .prepare("SELECT rowid AS n FROM inputs WHERE id=? AND run_id=?")
        .get(source.id, source.runId);
      return {
        hash: digest([input.text, input.kind, input.revision]),
        sequence: Number(row?.n ?? 0),
        text: input.text,
        complete: input.delivery === "delivered",
      };
    }
    const item = store.item(source.runId, source.id);
    // A context lifecycle receipt describes the session, not work on the project.
    if (item.type === "contextCompaction") return null;
    try {
      if (isMemoryMaintenanceActivity(JSON.parse(item.details))) return null;
    } catch {
      /* Unstructured public output. */
    }
    const row = store.db
      .prepare("SELECT rowid AS n FROM items WHERE run_id=? AND id=?")
      .get(source.runId, source.id);
    return {
      hash: digest([item.text, item.command, item.details, item.status]),
      sequence: Number(row?.n ?? 0),
      text: [item.text, item.command ?? "", item.details].join("\n"),
      complete: ["completed", "failed", "declined", "interrupted"].includes(
        item.status,
      ),
    };
  } catch {
    return null;
  }
}

/** SQLite row identities survive restarts and are independent of wall-clock order. */
export function memoryBoundary(store: Store) {
  const last = (table: "inputs" | "items") =>
    Number(
      store.db
        .prepare(`SELECT COALESCE(MAX(rowid),0) AS n FROM ${table}`)
        .get()!.n,
    );
  return { input: last("inputs"), item: last("items") };
}

export function memoryStatuses(
  store: Store,
  state: ProjectContextState,
  isSourceDeleted = (runId: string) => store.isRunSourceDeleted(runId),
) {
  const latest = new Map(latestMemories(state).map((r) => [r.id, r]));
  const statuses = new Map<string, "current" | "outdated" | "retired">();
  const visiting = new Set<string>();
  const inspect = (
    r: ProjectContextRecord,
  ): "current" | "outdated" | "retired" => {
    if (statuses.has(r.id)) return statuses.get(r.id)!;
    if (r.state === "retired") {
      statuses.set(r.id, "retired");
      return "retired";
    }
    if (visiting.has(r.id)) return "outdated";
    visiting.add(r.id);
    const available = availableContextRecord(r, isSourceDeleted);
    const source = available?.sourceHash
      ? memorySource(store, available.source)
      : null;
    // Old records remain readable; only new, fingerprinted records assert this stronger integrity check.
    const sourceValid =
      !!available &&
      (!available.sourceHash ||
        (!!source &&
          source.hash === available.sourceHash &&
          source.text.includes(available.source.quote) &&
          (source.complete ||
            state.decisions.some(
              (d) =>
                d.status === "resolved" &&
                d.sourceInputId === available.source.id,
            ))));
    const supportingValid = (available?.evidence ?? []).every((e) => {
      const actual = memorySource(store, e);
      return (
        !!actual &&
        actual.complete &&
        actual.hash === e.hash &&
        actual.text.includes(e.quote)
      );
    });
    const dependenciesValid = (r.basedOn ?? []).every((ref) => {
      const parent = latest.get(ref.id);
      return (
        !!parent &&
        parent.version === ref.version &&
        (parent.scope === "project" ||
          (parent.conversationId === r.conversationId &&
            r.scope === "conversation")) &&
        inspect(parent) === "current"
      );
    });
    visiting.delete(r.id);
    const status =
      sourceValid && supportingValid && dependenciesValid
        ? "current"
        : "outdated";
    statuses.set(r.id, status);
    return status;
  };
  for (const r of latest.values()) inspect(r);
  return statuses;
}

/** Evidence remains readable as history, but stopped/replaced claims cannot be automatically re-imported. */
export function memorySourcePolicy(
  store: Store,
  state: ProjectContextState,
  source: Pick<ContextSource, "runId" | "type" | "id"> & { quote?: string },
  conversationId: string,
  statuses = memoryStatuses(store, state),
) {
  if (store.isRunSourceDeleted(source.runId))
    return {
      use: "historical-only" as const,
      invalidatedBy: [],
      notice: "来源对话已删除。",
    };
  const latest = new Map(latestMemories(state).map((r) => [r.id, r]));
  const status = statuses;
  const invalidated = new Map<string, { id: string; version: number }>();
  for (const r of state.records) {
    if (r.scope === "conversation" && r.conversationId !== conversationId)
      continue;
    const current = latest.get(r.id)!;
    if (r.version === current.version && status.get(r.id) === "current")
      continue;
    // A retirement's own source explains the stop; it is not the stopped statement.
    if (r.state === "retired") continue;
    const matches = [r.source, ...(r.evidence ?? [])].some(
      (s) =>
        sameMemorySource(s, source) &&
        (!source.quote ||
          s.quote.includes(source.quote) ||
          source.quote.includes(s.quote)),
    );
    if (!matches) continue;
    invalidated.set(current.id, { id: current.id, version: current.version });
  }
  return {
    use: invalidated.size
      ? ("historical-only" as const)
      : ("available" as const),
    invalidatedBy: [...invalidated.values()],
    notice: invalidated.size
      ? "这段出处关联的记忆已被更新、停用或需要复核；原文仅作历史，不得据此恢复旧要求。通过 selfme_context_read（history=true）核对当前记录与停止原因。"
      : "",
  };
}
