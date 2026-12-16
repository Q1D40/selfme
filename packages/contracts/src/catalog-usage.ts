import { expertIdsForDefinition } from "./agent-roles.ts";
import type { CapabilityEntry } from "./capabilities.ts";
import {
  isRunFinished,
  type Conversation,
  type Run,
  type UserInput,
} from "./contracts.ts";
import type { CustomWorkbenches, WorkbenchBinding } from "./workbenches.ts";

export type CatalogTarget = {
  kind: "skill" | "plugin" | "expert" | "workbench";
  id: string;
  /** A local tool override only insulates this member from a CLI-only change. */
  toolOnly?: boolean;
};
export type CatalogUse = {
  kind: "workbench" | "plugin" | "conversation";
  id: string;
  name: string;
  references: string[];
  task?: boolean;
  archived?: boolean;
};
type Task = Pick<
  Run,
  "id" | "conversationId" | "status" | "workbench" | "capabilityUses" | "turnId"
> & {
  inputs: Pick<
    UserInput,
    "delivery" | "runningMessageState" | "references" | "queuedSkillIds"
  >[];
};
export type UsageScope = {
  capabilities?: { entries: readonly CapabilityEntry[] };
  conversations: readonly Conversation[];
  workbenches?: CustomWorkbenches;
  runs?: readonly Task[];
  agentRuns?: readonly Task[];
};

/** Only durable bindings and unfinished work are live. Copy lineage, names,
 * past mentions and the old source of an imported method are not bindings. */
export function catalogUses(
  scope: UsageScope,
  target: CatalogTarget,
): CatalogUse[] {
  const { id, kind } = target;
  const result: CatalogUse[] = [];
  const method = kind === "skill" || kind === "plugin";
  const provided =
    kind === "plugin"
      ? scope.capabilities?.entries.find((item) => item.id === id)
          ?.providedSkillIds
      : undefined;
  const members = provided && new Set(Object.values(provided));
  const matchSkill = (key: string) =>
    kind === "skill"
      ? key === id
      : kind === "plugin" &&
        (members ? members.has(key) : key.startsWith(id + ":"));
  const matches = (
    members?: Pick<WorkbenchBinding["composition"], "skills" | "experts">,
  ) =>
    (kind === "expert" ? members?.experts : members?.skills)
      ?.map((item) => item.id)
      .filter((key) => (kind === "expert" ? key === id : matchSkill(key))) ??
    [];
  if (kind !== "workbench") {
    for (const item of scope.workbenches?.items ?? []) {
      const references = matches(item.composition);
      if (references.length)
        result.push({
          kind: "workbench",
          id: item.id,
          name: item.title,
          references,
        });
    }
  }
  const consumers = new Map<string, string[]>();
  if (method) {
    for (const entry of scope.capabilities?.entries ?? []) {
      if (entry.section !== "plugins" || entry.id === id) continue;
      const references = entry.skillRefs?.filter(matchSkill);
      if (references?.length) {
        result.push({
          kind: "plugin",
          id: entry.id,
          name: entry.name,
          references,
        });
        consumers.set(entry.id, references);
      }
    }
  }

  const tasks = new Map<string, Set<string>>();
  if (method) {
    for (const runs of [scope.runs, scope.agentRuns])
      for (const run of runs ?? []) {
        const active = !isRunFinished(run.status);
        const chat = run.conversationId ?? run.id;
        const found = new Set<string>();
        const add = (key: string) => {
          if (key === id || matchSkill(key)) found.add(key);
          for (const child of consumers.get(key) ?? []) found.add(child);
        };
        if (active) {
          for (const part of run.workbench?.composition.skills ?? [])
            add(part.id);
          for (const use of run.capabilityUses ?? [])
            if (use.turnId === run.turnId) add(use.id);
        }
        for (const input of run.inputs) {
          if (
            (!active && input.delivery !== "queued") ||
            input.runningMessageState === "adjustment-ended"
          )
            continue;
          for (const key of input.queuedSkillIds ?? []) add(key);
          for (const { source } of input.references ?? [])
            if (source.kind === "skill" || source.kind === "plugin")
              add(source.id);
        }
        if (found.size) {
          const previous = tasks.get(chat);
          if (previous) for (const key of found) previous.add(key);
          else tasks.set(chat, found);
        }
      }
  }
  for (const chat of scope.conversations) {
    if (chat.deletedAt) continue;
    const references = new Set<string>();
    if (kind === "workbench") {
      if (chat.workbench?.id === id) references.add(id);
    } else if (kind === "expert") {
      const members = expertIdsForDefinition(chat, id);
      if (
        members.length
          ? members.some(
              (key) => !target.toolOnly || !chat.expertToolOverrides?.[key],
            )
          : matches(chat.workbench?.composition).length
      )
        references.add(id);
    } else {
      for (const key of matches(chat.workbench?.composition))
        references.add(key);
      for (const key of tasks.get(chat.id) ?? []) references.add(key);
    }
    if (references.size)
      result.push({
        kind: "conversation",
        id: chat.id,
        name: chat.title,
        references: [...references],
        archived: !!chat.archivedAt,
        task: tasks.has(chat.id),
      });
  }
  return result;
}

/** On an edit only lost package members matter. Unlinking an external skill
 * never removes that skill from its owner. No retained set means deletion. */
export function brokenUses(
  uses: CatalogUse[],
  id: string,
  retained?: ReadonlySet<string>,
) {
  if (!retained) return uses;
  return uses.flatMap((use) => {
    const references = use.references.filter(
      (key) => key !== id && !retained.has(key),
    );
    return references.length ? [{ ...use, references }] : [];
  });
}

export function assertCatalogRemoval(
  scope: UsageScope,
  target: CatalogTarget,
  retained?: ReadonlySet<string>,
) {
  const [first] = brokenUses(catalogUses(scope, target), target.id, retained);
  if (!first) return;
  if (first.kind === "plugin")
    throw Error(`请先在插件「${first.name}」中移除或替换引用的技能。`);
  if (first.kind === "workbench")
    throw Error(`请先在工作台「${first.name}」中移除或替换引用的技能。`);
  if (first.task)
    throw Error(
      `对话「${first.name}」还有任务引用此内容，请在任务结束后再移除。`,
    );
  throw Error(`请先在对话「${first.name}」中切换或停用工作台。`);
}

export function queuedSkillIds(workbench?: WorkbenchBinding | null) {
  const ids = workbench?.composition.skills.map((s) => s.id);
  return ids?.length ? { queuedSkillIds: ids } : {};
}
