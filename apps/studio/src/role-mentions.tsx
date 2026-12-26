import { Fragment, type ReactNode } from "react";
import type { ConversationDraft } from "./conversation-drafts.ts";
import {
  expertDefinitionIdentity,
  filterExpertMembers,
  roleNameAliases,
  type RoleIdentity,
  type RoleMention,
} from "../../../packages/contracts/src/agent-roles.ts";

const normalized = (value: string) => value.normalize("NFKC").toLowerCase();
const emailCharacter = /[a-z0-9_.+%\-]/iu;
const isChinese = /\p{Script=Han}/u;
export type MentionRole = RoleIdentity;

export const mentionNames = roleNameAliases;

function canMentionAt(text: string, start: number) {
  return !start || !emailCharacter.test(text[start - 1]);
}

/** Preserve selected identities when editing text around a mention, including IME edits. */
export function editRoleMentions<
  T extends { start: number; end: number } = RoleMention,
>(before: string, after: string, mentions: readonly T[] = [], caret?: number) {
  if (before === after) return [...mentions];
  let prefix = 0,
    oldEnd = before.length,
    newEnd = after.length;
  // The caret identifies which of two identical labels was edited (their sources can differ).
  const suffix =
    caret !== undefined && caret >= 0 && caret <= after.length
      ? after.slice(caret)
      : null;
  if (suffix !== null && before.endsWith(suffix)) {
    oldEnd -= suffix.length;
    newEnd -= suffix.length;
  }
  while (prefix < oldEnd && prefix < newEnd && before[prefix] === after[prefix])
    prefix++;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    before[oldEnd - 1] === after[newEnd - 1]
  ) {
    oldEnd--;
    newEnd--;
  }
  const shift = newEnd - oldEnd;
  return mentions.flatMap((mention) => {
    if (mention.end <= prefix) return [mention];
    if (mention.start >= oldEnd)
      return [
        { ...mention, start: mention.start + shift, end: mention.end + shift },
      ];
    return [];
  });
}

export function roleMentionsIn(
  text: string,
  roles: readonly MentionRole[],
  preserved: readonly RoleMention[] = [],
): RoleMention[] {
  return scanRoleMentions(text, roles, preserved).mentions;
}

export function scanRoleMentions(
  text: string,
  roles: readonly MentionRole[],
  preserved: readonly RoleMention[] = [],
) {
  const mentions: RoleMention[] = [];
  const ambiguous: { start: number; end: number; roleIds: string[] }[] = [];
  const signs = [...text.matchAll(/[@＠]/gu)];
  if (!signs.length) return { mentions, ambiguous };
  const known = new Map(
    preserved
      .filter((mention) => roles.some((role) => role.id === mention.roleId))
      .map((mention) => [mention.start, mention]),
  );
  const candidates = roles
    .flatMap((role) => {
      const names = mentionNames(role).map((name) => ({
        name,
        original: false,
      }));
      if (role.member)
        names.push(
          ...mentionNames(expertDefinitionIdentity(role)).map((name) => ({
            name,
            original: true,
          })),
        );
      return names.map(({ name, original }) => ({
        roleId: role.id,
        name: normalized(name),
        length: name.length,
        original,
      }));
    })
    .sort(
      (a, b) => b.length - a.length || Number(a.original) - Number(b.original),
    );
  for (const { index: start } of signs) {
    const previous = mentions.at(-1);
    if ((previous?.end ?? 0) > start) continue;
    const selected = known.get(start);
    if (selected && selected.end > start + 1 && selected.end <= text.length) {
      mentions.push(selected);
      continue;
    }
    if (previous?.end !== start && !canMentionAt(text, start)) continue;
    const matches = candidates.filter(({ name, length }) => {
      const end = start + 1 + length;
      const next = text[end] ?? "";
      return (
        normalized(text.slice(start + 1, end)) === name &&
        (!next || /[\s\p{P}@＠]/u.test(next) || isChinese.test(next))
      );
    });
    const match = matches[0];
    if (!match) continue;
    const end = start + 1 + match.length;
    const roleIds = [
      ...new Set(
        matches
          .filter(
            (candidate) =>
              candidate.length === match.length &&
              candidate.original === match.original,
          )
          .map((candidate) => candidate.roleId),
      ),
    ];
    if (roleIds.length === 1)
      mentions.push({ roleId: match.roleId, start, end });
    else ambiguous.push({ start, end, roleIds });
  }
  return { mentions, ambiguous };
}

type MarkdownMentionNode = {
  type?: string;
  value?: string;
  children?: MarkdownMentionNode[];
  data?: { hName: string; hProperties: Record<string, unknown> };
};

/** Keep written names as plain text and preserve the offsets of other mentions and references. */
export function detachDraftExpert(
  draft: ConversationDraft,
  roleId: string,
  roles: readonly MentionRole[],
): ConversationDraft {
  const marks = roleMentionsIn(draft.text, roles, draft.roleMentions).filter(
    (m) =>
      !draft.references?.some((ref) => m.start < ref.end && ref.start < m.end),
  );
  const signs = marks.filter((m) => m.roleId === roleId).map((m) => m.start);
  if (
    !signs.length &&
    !draft.expertIds?.includes(roleId) &&
    draft.expertRoleId !== roleId &&
    !draft.invitedExpertIds?.includes(roleId) &&
    !Object.hasOwn(draft.expertToolOverrides ?? {}, roleId)
  )
    return draft;
  const tools = { ...draft.expertToolOverrides };
  delete tools[roleId];
  const models = { ...draft.expertModelOverrides };
  delete models[roleId];
  const tunings = { ...draft.expertTuningOverrides };
  delete tunings[roleId];
  const shift = (index: number) =>
    index - signs.filter((sign) => sign < index).length;
  const rebase = <T extends { start: number; end: number }>(range: T) => ({
    ...range,
    start: shift(range.start),
    end: shift(range.end),
  });
  let text = draft.text;
  const expertIds = draft.expertIds?.filter((id) => id !== roleId);
  for (const index of signs.toReversed())
    text = text.slice(0, index) + text.slice(index + 1);
  return {
    ...draft,
    text,
    expertIds,
    expertMembers: filterExpertMembers(draft.expertMembers, expertIds ?? []),
    expertRoleId:
      draft.expertRoleId === roleId ? undefined : draft.expertRoleId,
    invitedExpertIds: draft.invitedExpertIds?.filter((id) => id !== roleId),
    expertToolOverrides: tools,
    expertModelOverrides: Object.keys(models).length ? models : undefined,
    expertTuningOverrides: Object.keys(tunings).length ? tunings : undefined,
    roleMentions: marks.filter((mark) => mark.roleId !== roleId).map(rebase),
    references: draft.references?.map(rebase),
    ...(text === draft.text
      ? {}
      : { pendingText: undefined, pendingId: undefined }),
  };
}

export function renameDraftMentions(
  draft: ConversationDraft,
  memberId: string,
  name: string,
  roles: readonly MentionRole[],
): ConversationDraft {
  let text = draft.text;
  let references = draft.references;
  let mentions = roleMentionsIn(text, roles, draft.roleMentions).filter(
    (mark) =>
      !references?.some((ref) => mark.start < ref.end && ref.start < mark.end),
  );
  for (const { start, end } of mentions
    .filter((mark) => mark.roleId === memberId)
    .toReversed()) {
    if (text.slice(start + 1, end) === name) continue;
    const delta = name.length - (end - start - 1);
    if (text.length + delta > 24000) continue;
    const shift = <T extends { start: number; end: number }>(range: T) =>
      range.start < end
        ? range
        : { ...range, start: range.start + delta, end: range.end + delta };
    text = text.slice(0, start + 1) + name + text.slice(end);
    mentions = mentions.map((mark) =>
      mark.start === start ? { ...mark, end: end + delta } : shift(mark),
    );
    references = references?.map(shift);
  }
  return text === draft.text
    ? draft
    : {
        ...draft,
        text,
        references,
        roleMentions: mentions,
        pendingText: undefined,
        pendingId: undefined,
      };
}

/** Work on parsed prose so fenced code, inline code, and links stay verbatim. */
export function markRoleMentions(
  tree: unknown,
  roles: readonly MentionRole[],
  participants: readonly MentionRole[] = [],
) {
  function walk(node: MarkdownMentionNode) {
    if (!node.children || node.type === "link" || node.type === "linkReference")
      return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text" || !child.value) {
        walk(child);
        return [child];
      }
      const text = child.value;
      const mentions = roleMentionsIn(text, roles);
      if (
        !mentions.length &&
        (node.type === "strong" || /^\s*[^:：\n]{1,60}[:：]/u.test(text))
      ) {
        const label =
          node.type === "strong"
            ? text.trim().replace(/\s*[:：]$/u, "")
            : text.split(/[:：]/u, 1)[0].trim();
        const match = participants.filter((role) =>
          mentionNames(role).some(
            (name) => normalized(name) === normalized(label),
          ),
        );
        if (match.length === 1) {
          const start = text.indexOf(label);
          mentions.push({
            roleId: match[0].id,
            start,
            end: start + label.length,
          });
        }
      }
      if (!mentions.length) return [child];
      const parts: MarkdownMentionNode[] = [];
      let start = 0;
      for (const mention of mentions) {
        if (mention.start > start)
          parts.push({ type: "text", value: text.slice(start, mention.start) });
        parts.push({
          type: "selfmeRoleMention",
          data: {
            hName: "mark",
            hProperties: {
              className: ["inline-role-mention"],
              "data-role-mention": mention.roleId,
            },
          },
          children: [
            { type: "text", value: text.slice(mention.start, mention.end) },
          ],
        });
        start = mention.end;
      }
      if (start < text.length)
        parts.push({ type: "text", value: text.slice(start) });
      return parts;
    });
  }
  walk(tree as MarkdownMentionNode);
}

export function expertMentionQuery(
  text: string,
  caret: number,
  occupied: readonly { start: number; end: number }[] = [],
  roles?: readonly MentionRole[],
) {
  if (caret < 1 || caret > text.length) return;
  const before = text.slice(0, caret);
  const start = Math.max(before.lastIndexOf("@"), before.lastIndexOf("＠"));
  if (
    start < 0 ||
    occupied.some((span) => span.start <= start && start < span.end)
  )
    return;
  if (
    !canMentionAt(text, start) &&
    !occupied.some((span) => span.end === start)
  )
    return;
  const query = before.slice(start + 1);
  if (/^\s|[\r\n\t\u2028\u2029，。！？、；：,;!?〔〕]/u.test(query)) return;
  if (roles) {
    const { mentions, ambiguous } = scanRoleMentions(text, roles);
    const beyondName = [...mentions, ...ambiguous].some(
      (span) => span.start === start && span.end < caret,
    );
    if (
      beyondName &&
      !roles.some((role) =>
        mentionNames(role).some((name) =>
          normalized(name).startsWith(normalized(query)),
        ),
      )
    )
      return;
  }
  return { query, start, end: caret };
}

export function RoleMentionText({
  text,
  mentions,
}: {
  text: string;
  mentions?: readonly RoleMention[];
}) {
  const content: ReactNode[] = [];
  let start = 0;
  for (const mention of mentions ?? []) {
    if (
      mention.start < start ||
      mention.end <= mention.start ||
      mention.end > text.length
    )
      continue;
    content.push(
      <Fragment key={mention.start}>
        {text.slice(start, mention.start)}
        <mark
          className="inline-role-mention"
          data-role-mention={mention.roleId}
        >
          {text.slice(mention.start, mention.end)}
        </mark>
      </Fragment>,
    );
    start = mention.end;
  }
  content.push(text.slice(start));
  return <>{content}</>;
}
