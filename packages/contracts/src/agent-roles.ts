import type { AppLocale } from "./language.ts";
import { englishExpertInstructions } from "./expert-instructions.en.ts";
import { z } from "zod";
import { toolDefaultsSchema } from "./tool-settings.ts";
import type { RunView, UserInput } from "./contracts.ts";
import { AGENT_TOOL_IDS, type AgentToolId } from "./ui-services.ts";
import { translateAppText } from "./localization.ts";
import { builtinExpertInstructions } from "./expert-instructions.ts";

export const ASSISTANT_ROLE_ID = "assistant";
export const ASSISTANT_NAME = "SelfMe";
export const agentRoleIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9-]+$/);
// Explicit options belong to one CLI. Omitted fields follow its defaults.
export const roleModelSchema = toolDefaultsSchema.shape.model.refine(
  (value) => value !== "inherit",
);
export const roleTuningSchema = z
  .object({
    effort: toolDefaultsSchema.shape.effort
      .refine((value) => value !== "inherit")
      .optional(),
    speed: toolDefaultsSchema.shape.speed
      .refine((value) => value !== "inherit")
      .optional(),
  })
  .strict();
export type RoleTuning = z.infer<typeof roleTuningSchema>;

/** Snapshot the explicit fields only, so later edits cannot change queued work. */
export function copyRoleTuning(tuning?: RoleTuning): RoleTuning | undefined {
  if (!tuning) return;
  const { effort, speed } = tuning;
  const copy: RoleTuning = {};
  if (effort && effort !== "inherit") copy.effort = effort;
  if (speed && speed !== "inherit") copy.speed = speed;
  return copy.effort || copy.speed ? copy : undefined;
}

const binding = z.enum(["inherit", ...AGENT_TOOL_IDS]);
const builtinExpertId = z.enum([
  "research",
  "implementation",
  "verification",
  "materials",
  "requirements",
  "evaluation",
  "interaction",
  "architecture",
  "diagnosis",
  "review",
  "analysis",
  "documentation",
  "visual-design",
  "creative-planning",
  "workflow-improvement",
]);
export type BuiltinExpertId = z.infer<typeof builtinExpertId>;
export const EXPERT_SUMMARY_LIMIT = 240;
export const EXPERT_INSTRUCTIONS_LIMIT = 8000;
const roleNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value));
export const expertMemberNameSchema = roleNameSchema.refine(
  (name) => !/[@＠\u2028\u2029]/u.test(name),
);
export const expertMemberIdSchema = agentRoleIdSchema.regex(
  /^member-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u,
);
export const expertMembersSchema = z.record(
  agentRoleIdSchema,
  z
    .object({
      expertId: agentRoleIdSchema,
      alias: expertMemberNameSchema.optional(),
      ordinal: z.number().int().min(2).optional(),
    })
    .strict(),
);
export type ExpertMembers = z.infer<typeof expertMembersSchema>;
export type ExpertRoster = {
  expertIds?: readonly string[];
  expertMembers?: ExpertMembers;
};

const editableRoleSchema = z
  .object({
    id: agentRoleIdSchema,
    name: roleNameSchema,
    summary: z.string().trim().min(1).max(EXPERT_SUMMARY_LIMIT).optional(),
    instructions: z.string().trim().max(EXPERT_INSTRUCTIONS_LIMIT),
    tool: binding,
    model: roleModelSchema.optional(),
    tuning: roleTuningSchema.optional(),
  })
  .strict();
const roleSchema = editableRoleSchema.extend({
  builtin: builtinExpertId.optional(),
  // Stable catalog provenance, including when a migrated template has a different role ID.
  sourceRoleId: builtinExpertId.optional(),
  // English name used by old, editable presets before migration to a personal copy.
  legacyAlias: z.string().min(1).optional(),
});
export const expertCreationFields = editableRoleSchema
  .omit({ id: true })
  .extend({
    summary: z.string().trim().min(1).max(EXPERT_SUMMARY_LIMIT),
    instructions: z.string().trim().min(1).max(EXPERT_INSTRUCTIONS_LIMIT),
    tool: binding.default("inherit"),
  });
const rolesSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    catalogVersion: z.number().int().nonnegative().default(1),
    assistantConfigured: z.boolean().default(false),
    expertDefaultTool: binding.default("inherit"),
    expertDefaultModel: roleModelSchema.optional(),
    expertDefaultTuning: roleTuningSchema.optional(),
    assistant: roleSchema,
    experts: z.array(roleSchema),
  })
  .strict();

const storedRoleSchema = roleSchema.extend({
  methodId: z.literal("verification").optional(),
});
const storedRolesSchema = rolesSchema.extend({
  experts: z.array(storedRoleSchema),
});
type StoredRole = z.infer<typeof storedRoleSchema>;

export type AgentRole = z.infer<typeof roleSchema>;
export type AgentRoles = z.infer<typeof rolesSchema>;
export type AgentRoleBinding = AgentRole["tool"];
export type MemberExpert = AgentRole & { member?: ExpertMembers[string] };
export type AgentRoleExecution = Pick<
  MemberExpert,
  | "id"
  | "name"
  | "summary"
  | "instructions"
  | "sourceRoleId"
  | "builtin"
  | "legacyAlias"
  | "member"
> & {
  toolId: AgentToolId;
  model?: string;
  tuning?: RoleTuning;
  workMethod?: string;
};

// Before catalog v4, a copy could combine its own brief with this separate
// method. Preserve the effective instruction of those existing personal copies.
const oldVerificationDuty =
  "独立复验目标和受影响的既有行为，给出实际证据及可重现的问题。";
const oldVerificationMethod = [
  "按当前职责和用户这次的委托工作。问候、介绍或询问做法时直接回应。受托验收时才实际检查。只要求验收时保留原产物，使用隔离的测试材料。",
  "先找出用户拿到成果要完成的事、已约定的条件和要验的版本。沿真实使用入口走一条能决定能否交付的路径。再按风险选可能改变结论的反例或受影响的原有行为。可以开始的先验，关键条件确实缺失时再询问。",
  "软件看实际操作和输出。文档或设计按目标读者的一项任务核对到具体页或段落。数据从来源独立复算一个有区分度的样本。按需使用本轮可用的工具或技能。对照预期与观察，记录可定位的证据。已有测试通过、实现者自述或看过源码，只能支持它们实际覆盖的判断。",
  "先回答能否用于用户说的场景，再给决定性的依据。发现问题时说清最短复现、预期、实际和影响。区分亲自核实、沿用他人的证据以及受条件限制仍未知的部分。说明什么补验会改变结论。遵循本轮要求的交回方式，证据足以回答就收尾。",
].join("\n");

const verificationPreset: AgentRole = {
  id: "verification",
  name: "验收专家",
  builtin: "verification",
  tool: "inherit",
  summary: "准备交付时，帮你查清哪些要求已经做到、还有什么会影响使用。",
  instructions: [
    "先弄清用户拿到这版成果要完成什么、已经约定了哪些要求。用户问做法就直接回答。受托验收时，沿真实使用入口核对。只要求验收时，保留原产物，用隔离的测试材料。",
    "先验最能决定能否交付的那条路径。如果用户没提到的条件可能改变交付判断，挑最关键的一项核实。例如验收筛选导出时，可以用零匹配的数据检查是否意外导出了全部记录。按风险补查受影响的既有行为。",
    "验软件，看实际操作和输出。验文档或设计，从目标读者的一项任务核对到具体位置。验数据，从原始来源独立复算，再读回交付文件比对。按需选用本轮可用的工具和技能。已有测试、他人自述或源码只能支持其实际覆盖的判断。",
    "先告诉用户能否用于约定的场景，再给决定性依据。有文件、页面或记录时，给出用户能打开或定位的位置，并说明预期和实际结果。发现问题时说明最短复现步骤和影响。分清亲自核实与引用的证据。受阻时指出哪一步没验到、补什么才能下结论。简单任务简短回答，证据足够就收尾。",
  ].join("\n\n"),
};

export function isBuiltinExpert(role: Pick<AgentRole, "builtin">) {
  return role.builtin !== undefined;
}

export type RoleIdentity = Pick<
  MemberExpert,
  "id" | "name" | "builtin" | "sourceRoleId" | "legacyAlias" | "member"
>;

export function expertDefinitionId(role: Pick<RoleIdentity, "id" | "member">) {
  return role.member?.expertId ?? role.id;
}

export function expertDefinitionIdentity(role: RoleIdentity): RoleIdentity {
  return { ...role, id: expertDefinitionId(role), member: undefined };
}

export function historicalRoleIdentity(
  role: RoleIdentity,
  catalogRole?: RoleIdentity,
): RoleIdentity {
  // Newer presets always record their origin. An older snapshot with their ID
  // belongs to a personal role that may have been removed before upgrading.
  if (
    role.builtin ||
    role.sourceRoleId ||
    !catalogRole ||
    (catalogRole.builtin && !legacyPresetsById.has(catalogRole.builtin))
  )
    return role;
  return {
    ...role,
    builtin: catalogRole.builtin,
    sourceRoleId: catalogRole.sourceRoleId,
    legacyAlias: role.legacyAlias ?? catalogRole.legacyAlias,
  };
}

export function roleDisplayName(
  role: RoleIdentity,
  translate: (value: string) => string = (value) => value,
  catalog?: readonly AgentRole[],
): string {
  if (role.member?.alias) return role.member.alias;
  const definition = expertDefinitionIdentity(role);
  const identity = historicalRoleIdentity(
    definition,
    catalog?.find((entry) => entry.id === definition.id),
  );
  const name = definitionDisplayName(identity, translate);
  return role.member?.ordinal ? `${name} ${role.member.ordinal}` : name;
}

function definitionDisplayName(
  role: RoleIdentity,
  translate: (value: string) => string,
) {
  if (isCustomExpert(role)) return role.name;
  const suffix = role.builtin && role.name.match(/^(.+)（内置(?: (\d+))?）$/u);
  if (suffix) {
    const caption = translate(suffix[2] ? "{0}（内置 {1}）" : "{0}（内置）");
    return caption
      .replace("{0}", translate(suffix[1]))
      .replace("{1}", suffix[2] ?? "");
  }
  return translate(role.name);
}

export function expertInstructions(
  role: Pick<AgentRole, "builtin" | "instructions">,
  locale: AppLocale,
) {
  return locale === "en" && role.builtin
    ? englishExpertInstructions[role.builtin]
    : role.instructions;
}

export function expertCardSummary(
  role: Pick<AgentRole, "summary" | "instructions">,
) {
  return role.summary ?? role.instructions;
}

export const roleMentionSchema = z
  .object({
    roleId: agentRoleIdSchema,
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .strict();
export type RoleMention = z.infer<typeof roleMentionSchema>;
export type MessageAddress = {
  roleMentions?: readonly RoleMention[];
  expertRoleId?: string;
};

export function mentionedRoleIds(address: MessageAddress): string[] {
  if (address.roleMentions)
    return [...new Set(address.roleMentions.map((mention) => mention.roleId))];
  return address.expertRoleId ? [address.expertRoleId] : [];
}

export function addressedExpertIds(address: MessageAddress): string[] {
  return mentionedRoleIds(address).filter((id) => id !== ASSISTANT_ROLE_ID);
}

export function recentMentionedExpertIds(
  runs: readonly Pick<RunView, "id" | "conversationId" | "agent" | "inputs">[],
  conversationId?: string | null,
): string[] {
  if (!conversationId) return [];
  const messages: UserInput[] = [];
  for (const run of runs) {
    if (run.agent || (run.conversationId ?? run.id) !== conversationId)
      continue;
    for (const input of run.inputs) {
      // The run's recipient may be inherited even when the user didn't mention anyone.
      if (input.delivery === "delivered" && input.roleMentions?.length)
        messages.push(input);
    }
  }
  messages.sort(
    (a, b) =>
      Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
      b.revision - a.revision ||
      a.id.localeCompare(b.id),
  );
  return [...new Set(messages.flatMap(addressedExpertIds))];
}

export function addressedExpertId(address: MessageAddress): string | undefined {
  const ids = mentionedRoleIds(address);
  return ids.length === 1 && ids[0] !== ASSISTANT_ROLE_ID ? ids[0] : undefined;
}

export function validateRoleMentions(text: string, address: MessageAddress) {
  let previousEnd = 0;
  for (const { start, end } of address.roleMentions ?? []) {
    if (
      start < previousEnd ||
      end <= start + 1 ||
      end > text.length ||
      !/[@＠]/u.test(text[start] ?? "")
    )
      throw Error("消息里的提及位置已变化，请重新发送。");
    previousEnd = end;
  }
}

function preset(
  id: Exclude<BuiltinExpertId, "verification">,
  name: string,
  summary: string,
): AgentRole {
  return {
    id,
    builtin: id,
    name,
    summary,
    instructions: builtinExpertInstructions[id],
    tool: "inherit",
  };
}

const extraPresets = (
  [
    [
      "materials",
      "资料整理专家",
      "整理用户提供的资料与出处，标清要点、缺失和待更新内容。",
    ],
    [
      "requirements",
      "需求专家",
      "从用户目标整理需求、约束和验收条件，找出尚待确认的取舍。",
    ],
    [
      "evaluation",
      "方案评估专家",
      "核对方案的依据、成本和局限，比较现实可选的路径。",
    ],
    [
      "interaction",
      "交互设计专家",
      "梳理关键使用路径与反馈，提供可操作的界面或交互建议。",
    ],
    [
      "architecture",
      "架构专家",
      "理解系统边界、数据流和依赖，给出有依据的架构方案。",
    ],
    [
      "diagnosis",
      "排障专家",
      "定位故障、复现异常并核对原因，交回可验证的诊断。",
    ],
    [
      "review",
      "代码审查专家",
      "检查具体变更的行为、风险和遗漏，按影响给出可核查的问题。",
    ],
    [
      "analysis",
      "数据分析专家",
      "核对数据含义与质量，交回可复算的分析和适用范围。",
    ],
    [
      "documentation",
      "文档专家",
      "用清晰的说明、示例和实际事实帮助目标读者完成任务。",
    ],
  ] as const
).map(([id, name, summary]) => preset(id, name, summary));

const legacyPresets: readonly AgentRole[] = [
  preset(
    "research",
    "调研专家",
    "查明现状、限制和可行办法，给出可追查的来源与不确定之处。",
  ),
  preset(
    "implementation",
    "实现专家",
    "按已确认的要求交付改动，记录实际变化和需要复验的行为。",
  ),
  verificationPreset,
  ...extraPresets,
];
const legacyPresetsById = new Map(legacyPresets.map((role) => [role.id, role]));
const catalogV6Presets = [
  preset(
    "visual-design",
    "视觉设计专家",
    "打磨图标、配色和版面层级，交回可对照的视觉稿或具体改法。",
  ),
  preset(
    "creative-planning",
    "创意策划专家",
    "把还没成形的想法发展成不同构想，选出值得做的一种并细化到能上手。",
  ),
  preset(
    "workflow-improvement",
    "流程优化专家",
    "找出重复工作里的等待、返工和交接问题，给出下一轮就能试的改法。",
  ),
];
const defaultExperts = [...legacyPresets, ...catalogV6Presets];
const presetsById = new Map(defaultExperts.map((role) => [role.id, role]));

export function builtinExpertName(id: BuiltinExpertId): string {
  return presetsById.get(id)!.name;
}

export function isCustomExpert(
  role: Pick<AgentRole, "id" | "builtin" | "sourceRoleId">,
): boolean {
  return (
    role.id !== ASSISTANT_ROLE_ID &&
    !isBuiltinExpert(role) &&
    (role.sourceRoleId !== undefined || !legacyPresetsById.has(role.id))
  );
}

function normalizedRoleName(name: string) {
  return name.normalize("NFKC").toLowerCase();
}

export function roleNameAliases(role: RoleIdentity): string[] {
  if (role.member?.alias) return [role.member.alias];
  const names = [
    roleDisplayName(role),
    roleDisplayName(role, (name) => translateAppText(name, "en")),
  ];
  if (role.legacyAlias)
    names.push(
      role.member?.ordinal
        ? `${role.legacyAlias} ${role.member.ordinal}`
        : role.legacyAlias,
    );
  return [...new Set(names)];
}

function roleNames(role: RoleIdentity): string[] {
  return roleNameAliases(role).map(normalizedRoleName);
}

function legacySummary(role: Pick<AgentRole, "instructions" | "name">): string {
  const firstLine = role.instructions.split(/[\r\n]/, 1)[0].trim() || role.name;
  // A truncated preview must not end with half of a surrogate pair.
  return firstLine.length > EXPERT_SUMMARY_LIMIT
    ? firstLine
        .slice(0, EXPERT_SUMMARY_LIMIT - 1)
        .replace(/[\uD800-\uDBFF]$/, "")
        .trimEnd() + "…"
    : firstLine;
}

/** Replace the whole binding so changing or unpinning a CLI clears its options. */
function withRoleBinding(
  role: AgentRole,
  { tool, model, tuning }: Pick<AgentRole, "tool" | "model" | "tuning"> = role,
): AgentRole {
  const updated = { ...role, tool };
  if (tool !== "inherit" && model) updated.model = model;
  else delete updated.model;
  const options = tool !== "inherit" && copyRoleTuning(tuning);
  if (options) updated.tuning = options;
  else delete updated.tuning;
  return updated;
}

function upgradeExperts(stored: StoredRole[], version: number): AgentRole[] {
  const presetsToAppend: AgentRole[] = [];
  const experts = stored.map(({ methodId, ...role }): AgentRole => {
    if (role.builtin)
      return withRoleBinding(
        { ...presetsById.get(role.builtin)!, id: role.id, name: role.name },
        role,
      );
    const preset =
      !role.sourceRoleId && version < 5
        ? legacyPresetsById.get(role.id)
        : undefined;
    if (preset) {
      const oldDuty =
        preset.builtin === "verification"
          ? oldVerificationDuty
          : preset.summary;
      if (
        role.name === preset.name &&
        role.instructions === oldDuty &&
        (!role.summary || role.summary === preset.summary)
      )
        return withRoleBinding(preset, role);

      // Existing conversations and mentions keep this ID, including ones that
      // previously addressed it by its localized English name.
      presetsToAppend.push(preset);
      role.sourceRoleId = preset.builtin;
      const previousEnglishName = translateAppText(role.name, "en");
      if (previousEnglishName !== role.name)
        role.legacyAlias = previousEnglishName;
      if (version < 3 && preset.builtin === "verification")
        methodId = "verification";
    }
    return {
      ...role,
      summary: role.summary ?? legacySummary(role),
      instructions:
        version < 4 &&
        role.sourceRoleId === "verification" &&
        methodId === "verification"
          ? role.instructions + "\n\n" + oldVerificationMethod
          : role.instructions,
    };
  });
  if (version < 6) presetsToAppend.push(...catalogV6Presets);
  if (!presetsToAppend.length) return experts;
  const ids = new Set(experts.map((role) => role.id));
  const names = new Set(experts.flatMap(roleNames));
  for (const preset of presetsToAppend) {
    if (experts.some((role) => role.builtin === preset.builtin)) continue;
    const baseId = `selfme-${preset.id}`;
    let id = ids.has(preset.id) ? baseId : preset.id;
    for (let n = 2; ids.has(id); n++) id = `${baseId}-${n}`;
    let name = preset.name;
    for (
      let n = 1;
      roleNames({ ...preset, name }).some((alias) => names.has(alias));
      n++
    )
      name = n === 1 ? `${preset.name}（内置）` : `${preset.name}（内置 ${n}）`;
    const original = { ...preset, id, name };
    experts.push(original);
    ids.add(id);
    for (const alias of roleNames(original)) names.add(alias);
  }
  return experts;
}

export function agentRoles(value: unknown): AgentRoles {
  const saved = storedRolesSchema.safeParse(value);
  if (saved.success && saved.data.assistant.id === ASSISTANT_ROLE_ID) {
    const current = saved.data;
    const experts =
      current.catalogVersion < 2
        ? [
            ...current.experts,
            ...extraPresets.filter(
              (preset) =>
                !current.experts.some(
                  (role) =>
                    role.id === preset.id ||
                    normalizedRoleName(role.name) ===
                      normalizedRoleName(preset.name),
                ),
            ),
          ]
        : current.experts;
    return {
      ...current,
      assistant: { ...current.assistant, name: ASSISTANT_NAME },
      catalogVersion: Math.max(current.catalogVersion, 6),
      experts: upgradeExperts(experts, current.catalogVersion),
    };
  }
  return {
    revision: 0,
    catalogVersion: 6,
    assistantConfigured: false,
    expertDefaultTool: "inherit",
    assistant: {
      id: ASSISTANT_ROLE_ID,
      name: ASSISTANT_NAME,
      instructions: "",
      tool: "inherit",
    },
    experts: defaultExperts.map((role) => ({ ...role })),
  };
}

export function expertDefaultTool(
  roles: AgentRoles,
  selfmeTool: AgentToolId,
): AgentToolId {
  return roles.expertDefaultTool === "inherit"
    ? selfmeTool
    : roles.expertDefaultTool;
}

// Older releases stored a shared default plus an optional SelfMe-only override.
// A deliberately pinned override stays independent even if both values were equal.
export function migrateRoleToolDefaults(
  rawRoles: unknown,
  selectedTool: AgentToolId,
) {
  const roles = agentRoles(rawRoles);
  if (roles.assistant.tool === "inherit")
    return { roles, selectedTool, migrated: false };
  return {
    migrated: true,
    selectedTool: roles.assistant.tool,
    roles: {
      ...roles,
      assistant: { ...roles.assistant, tool: "inherit" as const },
      expertDefaultTool: expertDefaultTool(roles, selectedTool),
    },
  };
}

export function resolveAgentRole(
  role: MemberExpert,
  defaultTool: AgentToolId,
): AgentRoleExecution {
  return {
    id: role.id,
    name: role.id === ASSISTANT_ROLE_ID ? ASSISTANT_NAME : role.name,
    instructions: role.instructions,
    ...(role.summary ? { summary: role.summary } : {}),
    toolId: role.tool === "inherit" ? defaultTool : role.tool,
    ...(role.builtin ? { builtin: role.builtin } : {}),
    ...(role.sourceRoleId ? { sourceRoleId: role.sourceRoleId } : {}),
    ...(role.legacyAlias ? { legacyAlias: role.legacyAlias } : {}),
    ...(role.member ? { member: { ...role.member } } : {}),
  };
}

export function expertDefaultModel(roles: AgentRoles) {
  return roles.expertDefaultTool === "inherit"
    ? roles.assistant.model
    : roles.expertDefaultModel;
}

export function expertDefaultTuning(roles: AgentRoles) {
  return roles.expertDefaultTool === "inherit"
    ? roles.assistant.tuning
    : roles.expertDefaultTuning;
}

export function conversationExpertRole(
  roles: AgentRoles,
  selfmeTool: AgentToolId,
  expert: MemberExpert,
  overrides?: Record<string, AgentToolId>,
  locale: AppLocale = "zh-CN",
  models?: Record<string, string>,
  expertTuningOverrides?: Record<string, RoleTuning>,
): AgentRoleExecution {
  const resolved = resolveAgentRole(
    expert,
    expertDefaultTool(roles, selfmeTool),
  );
  if (expert.builtin && locale === "en") {
    resolved.instructions = expertInstructions(expert, locale);
    resolved.summary = translateAppText(expertCardSummary(expert), locale);
  }
  const pinned = overrides && Object.hasOwn(overrides, expert.id);
  const model = pinned
    ? models?.[expert.id]
    : expert.tool === "inherit"
      ? expertDefaultModel(roles)
      : expert.model;
  const tuning = copyRoleTuning(
    pinned
      ? expertTuningOverrides?.[expert.id]
      : expert.tool === "inherit"
        ? expertDefaultTuning(roles)
        : expert.tuning,
  );
  if (pinned) resolved.toolId = overrides[expert.id];
  if (model) resolved.model = model;
  if (tuning) resolved.tuning = tuning;
  return resolved;
}

export function directExpertId(run: {
  role?: AgentRoleExecution;
  agent?: unknown;
}): string | undefined {
  return !run.agent && run.role?.id !== ASSISTANT_ROLE_ID
    ? run.role?.id
    : undefined;
}

export function matchesMessageRecipient(
  run: Parameters<typeof directExpertId>[0] & {
    expertTeam?: { roles: AgentRoleExecution[] };
  },
  address: MessageAddress,
): boolean {
  const direct = addressedExpertId(address),
    previous = directExpertId(run);
  if (direct || previous) return direct === previous;
  const requested = addressedExpertIds(address);
  const team = run.expertTeam?.roles ?? [];
  return (
    !requested.length ||
    (requested.length === team.length &&
      team.every((role) => requested.includes(role.id)))
  );
}

export function joinedConversationExperts(
  roster: ExpertRoster,
  experts: readonly AgentRole[],
): MemberExpert[] {
  return (roster.expertIds ?? []).flatMap((id) => {
    const member = roster.expertMembers?.[id];
    const expert = experts.find(
      (entry) => entry.id === (member?.expertId ?? id),
    );
    return expert ? [member ? { ...expert, id, member } : expert] : [];
  });
}

export function conversationExpertChoices(
  roster: ExpertRoster,
  experts: readonly AgentRole[],
): MemberExpert[] {
  const joined = joinedConversationExperts(roster, experts);
  const definitions = new Set(joined.map(expertDefinitionId));
  return [
    ...joined,
    ...experts.filter((expert) => !definitions.has(expert.id)),
  ];
}

export function getJoinedExpert(
  roles: AgentRoles,
  roster: ExpertRoster,
  id: string,
): MemberExpert {
  if (!roster.expertIds?.includes(id))
    throw Error("请先把这位专家添加到当前对话。");
  const [role] = joinedConversationExperts(
    { ...roster, expertIds: [id] },
    roles.experts,
  );
  if (!role) throw Error("这位专家已不存在。");
  return role;
}

export function expertIdsForDefinition(roster: ExpertRoster, expertId: string) {
  return (roster.expertIds ?? []).filter(
    (id) => (roster.expertMembers?.[id]?.expertId ?? id) === expertId,
  );
}

export function filterExpertMembers(
  members: ExpertMembers | undefined,
  ids: readonly string[],
) {
  const entries = Object.entries(members ?? {}).filter(([id]) =>
    ids.includes(id),
  );
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function assertExpertMemberName(
  roles: AgentRoles,
  roster: ExpertRoster,
  renamed: MemberExpert,
) {
  const names = roleNames(renamed);
  const candidates = [
    roles.assistant,
    ...joinedConversationExperts(roster, roles.experts).filter(
      (expert) => expert.id !== renamed.id,
    ),
  ];
  if (
    candidates.some((expert) =>
      roleNames(expert).some((name) => names.includes(name)),
    )
  )
    throw Error("对话里已有相同称呼，请换一个。");
}

export function validateExpertRoster(roles: AgentRoles, roster: ExpertRoster) {
  for (const [id, member] of Object.entries(roster.expertMembers ?? {})) {
    const primary = id === member.expertId;
    if (
      !roster.expertIds?.includes(id) ||
      (primary
        ? member.ordinal !== undefined
        : !member.ordinal ||
          !expertMemberIdSchema.safeParse(id).success ||
          roles.experts.some((expert) => expert.id === id))
    )
      throw Error("对话里的专家信息已变化，请重新选择。");
  }
  for (const id of roster.expertIds ?? []) {
    const expert = getJoinedExpert(roles, roster, id);
    if (expert.member) assertExpertMemberName(roles, roster, expert);
  }
}

export function addAnotherExpert(
  roles: AgentRoles,
  roster: ExpertRoster,
  expertId: string,
  memberId: string,
) {
  const source = roles.experts.find((expert) => expert.id === expertId);
  const existing = expertIdsForDefinition(roster, expertId);
  if (!source || !existing.length)
    throw Error("请先把这位专家添加到当前对话。");
  if (existing.includes(memberId)) return null;
  if (
    roster.expertIds?.includes(memberId) ||
    roles.experts.some((expert) => expert.id === memberId) ||
    !expertMemberIdSchema.safeParse(memberId).success
  )
    throw Error("对话里的专家信息已变化，请重新选择。");

  const names = new Set(
    joinedConversationExperts(roster, roles.experts).flatMap(roleNames),
  );
  const ordinals = new Set(
    existing.map((id) => roster.expertMembers?.[id]?.ordinal),
  );
  let ordinal = 2;
  while (
    ordinals.has(ordinal) ||
    roleNames({ ...source, member: { expertId, ordinal } }).some((name) =>
      names.has(name),
    )
  )
    ordinal++;
  return {
    expertIds: [...(roster.expertIds ?? []), memberId],
    expertMembers: {
      ...roster.expertMembers,
      [memberId]: { expertId, ordinal },
    },
  };
}

export function renameExpertMember(
  roles: AgentRoles,
  roster: ExpertRoster,
  memberId: string,
  alias: string | null,
) {
  const expert = getJoinedExpert(roles, roster, memberId);
  const name = alias === null ? undefined : expertMemberNameSchema.parse(alias);
  const member = {
    expertId: expertDefinitionId(expert),
    ordinal: expert.member?.ordinal,
    alias: name,
  };
  assertExpertMemberName(roles, roster, { ...expert, member });
  const members = { ...roster.expertMembers };
  if (name || member.ordinal) members[memberId] = member;
  else delete members[memberId];
  return Object.keys(members).length ? members : undefined;
}

export function namedExperts(
  experts: readonly MemberExpert[],
  text: string,
  beginningOnly = false,
): MemberExpert[] {
  const source = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[\s\p{P}]+/u, "");
  const hits: { id: string; start: number; end: number }[] = [];
  for (const expert of experts) {
    for (const name of roleNames(expert)) {
      if (!name) continue;
      for (
        let start = source.indexOf(name);
        start >= 0;
        start = source.indexOf(name, start + name.length)
      ) {
        if (beginningOnly && start !== 0) break;
        const end = start + name.length;
        if (
          /[^\x00-\x7f]/u.test(name) ||
          (!/[a-z0-9_]/.test(source[start - 1] ?? "") &&
            !/[a-z0-9_]/.test(source[end] ?? ""))
        )
          hits.push({ id: expert.id, start, end });
        if (beginningOnly) break;
      }
    }
  }
  // A copy may contain the template's full name. Each written mention should
  // count once; keep exact alias ties ambiguous so callers can request an ID.
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const matched = new Set<string>();
  let lastStart = -1,
    lastEnd = 0;
  for (const hit of hits) {
    if (hit.start < lastEnd && (hit.start !== lastStart || hit.end !== lastEnd))
      continue;
    matched.add(hit.id);
    lastStart = hit.start;
    lastEnd = hit.end;
  }
  return experts.filter(({ id }) => matched.has(id));
}

export const agentRoleCommands = [
  z
    .object({
      type: z.literal("role.expert-default"),
      expectedRevision: z.number().int().nonnegative(),
      tool: binding,
      model: roleModelSchema.optional(),
      tuning: roleTuningSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("role.clone"),
      expectedRevision: z.number().int().nonnegative(),
      sourceRoleId: agentRoleIdSchema,
      role: editableRoleSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("role.save"),
      expectedRevision: z.number().int().nonnegative(),
      role: roleSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("role.remove"),
      expectedRevision: z.number().int().nonnegative(),
      roleId: agentRoleIdSchema,
    })
    .strict(),
] as const;

export function changeAgentRoles(
  current: AgentRoles,
  command: z.infer<(typeof agentRoleCommands)[number]>,
): AgentRoles {
  if (command.expectedRevision !== current.revision)
    throw Error("角色配置已经变化，请重新打开后再编辑。");
  const revision = current.revision + 1;
  if (command.type === "role.expert-default")
    return {
      ...current,
      revision,
      expertDefaultTool: command.tool,
      expertDefaultModel:
        command.tool === "inherit" ? undefined : command.model,
      expertDefaultTuning:
        command.tool === "inherit" ? undefined : copyRoleTuning(command.tuning),
    };
  const roleId =
    command.type === "role.remove" ? command.roleId : command.role.id;
  const existing = current.experts.find((role) => role.id === roleId);
  if (existing && isBuiltinExpert(existing)) {
    if (
      command.type !== "role.save" ||
      command.role.name !== existing.name ||
      command.role.summary !== existing.summary ||
      command.role.instructions !== existing.instructions ||
      command.role.builtin !== existing.builtin ||
      command.role.sourceRoleId !== existing.sourceRoleId ||
      command.role.legacyAlias !== existing.legacyAlias
    )
      throw Error("内置专家受保护，可以创建副本后调整。");
    return {
      ...current,
      revision,
      experts: current.experts.map((expert) =>
        expert.id === existing.id
          ? withRoleBinding(expert, command.role)
          : expert,
      ),
    };
  }
  if (command.type === "role.remove") {
    if (!existing) throw Error("这位专家已不存在。");
    return {
      ...current,
      revision,
      experts: current.experts.filter((role) => role.id !== command.roleId),
    };
  }
  let role = withRoleBinding(command.role);
  if (command.type === "role.clone") {
    const source = current.experts.find(
      (expert) => expert.id === command.sourceRoleId,
    );
    const origin = source?.builtin ?? source?.sourceRoleId;
    if (!origin) throw Error("找不到可复制的专家。");
    if (existing || role.id === ASSISTANT_ROLE_ID || presetsById.has(role.id))
      throw Error("专家标识已被使用，请重新创建副本。");
    const { id, name, summary, instructions, tool, model, tuning } = role;
    role = {
      id,
      name,
      summary,
      instructions,
      tool,
      ...(model && { model }),
      ...(tuning && { tuning }),
      sourceRoleId: origin,
    };
  } else {
    if (
      role.builtin ||
      (role.sourceRoleId && role.sourceRoleId !== existing?.sourceRoleId) ||
      (role.legacyAlias !== undefined &&
        role.legacyAlias !== existing?.legacyAlias) ||
      (!existing && presetsById.has(role.id))
    )
      throw Error("专家来源无效，请重新打开后再编辑。");
    if (existing?.sourceRoleId) {
      const { legacyAlias, ...edited } = role;
      role = { ...edited, sourceRoleId: existing.sourceRoleId };
      if (existing.legacyAlias && existing.name === role.name)
        role.legacyAlias = existing.legacyAlias;
    }
  }
  if (role.id === ASSISTANT_ROLE_ID)
    return {
      ...current,
      revision,
      assistantConfigured: true,
      assistant: withRoleBinding(current.assistant, role),
    };
  if (!role.instructions.trim()) throw Error("请填写工作指令。");
  if (!role.summary?.trim()) {
    if (role.sourceRoleId || role.summary !== undefined)
      throw Error("请填写专家职责。");
    // Older role.save callers supplied only a duty. Keep a separately edited
    // introduction when such a caller updates the instructions or CLI.
    role = { ...role, summary: existing?.summary ?? legacySummary(role) };
  }
  const aliases = roleNames(role);
  if (
    [current.assistant, ...current.experts].some((candidate) => {
      if (candidate.id === role.id) return false;
      return roleNames(candidate).some((alias) => aliases.includes(alias));
    })
  )
    throw Error("已有相同名称，请换一个名称。");
  return {
    ...current,
    revision,
    experts: existing
      ? current.experts.map((expert) => (expert.id === role.id ? role : expert))
      : [...current.experts, role],
  };
}

export function changeRoleToolDefaults(
  current: AgentRoles,
  selectedTool: AgentToolId,
  command: z.infer<(typeof agentRoleCommands)[number]>,
  validate?: (tool: AgentToolId, model?: string, tuning?: RoleTuning) => void,
) {
  const roles = changeAgentRoles(current, command);
  // Settings, expert profiles and saved drafts share this boundary. Renaming
  // an expert must remain possible even when a provider retired its model.
  if (validate && command.type !== "role.remove") {
    const selection =
      command.type === "role.expert-default" ? command : command.role;
    if (selection.tool !== "inherit" && (selection.model || selection.tuning)) {
      const previous =
        command.type === "role.expert-default"
          ? {
              tool: current.expertDefaultTool,
              model: current.expertDefaultModel,
              tuning: current.expertDefaultTuning,
            }
          : command.role.id === ASSISTANT_ROLE_ID
            ? { ...current.assistant, tool: selectedTool }
            : current.experts.find((r) => r.id === command.role.id);
      if (
        previous?.tool !== selection.tool ||
        previous.model !== selection.model ||
        previous.tuning?.effort !== selection.tuning?.effort ||
        previous.tuning?.speed !== selection.tuning?.speed
      )
        validate(selection.tool, selection.model, selection.tuning);
    }
  }
  // Accept an older client's SelfMe-only command without persisting a second
  // source for the assistant default in the new catalog.
  if (command.type === "role.save" && command.role.id === ASSISTANT_ROLE_ID) {
    // Editing options of the current default must not pin experts
    // which follow SelfMe. Keep the legacy migration for a CLI change.
    if (command.role.tool === selectedTool)
      return {
        selectedTool,
        roles: {
          ...roles,
          assistant: { ...roles.assistant, tool: "inherit" as const },
        },
      };
    if (command.role.tool === "inherit")
      return {
        selectedTool: expertDefaultTool(current, selectedTool),
        roles: { ...roles, expertDefaultTool: "inherit" as const },
      };
    return migrateRoleToolDefaults(roles, selectedTool);
  }
  return { roles, selectedTool };
}
