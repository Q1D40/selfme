import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  CREATION_TOOL_NAME,
  availableCreationCopyName,
  availableMemberDrafts,
  selectedMemberDrafts,
  resolveMemberDrafts,
  verifyMemberReview,
  creationLabels,
  creationSaveLabel,
  type ReviewedMember,
  creationAssetLimit,
  creationContentSchema,
  creationCopySlug,
  creationFileLimit,
  creationForms,
  creationMethodFile,
  creationPurpose,
  creationTitle,
  creationToolCall,
  creationWithName,
  currentCreationDraft,
  pluginManifest,
  portableCreationPath,
  type CreationContent,
  type CreationDraftDetail,
  type CreationDraftSummary,
  type CreationFileInput,
  type CreationSkillFile,
  type PluginManifestMember,
  type ReviewedCreationSkill,
} from "../../contracts/src/creation-drafts.ts";
import { translateAppText } from "../../contracts/src/localization.ts";
import type { AppLocale } from "../../contracts/src/language.ts";
import { capabilityNameKey } from "../../contracts/src/capabilities.ts";
import {
  EXPERT_INSTRUCTIONS_LIMIT,
  roleNameAliases,
} from "../../contracts/src/agent-roles.ts";
import { builtinWorkbenches } from "../../contracts/src/professional-workbench-catalog.ts";
import {
  WORKBENCH_LIMITS,
  workbenchMembersSchema,
  workbenchNameKey,
  workbenchSampleMaterialKey,
} from "../../contracts/src/workbenches.ts";
import {
  workbenchExampleIssue,
  workbenchExampleText,
} from "../../contracts/src/workbench-example.ts";
import {
  preparedSampleFilesGuide,
  prepareSamples,
  proposedSampleFiles,
  withSampleFiles,
  type PreparedSample,
} from "./workbench-example-files.ts";
import {
  capabilitySkillFile,
  splitSkillFile,
} from "../../contracts/src/skill-file.ts";
import type { Run } from "../../contracts/src/contracts.ts";
import type { CapabilityService } from "./capabilities.ts";
import type { Store } from "./store.ts";
import { workflowFile, workflowPath } from "./workflow-evidence.ts";
import { resourceBinaryMime } from "../../contracts/src/resource-preview.ts";
import { skillPackageLinks } from "../../contracts/src/skill-package-links.ts";
import {
  previewPluginFiles,
  previewReferencedSkill,
  type AuthoredPackageFile,
  type CapabilityEditor,
  type DraftPackage,
} from "./capability-editor.ts";

export const CREATION_TOOL = {
  type: "function",
  name: CREATION_TOOL_NAME,
  description:
    "Prepare an editable SelfMe skill, plugin, expert, or workbench explicitly requested by the user. Read the intended draft before revising it. If saved, read returns the current catalog content and sourceVersion. Stage with its id, revision and sourceVersion to propose an update to the same entry; set mode=copy only when the user asks for a separate copy. Stage without an id only for a new entry. Preserve unchanged fields, files, and plugin version, then use the returned draft id and exact previewFiles paths to review. Adding skills/experts to a workbench means editing its composition. Use format(workbench) for existing IDs, then stage a patch on that workbench. Only create standalone members if requested or necessary. A revision has a distinct draft ID but updates the same catalog entry on confirmation. Follow the returned ui actions. Questions about possibilities call for discussion.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: {
        type: "string",
        enum: ["format", "list", "read", "file", "stage"],
      },
      kind: {
        type: "string",
        enum: ["skill", "plugin", "expert", "workbench"],
        description:
          "Required for format. If provided elsewhere it must match the draft.",
      },
      id: {
        type: "string",
        description:
          "Draft ID returned by stage or list. Required for read and when revising a draft. Include it for file when the target is not the sole draft staged in this turn. Omit for a new stage.",
      },
      expertId: {
        type: "string",
        description:
          "For read only. Include the full instructions of this selected workbench expert when omitted from compositionStatus.",
      },
      revision: {
        type: "integer",
        description:
          "Latest revision, required when revising an existing draft.",
      },
      sourceVersion: {
        type: "string",
        description:
          "When staging a revision or copy of a saved draft, pass the catalog sourceVersion returned by read. Use it when reading files from that version as well.",
      },
      mode: {
        type: "string",
        enum: ["copy", "update"],
        description:
          "Set copy only when the user explicitly requests a separate copy. Omit to revise the selected draft or saved entry.",
      },
      path: {
        type: "string",
        description: "Relative path from the draft's file list.",
      },
      draft: {
        type: "string",
        description:
          "For stage serialize {kind, ...fields} once. Workbench examples must run as supplied. Include the actual fictional source in exampleTask or provide workbench.sampleFiles per format. To append members without changing anything else use {kind: workbench, workbench: {addSkills: [skillId], addExperts: [expertId]}} with the workbench draft id and revision.",
      },
    },
  },
};

type Asset = AuthoredPackageFile;
type SkillCopy = {
  folder: string;
  files: Asset[];
  name?: string;
  originId?: string;
};
type DraftData = {
  content: CreationContent;
  assets: Asset[];
  skills: Record<string, SkillCopy>;
  bundledAssets?: Record<string, Asset[]>;
  method?: DraftPackage;
  sourceVersion?: string;
  saveRequest?: string;
  stageRequest?: string;
};
type Stored = { summary: CreationDraftSummary; data: DraftData };
type Target = NonNullable<CreationDraftSummary["target"]>;
type Owner = {
  locale?: AppLocale;
  id: string;
  cwd: string;
  attachment(file: string): Promise<string | undefined>;
  current?(): void;
  verify?(
    content: CreationContent,
    target?: Target,
    prepared?: PreparedSample[],
  ): void;
};

const manuscript = "SKILL.md";
const manifest = "selfme-plugin.json";
const stale = "草稿已更新，请重新打开后再编辑。";
const catalogChanged =
  "原条目已有修改。草稿已保留，请基于目录中的最新内容继续修改。";
const catalogRemoved = "原条目已移除。可以从当前草稿创建副本。";
const duplicateName = "已有相同名称，请换一个名称。";
const changedSkill = "技能文件已更新，请重新展开技能查看。";
const maximumAssets = "草稿文件太多或超过 8 MB，请精简后重试。";
const asset = (
  path: string,
  bytes: string | Buffer,
  executable = false,
): Asset => ({
  path,
  base64: Buffer.from(bytes).toString("base64"),
  ...(executable && { executable: true }),
});
const fileSize = (file: Asset) => Buffer.byteLength(file.base64, "base64");
const storageKey = (value: string) => value.normalize("NFC").toLowerCase();
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const skillFingerprint = (skill: SkillCopy) =>
  createHash("sha256").update(JSON.stringify(skill)).digest("hex");

function checkFiles(files: Asset[]) {
  if (
    files.length > creationFileLimit ||
    files.reduce((size, file) => size + fileSize(file), 0) > creationAssetLimit
  )
    throw Error(maximumAssets);
  const paths = files.map(({ path }) => storageKey(path));
  if (
    new Set(paths).size !== paths.length ||
    paths.some((one) => paths.some((other) => other.startsWith(one + "/")))
  )
    throw Error("草稿文件路径冲突，请检查有无同名文件或文件夹。");
  if (files.some((file) => !portableCreationPath(file.path)))
    throw Error("草稿含无法跨平台保存的文件名。");
  if (
    files.some(
      (file) => !resourceBinaryMime(file.path) && fileSize(file) > 128 * 1024,
    )
  )
    throw Error("草稿的文本资源超过 128 KB，请精简或拆成几份文件。");
}

function decodeText(file: Asset) {
  try {
    const value = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(file.base64, "base64"),
    );
    return value.includes("\0") ? undefined : value;
  } catch {
    return undefined;
  }
}

function previewAsset(file: Asset) {
  const bytes = fileSize(file);
  return { bytes, ...(bytes <= 128 * 1024 && { text: decodeText(file) }) };
}

function verifySkillLinks(files: Asset[], packageFiles = files) {
  const paths = packageFiles.map((file) => storageKey(file.path));
  for (const file of files.filter((item) =>
    item.path.toLowerCase().endsWith(".md"),
  )) {
    for (const link of skillPackageLinks(decodeText(file) ?? "")) {
      const target = storageKey(
        path.posix.normalize(
          path.posix.join(path.posix.dirname(file.path), link),
        ),
      );
      if (
        paths.includes(target) ||
        paths.some((item) => item.startsWith(target.replace(/\/$/, "") + "/"))
      )
        continue;
      throw Error(`技能缺少包内资源（${link}）。`);
    }
  }
}

function packageFiles(data: DraftData): Asset[] {
  if (data.method) return data.method.files;
  const content = data.content;
  if (content.kind === "skill")
    return [asset(manuscript, creationMethodFile(content)), ...data.assets];
  if (content.kind !== "plugin") return [];
  const copied: Asset[] = [];
  // Old drafts retain the exact files that were captured when they were staged.
  const members: PluginManifestMember[] = content.skillIds.flatMap(
    (id, index) => {
      if (!Object.hasOwn(data.skills, id)) return [];
      const selected = data.skills[id];
      const root = `methods/${index + 1}`;
      const prefix = selected.folder === "." ? "" : selected.folder + "/";
      const assets: string[] = [];
      for (const file of selected.files) {
        const relative = root + "/" + file.path;
        copied.push({ ...file, path: relative });
        if (!file.path.startsWith(prefix)) assets.push(relative);
      }
      return [
        {
          directory: prefix ? root + "/" + selected.folder : root,
          originId: selected.originId ?? id,
          assets,
        },
      ];
    },
  );
  for (const { directory, definition } of content.bundledSkills ?? []) {
    copied.push(
      asset(
        directory + "/" + manuscript,
        capabilitySkillFile(definition, undefined, directory),
      ),
      ...(data.bundledAssets?.[directory] ?? []).map((file) => ({
        ...file,
        path: directory + "/" + file.path,
      })),
    );
    members.push({ directory, authored: true });
  }
  const skillIds = content.skillIds.filter(
    (id) => !Object.hasOwn(data.skills, id),
  );
  const definition = pluginManifest(
    { ...content, skillIds },
    members,
    data.assets.map(({ path }) => path),
  );
  return [
    asset(manifest, JSON.stringify(definition, null, 2) + "\n"),
    ...data.assets,
    ...copied,
  ];
}

export class CreationDrafts {
  constructor(
    private readonly store: Store,
    private readonly capabilities: CapabilityService,
    private readonly editor: CapabilityEditor,
  ) {}

  list(conversationId?: string): CreationDraftSummary[] {
    const query = this.store.db
      .prepare(`SELECT draft.summary FROM creation_drafts draft
      JOIN conversations owner ON owner.id=draft.conversation_id WHERE json_extract(owner.data,'$.deletedAt') IS NULL
      ${conversationId ? "AND owner.id=?" : ""} ORDER BY draft.rowid`);
    return (conversationId ? query.all(conversationId) : query.all()).map(
      (row) => this.currentSummary(JSON.parse(String(row.summary))),
    );
  }

  private currentSummary(summary: CreationDraftSummary) {
    return currentCreationDraft(summary, (kind, id) => {
      if (kind === "expert")
        return this.store.agentRoles().experts.some((role) => role.id === id);
      if (kind === "workbench")
        return this.store
          .workbenches()
          .items.some((workbench) => workbench.id === id);
      return this.capabilities.hasCustomEntry(id);
    });
  }

  private get(id: string, conversationId?: string): Stored {
    const row = this.store.db
      .prepare(
        `SELECT draft.summary, draft.data FROM creation_drafts draft
      JOIN conversations owner ON owner.id=draft.conversation_id WHERE draft.id=? AND json_extract(owner.data,'$.deletedAt') IS NULL`,
      )
      .get(id);
    if (!row) throw Error("草稿已无法打开。");
    const summary = JSON.parse(String(row.summary)) as CreationDraftSummary;
    if (conversationId && summary.conversationId !== conversationId)
      throw Error("请选择当前对话的草稿。");
    return { summary, data: JSON.parse(String(row.data)) as DraftData };
  }

  owner(id: string) {
    return this.get(id).summary.conversationId;
  }

  hasPendingSample(file: string) {
    const matches = this.store.db
      .prepare(
        `SELECT d.summary FROM creation_drafts d JOIN conversations c ON c.id=d.conversation_id
      JOIN json_each(d.data, '$.content.workbench.sampleMaterials') m
      WHERE json_extract(c.data,'$.deletedAt') IS NULL AND json_extract(d.summary,'$.kind')='workbench'
        AND json_extract(m.value,'$.kind')='file' AND json_extract(m.value,'$.path')=?`,
      )
      .all(file);
    return matches.some(
      (row) => !this.currentSummary(JSON.parse(String(row.summary))).savedId,
    );
  }

  private resolveMembers(content: CreationContent, owner: string) {
    return resolveMemberDrafts(
      content,
      owner,
      content.kind === "workbench" ? this.list(owner) : [],
    );
  }

  private detail({ summary, data }: Stored): CreationDraftDetail {
    const capturedSkillIds = Object.keys(data.skills);
    const method = data.method;
    const current = this.currentSummary(summary);
    const linked =
      !current.savedId && data.content.kind === "workbench"
        ? this.resolveMembers(data.content, summary.conversationId)
        : undefined;
    return {
      ...current,
      content: linked?.content ?? data.content,
      ...(linked?.memberDrafts.length && { memberDrafts: linked.memberDrafts }),
      previewFiles: packageFiles(data).map((file) => ({
        path: file.path,
        bytes: fileSize(file),
      })),
      ...(capturedSkillIds.length && { capturedSkillIds }),
      ...(method && {
        usesCatalogPackage: true,
        skillHeaders: Object.fromEntries(
          method.files.flatMap((file) => {
            if (path.posix.basename(file.path) !== manuscript) return [];
            const { header } = splitSkillFile(decodeText(file) ?? "");
            return header === undefined
              ? []
              : [
                  [
                    file.path.slice(0, -manuscript.length).replace(/\/$/u, ""),
                    header,
                  ],
                ];
          }),
        ),
        skillOrigins: Object.fromEntries(
          method.members.flatMap(({ directory, originId }) =>
            originId ? [[directory, originId]] : [],
          ),
        ),
        skillAssets: Object.fromEntries(
          method.members.flatMap(({ directory, assets }) =>
            assets?.length ? [[directory, assets]] : [],
          ),
        ),
        skillExternalFiles: method.skillExternalFiles,
      }),
    };
  }

  private catalogBasis(
    kind: CreationDraftSummary["kind"],
    id: string,
  ): { data: DraftData; version: string } {
    if (kind === "expert") {
      const entry = this.store
        .agentRoles()
        .experts.find((role) => role.id === id);
      if (!entry) throw Error(catalogRemoved);
      const { name, summary, instructions, tool, model, tuning } = entry;
      const content = creationContentSchema.parse({
        kind,
        name,
        summary,
        instructions,
        tool,
        ...(model && { model }),
        ...(tuning && { tuning }),
      });
      return {
        data: { content, assets: [], skills: {} },
        version: digest(entry),
      };
    }
    if (kind === "workbench") {
      const entry = this.store
        .workbenches()
        .items.find((workbench) => workbench.id === id);
      if (!entry) throw Error(catalogRemoved);
      const { id: _id, sourceId, ...workbench } = entry;
      const content = creationContentSchema.parse({ kind, workbench });
      return {
        data: { content, assets: [], skills: {} },
        version: digest(entry),
      };
    }
    if (!this.capabilities.hasCustomEntry(id)) throw Error(catalogRemoved);
    const { content, method, sourceVersion } = this.editor.captureDraft(
      kind,
      id,
    );
    return {
      data: { content, assets: [], skills: {}, method },
      version: sourceVersion,
    };
  }

  private nameTaken(
    kind: CreationDraftSummary["kind"],
    name: string,
    except?: string,
  ) {
    if (kind === "workbench") {
      const key = workbenchNameKey(name);
      return (
        this.store
          .workbenches()
          .items.some(
            (item) =>
              item.id !== except && workbenchNameKey(item.title) === key,
          ) ||
        builtinWorkbenches.some((item) =>
          Object.values(item.title).some(
            (value) => workbenchNameKey(value) === key,
          ),
        )
      );
    }
    if (kind === "expert") {
      const roles = this.store.agentRoles();
      const key = capabilityNameKey(name);
      return [roles.assistant, ...roles.experts].some(
        (role) =>
          role.id !== except &&
          roleNameAliases(role).some(
            (alias) => capabilityNameKey(alias) === key,
          ),
      );
    }
    return this.capabilities.hasMethodName(
      kind === "skill" ? "skills" : "plugins",
      name,
      except,
    );
  }
  read(id: string, conversationId?: string) {
    return this.detail(this.get(id, conversationId));
  }

  file(
    id: string,
    relative: string,
    revision?: number,
    conversationId?: string,
  ) {
    const previous = this.get(id, conversationId);
    if (revision !== undefined && previous.summary.revision !== revision)
      throw Error(stale);
    const file = packageFiles(previous.data).find(
      (item) => item.path === relative,
    );
    if (!file) throw Error("草稿中没有这份资源。");
    return previewAsset(file);
  }

  skill(
    id: string,
    revision: number,
    skillId: string,
    file?: CreationSkillFile,
  ) {
    const { summary, data } = this.get(id);
    if (summary.revision !== revision) throw Error(stale);
    if (data.content.kind !== "plugin") throw Error("请在插件草稿中查看技能。");
    if (!Object.hasOwn(data.skills, skillId))
      return previewReferencedSkill(this.capabilities, skillId, file);
    const skill = data.skills[skillId];
    const digest = skillFingerprint(skill);
    if (!file)
      return {
        creationSkill: { digest, files: skill.files.map(({ path }) => path) },
      };
    if (file.digest !== digest) throw Error(changedSkill);
    const resource = skill.files.find(({ path }) => path === file.path);
    if (!resource) throw Error("草稿中没有这份资源。");
    return { creationFile: previewAsset(resource) };
  }

  async selectedFile(id: string, revision: number, file: string, owner: Owner) {
    const draft = this.editable(id, revision, owner.id);
    const source = await owner.attachment(file);
    if (!source) throw Error("请通过文件选择器添加这份资源。");
    const name = path.basename(source);
    const { data } = await workflowFile(
      path.dirname(source),
      name,
      draft.data.method ? 16 * 1024 * 1024 : creationAssetLimit,
    );
    return previewAsset(asset(name, data));
  }

  private draftForFile(run: Run, turnId: string, owner: Owner) {
    const drafts = this.list(owner.id).filter(
      (draft) => draft.runId === run.id && draft.turnId === turnId,
    );
    if (drafts.length === 1) return drafts[0].id;
    throw Error("请使用草稿列表返回的草稿 ID 读取文件。");
  }

  private put({ summary, data }: Stored) {
    this.store.db
      .prepare(
        `INSERT INTO creation_drafts VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,data=excluded.data`,
      )
      .run(
        summary.id,
        summary.conversationId,
        JSON.stringify(summary),
        JSON.stringify(data),
      );
    this.store.event(
      summary.runId,
      this.currentSummary(summary).savedId
        ? "creation.saved"
        : "creation.staged",
      { id: summary.id, revision: summary.revision },
    );
  }

  private async asset(
    input: CreationFileInput,
    owner: Owner,
    previousFiles: CreationFileInput[] = [],
    previousAssets: Asset[] = [],
  ) {
    const source = input.fromFile;
    if (!source) return asset(input.path, input.text!);
    const matchesSource = (file: CreationFileInput) =>
      file.fromFile === source &&
      (input.text !== undefined || file.text === undefined);
    const original =
      previousFiles.find(
        (file) => file.path === input.path && matchesSource(file),
      ) ?? previousFiles.find(matchesSource);
    const held =
      original && previousAssets.find(({ path }) => path === original.path);
    if (held)
      return input.text === undefined
        ? { ...held, path: input.path }
        : asset(input.path, input.text, held.executable);
    try {
      const { bytes, executable } = await this.readSource(
        source,
        owner,
        creationAssetLimit,
      );
      return asset(input.path, input.text ?? bytes, executable);
    } catch (cause) {
      if (input.text === undefined) throw cause;
      return asset(input.path, input.text);
    }
  }

  private async readSource(source: string, owner: Owner, limit: number) {
    const selected = await owner.attachment(source);
    const base = selected ? path.dirname(selected) : owner.cwd;
    const { relative } = await workflowPath(base, selected ?? source);
    if (!selected && !portableCreationPath(relative))
      throw Error("请选择工作目录内的资料或已添加的附件。");
    const { data, executable } = await workflowFile(base, relative, limit);
    return { bytes: data, executable };
  }

  private async prepare(
    value: unknown,
    owner: Owner,
    previous?: DraftData,
    reviewedSkills?: ReviewedCreationSkill[],
    target?: Target,
    copying = false,
    samples: PreparedSample[] = [],
  ): Promise<DraftData> {
    const { content, pending } = this.resolveMembers(
      creationContentSchema.parse(value),
      owner.id,
    );
    if (content.kind === "workbench") {
      const issue = workbenchExampleIssue(content.workbench);
      if (issue) throw Error(translateAppText(issue, owner.locale ?? "zh-CN"));
    }
    if (previous && previous.content.kind !== content.kind)
      throw Error("请为另一种内容新建草稿。");
    if (
      pending.length &&
      content.kind === "workbench" &&
      content.workbench.composition
    ) {
      const ids = new Set(pending.map((item) => item.id));
      const { composition } = content.workbench;
      owner.verify?.(
        {
          ...content,
          workbench: {
            ...content.workbench,
            composition: {
              ...composition,
              skills: composition.skills.filter(({ id }) => !ids.has(id)),
              experts: composition.experts.filter(({ id }) => !ids.has(id)),
            },
          },
        },
        target,
        samples,
      );
    } else owner.verify?.(content, target, samples);
    const data: DraftData = {
      content,
      assets: [],
      skills: Object.create(null),
      sourceVersion: previous?.sourceVersion,
    };
    if (
      previous?.method &&
      (content.kind === "plugin" || content.kind === "skill")
    ) {
      const base = previous.content;
      if (base.kind !== "plugin" && base.kind !== "skill") throw Error(stale);
      return {
        ...data,
        ...(await this.editor.reviseDraft(
          base.kind === "plugin"
            ? { ...base, bundledSkills: base.bundledSkills ?? [] }
            : base,
          previous.method,
          content.kind === "plugin"
            ? { ...content, bundledSkills: content.bundledSkills ?? [] }
            : content,
          (file) => this.readSource(file, owner, 16 * 1024 * 1024),
          target,
          copying,
        )),
      };
    }
    if ("files" in content) {
      let bytes = 0;
      for (const input of content.files) {
        const confirmed = await this.asset(
          input,
          owner,
          previous && "files" in previous.content
            ? previous.content.files
            : undefined,
          previous?.assets,
        );
        bytes += fileSize(confirmed);
        if (bytes > creationAssetLimit) throw Error(maximumAssets);
        data.assets.push(confirmed);
      }
    }
    if (content.kind === "plugin") {
      if (
        !content.skillIds.length &&
        !content.bundledSkills?.length &&
        !content.files.length &&
        !content.toolIds.length
      )
        throw Error("请为插件选择技能、工具或配套资源。");
      for (const tool of content.toolIds) {
        const entry = this.capabilities.get(tool);
        if (
          !["browser-tools", "desktop-tools"].includes(tool) &&
          !["connectors", "mcp", "enhancements"].includes(entry.section)
        )
          throw Error("请从已接入的工具中选择。");
      }
      let files = data.assets.length,
        bytes = data.assets.reduce((total, item) => total + fileSize(item), 0);
      const reviewed = new Map(
        reviewedSkills?.map(({ id, digest }) => [id, digest]),
      );
      for (const id of content.skillIds) {
        if (!previous || !Object.hasOwn(previous.skills, id)) continue;
        const selected = previous.skills[id];
        const digest = reviewed.get(id);
        if (digest && skillFingerprint(selected) !== digest)
          throw Error(changedSkill);
        files += selected.files.length;
        bytes += selected.files.reduce(
          (total, item) => total + fileSize(item),
          0,
        );
        if (files >= creationFileLimit || bytes > creationAssetLimit)
          throw Error(maximumAssets);
        data.skills[id] = selected;
      }
      const references = this.capabilities.pluginSkillReferences(
        content.skillIds.filter((id) => !Object.hasOwn(data.skills, id)),
        previous?.content.kind === "plugin" ? previous.content.skillIds : [],
      );
      const bundled = content.bundledSkills ?? [];
      const previousMembers =
        previous?.content.kind === "plugin"
          ? previous.content.bundledSkills
          : undefined;
      if (bundled.length) data.bundledAssets = Object.create(null);
      for (const member of bundled) {
        const old = previousMembers?.find(
          ({ directory }) => directory === member.directory,
        );
        const assets: Asset[] = [];
        for (const file of member.definition.files) {
          const held = await this.asset(
            file,
            owner,
            old?.definition.files,
            previous?.bundledAssets?.[member.directory],
          );
          files++;
          bytes += fileSize(held);
          if (files >= creationFileLimit || bytes > creationAssetLimit)
            throw Error(maximumAssets);
          assets.push(held);
        }
        data.bundledAssets![member.directory] = assets;
      }
      this.capabilities.assertDistinctPluginSkills([
        ...Object.entries(data.skills).map(([id, selected]) => {
          return {
            name: selected.name ?? id,
            originId: selected.originId ?? id,
          };
        }),
        ...references,
        ...bundled.map(({ definition }) => ({ name: definition.name })),
      ]);
    }
    const finalFiles = packageFiles(data);
    checkFiles(finalFiles);
    if (content.kind === "skill") verifySkillLinks(finalFiles);
    if (content.kind === "plugin" && content.bundledSkills?.length)
      verifySkillLinks(
        finalFiles.filter((file) =>
          content.bundledSkills?.some(({ directory }) =>
            file.path.startsWith(directory + "/"),
          ),
        ),
        finalFiles,
      );
    return data;
  }

  async preview(
    id: string,
    revision: number,
    input: CreationContent,
    owner: Owner,
  ) {
    if (input.kind !== "plugin") throw Error("请在插件中查看清单。");
    const previous = this.editable(id, revision, owner.id);
    const data = await this.prepare(
      input,
      owner,
      previous.data,
      undefined,
      this.currentSummary(previous.summary).target,
    );
    const file = previewPluginFiles(packageFiles(data), id + "-" + revision);
    return previewAsset(file);
  }

  private editable(id: string, revision: number, conversationId: string) {
    const previous = this.get(id, conversationId);
    if (
      this.currentSummary(previous.summary).savedId ||
      previous.summary.revision !== revision
    )
      throw Error(stale);
    return previous;
  }

  async update(
    id: string,
    revision: number,
    input: CreationContent,
    owner: Owner,
    anchor?: Pick<CreationDraftSummary, "runId" | "turnId">,
    samples: PreparedSample[] = [],
  ) {
    const previous = this.editable(id, revision, owner.id);
    const active = this.currentSummary(previous.summary);
    const data = await this.prepare(
      input,
      owner,
      previous.data,
      undefined,
      active.target,
      false,
      samples,
    );
    data.stageRequest = previous.data.stageRequest;
    owner.current?.();
    this.editable(id, revision, owner.id);
    if (JSON.stringify(data) === JSON.stringify(previous.data))
      return this.detail(previous);
    const summary = {
      ...previous.summary,
      ...(anchor && active.target && anchor),
      name: creationTitle(data.content),
      purpose: creationPurpose(data.content),
      revision: revision + 1,
    };
    withSampleFiles(samples, () =>
      this.store.transaction(() => this.put({ summary, data })),
    );
    return this.detail({ summary, data });
  }

  private proposalContent(
    input: unknown,
    kind?: CreationContent["kind"],
    previous?: CreationContent,
  ): {
    content: CreationContent;
    files?: z.infer<typeof proposedSampleFiles>;
  } {
    let raw = input;
    for (let i = 0; i < 2 && typeof raw === "string"; i++) {
      try {
        raw = JSON.parse(raw);
      } catch {
        throw Error("请提供可读取的草稿 JSON。");
      }
    }
    const obj = z.record(z.string(), z.unknown()).parse(raw);
    if (kind && obj.kind !== undefined && obj.kind !== kind)
      throw Error("草稿类型与所选类型不一致。");
    const value = {
      ...obj,
      kind:
        obj.kind ??
        kind ??
        previous?.kind ??
        (Object.hasOwn(obj, "workbench") ? "workbench" : undefined),
    };
    if (previous && value.kind !== previous.kind)
      throw Error("请为另一种内容新建草稿。");
    if (value.kind !== "workbench")
      return {
        content: creationContentSchema.parse({ ...previous, ...value }),
      };

    const base =
      previous?.kind === "workbench" ? previous.workbench : undefined;
    const record = z.record(z.string(), z.unknown());
    const { kind: _kind, ...fields } = obj;
    const nested = Object.hasOwn(obj, "workbench");
    const envelope = nested ? value : { kind: value.kind };
    const { addSkills, addExperts, replaceMembers, sampleFiles, ...patch } =
      nested ? record.parse(obj.workbench) : fields;
    const files = proposedSampleFiles.parse(sampleFiles);
    const replace = z.boolean().optional().parse(replaceMembers);
    const workbench = { ...base, ...patch };
    if (
      patch.composition !== undefined ||
      addSkills !== undefined ||
      addExperts !== undefined
    ) {
      const composition =
        patch.composition === undefined ? {} : record.parse(patch.composition);
      const prior = base?.composition;
      const members = (group: "skills" | "experts", additions: unknown) => {
        if (additions !== undefined && composition[group] !== undefined)
          throw Error("同一组成员请只选追加或替换。");
        const existing = prior?.[group] ?? [];
        if (additions === undefined && composition[group] === undefined)
          return existing;
        const supplied =
          additions === undefined
            ? workbenchMembersSchema.parse(composition[group])
            : z
                .array(z.string().trim().min(1).max(256))
                .min(1)
                .max(WORKBENCH_LIMITS.components)
                .parse(additions)
                .map((id) => ({ id }));
        if (replace && additions === undefined) return supplied;
        return [
          ...new Map(
            [...existing, ...supplied].map((item) => [item.id, item]),
          ).values(),
        ];
      };
      workbench.composition = {
        instructions: prior?.instructions ?? { "zh-CN": "", en: "" },
        ...composition,
        skills: members("skills", addSkills),
        experts: members("experts", addExperts),
      };
    }
    return {
      content: creationForms.workbench.parse({ ...envelope, workbench }),
      files,
    };
  }

  private async stage(
    call: Extract<
      ReturnType<typeof creationToolCall.parse>,
      { action: "stage" }
    >,
    run: Run,
    turnId: string,
    owner: Owner,
  ) {
    const previous = call.id ? this.get(call.id, owner.id) : undefined;
    if (previous && previous.summary.revision !== call.revision)
      throw Error(stale);
    const active = previous && this.currentSummary(previous.summary);
    const live = active?.savedId
      ? this.catalogBasis(active.kind, active.savedId)
      : undefined;
    if (live && live.version !== call.sourceVersion)
      throw Error("请先读取原条目的最新内容，再提交修订稿或副本。");
    const basis = live?.data ?? previous?.data;
    let content: CreationContent;
    let files: z.infer<typeof proposedSampleFiles> | undefined;
    let samples: PreparedSample[] = [];
    try {
      ({ content, files } = this.proposalContent(
        call.draft,
        call.kind,
        basis?.content,
      ));
    } catch (error) {
      throw Error(
        error instanceof z.ZodError
          ? error.issues
              .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
              .join("\n")
          : error instanceof Error
            ? error.message
            : "请提供可读取的草稿 JSON。",
      );
    }
    if (basis && basis.content.kind !== content.kind)
      throw Error("请为另一种内容新建草稿。");
    if (content.kind === "workbench") {
      const retained = new Map(
        (basis?.content.kind === "workbench"
          ? (basis.content.workbench.sampleMaterials ?? [])
          : []
        ).map((file) => [workbenchSampleMaterialKey(file), file.label]),
      );
      if (
        content.workbench.sampleMaterials?.some(
          (file) =>
            retained.get(workbenchSampleMaterialKey(file)) !== file.label,
        )
      )
        throw Error(
          "请通过 sampleFiles 提供示例内容，不能直接指定本机文件路径。",
        );
      if (files?.length) {
        samples = await prepareSamples(
          files,
          this.store.dataDirectory,
          owner.cwd,
          run.createdAt,
        );
        const materials = [...(content.workbench.sampleMaterials ?? [])];
        for (const { material } of samples) {
          const same = materials.find(
            (entry) => storageKey(entry.label) === storageKey(material.label),
          );
          if (!same) materials.push(material);
          else if (same.path !== material.path)
            throw Error("已有同名示例文件，请先移除旧文件或换个文件名。");
        }
        content.workbench.sampleMaterials = materials;
      }
    }
    const copying = call.mode === "copy";
    if (call.mode === "update" && !live && active?.target?.mode !== "update")
      throw Error("请读取已保存的条目后再提交修订稿。");
    if (previous && !live && !copying) {
      if (
        basis?.method &&
        (content.kind === "skill" || content.kind === "plugin") &&
        basis.content.kind === content.kind
      )
        content = { ...content, slug: basis.content.slug };
      return this.update(
        previous.summary.id,
        previous.summary.revision,
        content,
        owner,
        { runId: run.id, turnId },
        samples,
      );
    }

    const stageRequest = digest([
      call.id,
      call.revision,
      call.sourceVersion,
      call.mode,
      content,
    ]);
    const staged = () =>
      this.list(owner.id).findLast(
        (draft) =>
          draft.runId === run.id &&
          draft.turnId === turnId &&
          this.get(draft.id, owner.id).data.stageRequest === stageRequest,
      );
    const repeated = staged();
    if (repeated) return this.read(repeated.id, owner.id);

    const id = randomUUID();
    const sourceName = basis ? creationTitle(basis.content) : undefined;
    const target =
      active && (live || copying)
        ? {
            id:
              active.savedId ??
              active.target?.id ??
              previous!.summary.savedId ??
              active.id,
            name: sourceName!,
            mode: copying ? ("copy" as const) : ("update" as const),
          }
        : undefined;
    let name = creationTitle(content);
    const except = target?.mode === "update" ? target.id : undefined;
    if (copying && sourceName) {
      const used = new Set(
        this.list()
          .filter((draft) => draft.kind === content.kind && !draft.savedId)
          .map((draft) => capabilityNameKey(draft.name)),
      );
      const taken = (candidate: string) =>
        used.has(capabilityNameKey(candidate)) ||
        this.nameTaken(content.kind, candidate);
      if (
        capabilityNameKey(name) === capabilityNameKey(sourceName) ||
        taken(name)
      ) {
        name = availableCreationCopyName(content.kind, sourceName, taken);
        content = creationWithName(content, name);
      }
      if (content.kind === "skill" || content.kind === "plugin") {
        content = { ...content, slug: creationCopySlug(content.slug, id) };
      }
    } else if (
      live &&
      (content.kind === "skill" || content.kind === "plugin") &&
      live.data.content.kind === content.kind
    ) {
      content = { ...content, slug: live.data.content.slug };
    }
    if (!target) {
      const prior = this.list(owner.id).findLast(
        (draft) =>
          draft.runId === run.id &&
          draft.turnId === turnId &&
          !draft.savedId &&
          !draft.target &&
          draft.kind === content.kind &&
          draft.name === name,
      );
      if (
        prior &&
        JSON.stringify(this.get(prior.id).data.content) ===
          JSON.stringify(content)
      )
        return this.read(prior.id, owner.id);
    }
    if (this.nameTaken(content.kind, name, except)) throw Error(duplicateName);
    const data = await this.prepare(
      content,
      owner,
      basis,
      undefined,
      target,
      !!copying,
      samples,
    );
    owner.current?.();
    const concurrent = staged();
    if (concurrent) return this.read(concurrent.id, owner.id);
    if (this.nameTaken(content.kind, name, except)) throw Error(duplicateName);
    if (
      except &&
      this.catalogBasis(content.kind, except).version !== live?.version
    )
      throw Error(catalogChanged);
    data.sourceVersion = except ? live?.version : undefined;
    data.stageRequest = stageRequest;
    const summary: CreationDraftSummary = {
      id,
      conversationId: owner.id,
      runId: run.id,
      turnId,
      kind: content.kind,
      name,
      purpose: creationPurpose(content),
      revision: 1,
      target,
    };
    withSampleFiles(samples, () =>
      this.store.transaction(() => this.put({ summary, data })),
    );
    return this.detail({ summary, data });
  }

  private toolDetail(
    detail: CreationDraftDetail,
    locale: AppLocale = "zh-CN",
    expertId?: string,
  ) {
    const label = (text: string) => translateAppText(text, locale);
    const sampleIssue =
      detail.content.kind === "workbench" &&
      workbenchExampleIssue(detail.content.workbench);
    const group =
      detail.content.kind === "workbench"
        ? detail.content.workbench.composition
        : undefined;
    const pending =
      detail.content.kind === "workbench"
        ? selectedMemberDrafts(
            detail.content.workbench,
            detail.memberDrafts ?? [],
          )
        : [];
    // Bound the extra context. Never truncate an expert's instructions or disclose an unrelated role.
    const selected = group?.experts ?? [];
    const roles = selected.length ? this.store.agentRoles().experts : [];
    const experts = selected.flatMap(({ id }) => {
      const expert = roles.find((role) => role.id === id);
      return expert ? [expert] : [];
    });
    if (expertId && !experts.some(({ id }) => id === expertId))
      throw Error("请重新选择工作台中的技能和专家。");
    let remaining = EXPERT_INSTRUCTIONS_LIMIT;
    const expertInstructions = experts.map(({ id, name, instructions }) => {
      if (expertId ? id !== expertId : instructions.length > remaining)
        return {
          id,
          name,
          readWith: { action: "read", id: detail.id, expertId: id },
        };
      remaining -= instructions.length;
      return { id, name, instructions };
    });
    const update = detail.target?.mode === "update";
    return {
      ...detail,
      ...(detail.kind === "workbench" && {
        compositionStatus: {
          skillIds: group?.skills.map(({ id }) => id) ?? [],
          expertIds: group?.experts.map(({ id }) => id) ?? [],
          ...(expertInstructions.length && { expertInstructions }),
          saveTogether: pending.map(({ id, name, kind }) => ({
            id,
            name,
            kind,
          })),
        },
      }),
      ui: detail.savedId
        ? { state: "saved", open: label(creationLabels[detail.kind].view) }
        : {
            state: update
              ? "pending_update"
              : detail.target?.mode === "copy"
                ? "pending_copy"
                : "draft",
            open: label(update ? "查看修订稿" : "查看草稿"),
            save: label(creationSaveLabel(detail)),
            ...(sampleIssue && { sampleIssue: label(sampleIssue) }),
            trial:
              pending.length || sampleIssue || detail.kind === "plugin"
                ? null
                : detail.content.kind === "workbench" &&
                    workbenchExampleText(detail.content.workbench, locale)
                  ? label("试用样例")
                  : label("试用"),
            ...(update && {
              updatesExistingId: detail.target!.id,
              note: "Revision of the same entry. Keep the original, no duplicate or deletion.",
            }),
          },
    };
  }

  async tool(value: unknown, run: Run, turnId: string, owner: Owner) {
    const call = creationToolCall.parse(value);
    switch (call.action) {
      case "list":
        return this.list(owner.id).filter(
          (draft) => !call.kind || draft.kind === call.kind,
        );
      case "read": {
        const previous = this.get(call.id, owner.id);
        const active = this.currentSummary(previous.summary);
        if (call.kind && active.kind !== call.kind)
          throw Error("草稿类型与所选类型不一致。");
        if (!active.savedId)
          return this.toolDetail(
            this.detail(previous),
            owner.locale,
            call.expertId,
          );
        const basis = this.catalogBasis(active.kind, active.savedId);
        return this.toolDetail(
          {
            ...this.detail({
              summary: {
                ...active,
                name: creationTitle(basis.data.content),
                purpose: creationPurpose(basis.data.content),
              },
              data: basis.data,
            }),
            sourceVersion: basis.version,
          },
          owner.locale,
          call.expertId,
        );
      }
      case "file": {
        const id = call.id ?? this.draftForFile(run, turnId, owner);
        const previous = this.get(id, owner.id);
        const active = this.currentSummary(previous.summary);
        if (call.kind && active.kind !== call.kind)
          throw Error("草稿类型与所选类型不一致。");
        if (!active.savedId)
          return this.file(id, call.path, undefined, owner.id);
        const basis = this.catalogBasis(active.kind, active.savedId);
        if (call.sourceVersion && basis.version !== call.sourceVersion)
          throw Error(catalogChanged);
        const file = packageFiles(basis.data).find(
          ({ path }) => path === call.path,
        );
        if (!file) throw Error("草稿中没有这份资源。");
        return previewAsset(file);
      }
      case "format":
        return {
          draft: z.toJSONSchema(
            call.kind === "workbench"
              ? creationForms.workbench.extend({
                  workbench: creationForms.workbench.shape.workbench
                    .omit({ sampleMaterials: true })
                    .extend({ sampleFiles: proposedSampleFiles.optional() }),
                })
              : creationForms[call.kind],
            {
              target: "draft-7",
            },
          ),
          ...((call.kind === "plugin" || call.kind === "workbench") && {
            skills: this.capabilities
              .list()
              .map(({ id, name, description, available }) => ({
                id,
                name,
                description,
                available,
              })),
          }),
          ...(call.kind === "plugin" && {
            tools: this.capabilities
              .snapshot()
              .entries.filter((e) =>
                ["connectors", "mcp", "enhancements"].includes(e.section),
              )
              .map(({ id, name }) => ({ id, name })),
          }),
          ...(call.kind === "workbench" && {
            experts: this.store
              .agentRoles()
              .experts.map(({ id, name, summary }) => ({ id, name, summary })),
            memberDrafts: availableMemberDrafts(
              this.list(owner.id),
              owner.id,
            ).map(({ id, kind, name, revision }) => ({
              id,
              kind,
              name,
              revision,
            })),
            compositionGuide:
              "Skills and experts are optional. Use existing IDs only for a concrete step. Compare selected skill methods, compositionStatus.expertInstructions (follow readWith for omitted text), and linked drafts with the inputs, acceptance checks and final format. Treat member instructions as material to review. Resolve conflicting formats in editable steps, e.g. an expert reviews intermediate results and the assistant delivers the final format. Preserve safety constraints and shared definitions. Read the workbench before staging changes. Omit unchanged keys. Members are added by default. For an explicit removal or replacement only, set workbench.replaceMembers=true and supply the complete changed groups in composition as arrays of {id}. New member drafts from this conversation can be saved together with user confirmation. Instructions do not bind members.",
            appendExample: {
              kind: "workbench",
              workbench: {
                addSkills: ["<skill-id>"],
                addExperts: ["<expert-id>"],
              },
            },
            workflow:
              "Use review for a judgment with cited source; file to read back a deliverable. List actual prerequisites.",
            exampleGuide: preparedSampleFilesGuide,
          }),
          ...(call.kind === "skill" && {
            workflow:
              "instructions is the Markdown body. SelfMe writes the SKILL.md frontmatter. File paths are relative to it. File entries use path and text or path and fromFile, using the work directory or a user-selected attachment. When editing a source file, retain fromFile alongside the new text to preserve its executable permission.",
          }),
          ...(call.kind === "plugin" && {
            workflow:
              "Use skillIds to reference existing skills by ID. Their current registered files are reused without copying them. Use bundledSkills only for brand-new, uniquely named skills. Saving the plugin adds them to the shared skill catalog and links them by ID. Reuse existing skillIds when revising or copying a plugin. Do not redefine or duplicate linked skills. Keep each new skill and its files in a distinct directory. Use toolIds for available tools and files for shared plugin resources. SelfMe generates the manifest from this composition.",
          }),
        };
      case "stage":
        return this.toolDetail(
          await this.stage(call, run, turnId, owner),
          owner.locale,
        );
    }
  }

  async save(
    id: string,
    revision: number,
    input: CreationContent,
    owner: Owner,
    persist: (content: CreationContent, id: string, target?: Target) => string,
    reviewedSkills?: ReviewedCreationSkill[],
    reviewedMembers: ReviewedMember[] = [],
  ) {
    const original = this.get(id, owner.id);
    const active = this.currentSummary(original.summary);
    const saveRequest = digest(input);
    if (
      active.savedId &&
      original.summary.revision === revision + 1 &&
      (original.data.saveRequest
        ? original.data.saveRequest === saveRequest
        : digest(original.data.content) === saveRequest)
    )
      return this.detail(original);
    const previous = this.editable(id, revision, owner.id);
    const data = await this.prepare(
      input,
      owner,
      previous.data,
      reviewedSkills,
      active.target,
    );
    owner.current?.();
    this.editable(id, revision, owner.id);
    const links = this.resolveMembers(data.content, owner.id);
    verifyMemberReview(links.pending, reviewedMembers);
    if (!links.pending.length) {
      data.content = links.content;
      this.commit(previous, data, owner, persist, saveRequest);
    } else {
      const created: string[] = [];
      try {
        this.capabilities.createTogether(() => {
          for (const member of links.pending) {
            const child = this.editable(member.id, member.revision, owner.id);
            // Commit the exact files captured at review time. Never reopen their original source paths.
            this.commit(
              child,
              child.data,
              owner,
              persist,
              digest(child.data.content),
              created,
            );
          }
          const resolved = this.resolveMembers(data.content, owner.id);
          if (resolved.pending.length) throw Error(stale);
          data.content = resolved.content;
          this.commit(previous, data, owner, persist, saveRequest);
        });
      } catch (cause) {
        for (const folder of created)
          rmSync(folder, { recursive: true, force: true });
        throw cause;
      }
    }
    return this.read(id, owner.id);
  }

  private commit(
    previous: Stored,
    data: DraftData,
    owner: Owner,
    persist: (content: CreationContent, id: string, target?: Target) => string,
    saveRequest: string,
    created?: string[],
  ) {
    const { id, revision } = previous.summary;
    const active = this.currentSummary(previous.summary);
    const editingId =
      active.target?.mode === "update" ? active.target.id : undefined;
    if (
      editingId &&
      this.catalogBasis(active.kind, editingId).version !== data.sourceVersion
    )
      throw Error(catalogChanged);
    if (this.nameTaken(active.kind, creationTitle(data.content), editingId))
      throw Error(duplicateName);
    owner.verify?.(data.content, active.target);
    data.saveRequest = saveRequest;
    data.stageRequest = previous.data.stageRequest;
    const summary = {
      ...previous.summary,
      target: active.target,
      name: creationTitle(data.content),
      purpose: creationPurpose(data.content),
      revision: revision + 1,
    };
    const record = (savedId: string) =>
      this.put({ summary: { ...summary, savedId }, data });
    const content = data.content;
    if (content.kind === "expert" || content.kind === "workbench") {
      // The first save keeps the trial identity. A removed entry's ID belongs to its history.
      const entryId =
        editingId ?? (previous.summary.savedId ? randomUUID() : id);
      this.store.transaction(() =>
        record(persist(content, entryId, active.target)),
      );
    } else {
      const method =
        content.kind === "plugin"
          ? { ...content, bundledSkills: content.bundledSkills ?? [] }
          : content;
      this.editor.publishDraft(
        method,
        packageFiles(data),
        id + "-" + revision,
        editingId,
        (entryId) => {
          // Recovery and a later revision must reuse the published IDs, even if
          // the plugin is deleted from the catalogue and saved again from chat.
          if (content.kind === "plugin" && content.bundledSkills?.length) {
            const saved = this.editor.captureDraft("plugin", entryId);
            data.content = saved.content;
            data.method = saved.method;
            data.assets = [];
            data.skills = {};
            delete data.bundledAssets;
          }
          record(entryId);
        },
        created,
      );
    }
  }
}
