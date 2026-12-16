import { z } from "zod";
import { agentRoleIdSchema, expertCreationFields } from "./agent-roles.ts";
import { WORKBENCH_LIMITS, workbenchCreationFields } from "./workbenches.ts";

export const creationKinds = [
  "skill",
  "plugin",
  "expert",
  "workbench",
] as const;
export type CreationKind = (typeof creationKinds)[number];
export const CREATION_TOOL_NAME = "selfme_creation";
export const creationTextLimit = 120_000;
export const creationAssetLimit = 8 * 1024 * 1024;
export const creationFileLimit = 64;

export function portableCreationPath(path: string): boolean {
  return path
    .split("/")
    .every(
      (part) =>
        !!part &&
        part !== "." &&
        part !== ".." &&
        !part.startsWith(".") &&
        !/[\\:*?"<>|\u0000-\u001f\u007f]|[ .]$/u.test(part) &&
        !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part),
    );
}

const relativeFile = z.string().min(1).max(240).refine(portableCreationPath);
const creationFileSchema = z
  .object({
    path: relativeFile,
    text: z.string().max(creationTextLimit).optional(),
    fromFile: z.string().min(1).max(8192).optional(),
  })
  .strict()
  .refine((item) => item.text !== undefined || item.fromFile !== undefined, {
    message: "请为每份资源提供文本或一个来源文件。",
  });
export const creationFileInputs = (limit: number) =>
  z
    .array(creationFileSchema)
    .max(limit)
    .refine(
      (items) =>
        new Set(items.map(({ path }) => path.normalize("NFC").toLowerCase()))
          .size === items.length,
      {
        message: "资源路径重复。",
      },
    )
    .default([]);
const files = creationFileInputs(64);

const slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/u.test(value));
const summary = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine((value) => !/[\r\n]/u.test(value));
const capabilityId = z.string().min(1).max(160);
export const creationCapabilityIds = z
  .array(capabilityId)
  // Older plugin files could contain 64 local methods and 16 references together.
  .max(80)
  .refine((value) => new Set(value).size === value.length);

const skillForm = z
  .object({
    kind: z.literal("skill"),
    name,
    summary,
    slug,
    instructions: z.string().trim().min(1).max(creationTextLimit),
    files: creationFileInputs(127),
  })
  .strict();

export function packagedSkillSchema(limit: number) {
  return z
    .object({
      directory: relativeFile,
      definition: skillForm.extend({ files: creationFileInputs(limit) }),
    })
    .strict();
}

export const creationForms = {
  skill: skillForm,
  plugin: z
    .object({
      kind: z.literal("plugin"),
      name,
      summary,
      slug,
      version: z.string().trim().min(1).max(100).default("1.0.0"),
      skillIds: creationCapabilityIds.default([]),
      bundledSkills: z.array(packagedSkillSchema(127)).max(64).optional(),
      toolIds: z
        .array(capabilityId)
        .max(64)
        .refine((ids) => new Set(ids).size === ids.length)
        .default([]),
      files,
    })
    .strict(),
  expert: expertCreationFields.extend({ kind: z.literal("expert") }),
  workbench: z
    .object({
      kind: z.literal("workbench"),
      workbench: workbenchCreationFields,
    })
    .strict(),
};

export const creationContentSchema = z.discriminatedUnion("kind", [
  creationForms.skill,
  creationForms.plugin,
  creationForms.expert,
  creationForms.workbench,
]);
export type CreationContent = z.infer<typeof creationContentSchema>;
export type CreationFileInput = z.infer<typeof creationFileSchema>;

export function creationTitle(content: CreationContent) {
  return content.kind === "workbench" ? content.workbench.title : content.name;
}
export function creationPurpose(content: CreationContent) {
  return content.kind === "workbench"
    ? content.workbench.description
    : content.summary;
}

export function creationWithName(
  content: CreationContent,
  name: string,
): CreationContent {
  return content.kind === "workbench"
    ? { ...content, workbench: { ...content.workbench, title: name } }
    : { ...content, name };
}

export function availableCreationCopyName(
  kind: CreationKind,
  source: string,
  taken: (name: string) => boolean,
  english = !/\p{Script=Han}/u.test(source),
) {
  const limit =
    kind === "expert"
      ? 60
      : kind === "workbench"
        ? WORKBENCH_LIMITS.title
        : 100;
  const suffix = english ? " Copy" : "副本";
  for (let index = 1; ; index++) {
    const ending = index === 1 ? suffix : `${suffix} ${index}`;
    const name =
      source
        .slice(0, limit - ending.length)
        .replace(/[\uD800-\uDBFF]$/u, "")
        .trimEnd() + ending;
    if (!taken(name)) return name;
  }
}

export function creationCopySlug(slug: string, id: string) {
  return `${slug.slice(0, 49).replace(/-+$/u, "")}-copy-${id.slice(0, 8)}`;
}
export function creationMethodFile(
  content: z.infer<typeof creationForms.skill>,
) {
  const displayName = content.name.trim();
  const metadata =
    displayName === content.slug
      ? ""
      : `metadata:\n  selfme-display-name: ${JSON.stringify(displayName)}\n`;
  return `---\nname: ${content.slug}\ndescription: ${JSON.stringify(content.summary.trim())}\n${metadata}---\n\n${content.instructions.trim()}\n`;
}

export type PluginManifestMember = {
  directory: string;
  key?: string;
  originId?: string;
  authored?: boolean;
  assets?: string[];
};

export function pluginManifest(
  plugin: Pick<
    Extract<CreationContent, { kind: "plugin" }>,
    "slug" | "name" | "version" | "skillIds" | "toolIds"
  >,
  members: readonly PluginManifestMember[],
  files: readonly string[],
  publisher?: string,
) {
  const resources = [
    ...new Set([...files, ...members.flatMap((member) => member.assets ?? [])]),
  ];
  return {
    schema: 1,
    id: plugin.slug,
    name: plugin.name,
    version: plugin.version,
    skills: members.map(({ directory }) => directory),
    ...(plugin.skillIds.length > 0 && { skillRefs: plugin.skillIds }),
    ...(members.some(({ key }) => key !== undefined) && {
      skillKeys: members.map(({ key }, index) => key ?? String(index)),
    }),
    ...(members.some(({ originId }) => originId) && {
      skillSources: members.map(({ originId }) => originId ?? null),
    }),
    ...(members.length > 0 && {
      authoredSkills: members
        .filter(({ authored }) => authored)
        .map(({ directory }) => directory),
      skillAssets: members.map(({ assets }) => assets ?? []),
    }),
    resources,
    tools: plugin.toolIds,
    ...(publisher && { publisher }),
  };
}

export const creationLabels = {
  skill: {
    initial: "帮我创建一个技能，用来",
    draft: "技能草稿",
    save: "保存技能",
    update: "更新技能",
    view: "查看技能",
  },
  plugin: {
    initial: "帮我创建一个插件，用来",
    draft: "插件草稿",
    save: "保存插件",
    update: "更新插件",
    view: "查看插件",
  },
  expert: {
    initial: "帮我创建一个专家，负责",
    draft: "专家草稿",
    save: "保存专家",
    update: "更新专家",
    view: "查看专家",
  },
  workbench: {
    initial: "帮我创建一个工作台，用来",
    draft: "工作台草稿",
    save: "保存工作台",
    update: "更新工作台",
    view: "查看工作台",
  },
} satisfies Record<
  CreationKind,
  { initial: string; draft: string; save: string; update: string; view: string }
>;

export interface CreationDraftSummary {
  id: string;
  conversationId: string;
  runId: string;
  turnId: string;
  kind: CreationKind;
  name: string;
  purpose: string;
  revision: number;
  savedId?: string;
  entryRemoved?: true;
  target?: { id: string; name: string; mode: "update" | "copy" };
}

export type ReviewedMember = Pick<CreationDraftSummary, "id" | "revision">;

export function availableMemberDrafts(
  drafts: readonly CreationDraftSummary[],
  conversationId: string,
) {
  return drafts.filter(
    (draft) =>
      draft.conversationId === conversationId &&
      (draft.kind === "skill" || draft.kind === "expert") &&
      !draft.savedId &&
      !draft.entryRemoved &&
      draft.target?.mode !== "update",
  );
}

export function selectedMemberDrafts(
  workbench: Extract<CreationContent, { kind: "workbench" }>["workbench"],
  drafts: readonly CreationDraftSummary[],
) {
  return drafts.filter((item) =>
    workbench.composition?.[item.kind === "expert" ? "experts" : "skills"].some(
      ({ id }) => id === item.id,
    ),
  );
}

/** Draft IDs are conversation-local. Installed skill IDs may differ from their original draft IDs. */
export function resolveMemberDrafts(
  content: CreationContent,
  owner: string,
  drafts: readonly CreationDraftSummary[],
) {
  if (content.kind !== "workbench")
    return { content, memberDrafts: [], pending: [] };
  const memberDrafts = availableMemberDrafts(drafts, owner);
  const composition = content.workbench.composition;
  if (!composition) return { content, memberDrafts, pending: [] };
  const index = new Map(
    drafts
      .filter((item) => item.conversationId === owner)
      .map((draft) => [draft.id, draft]),
  );
  const resolve = (group: "skills" | "experts") =>
    composition[group].map(({ id }) => {
      const draft = index.get(id);
      if (!draft) return { id };
      if (draft.kind !== (group === "skills" ? "skill" : "expert"))
        throw Error("请检查工作台中技能和专家的类型。");
      if (draft.savedId) return { id: draft.savedId };
      if (draft.target?.mode === "update")
        throw Error("请重新选择工作台中的技能和专家。");
      return { id };
    });
  const workbench = {
    ...content.workbench,
    composition: {
      ...composition,
      skills: resolve("skills"),
      experts: resolve("experts"),
    },
  };
  const resolved = creationForms.workbench.parse({ ...content, workbench });
  return {
    content: resolved,
    memberDrafts,
    pending: selectedMemberDrafts(workbench, memberDrafts),
  };
}

export function verifyMemberReview(
  pending: readonly CreationDraftSummary[],
  reviewedMembers: readonly ReviewedMember[],
) {
  const reviewed = new Map(
    reviewedMembers.map(({ id, revision }) => [id, revision]),
  );
  if (
    pending.length !== reviewedMembers.length ||
    pending.some((draft) => reviewed.get(draft.id) !== draft.revision)
  )
    throw Error("工作台引用的草稿有变化，请重新打开并确认。");
}

export interface CreationDraftDetail extends CreationDraftSummary {
  memberDrafts?: CreationDraftSummary[];
  content: CreationContent;
  previewFiles: { path: string; bytes: number }[];
  capturedSkillIds?: string[];
  skillHeaders?: Record<string, string>;
  skillOrigins?: Record<string, string>;
  skillAssets?: Record<string, string[]>;
  skillExternalFiles?: Record<string, { path: string; packagePath: string }[]>;
  usesCatalogPackage?: true;
  sourceVersion?: string;
}

export function creationSaveLabel(
  draft: Pick<CreationDraftSummary, "kind" | "target">,
) {
  if (draft.target?.mode === "copy") return "创建副本";
  return creationLabels[draft.kind][
    draft.target?.mode === "update" ? "update" : "save"
  ];
}

const skillDigest = z.string().regex(/^[0-9a-f]{64}$/);
// A preview can include a declared resource elsewhere in the skill's parent package.
// The renderer can only address entries in the engine's resource list.
export const creationSkillFileSchema = z
  .object({ path: z.string().min(1).max(8192), digest: skillDigest })
  .strict();
const reviewedSkill = z
  .object({ id: capabilityId, digest: skillDigest })
  .strict();

export type ReviewedCreationSkill = z.infer<typeof reviewedSkill>;
export type CreationSkillFile = z.infer<typeof creationSkillFileSchema>;
export type CreationSkillPreview = { digest: string; files: string[] };

export function currentCreationDraft<T extends CreationDraftSummary>(
  draft: T,
  hasEntry: (kind: CreationKind, id: string) => boolean,
): T {
  if (!draft.savedId || hasEntry(draft.kind, draft.savedId)) return draft;
  return {
    ...draft,
    savedId: undefined,
    target: undefined,
    entryRemoved: true,
  };
}

const id = z.string().uuid();
const expected = {
  id,
  revision: z.number().int().positive(),
  content: creationContentSchema,
};
export const creationCommands = [
  z.object({ type: z.literal("creation.read"), id }).strict(),
  z
    .object({
      type: z.literal("creation.file"),
      id,
      revision: expected.revision,
      path: relativeFile,
      selectedFile: z.string().min(1).max(8192).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("creation.update"),
      ...expected,
      trial: z.literal(true).optional(),
    })
    .strict(),
  z.object({ type: z.literal("creation.preview"), ...expected }).strict(),
  z
    .object({
      type: z.literal("creation.save"),
      ...expected,
      reviewedSkills: z.array(reviewedSkill).max(16).optional(),
      reviewedMembers: z
        .array(z.object({ id, revision: expected.revision }).strict())
        .max(2 * WORKBENCH_LIMITS.components)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("creation.skill"),
      id,
      revision: expected.revision,
      skillId: capabilityId,
      file: creationSkillFileSchema.optional(),
    })
    .strict(),
] as const;

export const creationToolCall = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("format"), kind: z.enum(creationKinds) })
    .strict(),
  z
    .object({
      action: z.literal("list"),
      kind: z.enum(creationKinds).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("read"),
      id,
      kind: z.enum(creationKinds).optional(),
      expertId: agentRoleIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("file"),
      kind: z.enum(creationKinds).optional(),
      id: id.optional(),
      path: relativeFile,
      sourceVersion: skillDigest.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("stage"),
      id: id.optional(),
      revision: expected.revision.optional(),
      kind: z.enum(creationKinds).optional(),
      mode: z.enum(["copy", "update"]).optional(),
      sourceVersion: skillDigest.optional(),
      draft: z.union([
        z
          .string()
          .min(2)
          .max(2 * creationTextLimit),
        z
          .record(z.string(), z.unknown())
          .refine((v) => JSON.stringify(v).length <= 2 * creationTextLimit),
      ]),
    })
    .strict()
    .refine(
      (input) =>
        !!input.id === !!input.revision &&
        (!(input.mode || input.sourceVersion) || !!input.id),
    ),
]);
