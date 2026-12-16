import {
  agentRoles,
  conversationExpertChoices,
  expertCardSummary,
  expertDefinitionId,
  expertDefinitionIdentity,
  conversationExpertRole,
  isCustomExpert,
  roleDisplayName,
  roleNameAliases,
  type ExpertMembers,
} from "../../../packages/contracts/src/agent-roles.ts";
import {
  builtinWorkbenches,
  type BuiltinWorkbenchDefinition,
} from "../../../packages/contracts/src/professional-workbench-catalog.ts";
import type { WorkbenchBinding } from "../../../packages/contracts/src/workbenches.ts";
import type { AppLocale } from "../../../packages/contracts/src/language.ts";
import { publishedExpertReply } from "../../../packages/contracts/src/collaboration.ts";
import type { ComposerReferenceSource } from "../../../packages/contracts/src/composer-references.ts";
import {
  LOCAL_ATTACHMENTS_HEADER,
  type Snapshot,
} from "../../../packages/contracts/src/contracts.ts";
import {
  discussionNoteStatus,
  discussionStatusLabels,
  scopedDiscussionNotes,
} from "../../../packages/contracts/src/discussion-notes.ts";
import type { ProjectOutlineView } from "../../../packages/contracts/src/product-outline.ts";
import {
  agentToolName,
  type AgentToolId,
} from "../../../packages/contracts/src/ui-services.ts";
import { isPluginSkill } from "../../../packages/contracts/src/capabilities.ts";
import type { ComposerAddEntry } from "./ComposerAddMenu.tsx";
import type { DesignIconName } from "./DesignIcon.tsx";
import {
  canonicalDeliveries,
  type DeliveryArtifact,
} from "./delivery-bindings.ts";
import { skillChoiceSources } from "./skill-choice-sources.ts";

export interface ComposerSourceOption extends ComposerAddEntry {
  reference?: ComposerReferenceSource;
  workbenchId?: string;
}

interface ComposerSourceContext {
  snapshot: Snapshot;
  workbench?: WorkbenchBinding;
  locale?: AppLocale;
  projectId?: string | null;
  conversationId?: string | null;
  outline?: ProjectOutlineView | null;
  members?: readonly string[];
  expertMembers?: ExpertMembers;
  expertToolOverrides?: Record<string, AgentToolId>;
  tr: (text: string) => string;
}

function clipped(value: string, limit: number) {
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "");
  return cut.trimEnd() + "…";
}

function shortLabel(value: string) {
  return clipped(value.trim().replace(/\s+/gu, " "), 54);
}

function sourceOption(
  source: ComposerReferenceSource,
  icon: DesignIconName,
  detail: string,
): ComposerSourceOption {
  return {
    id: JSON.stringify([
      source.kind,
      source.projectId,
      source.conversationId,
      source.runId,
      source.id,
    ]),
    section: "content",
    label: source.label,
    detail,
    icon,
    keywords: source.excerpt,
    reference: source,
  };
}

export function deliveryReference(
  artifact: DeliveryArtifact,
  conversationId: string,
  projectId?: string,
): ComposerReferenceSource {
  return {
    kind: "artifact",
    id: artifact.id,
    label: artifact.title,
    runId: artifact.runId,
    conversationId,
    ...(projectId ? { projectId } : {}),
    ...(artifact.path ? { path: artifact.path } : {}),
  };
}

function contentOptions({
  snapshot,
  projectId,
  conversationId,
  outline,
  tr,
}: ComposerSourceContext) {
  const options: ComposerSourceOption[] = [];
  const project = snapshot.projects.find(
    (p) => p.id === projectId && !p.internal && !p.removedAt && !p.archivedAt,
  );
  const current = snapshot.conversations.find(
    (c) => c.id === conversationId && !c.deletedAt && !c.archivedAt,
  );
  // An ungrouped draft has no implicit access to other ungrouped conversations.
  const peers = new Map(
    snapshot.conversations
      .filter(
        (c) =>
          !c.archivedAt &&
          !c.deletedAt &&
          (c === current || (project && c.projectId === project.id)),
      )
      .map((c) => [c.id, c]),
  );
  const recents: Array<{
    at: string;
    current: boolean;
    option: ComposerSourceOption;
  }> = [];
  for (const run of snapshot.runs) {
    const owner = run.conversationId
      ? peers.get(run.conversationId)
      : undefined;
    if (!owner || run.agent || run.evolution?.kind === "control") continue;
    if (owner !== current && run.projectId !== owner.projectId) continue;
    const origin = {
      ...(owner.projectId ? { projectId: owner.projectId } : {}),
      conversationId: owner.id,
      runId: run.id,
    };
    const append = (at: string, option: ComposerSourceOption) =>
      recents.push({ at, current: owner.id === current?.id, option });
    const addMessage = (
      text: string,
      id: string,
      at: string,
      speaker: string,
      runId = run.id,
    ) => {
      const excerpt = clipped(text.trim(), 800);
      if (excerpt)
        append(
          at,
          sourceOption(
            {
              kind: "message",
              ...origin,
              runId,
              id,
              label: shortLabel(excerpt),
              excerpt,
            },
            "message",
            [speaker, owner.title].join(" · "),
          ),
        );
    };
    for (const input of run.inputs) {
      if (input.kind === "answer" || input.delivery !== "delivered") continue;
      addMessage(
        input.text.split(LOCAL_ATTACHMENTS_HEADER)[0],
        input.id,
        input.createdAt,
        tr("我的消息"),
      );
    }
    for (const item of run.items) {
      if (
        item.status === "completed" &&
        (item.type === "agentMessage" || item.type === "discussionReply")
      ) {
        addMessage(
          item.text,
          item.id,
          item.createdAt,
          run.role
            ? roleDisplayName(run.role, tr, snapshot.agentRoles?.experts)
            : "SelfMe",
        );
      }
    }
    for (const task of run.collaboration?.agents ?? []) {
      const reply = publishedExpertReply(task);
      if (reply && task.executionRunId && task.replyItemId)
        addMessage(
          reply.result.summary,
          task.replyItemId,
          task.updatedAt,
          roleDisplayName(reply.role, tr, snapshot.agentRoles?.experts),
          task.executionRunId,
        );
    }
    for (const artifact of canonicalDeliveries(
      (run.artifacts ?? []).map((a) => ({ ...a, runId: run.id })),
    )) {
      append(
        artifact.createdAt,
        sourceOption(
          deliveryReference(artifact, owner.id, owner.projectId ?? undefined),
          artifact.kind === "folder"
            ? "folder"
            : artifact.kind === "web"
              ? "globe"
              : "file",
          [tr("交付内容"), owner.title].join(" · "),
        ),
      );
    }
  }
  recents.sort(
    (a, b) => Number(b.current) - Number(a.current) || b.at.localeCompare(a.at),
  );
  options.push(...recents.map((entry) => entry.option));
  if (project && project.id === outline?.projectId && outline.snapshot) {
    for (const group of outline.snapshot.groups) {
      for (const feature of group.features) {
        options.push(
          sourceOption(
            {
              kind: "outline",
              projectId: project.id,
              id: feature.id,
              revision: String(outline.revision),
              label: feature.title,
              excerpt: clipped(feature.summary, 800),
            },
            "branch",
            [tr("大纲"), group.title].join(" · "),
          ),
        );
      }
    }
  }
  const scope = project
    ? { kind: "project" as const, id: project.id }
    : current && !current.projectId
      ? { kind: "conversation" as const, id: current.id }
      : null;
  if (scope) {
    for (const note of scopedDiscussionNotes(
      snapshot.discussionNotes ?? [],
      scope,
    )) {
      const text =
        note.implementation?.summary ||
        note.decision?.summary ||
        note.source.text;
      options.push(
        sourceOption(
          {
            kind: "discussion",
            id: note.id,
            label: note.title,
            revision: String(note.revision ?? 0),
            ...(scope.kind === "project"
              ? { projectId: scope.id }
              : { conversationId: scope.id }),
            excerpt: clipped(text, 800),
          },
          "list",
          [
            tr("讨论记录"),
            tr(discussionStatusLabels[discussionNoteStatus(note)]),
          ].join(" · "),
        ),
      );
    }
  }
  if (project)
    for (const finding of project.experience?.findings ?? []) {
      options.push(
        sourceOption(
          {
            kind: "improvement",
            id: finding.id,
            projectId: project.id,
            label: finding.title,
            revision: finding.updatedAt,
            excerpt: clipped(finding.description, 800),
          },
          "sparkles",
          tr("改进建议"),
        ),
      );
    }
  return options;
}

export function composerSources(
  context: ComposerSourceContext,
): ComposerSourceOption[] {
  const { snapshot, members = [], tr } = context;
  const roles = snapshot.agentRoles ?? agentRoles(null);
  const chat = snapshot.conversations.find(
    (c) => c.id === context.conversationId,
  );
  const overrides = context.expertToolOverrides ?? chat?.expertToolOverrides;
  const expertMembers = context.expertMembers ?? chat?.expertMembers;
  const seenDefinitions = new Set<string>();
  const experts: ComposerSourceOption[] = conversationExpertChoices(
    { expertIds: members, expertMembers },
    roles.experts,
  ).map((role) => {
    const expertId = expertDefinitionId(role);
    const definition = expertDefinitionIdentity(role);
    const selected = members.includes(role.id);
    const canAddAnother = selected && !seenDefinitions.has(expertId);
    seenDefinitions.add(expertId);
    const tool = agentToolName(
      conversationExpertRole(
        roles,
        snapshot.selectedTool ?? "codex",
        role,
        overrides,
      ).toolId,
    );
    return {
      id: "expert:" + role.id,
      roleId: role.id,
      section: "experts",
      label: roleDisplayName(role, tr),
      icon: "experts",
      detail: role.member
        ? `${roleDisplayName(definition, tr)} · ${tool}`
        : tool,
      keywords: [
        expertId,
        ...roleNameAliases(definition),
        isCustomExpert(definition)
          ? expertCardSummary(role)
          : tr(expertCardSummary(role)),
      ].join(" "),
      selected,
      ...(canAddAnother
        ? {
            anotherExpert: {
              id: expertId,
              name: roleDisplayName(definition, tr),
            },
          }
        : {}),
    };
  });
  const capabilities: ComposerSourceOption[] = [];
  const entries = snapshot.capabilities?.entries ?? [];
  const skillSources = skillChoiceSources(entries, tr);
  for (const entry of entries) {
    const core =
      entry.id === "browser-tools"
        ? "browser"
        : entry.id === "desktop-tools"
          ? "computer"
          : undefined;
    const section = core ? "tools" : entry.section;
    if (
      section !== "skills" &&
      section !== "plugins" &&
      section !== "connectors" &&
      section !== "tools"
    )
      continue;
    if (entry.internal && !core) continue;
    const display = (text: string) =>
      entry.source || isPluginSkill(entry) ? text : tr(text);
    const kind =
      core ??
      (section === "skills"
        ? "skill"
        : section === "plugins"
          ? "plugin"
          : "connector");
    const label = core === "browser" ? tr("浏览器操作") : display(entry.name);
    const source = skillSources.get(entry.id);
    const summary = display(entry.summary);
    const icon =
      core === "browser"
        ? "globe"
        : core === "computer"
          ? "ai-pointer"
          : section === "skills"
            ? "skills"
            : section === "plugins"
              ? "extension"
              : "connector";
    capabilities.push({
      section,
      id: core ?? section + ":" + entry.id,
      label,
      icon,
      detail: [source, summary].filter(Boolean).join(" · "),
      keywords: [entry.id, entry.publisher, source, summary]
        .filter(Boolean)
        .join(" "),
      disabled: !entry.availability.available,
      ...(!entry.availability.available
        ? { status: tr(entry.availability.label) }
        : {}),
      ...(!entry.source && entry.logo ? { image: entry.logo } : {}),
      reference: {
        kind,
        id: entry.id,
        label,
        ...(entry.version ? { revision: entry.version } : {}),
      },
    });
  }
  const locale = context.locale ?? "zh-CN";
  const choices = [
    ...(builtinWorkbenches as readonly BuiltinWorkbenchDefinition[])
      .filter((item) => item.composition)
      .map((item) => ({
        id: item.id,
        title: item.title[locale],
        description: item.description[locale],
      })),
    ...(snapshot.workbenches?.items ?? []).map((item) => ({
      id: item.id,
      title: item.title,
      description: item.description,
    })),
  ];
  const current = context.workbench;
  if (current && !choices.some(({ id }) => id === current.id))
    choices.unshift({
      id: current.id,
      title: current.title[locale],
      description: current.description[locale],
    });
  const workbenches: ComposerSourceOption[] = choices.map((item) => ({
    section: "workbenches",
    id: item.id,
    workbenchId: item.id,
    icon: "workbench",
    label: item.id === current?.id ? current.title[locale] : item.title,
    detail:
      item.id === current?.id ? current.description[locale] : item.description,
    selected: item.id === current?.id,
    keywords: tr("工作台"),
  }));
  return [
    ...contentOptions(context),
    ...experts,
    ...workbenches,
    ...capabilities,
  ];
}
