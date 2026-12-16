import type {
  Conversation,
  Project,
  RunView,
  Snapshot,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";
import {
  activeConversations,
  unreadConversationResults,
  type ConversationOutcome,
} from "../../../packages/contracts/src/conversation-completion.ts";
import {
  activityAction,
  activityDetails,
  isProjectRecord,
  type QuestionView,
} from "./conversation-activity-model.ts";
import { isNativeCollaboration } from "./native-collaboration-model.ts";
import {
  isSelfMeBridge,
  ownedToolName,
} from "../../../packages/contracts/src/tool-identity.ts";
import { CREATION_TOOL_NAME } from "../../../packages/contracts/src/creation-drafts.ts";
import { activityToolSource } from "./activity-native-source.ts";

export interface QuestionBinding {
  key: string;
  runId: string;
  kind: "record" | "prompt" | "handoff";
  question: QuestionView;
  itemId?: string;
  promptId?: string;
  nativeQuestionId?: string;
  revision?: number;
}

export function questionIsCurrent(
  binding: QuestionBinding,
  runs: readonly RunView[],
  conversation?: Conversation,
): boolean {
  return (
    !!conversation &&
    runs.some(
      (owner) =>
        owner.id === binding.runId &&
        (owner.conversationId ?? owner.id) === conversation.id &&
        owner.projectId === (conversation.scopeId ?? conversation.projectId) &&
        (owner.executionEpoch ?? 0) === (conversation.executionEpoch ?? 0),
    )
  );
}

export function conversationsAwaitingAction(
  conversations: readonly Conversation[],
  runs: readonly RunView[],
  agentRuns: readonly RunView[] = [],
  projects: readonly Project[] = [],
): Set<string> {
  const currentConversations = new Map(
    conversations.map((value) => [value.id, value]),
  );
  const latest = new Map<string, RunView>();
  const pending = new Set<string>();
  const policies = new Map(
    projects.map((project) => [project.id, project.evolution]),
  );
  const inCurrentScope = (run: RunView, conversationId: string) => {
    const owner = currentConversations.get(conversationId);
    return (
      !!owner &&
      !owner.archivedAt &&
      !owner.deletedAt &&
      run.projectId === (owner.scopeId ?? owner.projectId) &&
      (run.executionEpoch ?? 0) === (owner.executionEpoch ?? 0)
    );
  };
  const hasQuestion = (run: RunView) =>
    run.userQuestions?.some((question) => question.status === "open");
  const hasExperienceReview = (run: RunView) => {
    if (run.experience?.status !== "review") return false;
    const policy = policies.get(run.projectId);
    return policy?.runId === run.id
      ? policy.enabled && policy.status === "review"
      : run.evolution?.kind !== "cycle";
  };
  const hasLiveRequest = (run: RunView) =>
    (run.status === "running" && run.prompts.length > 0) ||
    (run.status === "awaiting_input" && !!run.question);
  for (const run of runs) {
    const id = run.conversationId ?? run.id;
    if (
      run.localDiscussion ||
      run.evolution?.kind === "control" ||
      !inCurrentScope(run, id)
    )
      continue;
    const current = latest.get(id);
    if (!current || run.createdAt > current.createdAt) latest.set(id, run);
    // The conversation can still answer an open asynchronous question after a turn finishes.
    if (
      hasQuestion(run) ||
      (run.status === "awaiting_input" && hasExperienceReview(run))
    )
      pending.add(id);
  }
  for (const [id, run] of latest) if (hasLiveRequest(run)) pending.add(id);
  for (const run of agentRuns) {
    const id = run.conversationId ?? run.id;
    const root = latest.get(id);
    if (
      root?.collaboration &&
      !root.collaboration.paused &&
      run.agent?.rootRunId === root.id &&
      inCurrentScope(run, id) &&
      (hasLiveRequest(run) || hasQuestion(run))
    )
      pending.add(id);
  }
  return pending;
}

export type ConversationAttention = ConversationOutcome | "pending";
const attentionPriority = ["pending", "failed", "completed"] as const;

export function highestConversationAttention(
  values: Iterable<ConversationAttention | undefined>,
) {
  const available = new Set(values);
  return attentionPriority.find((state) => available.has(state));
}

export function conversationAttention(snapshot: Snapshot, seen?: number) {
  const attention = new Map<string, ConversationAttention>();
  for (const [id, result] of unreadConversationResults(snapshot))
    if (result.sequence !== seen) attention.set(id, result.outcome);
  for (const id of conversationsAwaitingAction(
    activeConversations(snapshot),
    snapshot.runs,
    snapshot.agentRuns,
    snapshot.projects,
  ))
    attention.set(id, "pending");
  return attention;
}

/** Only explicit protocol questions become controls. Prose stays prose. */
export function questionBindings(runs: readonly RunView[]): QuestionBinding[] {
  return runs.flatMap((run) => {
    const bindings: QuestionBinding[] = (run.userQuestions ?? [])
      .filter((question) => {
        const prompt = run.prompts.find(
          (prompt) => prompt.id === question.native?.promptId,
        );
        return (
          !prompt ||
          (prompt.questions?.length === 1 &&
            !prompt.questions[0].secret &&
            !prompt.questions[0].multiple)
        );
      })
      .map((question) => ({
        key: `${run.id}/question/${question.id}`,
        runId: run.id,
        kind: "record",
        question,
        itemId: question.itemId,
        promptId: question.native?.promptId,
      }));
    for (const prompt of run.prompts) {
      if (
        prompt.kind !== "input" ||
        prompt.blocking === false ||
        prompt.questions?.length !== 1 ||
        prompt.questions[0].secret ||
        prompt.questions[0].multiple ||
        bindings.some((binding) => binding.promptId === prompt.id)
      )
        continue;
      const question = prompt.questions[0];
      bindings.push({
        key: `${run.id}/prompt/${prompt.id}`,
        runId: run.id,
        kind: "prompt",
        promptId: prompt.id,
        nativeQuestionId: question.id,
        question: {
          id: prompt.id,
          title: question.question,
          options: question.options,
          mode: "blocking",
          status: "open",
        },
      });
    }
    if (
      run.question &&
      !bindings.some((binding) => binding.question.id === run.question?.id)
    )
      bindings.push({
        key: `${run.id}/handoff/${run.question.id}`,
        runId: run.id,
        kind: "handoff",
        revision: run.question.revision,
        question: { ...run.question, mode: "blocking", status: "open" },
      });
    return bindings;
  });
}

export interface ActivityGroup {
  id: string;
  runId: string;
  turnId: string;
  messageId: string | null;
  items: WorkItem[];
  native?: true;
}

export function isVisibleAction(item: WorkItem): boolean {
  if (
    ["userMessage", "agentMessage", "reasoning", "discussionReply"].includes(
      item.type,
    )
  )
    return false;
  const details = activityDetails(item);
  if (
    item.status === "completed" &&
    isSelfMeBridge(
      details.tool,
      (details.arguments as { code?: unknown } | null)?.code,
    )
  )
    return false;
  return !["selfme_discussions", CREATION_TOOL_NAME].includes(
    ownedToolName(details.tool) ?? "",
  );
}

/** Keep each action in its actual run and turn, near the public reply. */
export function activityGroups(items: readonly WorkItem[]): ActivityGroup[] {
  const turns = new Map<
    string,
    {
      messageId: string | null;
      group: ActivityGroup | null;
      pending: ActivityGroup[];
      native?: ActivityGroup;
    }
  >();
  const groups: ActivityGroup[] = [];
  const savedCheckpoints = new Set(
    items
      .filter(
        (item) =>
          item.type === "contextCompaction" &&
          item.status === "completed" &&
          activityDetails(item).source === "selfme.checkpoint",
      )
      .map((item) => JSON.stringify([item.runId, item.turnId])),
  );
  for (const item of items) {
    const key = JSON.stringify([item.runId, item.turnId]);
    // A tool can submit a candidate before another public reply splits the activity group.
    // Once the turn has a saved checkpoint, show that receipt in place of the successful submission.
    if (
      savedCheckpoints.has(key) &&
      ["dynamicToolCall", "mcpToolCall"].includes(item.type) &&
      activityToolSource(activityDetails(item)).name ===
        "selfme_context_checkpoint" &&
      isProjectRecord(activityAction(item))
    )
      continue;
    let turn = turns.get(key);
    if (!turn) {
      turn = { messageId: null, group: null, pending: [] };
      turns.set(key, turn);
    }
    if (item.type === "agentMessage" && item.text.trim()) {
      // A group emitted before the first public text keeps its identity when
      // that text arrives. Subsequent replies start their own action group.
      if (!turn.messageId) {
        for (const pending of turn.pending) pending.messageId = item.id;
        turn.pending = [];
      } else turn.group = null;
      turn.messageId = item.id;
    } else if (isNativeCollaboration(item)) {
      if (!turn.native) {
        turn.native = {
          id: `${item.runId}/${item.turnId}/native-collaboration`,
          runId: item.runId,
          turnId: item.turnId,
          messageId: turn.messageId,
          items: [],
          native: true,
        };
        groups.push(turn.native);
        if (!turn.messageId) turn.pending.push(turn.native);
        turn.group = null;
      }
      turn.native.items.push(item);
    } else if (isVisibleAction(item)) {
      if (!turn.group) {
        turn.group = {
          id: `${item.runId}/${item.turnId}/action:${item.id}`,
          runId: item.runId,
          turnId: item.turnId,
          messageId: turn.messageId,
          items: [],
        };
        groups.push(turn.group);
        if (!turn.messageId) turn.pending.push(turn.group);
      }
      turn.group.items.push(item);
    }
  }
  return groups;
}
