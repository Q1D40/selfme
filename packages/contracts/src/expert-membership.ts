import {
  addressedExpertIds,
  conversationExpertRole,
  expertIdsForDefinition,
  filterExpertMembers,
  getJoinedExpert,
  joinedConversationExperts,
  type AgentRoles,
  type ExpertMembers,
  type ExpertRoster,
  type MessageAddress,
} from "./agent-roles.ts";
import type { HarnessAgent } from "./collaboration.ts";
import {
  isRunFinished,
  type Conversation,
  type MessageRoleRouting,
  type Run,
  type Snapshot,
} from "./contracts.ts";
import {
  isWorkbenchExpert,
  selectConversationWorkbench,
  taskWorkbenchMembers,
  workbenchMembers,
  workbenchMemberRemovalReason,
  type CustomWorkbenches,
} from "./workbenches.ts";
import {
  selectedMemberDrafts,
  type CreationDraftDetail,
} from "./creation-drafts.ts";
import type { ComposerReference } from "./composer-references.ts";
import type { AppLocale } from "./language.ts";
import type { AgentToolId } from "./ui-services.ts";

export type ExpertRoutingScope = ExpertRoster &
  Pick<Conversation, "expertToolOverrides">;

export function routeExpertMessage(
  roles: AgentRoles,
  roster: ExpertRoutingScope,
  preferred: AgentToolId,
  assistantTool: AgentToolId,
): MessageRoleRouting {
  const experts = joinedConversationExperts(roster, roles.experts);
  const expertTools = Object.fromEntries(
    experts.map((role) => [
      role.id,
      conversationExpertRole(roles, preferred, role, roster.expertToolOverrides)
        .toolId,
    ]),
  );
  const expertMembers = filterExpertMembers(
    roster.expertMembers,
    experts.map((role) => role.id),
  );
  return {
    assistantTool,
    expertTools,
    ...(expertMembers ? { expertMembers } : {}),
  };
}

/** Bind the draft and its optional members to the same task, including queued trials. */
export function routeConversationMessage(
  roles: AgentRoles,
  chat: Conversation,
  preferred: AgentToolId,
  assistantTool: AgentToolId,
  references: readonly ComposerReference[] | undefined,
  readDraft: (id: string) => CreationDraftDetail,
  locale: AppLocale,
): MessageRoleRouting {
  const source = references?.find(
    (ref) => ref.source.kind === "creation",
  )?.source;
  const draft = source && readDraft(source.id);
  if (draft && draft.conversationId !== chat.id)
    throw Error("请选择当前对话的草稿。");
  if (draft && (source?.revision !== String(draft.revision) || draft.savedId))
    throw Error("草稿已更新，请重新打开后再编辑。");
  if (draft?.content.kind !== "workbench")
    return {
      executionLocale: locale,
      ...routeExpertMessage(roles, chat, preferred, assistantTool),
      workbench: chat.workbench ?? null,
    };
  const entry = draft.content.workbench;
  if (selectedMemberDrafts(entry, draft.memberDrafts ?? []).length)
    throw Error("请先保存所选的技能和专家草稿，再试用工作台。");
  const workbench = selectConversationWorkbench(
    draft.id,
    locale,
    {
      revision: draft.revision,
      items: [{ ...entry, id: draft.id }],
    },
    roles,
  );
  const expertIds = workbenchMembers(chat.expertIds ?? [], workbench, roles);
  const trialExpertIds = expertIds.filter(
    (id) => !chat.expertIds?.includes(id),
  );
  return {
    executionLocale: locale,
    ...routeExpertMessage(
      roles,
      { ...chat, expertIds },
      preferred,
      assistantTool,
    ),
    workbench,
    ...(trialExpertIds.length && { trialExpertIds }),
  };
}

export function resolveRoutedExpert(
  roles: AgentRoles,
  roster: ExpertRoutingScope,
  preferred: AgentToolId,
  id: string,
  routing?: MessageRoleRouting,
) {
  const current = getJoinedExpert(roles, roster, id);
  const member =
    routing && Object.hasOwn(routing.expertTools, id)
      ? routing.expertMembers?.[id]
      : current.member;
  return conversationExpertRole(
    roles,
    preferred,
    { ...current, member },
    routing?.expertTools ?? roster.expertToolOverrides,
    routing?.executionLocale,
  );
}

export function expertsForTask(
  conversation: Conversation,
  task: Pick<Run, "expertTools" | "expertMembers" | "trialExpertIds">,
) {
  const expertIds = taskWorkbenchMembers(conversation, task);
  const expertMembers: ExpertMembers = {};
  for (const id of expertIds) {
    const member = Object.hasOwn(task.expertTools ?? {}, id)
      ? task.expertMembers?.[id]
      : conversation.expertMembers?.[id];
    if (member) expertMembers[id] = member;
  }
  return { expertIds, expertMembers };
}

export function withoutExpertMembers(
  conversation: Conversation,
  ids: readonly string[],
): Conversation {
  const expertIds = (conversation.expertIds ?? []).filter(
    (id) => !ids.includes(id),
  );
  const expertToolOverrides = { ...conversation.expertToolOverrides };
  for (const id of ids) delete expertToolOverrides[id];
  return {
    ...conversation,
    expertIds,
    expertToolOverrides,
    expertMembers: filterExpertMembers(conversation.expertMembers, expertIds),
    workbenchInvitedExperts: conversation.workbenchInvitedExperts?.filter(
      (id) => !ids.includes(id),
    ),
  };
}

export function workbenchExpertDeletionReason(
  roleId: string,
  conversations: readonly Conversation[],
  catalog?: CustomWorkbenches,
) {
  const template = catalog?.items.find((item) =>
    isWorkbenchExpert(item, roleId),
  );
  if (template)
    return `请先在工作台「${template.title}」中移除或替换这位专家。`;
  const chat = conversations.find(
    (c) => !c.deletedAt && isWorkbenchExpert(c.workbench, roleId),
  );
  if (chat)
    return `这位专家由「${chat.title}」的工作台使用。请先在该对话中切换或停用工作台。`;
}

function workReason(run: Run) {
  if (
    run.prompts.some(
      (p) =>
        p.kind === "command" || p.kind === "file" || p.kind === "permissions",
    )
  )
    return "这位专家的操作正等待审批。";
  if (run.prompts.length || run.question || run.status === "awaiting_input")
    return "这位专家正在等待答复。";
  if (
    run.status === "paused" ||
    run.status === "pausing" ||
    run.status === "recoverable"
  )
    return "这位专家还有待接续的任务。";
  return "这位专家正在执行任务。";
}

/** Only the people actually addressed or assigned are occupied. The available roster is not a task. */
export function expertRemovalReason(
  roleId: string,
  owner: Run,
  agents: readonly HarnessAgent[],
  findChild: (id: string) => Run | undefined,
  queued: readonly MessageAddress[],
) {
  if (!isRunFinished(owner.status)) {
    if (owner.role?.id === roleId) return workReason(owner);
    const assigned = agents.filter(
      (a) => a.relation !== "root" && a.role?.id === roleId,
    );
    const outstanding = assigned.filter(
      (a) =>
        !["completed", "failed", "blocked", "stale", "cancelled"].includes(
          a.status,
        ),
    );
    for (const task of outstanding) {
      const run = findChild(task.executionRunId);
      if (run && !isRunFinished(run.status)) return workReason(run);
    }
    if (
      outstanding.some((a) => a.status === "paused" || a.status === "uncertain")
    )
      return "这位专家还有待接续的任务。";
    // Includes the gap between accepting a multi-mention and creating its first child run.
    if (
      outstanding.length ||
      (owner.expertTeam?.roles.some((r) => r.id === roleId) &&
        !assigned.some((a) => !["stale", "cancelled"].includes(a.status)))
    )
      return "这位专家已接到本轮分工。";
  }
  if (queued.some((address) => addressedExpertIds(address).includes(roleId)))
    return "有一条待处理的消息提到了这位专家。";
}

export function expertRemovalInSnapshot(
  snapshot: Pick<
    Snapshot,
    "runs" | "agentRuns" | "conversations" | "workbenches"
  >,
  roleId: string,
  conversationId?: string,
) {
  if (conversationId) {
    const chat = snapshot.conversations.find((c) => c.id === conversationId);
    if (isWorkbenchExpert(chat?.workbench, roleId))
      return workbenchMemberRemovalReason;
  } else {
    const reason = workbenchExpertDeletionReason(
      roleId,
      snapshot.conversations,
      snapshot.workbenches,
    );
    if (reason) return reason;
  }
  for (const owner of snapshot.runs) {
    if (
      owner.agent ||
      (conversationId && (owner.conversationId ?? owner.id) !== conversationId)
    )
      continue;
    const chat = snapshot.conversations.find(
      (c) => c.id === (owner.conversationId ?? owner.id),
    );
    const ids =
      conversationId || !chat
        ? [roleId]
        : expertIdsForDefinition(expertsForTask(chat, owner), roleId);
    const queued = owner.inputs.filter(
      (input) =>
        input.delivery === "queued" &&
        input.kind === "supplement" &&
        !!input.runningMessageState &&
        !["adjustment-delivered", "adjustment-ended"].includes(
          input.runningMessageState,
        ),
    );
    for (const id of ids) {
      const reason = expertRemovalReason(
        id,
        owner,
        owner.collaboration?.agents ?? [],
        (childId) => snapshot.agentRuns?.find((run) => run.id === childId),
        queued,
      );
      if (reason) return reason;
    }
  }
}
