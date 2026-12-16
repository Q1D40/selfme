import type { Run, Snapshot } from "./contracts.ts";

export interface ConversationCompletion {
  runId: string;
  turnId: string | null;
  sequence: number;
}

export type ConversationOutcome = "completed" | "failed";
export type UnreadConversationResult = ConversationCompletion & {
  outcome: ConversationOutcome;
};

type WorkStatus = Pick<
  Run,
  | "status"
  | "error"
  | "agent"
  | "evolution"
  | "localDiscussion"
  | "discussionOnly"
  | "followUpSetupOnly"
>;

export function conversationOutcome(
  run: WorkStatus,
): ConversationOutcome | undefined {
  if (
    run.agent ||
    run.evolution?.kind === "control" ||
    run.localDiscussion ||
    run.discussionOnly ||
    run.followUpSetupOnly
  )
    return;
  if (run.status === "failed") return "failed";
  if (run.status === "completed") return run.error ? "failed" : "completed";
}

export function hasNewConversationOutcome(
  previous: WorkStatus | undefined,
  run: WorkStatus,
): boolean {
  const outcome = conversationOutcome(run);
  return !!previous && !!outcome && conversationOutcome(previous) !== outcome;
}

export function activeConversations(
  snapshot: Pick<Snapshot, "projects" | "conversations">,
) {
  const activeProjects = new Set(
    snapshot.projects
      .filter(
        (project) =>
          !project.archivedAt && !project.internal && !project.removedAt,
      )
      .map((project) => project.id),
  );
  return snapshot.conversations.filter(
    (conversation) =>
      !conversation.deletedAt &&
      !conversation.archivedAt &&
      (!conversation.projectId || activeProjects.has(conversation.projectId)),
  );
}

export function unreadConversationResults(
  snapshot: Pick<
    Snapshot,
    "projects" | "conversations" | "runs" | "conversationCompletions"
  >,
) {
  const results = new Map<string, UnreadConversationResult>();
  if (!snapshot.conversationCompletions) return results;
  const runs = new Map(snapshot.runs.map((run) => [run.id, run]));
  for (const conversation of activeConversations(snapshot)) {
    const record = snapshot.conversationCompletions[conversation.id];
    const run = record && runs.get(record.runId);
    if (!run || (run.conversationId ?? run.id) !== conversation.id) continue;
    const outcome = conversationOutcome(run);
    if (outcome) results.set(conversation.id, { ...record, outcome });
  }
  return results;
}
