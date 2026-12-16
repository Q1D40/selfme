import {
  projectMeta,
  conversationHint,
} from "../../../packages/contracts/src/display-identity.ts";
import type {
  Conversation,
  Project,
  RunView,
} from "../../../packages/contracts/src/contracts.ts";
export const archiveTitle = (conversation: Conversation) =>
  conversation.title || "新对话";
const normalized = (value: string) => value.trim().toLocaleLowerCase();
export const archiveMatches = (values: string[], query: string) => {
  const value = values.join(" ").toLocaleLowerCase();
  return normalized(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => value.includes(word));
};
export function archiveRecords(
  projects: readonly Project[],
  conversations: readonly Conversation[],
) {
  const visibleProjects = projects.filter(
    (project) => !project.internal && !project.removedAt,
  );
  const owners = new Map(
    visibleProjects.map((project) => [project.id, project]),
  );
  const visibleConversations = conversations.filter(
    (conversation) => !conversation.deletedAt,
  );
  return {
    projects: visibleProjects
      .filter((project) => project.archivedAt)
      .map((project) => ({
        project,
        conversations: visibleConversations.filter(
          (conversation) => conversation.projectId === project.id,
        ),
      })),
    conversations: visibleConversations
      .filter(
        (conversation) =>
          conversation.archivedAt &&
          !owners.get(conversation.projectId ?? "")?.archivedAt,
      )
      .map((conversation) => ({
        conversation,
        project: owners.get(conversation.projectId ?? ""),
      })),
  };
}
export function archiveProjectMeta(
  project: Project,
  peers: readonly Project[],
) {
  const locations = project.directories ?? (project.path ? [project.path] : []);
  const suffix = projectMeta(project, peers).match(/ · #\d+$/)?.[0] ?? "";
  return (locations.join(" · ") || "暂无关联目录") + suffix;
}
export function archiveConversationHint(
  conversation: Conversation,
  peers: readonly Conversation[],
  runs: readonly Pick<RunView, "id" | "conversationId" | "inputs">[] = [],
) {
  return conversationHint(
    conversation,
    peers.filter((other) => !!other.archivedAt === !!conversation.archivedAt),
    runs,
  );
}
