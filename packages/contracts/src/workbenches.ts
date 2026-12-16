import { z } from "zod";
import {
  workflowModes,
  type WorkflowMode,
  workflowSchema,
  type WorkbenchWorkflow,
} from "./workbench-workflow.ts";
import { capabilityCatalog } from "./capability-catalog.ts";
import { translateAppText } from "./localization.ts";
import { workbenchExampleIssue } from "./workbench-example.ts";
import type { AppLocale } from "./language.ts";
import type { CapabilityEntry } from "./capabilities.ts";
import type { AgentRole } from "./agent-roles.ts";
import {
  sampleForLocale,
  archivedBidTranscript,
  bidReviewSampleMaterials,
  resolveBundledSample,
  previousAgentBrief,
  legacyAgentSampleMaterials,
  legacyTravelSample,
  legacyManualSamples,
  builtinWorkbenches,
  professionalWorkbenchCategories,
  type BuiltinWorkbenchDefinition,
  type LocalizedText,
  type WorkbenchComposition,
} from "./professional-workbench-catalog.ts";

export const WORKBENCH_LIMITS = {
  title: 80,
  description: 2000,
  materials: 6000,
  deliverables: 6000,
  exampleTask: 6000,
  instructions: 6000,
  sampleMaterials: 32,
  components: 128,
} as const;

const revision = z.number().int().nonnegative();
const customId = z.string().uuid();
const componentId = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\u0000-\u001f\u007f-\u009f]+$/);
const label = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\u0000-\u001f\u007f-\u009f]+$/);
const path = z
  .string()
  .min(1)
  .max(8192)
  .refine(
    (value) =>
      !/[\u0000-\u001f\u007f-\u009f]/.test(value) &&
      !value.split(/[\\/]/).includes(".."),
  );
export const workbenchSampleMaterialSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("bundled"),
      label,
      path: path.refine(
        (value) =>
          value.startsWith("resources/capabilities/workbench-samples/") &&
          !value.includes("\\"),
      ),
    })
    .strict(),
  z
    .object({
      kind: z.literal("resource"),
      skillId: componentId,
      label,
      path: path.refine(
        (value) =>
          value.startsWith("resources/capabilities/") && !value.includes("\\"),
      ),
    })
    .strict(),
  z
    .object({
      kind: z.literal("file"),
      label,
      path: path.refine((value) =>
        /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(value),
      ),
    })
    .strict(),
]);
export type WorkbenchSampleMaterial = z.infer<
  typeof workbenchSampleMaterialSchema
>;
export function isLegacyBidSample(material: WorkbenchSampleMaterial): boolean {
  return resolveBundledSample(material) === archivedBidTranscript;
}

export function restoreDraftSampleMaterials(
  workbenchId: unknown,
  materials: WorkbenchSampleMaterial[],
): WorkbenchSampleMaterial[] {
  if (workbenchId !== "bid-preparation" || !materials.some(isLegacyBidSample))
    return materials;
  const updated = materials.flatMap((item) =>
    isLegacyBidSample(item) ? [...bidReviewSampleMaterials] : [item],
  );
  return [
    ...new Map(
      updated.map((item) => [workbenchSampleMaterialKey(item), item]),
    ).values(),
  ];
}

// Older, unsent built-in sample drafts retain the exact resources originally offered to them.
export function acceptsWorkbenchMaterial(
  binding: Pick<WorkbenchBinding, "id" | "sampleMaterials"> | undefined,
  material: WorkbenchSampleMaterial,
): boolean {
  if (!binding) return false;
  const previous =
    binding.id === "bid-preparation"
      ? bidReviewSampleMaterials
      : binding.id === "agent-development"
        ? [...legacyAgentSampleMaterials, previousAgentBrief]
        : binding.id === "travel-planning"
          ? [legacyTravelSample]
          : binding.id === "product-documentation"
            ? legacyManualSamples
            : [];
  const key = workbenchSampleMaterialKey(material);
  const selected = presets.has(binding.id)
    ? binding.sampleMaterials.flatMap((item) => [
        sampleForLocale(item, "en"),
        sampleForLocale(item, "zh-CN"),
      ])
    : binding.sampleMaterials;
  return [...selected, ...previous].some(
    (item) =>
      item.label === material.label && workbenchSampleMaterialKey(item) === key,
  );
}

export function isDeclaredWorkbenchResource(
  material: Exclude<WorkbenchSampleMaterial, { kind: "file" }>,
  skill?: Pick<CapabilityEntry, "id" | "section" | "displayResources">,
): boolean {
  if (resolveBundledSample(material)) return true;
  return (
    material.kind === "resource" &&
    skill?.id === material.skillId &&
    skill.section === "skills" &&
    !!skill.displayResources?.some(
      (resource) =>
        typeof resource !== "string" && resource.path === material.path,
    )
  );
}

export function workbenchSampleMaterialKey(
  material: WorkbenchSampleMaterial,
): string {
  const sample = resolveBundledSample(material);
  if (sample) return JSON.stringify([sample.kind, sample.path]);
  return JSON.stringify(
    material.kind === "resource"
      ? [material.kind, material.skillId, material.path]
      : [material.kind, material.path],
  );
}
export const workbenchSampleMaterialsSchema = z
  .array(workbenchSampleMaterialSchema)
  .max(WORKBENCH_LIMITS.sampleMaterials)
  .refine(
    (items) =>
      new Set(items.map(workbenchSampleMaterialKey)).size === items.length,
    "样例材料重复。",
  );

function localized(limit: number) {
  const text = z.string().trim().max(limit);
  return z.object({ "zh-CN": text, en: text }).strict();
}
// A migrated field can contain all of the previously permitted per-member notes.
const storedInstructionLimit = 600_000;
const member = z.object({ id: componentId }).strict();
export const workbenchMembersSchema = z
  .array(member)
  .max(WORKBENCH_LIMITS.components)
  .refine(
    (items) => new Set(items.map(({ id }) => id)).size === items.length,
    "工作台组成重复。",
  );
const compositionSchema = z
  .object({
    instructions: localized(storedInstructionLimit),
    skills: workbenchMembersSchema,
    experts: workbenchMembersSchema,
  })
  .strict();
const legacyMembers = z
  .array(member.extend({ purpose: localized(2000).optional() }))
  .max(WORKBENCH_LIMITS.components);
const legacyComposition = z
  .object({
    coordination: localized(6000).optional(),
    skills: legacyMembers,
    experts: legacyMembers,
  })
  .strict();
const fields = z
  .object({
    id: customId,
    title: z
      .string()
      .trim()
      .min(1, "请填写工作台名称。")
      .max(WORKBENCH_LIMITS.title)
      .refine(
        (value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value),
        "工作台名称包含无效字符。",
      ),
    description: z
      .string()
      .trim()
      .min(1, "请填写工作台用途。")
      .max(WORKBENCH_LIMITS.description),
    category: z
      .enum(professionalWorkbenchCategories.map(({ id }) => id))
      .nullable(),
    materials: z.string().trim().max(WORKBENCH_LIMITS.materials),
    deliverables: z.string().trim().max(WORKBENCH_LIMITS.deliverables),
    exampleTask: z.string().trim().max(WORKBENCH_LIMITS.exampleTask),
    sourceId: z.string().min(1).max(80).optional(),
    workflow: workflowSchema.optional(),
    workflowMode: z.enum(workflowModes).optional(),
    composition: compositionSchema.optional(),
    sampleMaterials: workbenchSampleMaterialsSchema.optional(),
  })
  .strict();
export type CustomWorkbench = z.infer<typeof fields>;
export const workbenchCreationFields = fields.omit({
  id: true,
  sourceId: true,
});
const savedCatalog = z.object({
  revision,
  items: z.array(fields.extend({ composition: z.unknown().optional() })),
});

export type CustomWorkbenches = { revision: number; items: CustomWorkbench[] };
type Roles = {
  experts: readonly (Pick<AgentRole, "id" | "builtin"> & { name?: string })[];
};
type SkillNames = readonly { id: string; name: string }[];
const presets = new Map<string, BuiltinWorkbenchDefinition>(
  builtinWorkbenches.map((preset) => [preset.id, preset]),
);
const bothLanguages = (value: string) => ({ "zh-CN": value, en: value });

/** A conversation keeps the accepted workflow. Only shipped templates have parallel editions. */
export function workbenchEdition(binding: WorkbenchBinding, locale: AppLocale) {
  if (!presets.has(binding.id) || binding.locale === locale) return binding;
  return {
    ...binding,
    locale,
    sampleMaterials: binding.sampleMaterials.map((item) =>
      sampleForLocale(item, locale),
    ),
  };
}

/** A personal copy owns the text the author actually saw, including every step. */
export function copyBuiltinWorkbench(
  content: CustomWorkbench,
  locale: AppLocale,
): CustomWorkbench {
  const copy = structuredClone(content);
  if (copy.composition)
    copy.composition.instructions = bothLanguages(
      copy.composition.instructions[locale],
    );
  for (const step of copy.workflow ?? []) {
    for (const key of ["title", "inputs", "output", "acceptance"] as const)
      step[key] = bothLanguages(step[key][locale]);
  }
  return copy;
}

function presetComposition(
  preset: BuiltinWorkbenchDefinition | undefined,
  roles?: Roles,
): WorkbenchComposition {
  const composition = preset?.composition;
  if (!composition)
    return { instructions: bothLanguages(""), skills: [], experts: [] };
  // Built-in identities survive migrations that freed their old IDs for custom experts.
  const experts = roles
    ? composition.experts.flatMap((part) => {
        const role = roles.experts.find(
          (candidate) => candidate.builtin === part.id,
        );
        return role ? [{ ...part, id: role.id }] : [];
      })
    : composition.experts;
  return { ...composition, experts };
}

function completeDefinition(
  item: CustomWorkbench,
  source: CustomWorkbench | undefined,
  roles?: Roles,
) {
  const preset = item.sourceId ? presets.get(item.sourceId) : undefined;
  const composition =
    item.composition ?? source?.composition ?? presetComposition(preset, roles);
  const sampleMaterials =
    item.sampleMaterials ??
    source?.sampleMaterials ??
    preset?.sampleMaterials ??
    [];
  return {
    ...item,
    composition: compositionSchema.parse(composition),
    sampleMaterials: workbenchSampleMaterialsSchema.parse(sampleMaterials),
  };
}

/** Preserve the accepted text of a saved copy or conversation. Never consult a newer preset for its instructions. */
export function readWorkbenchComposition(
  value: unknown,
  roles?: Roles,
  customSkills: SkillNames = [],
) {
  if (value && typeof value === "object" && "instructions" in value)
    return compositionSchema.parse(value);
  const previous = legacyComposition.parse(value);
  const text = (locale: AppLocale) => {
    const paragraphs = [previous.coordination?.[locale] ?? ""];
    for (const group of ["skills", "experts"] as const) {
      for (const { id, purpose } of previous[group]) {
        if (!purpose?.[locale]) continue;
        const expert =
          group === "experts"
            ? roles?.experts.find((role) => role.id === id)
            : undefined;
        const builtin =
          group === "skills"
            ? capabilityCatalog.find((skill) => skill.id === id)?.name
            : expert?.builtin && expert.name;
        const name = builtin
          ? translateAppText(builtin, locale)
          : (expert?.name ??
            customSkills.find((skill) => skill.id === id)?.name ??
            id);
        paragraphs.push(name + " — " + purpose[locale]);
      }
    }
    return paragraphs.filter(Boolean).join("\n\n");
  };
  return compositionSchema.parse({
    instructions: { "zh-CN": text("zh-CN"), en: text("en") },
    skills: previous.skills.map(({ id }) => ({ id })),
    experts: previous.experts.map(({ id }) => ({ id })),
  });
}

export function readCustomWorkbenches(
  value: unknown,
  roles?: Roles,
  customSkills: SkillNames = [],
): CustomWorkbenches {
  if (value == null) return { revision: 0, items: [] };
  const catalog = savedCatalog.parse(value);
  const items = catalog.items.map(({ composition, ...fields }) => {
    const item = {
      ...fields,
      composition:
        composition === undefined
          ? undefined
          : readWorkbenchComposition(composition, roles, customSkills),
    };
    return item.composition && item.sampleMaterials
      ? item
      : completeDefinition(item, undefined, roles);
  });
  return { revision: catalog.revision, items };
}

export const workbenchCommands = [
  z
    .object({
      type: z.literal("workbench.create"),
      workbench: fields,
      expectedRevision: revision,
    })
    .strict(),
  z
    .object({
      type: z.literal("workbench.update"),
      workbench: fields,
      expectedRevision: revision,
    })
    .strict(),
  z
    .object({
      type: z.literal("workbench.remove"),
      id: customId,
      expectedRevision: revision,
    })
    .strict(),
] as const;
export type WorkbenchCommand = z.infer<(typeof workbenchCommands)[number]>;

export const workbenchNameKey = (title: string) =>
  title.trim().normalize("NFKC").toLowerCase();
const builtinNames = new Set(
  builtinWorkbenches.flatMap(({ title }) =>
    Object.values(title).map(workbenchNameKey),
  ),
);

export function changeWorkbenches(
  current: CustomWorkbenches,
  command: WorkbenchCommand,
  roles?: Roles,
): CustomWorkbenches {
  if (current.revision !== command.expectedRevision)
    throw Error("工作台目录已更新，请重新打开后再编辑。");
  const nextRevision = current.revision + 1;
  const id =
    command.type === "workbench.remove" ? command.id : command.workbench.id;
  const existing = current.items.find((item) => item.id === id);
  if (command.type !== "workbench.create" && !existing)
    throw Error("这个工作台已被移除。");
  if (command.type === "workbench.remove")
    return {
      revision: nextRevision,
      items: current.items.filter((item) => item.id !== id),
    };

  let item = command.workbench;
  const title = workbenchNameKey(item.title);
  if (
    builtinNames.has(title) ||
    current.items.some(
      (other) => other.id !== id && workbenchNameKey(other.title) === title,
    )
  )
    throw Error("已有相同名称，请换一个名称。");
  let source = existing;
  if (command.type === "workbench.update") {
    if (existing?.workflow && item.workflow === undefined)
      item = { ...item, workflow: existing.workflow };
    if (item.sourceId !== existing?.sourceId)
      throw Error("无法更改工作台副本的来源。");
  } else {
    if (existing) throw Error("这个工作台已存在，请重新创建。");
    if (item.sourceId && !presets.has(item.sourceId)) {
      source = current.items.find((other) => other.id === item.sourceId);
      if (!source) throw Error("找不到要复制的工作台。");
      item = { ...item, sourceId: source.sourceId ?? source.id };
    }
  }
  if (
    command.type === "workbench.create" &&
    item.sourceId &&
    item.workflow === undefined
  ) {
    const flow = source
      ? source.workflow
      : presets.get(item.sourceId)?.workflow;
    if (flow) item = { ...item, workflow: structuredClone(flow) };
  }
  const previousMode =
    source?.workflowMode ??
    (!source && item.sourceId
      ? presets.get(item.sourceId)?.workflowMode
      : undefined);
  if (item.workflow?.length && item.workflowMode === undefined && previousMode)
    item = { ...item, workflowMode: previousMode };
  if (!item.workflow?.length && item.workflowMode !== undefined) {
    item = { ...item };
    delete item.workflowMode;
  }
  const saved = completeDefinition(item, source, roles);
  const exampleIssue = workbenchExampleIssue(saved);
  if (exampleIssue) throw Error(exampleIssue);
  const prior = source?.composition?.instructions;
  const limit = Math.max(
    WORKBENCH_LIMITS.instructions,
    prior?.["zh-CN"].length ?? 0,
    prior?.en.length ?? 0,
  );
  if (
    Object.values(saved.composition.instructions).some(
      (text) => text.length > limit,
    )
  )
    throw Error("工作指令过长，请精简后保存。");
  return {
    revision: nextRevision,
    items: existing
      ? current.items.map((other) => (other.id === id ? saved : other))
      : [...current.items, saved],
  };
}

export interface WorkbenchBinding {
  workflow?: WorkbenchWorkflow;
  workflowMode?: WorkflowMode;
  locale?: AppLocale;
  id: string;
  presetId: string;
  title: LocalizedText;
  description: LocalizedText;
  materials: LocalizedText;
  deliverables: LocalizedText;
  exampleTask: LocalizedText;
  sampleMaterials: WorkbenchSampleMaterial[];
  composition: WorkbenchComposition;
}

export function differentTaskWorkbench(
  queued: WorkbenchBinding | null | undefined,
  active: WorkbenchBinding | null | undefined,
): boolean {
  return (
    queued !== undefined &&
    JSON.stringify(queued) !== JSON.stringify(active ?? null)
  );
}

export function isWorkbenchExpert(
  workbench:
    { composition?: Pick<WorkbenchComposition, "experts"> } | null | undefined,
  roleId: string,
) {
  return (
    workbench?.composition?.experts.some(({ id }) => id === roleId) ?? false
  );
}

export const workbenchMemberRemovalReason = "这位专家是当前工作台的固定成员。";

export function assertWorkbenchExpertsAvailable(
  binding: WorkbenchBinding | undefined,
  roles: Roles,
) {
  if (
    binding?.composition.experts.some(
      ({ id }) => !roles.experts.some((role) => role.id === id),
    )
  )
    throw Error("工作台里有一位专家已不可用，请先在工作台中移除或替换。");
}

/** Keep earlier conversation members and include every available expert in the bound workbench. */
export function workbenchMembers(
  members: readonly string[],
  binding: WorkbenchBinding | undefined,
  roles: Roles,
): string[] {
  const available = new Set(roles.experts.map((role) => role.id));
  return [
    ...new Set([
      ...members,
      ...(binding?.composition.experts ?? [])
        .map(({ id }) => id)
        .filter((id) => available.has(id)),
    ]),
  ];
}

type ConversationMembers = {
  expertIds?: string[];
  workbenchInvitedExperts?: string[];
};

export function joinWorkbenchMembers(
  chat: ConversationMembers,
  binding: WorkbenchBinding | undefined,
  roles: Roles,
) {
  const previous = chat.expertIds ?? [];
  const expertIds = workbenchMembers(previous, binding, roles);
  const invited = new Set(
    chat.workbenchInvitedExperts?.filter((id) => previous.includes(id)),
  );
  for (const id of expertIds) if (!previous.includes(id)) invited.add(id);
  return {
    expertIds,
    workbenchInvitedExperts: invited.size ? [...invited] : undefined,
  };
}

export function taskWorkbenchMembers(
  chat: ConversationMembers,
  sent: { expertTools?: Record<string, unknown>; trialExpertIds?: string[] },
) {
  const invited = chat.workbenchInvitedExperts;
  const members = (chat.expertIds ?? []).filter(
    (id) => !invited?.includes(id) || Object.hasOwn(sent.expertTools ?? {}, id),
  );
  return sent.trialExpertIds?.length
    ? [...new Set([...members, ...sent.trialExpertIds])]
    : members;
}

export function selectConversationWorkbench(
  id: string | null,
  locale: AppLocale,
  custom: CustomWorkbenches | undefined,
  roles: Roles,
) {
  if (id === null) return undefined;
  const binding = resolveWorkbenchBinding(id, custom, roles, locale);
  if (!binding) throw Error("这个工作台已无法用于对话，请重新选择。");
  assertWorkbenchExpertsAvailable(binding, roles);
  return { ...binding, locale };
}

/** Resolve a draft against the current catalog. Existing conversations retain the snapshot accepted at send. */
export function resolveWorkbenchBinding(
  id: string,
  custom?: CustomWorkbenches,
  roles?: Roles,
  locale: AppLocale = "zh-CN",
): WorkbenchBinding | undefined {
  const copy = custom?.items.find((item) => item.id === id);
  if (copy) {
    const { composition, sampleMaterials } = completeDefinition(
      copy,
      undefined,
      roles,
    );
    return {
      id,
      presetId: copy.sourceId ?? id,
      title: bothLanguages(copy.title),
      description: bothLanguages(copy.description),
      materials: bothLanguages(copy.materials),
      deliverables: bothLanguages(copy.deliverables),
      exampleTask: bothLanguages(copy.exampleTask),
      composition,
      sampleMaterials,
      ...(copy.workflow?.length
        ? {
            workflow: structuredClone(copy.workflow),
            ...(copy.workflowMode && { workflowMode: copy.workflowMode }),
          }
        : {}),
    };
  }
  const preset = presets.get(id);
  if (!preset?.composition) return undefined;
  return {
    id,
    presetId: preset.id,
    title: preset.title,
    description: preset.description,
    materials: preset.materials,
    deliverables: preset.deliverables,
    exampleTask: preset.exampleTask,
    ...(preset.workflow?.length
      ? {
          workflow: structuredClone(preset.workflow),
          ...(preset.workflowMode && { workflowMode: preset.workflowMode }),
        }
      : {}),
    composition: presetComposition(preset, roles),
    sampleMaterials: structuredClone(
      (preset.sampleMaterials ?? []).map((item) =>
        sampleForLocale(item, locale),
      ),
    ),
  };
}
