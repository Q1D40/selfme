import { builtinDocumentPath } from "../../contracts/src/builtin-resources.ts";
import type { AppLocale } from "../../contracts/src/language.ts";
import { translateAppText } from "../../contracts/src/localization.ts";
import { resourceBinaryMime } from "../../contracts/src/resource-preview.ts";
import type { WorkbenchSampleMaterial } from "../../contracts/src/workbenches.ts";
import {
  previousSkillSample,
  resolveBundledSample,
} from "../../contracts/src/professional-workbench-catalog.ts";
import { randomUUID, createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { rm } from "node:fs/promises";
import {
  downloadPluginRepository,
  type GitRunner,
} from "./repository-plugin.ts";
import { z } from "zod";
import { parseDocument } from "yaml";
import { capabilityCatalog } from "../../contracts/src/capability-catalog.ts";
import {
  assertCatalogRemoval,
  queuedSkillIds,
} from "../../contracts/src/catalog-usage.ts";
import { isRunFinished } from "../../contracts/src/contracts.ts";
import {
  capabilityAddSchema,
  capabilityNameKey,
  isPluginSkill,
  type CapabilityEntry,
  type CapabilityState,
  type CapabilityAvailability,
  type CapabilitySnapshot,
  type CapabilitySourceInfo,
} from "../../contracts/src/capabilities.ts";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
import type { Store } from "./store.ts";
import type {
  CapabilityRegistration,
  CapabilityAssembly,
  CapabilityMethodCandidate,
} from "../../contracts/src/capability-runtime.ts";
import {
  assembleMethods,
  type NativeMethodReference,
} from "./capability-assembly.ts";
import {
  legacyPluginAliases,
  migrateCapabilityState,
} from "./capability-migrations.ts";
import type { listConnectorTools } from "./capability-mcp.ts";
import { ownedMcpServerName } from "./native-capabilities.ts";
import { skillPackageLinks } from "../../contracts/src/skill-package-links.ts";
import { creationCapabilityIds } from "../../contracts/src/creation-drafts.ts";
import {
  githubAvailability,
  type GitHubConnectionView,
} from "../../contracts/src/github-connector.ts";
import {
  disconnectedTencentDocs,
  tencentDocsAvailability,
  type TencentDocsConnectionView,
} from "../../contracts/src/tencent-docs-connector.ts";
const now = () => new Date().toISOString();
const sourceKinds = {
  skills: ["directory"],
  mcp: ["http", "command"],
  plugins: ["directory", "repository"],
  connectors: ["http"],
  enhancements: ["directory"],
};
const pluginSchema = z
  .object({
    schema: z.literal(1),
    id: z.string().min(1).max(120).optional(),
    name: z.string().min(1).max(100).optional(),
    version: z.string().min(1).max(100).optional(),
    publisher: z.string().max(200).optional(),
    skills: z.array(z.string().min(1).max(500)).max(64),
    authoredSkills: z.array(z.string().min(1).max(500)).max(64).optional(),
    skillRefs: creationCapabilityIds.optional(),
    skillKeys: z
      .array(
        z
          .string()
          .min(1)
          .max(48)
          .regex(/^[a-z0-9-]+$/),
      )
      .max(64)
      .optional(),
    skillSources: z
      .array(z.string().min(1).max(160).nullable())
      .max(64)
      .optional(),
    skillAssets: z
      .array(z.array(z.string().min(1).max(500)).max(128))
      .max(64)
      .optional(),
    tools: z.array(z.string().min(1).max(120)).max(64).optional(),
    resources: z.array(z.string().min(1).max(500)).max(128).optional(),
  })
  .strict()
  .refine(
    (v) =>
      (!v.authoredSkills ||
        v.authoredSkills.every((directory) => v.skills.includes(directory))) &&
      (!v.skillKeys ||
        (v.skillKeys.length === v.skills.length &&
          new Set(v.skillKeys).size === v.skills.length)) &&
      (!v.skillSources || v.skillSources.length === v.skills.length) &&
      (!v.skillAssets ||
        (v.skillAssets.length === v.skills.length &&
          v.skillAssets.every((assets) =>
            assets.every((file) => v.resources?.includes(file)),
          ))),
  );
const sha = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
const relativePath = (root: string, file: string) =>
  path.relative(root, file).split(path.sep).join("/");
type PluginSkill = {
  id: string;
  path: string;
  originId?: string;
  authored: boolean;
  assets: string[];
};

export class CapabilityTextFormatError extends Error {
  constructor(readonly filePath: string) {
    super("这份资源不是可阅读的 UTF-8 文本文件。");
  }
}

/** SelfMe owns this registry only. No CLI global configuration is written. */
export class CapabilityService {
  private state: CapabilityState;
  private downloads = new Set<AbortController>();
  private closing = false;
  private listeners = new Set<() => void>();
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  cancelDownloads() {
    this.closing = true;
    for (const download of this.downloads) download.abort();
  }
  private nativeBrowser: CapabilityAvailability = {
    available: false,
    label: "未连接",
    reason: "尚未取得可用浏览器工具。",
  };
  private managedBrowser: CapabilityAvailability | null = null;
  private managedComputer = false;
  setManagedComputer() {
    this.managedComputer = true;
  }
  setManagedBrowser(value: CapabilityAvailability) {
    this.managedBrowser = value;
  }
  constructor(
    private store: Store,
    readonly root = path.resolve("resources/capabilities"),
    private options: {
      locale?: () => AppLocale;
      repositoryGit?: GitRunner;
      github?: () => GitHubConnectionView;
      tencentDocs?: () => TencentDocsConnectionView;
      connectorEndpoint?: (
        id: string,
        credential: string,
      ) => string | undefined;
    } = {},
  ) {
    const saved = store.preference("capabilities");
    const valid =
      saved &&
      typeof saved === "object" &&
      (saved as CapabilityState).schema === 1 &&
      Number.isInteger((saved as CapabilityState).revision) &&
      ["installed", "disabled"].every(
        (key) =>
          Array.isArray((saved as Record<string, unknown>)[key]) &&
          (saved as Record<string, string[]>)[key].every(
            (v) => typeof v === "string",
          ),
      ) &&
      Array.isArray((saved as CapabilityState).custom) &&
      (saved as CapabilityState).custom.length <= 100 &&
      (saved as CapabilityState).custom.every(
        (e) =>
          e &&
          typeof e.id === "string" &&
          (/^custom-[a-z0-9-]+$/.test(e.id) ||
            (e.section === "skills" &&
              /^custom-[a-z0-9-]+:[a-z0-9-]{1,48}$/.test(e.id))) &&
          capabilityAddSchema.safeParse({
            section: e.section,
            name: e.name,
            summary: e.summary,
            source: e.source,
          }).success &&
          Array.isArray(e.dependencies) &&
          e.dependencies.length === 0 &&
          Array.isArray(e.resources) &&
          e.resources.every((v) => typeof v === "string") &&
          [e.method, e.purpose, e.version, e.icon].every(
            (v) => typeof v === "string",
          ),
      );
    this.state = valid
      ? (saved as CapabilityState)
      : {
          schema: 1,
          catalogVersion: 2,
          revision: 0,
          installed: capabilityCatalog
            .filter((e) => e.section === "plugins")
            .map((e) => e.id),
          disabled: [],
          custom: [],
          observations: {},
        };
    // Connections are observations of a live runtime, not portable persisted facts.
    this.state.observations = {};
    if (migrateCapabilityState(this.state))
      this.store.putPreference("capabilities", this.state);
  }
  private definitions(): CapabilityEntry[] {
    return [...capabilityCatalog, ...this.state.custom];
  }
  private providedSkills(e: CapabilityEntry): CapabilityEntry[] {
    try {
      const pack = this.manifest(e);
      return pack.skills.map((s) => {
        const content = this.readSkillFile(s.path);
        const summary = this.frontmatter(content, "description") || e.summary;
        const resources = this.pluginSkillResources(pack, s);
        return {
          id: s.id,
          section: "skills",
          name: this.pluginSkillName(s, content),
          summary,
          purpose: summary,
          method: "",
          version: "",
          icon: "skills",
          category: "custom",
          packageId: e.id,
          ...(s.authored && { authoredInPlugin: true }),
          originId: s.originId,
          dependencies: [],
          resources: resources.map(({ relative }) => relative),
          displayResources: [
            { title: "完整技能方法", path: "SKILL.md" },
            ...resources.map(({ relative }) => ({
              title: path.posix.basename(relative),
              path: relative,
            })),
          ],
        };
      });
    } catch {
      return [];
    }
  }
  private pluginSkillName(skill: PluginSkill, content: string) {
    const origin = capabilityCatalog.find(
      ({ id, section }) => id === skill.originId && section === "skills",
    );
    return (
      this.frontmatter(content, "metadata", "selfme-display-name") ||
      origin?.name ||
      this.frontmatter(content, "name") ||
      path.basename(path.dirname(skill.path))
    );
  }

  hasMethodName(section: "skills" | "plugins", name: string, except?: string) {
    const key = capabilityNameKey(name);
    return this.definitions().some(
      (entry) =>
        entry.id !== except &&
        entry.section === section &&
        capabilityNameKey(entry.name) === key,
    );
  }

  assertNameAvailable(
    section: "skills" | "plugins",
    name: string,
    except?: string,
  ) {
    if (this.hasMethodName(section, name, except))
      throw Error("已有相同名称，请换一个名称。");
  }

  assertDistinctPluginSkills(members: { originId?: string; name: string }[]) {
    const origins = new Set<string>(),
      names = new Set<string>();
    for (const member of members) {
      const name = capabilityNameKey(member.name);
      if (names.has(name) || (member.originId && origins.has(member.originId)))
        throw Error("这个插件已经包含同一项技能。");
      names.add(name);
      if (member.originId) origins.add(member.originId);
    }
  }
  pluginSkillReferences(
    ids: readonly string[],
    retained: readonly string[] = [],
    pluginId?: string,
  ) {
    return ids.map((id) => {
      let entry: CapabilityEntry;
      try {
        entry = this.get(id);
      } catch (cause) {
        if (retained.includes(id)) return { name: id, originId: id };
        throw cause;
      }
      if (
        entry.section !== "skills" ||
        entry.internal ||
        (pluginId && entry.packageId === pluginId)
      )
        throw Error("只能引用目录中已有的其他技能。");
      return { name: entry.name, originId: entry.originId ?? id };
    });
  }
  private all(): CapabilityEntry[] {
    return [
      ...this.definitions().map((e) => this.describe(e)),
      ...this.state.custom
        .filter(
          (e) =>
            e.section === "plugins" &&
            (e.source?.kind === "directory" || !!e.installation),
        )
        .flatMap((e) => this.providedSkills(e)),
    ];
  }
  hasCustomEntry(id: string): boolean {
    return this.state.custom.some((entry) => entry.id === id);
  }
  get revision() {
    return this.state.revision;
  }
  managedPlugins() {
    return this.state.custom.filter(
      (entry) =>
        entry.section === "plugins" && entry.source?.kind === "directory",
    );
  }
  pluginIsOff(id: string) {
    return (
      !this.state.installed.includes(id) || this.state.disabled.includes(id)
    );
  }
  rememberPluginBeforeMigration(plugin: CapabilityEntry, skills: string[]) {
    // The original directory is never rewritten. Keep its registration for
    // recovery without copying unrelated settings or connector credentials.
    this.store.putPreference("plugin-skill-migration.v1." + plugin.id, {
      plugin,
      skills,
      disabled: skills.filter((id) => this.state.disabled.includes(id)),
    });
  }
  editablePackage(entry: CapabilityEntry): boolean {
    return (
      !entry.packageId &&
      this.hasCustomEntry(entry.id) &&
      ((entry.section === "skills" && entry.source?.kind === "directory") ||
        (entry.section === "plugins" &&
          (entry.source?.kind === "directory" || !!entry.installation)))
    );
  }
  editorPlugin(id: string) {
    const entry = this.get(id);
    if (entry.section !== "plugins") throw Error("请选择一套插件。");
    const pack = this.manifest(entry);
    return {
      ...pack,
      resources: pack.resources.map((resource) => ({
        ...resource,
        // Some package files are intentionally absent from the UI list.
        // Only localize paths already validated by the package manifest.
        readPath:
          entry.source || entry.installation || this.locale !== "en"
            ? resource.path
            : this.builtinDocument(
                relativePath(pack.base, resource.path),
                this.locale,
              ),
      })),
    };
  }
  pluginFolder(id: string) {
    const entry = this.get(id);
    if (
      entry.section !== "plugins" ||
      !(
        entry.source?.kind === "directory" ||
        (entry.source?.kind === "repository" && entry.installation)
      )
    )
      throw Error("这个插件没有本地文件夹入口。");
    return this.packageRoot(entry);
  }
  // Called at the final write boundary for both directory edits and chat drafts.
  private protectReferences(entry: CapabilityEntry, retained?: Set<string>) {
    if (entry.section !== "skills" && entry.section !== "plugins") return;
    const queue = Map.groupBy(
      this.store.pendingRunningMessages(),
      (message) => message.afterRunId,
    );
    const runs = this.store.runs().flatMap((run) => {
      const pending = queue.get(run.id) ?? [];
      if (isRunFinished(run.status) && !pending.length) return [];
      return [
        {
          ...run,
          inputs: [
            ...(!isRunFinished(run.status) ? this.store.inputs(run.id) : []),
            ...pending.map((message) => ({
              delivery: "queued" as const,
              references: message.draft.references,
              runningMessageState: message.state,
              ...queuedSkillIds(message.routing?.workbench),
            })),
          ],
        },
      ];
    });
    assertCatalogRemoval(
      {
        capabilities: {
          entries: this.definitions()
            .filter((e) => e.section === "plugins")
            .map((e) => this.describe(e)),
        },
        workbenches: this.store.workbenches(),
        conversations: this.store.conversations(),
        runs,
      },
      { kind: entry.section === "skills" ? "skill" : "plugin", id: entry.id },
      retained,
    );
  }
  replacePackage(
    id: string,
    location: string,
    input: {
      name: string;
      summary: string;
      directory: string;
      resources: string[];
    },
    onSave?: (id: string) => void,
  ) {
    const previous = this.state;
    const entry = previous.custom.find((item) => item.id === id);
    if (
      !entry ||
      entry.source?.location !== location ||
      !this.editablePackage(entry)
    )
      throw Error("这项能力已变化，请重新打开后再编辑。");
    const { directory } = this.inspect(
      entry.section as "skills" | "plugins",
      input.directory,
    );
    const next = {
      ...entry,
      name: input.name,
      purpose: input.summary,
      summary: input.summary,
      resources: input.resources,
      source: { kind: "directory" as const, location: directory },
      installation: undefined,
    };
    let disabled = previous.disabled;
    if (entry.section === "plugins") {
      const { manifest, skills } = this.manifest(next);
      this.pluginSkillReferences(manifest.skillRefs ?? [], [], id);
      const positions = new Set(skills.map((skill) => skill.id));
      // Migrated standalone skills keep their former IDs, including the colon.
      const removed = new Set(
        this.manifest(entry)
          .skills.map((s) => s.id)
          .filter((key) => !positions.has(key) && !this.hasCustomEntry(key)),
      );
      if (removed.size) this.protectReferences(entry, positions);
      disabled = disabled.filter((value) => !removed.has(value));
    }
    this.state = {
      ...previous,
      custom: previous.custom.map((item) => (item.id === id ? next : item)),
      disabled,
    };
    try {
      this.store.transaction(() => {
        onSave?.(id);
        this.save();
      });
    } catch (error) {
      this.state = previous;
      throw error;
    }
    return id;
  }
  get(id: string, missing = "这项能力已不存在。"): CapabilityEntry {
    id = legacyPluginAliases[id] || id;
    const direct = this.definitions().find((e) => e.id === id);
    if (direct) return this.describe(direct);
    const parent = this.state.custom.find(
      (e) => e.id === id.split(":")[0] && e.section === "plugins",
    );
    const child =
      parent && this.providedSkills(parent).find((e) => e.id === id);
    if (!child) throw new Error(missing);
    return child;
  }
  private batchingCreation = false;

  /** Keep in-memory registrations and notifications consistent with the draft transaction. */
  createTogether<T>(commit: () => T): T {
    if (this.batchingCreation) return commit();
    const previous = this.state;
    this.batchingCreation = true;
    try {
      return this.store.transaction(() => {
        const result = commit();
        if (previous !== this.state)
          for (const listener of this.listeners) listener();
        return result;
      });
    } catch (cause) {
      this.state = previous;
      throw cause;
    } finally {
      this.batchingCreation = false;
    }
  }
  private save() {
    this.state.revision++;
    this.store.transaction(() => {
      this.store.putPreference("capabilities", this.state);
      this.store.event(null, "capabilities.changed", {
        revision: this.state.revision,
      });
      if (!this.batchingCreation)
        for (const listener of this.listeners) listener();
    });
  }
  connectorAvailabilityChanged() {
    this.save();
  }
  private checkRevision(revision: number) {
    if (revision !== this.state.revision)
      throw new Error("能力配置已有变化，请按当前状态重试。");
  }
  connectorCredential(id: string): string | undefined {
    const value = this.state.connectorCredentials?.[id];
    return typeof value === "string" && /^[a-f0-9-]{36}$/i.test(value)
      ? value
      : undefined;
  }
  connectorsToRestore() {
    return this.state.custom.flatMap((entry) => {
      if (
        !this.ownsMcp(entry) ||
        entry.source?.kind !== "http" ||
        this.state.disabled.includes(entry.id)
      )
        return [];
      this.state.observations[entry.id] = {
        available: false,
        checking: true,
        label: "检测中",
        detail: "",
        at: now(),
      };
      return [entry.id];
    });
  }
  editableConnector(id: string) {
    const e = this.state.custom.find((entry) => entry.id === id);
    if (!e || !this.ownsMcp(e) || e.source?.kind !== "http")
      throw Error("请选择一条自定义 MCP 连接器。");
    return e;
  }
  saveConnector(
    id: string | undefined,
    value: { name: string; summary: string; address: string },
    expectedRevision: number,
    connection?: { tools: number; credential?: string },
  ) {
    this.checkRevision(expectedRevision);
    const previous = this.state;
    const entry = id ? this.editableConnector(id) : undefined;
    const input = capabilityAddSchema.parse({
      section: entry?.section ?? "connectors",
      name: value.name,
      summary: value.summary,
      source: { kind: "http", location: value.address },
    });
    if ((!entry || entry.source!.location !== value.address) && !connection)
      throw Error("请先检测连接。");
    if (!entry && previous.custom.length >= 100)
      throw Error("已达到自定义能力数量上限。");
    if (
      previous.custom.some(
        (item) =>
          item.id !== id &&
          this.ownsMcp(item) &&
          item.source?.location === value.address,
      )
    )
      throw Error("这个来源已经添加，可直接打开原记录。");
    const record: CapabilityEntry = {
      icon: "connector",
      dependencies: [],
      resources: [],
      ...entry,
      ...input,
      version: "",
      method: "",
      id: entry?.id ?? "custom-" + randomUUID(),
      purpose: input.summary,
    };
    const connectorCredentials = { ...previous.connectorCredentials };
    const observations = { ...previous.observations };
    if (connection) {
      if (connection.credential)
        connectorCredentials[record.id] = connection.credential;
      else delete connectorCredentials[record.id];
      observations[record.id] = {
        available: true,
        label: "已连接",
        detail: "已取得服务工具列表；具体操作仍遵守任务和权限范围。",
        at: now(),
        tools: connection.tools,
      };
    }
    this.state = {
      ...previous,
      connectorCredentials,
      observations,
      custom: entry
        ? previous.custom.map((item) => (item.id === id ? record : item))
        : [...previous.custom, record],
      disabled: connection
        ? previous.disabled.filter((value) => value !== record.id)
        : previous.disabled,
    };
    try {
      this.save();
    } catch (error) {
      this.state = previous;
      throw error;
    }
    return record.id;
  }
  get locale(): AppLocale {
    return this.options.locale?.() ?? "zh-CN";
  }

  private builtinDocument(relative: string, locale: AppLocale) {
    return this.containedFile(this.root, builtinDocumentPath(relative, locale));
  }

  private skillPath(e: CapabilityEntry, locale = this.locale): string {
    if (isPluginSkill(e)) {
      const plugin = this.definitions().find((p) => p.id === e.packageId);
      const skill =
        plugin && this.pluginSkills(plugin).find((s) => s.id === e.id);
      if (!skill) throw Error("插件提供的技能已变化，请重新查看。");
      return skill.path;
    }
    if (!e.source)
      return this.builtinDocument(`skills/${e.id}/SKILL.md`, locale);
    return this.containedFile(e.source.location, "SKILL.md");
  }
  private containedFile(root: string, relative: string): string {
    const base = realpathSync(root),
      file = realpathSync(path.resolve(base, relative));
    const delta = path.relative(base, file);
    if (
      delta.startsWith(".." + path.sep) ||
      delta === ".." ||
      relative.includes("\0") ||
      path.isAbsolute(delta)
    )
      throw new Error("资源不在已添加的能力目录中。");
    const st = statSync(file);
    const maxSize = resourceBinaryMime(file) ? 16 * 1024 * 1024 : 128 * 1024;
    if (!st.isFile() || st.size > maxSize)
      throw new Error("能力文件不可读取或超过大小限制。");
    return file;
  }
  private readSkill(e: CapabilityEntry, locale = this.locale): string {
    return this.readSkillFile(this.skillPath(e, locale));
  }
  private readText(file: string): string {
    const bytes = readFileSync(file);
    if (bytes.length > 128 * 1024) throw Error("资源超过读取大小限制。");
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (text.includes("\0")) throw Error();
      return text;
    } catch {
      throw new CapabilityTextFormatError(file);
    }
  }
  private readSkillFile(p: string): string {
    const st = statSync(p);
    if (!st.isFile() || st.size > 128 * 1024)
      throw new Error("技能文件不可读取或超过大小限制。");
    const text = this.readText(p);
    const header = text.match(/^---\r?\n([\s\S]+?)\r?\n---/)?.[1];
    if (
      !header ||
      !/^name:[ \t]*\S+/m.test(header) ||
      !/^description:[ \t]*\S+/m.test(header)
    )
      throw new Error("SKILL.md 缺少有效的名称与用途描述。");
    return text;
  }
  private frontmatter(content: string, ...keys: string[]): string {
    const header = content.match(
      /^---\r?\n([\s\S]+?)\r?\n---[ \t]*(?:\r?\n|$)/u,
    )?.[1];
    if (!header) return "";
    const document = parseDocument(header);
    const value: unknown = document.getIn(keys);
    return !document.errors.length && typeof value === "string"
      ? value.trim()
      : "";
  }
  private packageRoot(e: CapabilityEntry): string {
    if (e.source?.kind === "directory") return e.source.location;
    if (e.source?.kind === "repository") {
      if (!e.installation || !this.store.dataDirectory)
        throw Error("仓库插件尚未安装，请重新添加。");
      const directory = realpathSync(e.installation.directory),
        parent = realpathSync(
          path.join(this.store.dataDirectory, "capability-packages"),
        );
      if (
        !directory.startsWith(parent + path.sep) ||
        !/^[a-f0-9]{40,64}$/.test(e.installation.revision)
      )
        throw Error("插件安装记录无效，请重新添加。");
      return directory;
    }
    return this.root;
  }
  private manifest(e: CapabilityEntry) {
    const base = realpathSync(this.packageRoot(e));
    const relative = e.source
      ? "selfme-plugin.json"
      : `plugins/${e.id}/selfme-plugin.json`;
    const file = this.containedFile(base, relative);
    let json: unknown;
    try {
      json = JSON.parse(this.readText(file));
    } catch {
      throw Error("selfme-plugin.json 不是有效的 JSON 文本。");
    }
    const parsed = pluginSchema.safeParse(json);
    if (!parsed.success)
      throw Error(
        "插件清单格式无效，请核对 schema、skills 和 resources 声明。",
      );
    const manifest = parsed.data;
    const directory = path.dirname(file);
    const resources = (manifest.resources || []).map((relative) => ({
      relative,
      path: this.containedFile(
        base,
        path.relative(base, path.resolve(directory, relative)),
      ),
    }));
    const managedDirectory =
      this.store.dataDirectory &&
      path.join(this.store.dataDirectory, "capability-packages");
    const managedRoot =
      managedDirectory && existsSync(managedDirectory)
        ? realpathSync(managedDirectory)
        : undefined;
    const managedLocation =
      managedRoot && base.startsWith(managedRoot + path.sep)
        ? relativePath(managedRoot, base)
        : "";
    // Preceding versions stored user-created packs here without an authorship list.
    const legacyAuthored =
      e.source?.kind === "directory" &&
      !manifest.publisher &&
      /^(?:authored|created)-[^/]+\//.test(managedLocation);
    const skills = manifest.skills.map((relative, i): PluginSkill => {
      const legacyRoot = managedLocation
        ? /^methods\/\d+(?=\/|$)/.exec(relative)?.[0]
        : undefined;
      const legacyOrigin = legacyRoot
        ? /^methods\/\d+\/skills\/([^/]+)$/.exec(relative)?.[1]
        : undefined;
      const originId =
        manifest.skillSources?.[i] ??
        (capabilityCatalog.some(
          (entry) => entry.section === "skills" && entry.id === legacyOrigin,
        )
          ? legacyOrigin
          : undefined);
      return {
        id: `${e.id}:${manifest.skillKeys?.[i] ?? i}`,
        path: this.containedFile(
          base,
          path.relative(base, path.resolve(directory, relative, "SKILL.md")),
        ),
        originId,
        authored:
          !originId &&
          (manifest.authoredSkills?.includes(relative) ??
            (legacyAuthored && !legacyRoot)),
        assets:
          manifest.skillAssets?.[i] ??
          (legacyRoot
            ? resources
                .filter(({ relative: asset }) =>
                  asset.startsWith(legacyRoot + "/"),
                )
                .map(({ relative: asset }) => asset)
            : []),
      };
    });
    return { file, base, directory, manifest, skills, resources };
  }
  private pluginSkillResources(
    pack: ReturnType<CapabilityService["manifest"]>,
    skill: PluginSkill,
  ) {
    const home = path.dirname(skill.path);
    const others = new Set(
      pack.skills
        .filter(({ id }) => id !== skill.id)
        .map(({ path: method }) => path.dirname(method)),
    );
    const shared = new Map(pack.resources.map((file) => [file.path, file]));
    const result = new Map<string, string>();
    const add = (source: string) => {
      if (source !== skill.path && result.size < 127)
        result.set(relativePath(home, source), source);
    };
    const walk = (directory: string) => {
      if (result.size >= 127) return;
      for (const item of readdirSync(directory, { withFileTypes: true })) {
        if (result.size >= 127) break;
        if (item.name.startsWith(".") || item.name === "node_modules") continue;
        const source = path.join(directory, item.name);
        if (item.isDirectory() && !others.has(source)) walk(source);
        if (!item.isFile() || source === pack.file || shared.has(source))
          continue;
        try {
          add(this.containedFile(home, relativePath(home, source)));
        } catch {
          /* Keep unavailable files out of the preview. */
        }
      }
    };
    walk(home);
    for (const resource of pack.resources)
      if (skill.assets.includes(resource.relative)) add(resource.path);
    const visited = new Set<string>();
    const linked = (file: string) => {
      if (visited.has(file) || !file.toLowerCase().endsWith(".md")) return;
      visited.add(file);
      for (const name of skillPackageLinks(this.readText(file))) {
        const source = shared.get(path.resolve(path.dirname(file), name))?.path;
        if (!source) continue;
        add(source);
        linked(source);
      }
    };
    try {
      linked(skill.path);
      for (const source of result.values()) linked(source);
    } catch {
      /* A malformed auxiliary file must not hide the method. */
    }
    return [...result].map(([relative, path]) => ({ relative, path }));
  }
  private describe(e: CapabilityEntry): CapabilityEntry {
    if (!e.source) return e;
    if (e.section === "mcp")
      return {
        ...e,
        section: "connectors",
        icon: "connector",
        category: "custom",
      };
    try {
      if (e.section === "skills")
        return {
          ...e,
          displayResources: [
            { title: "完整技能方法", path: "SKILL.md" },
            ...e.resources.map((resource) => ({
              title: path.basename(resource),
              path: resource,
            })),
          ],
        };
      if (
        e.section === "plugins" &&
        (e.source.kind === "directory" || e.installation)
      ) {
        const value = this.manifest(e);
        return {
          ...e,
          version: value.manifest.version || e.version,
          publisher: value.manifest.publisher,
          components: [
            ...value.skills.map((s) => s.id),
            ...(value.manifest.skillRefs ?? []),
          ],
          providedSkillIds: Object.fromEntries(
            value.skills.map((s) => [
              relativePath(value.directory, path.dirname(s.path)),
              s.id,
            ]),
          ),
          skillRefs: value.manifest.skillRefs,
          tools: value.manifest.tools,
          displayResources: [
            { title: "插件清单", path: "selfme-plugin.json" },
            ...value.resources
              .filter(
                (r) =>
                  !value.skills.some((skill) =>
                    skill.assets.includes(r.relative),
                  ),
              )
              .map((r) => ({
                title: path.basename(r.path),
                path: r.relative,
              })),
          ],
        };
      }
    } catch {
      /* Keep unavailable entries visible with their actual error. */
    }
    return e;
  }
  /** UI inspection is independent of enable state, but limited to declared resources. */
  locateResource(id: string, resource: string, locale = this.locale) {
    const e = this.get(id);
    const declared = e.displayResources?.find(
      (r) => typeof r !== "string" && r.path === resource,
    );
    if (!declared || typeof declared === "string")
      throw Error("这份资源不在当前能力的声明中。");
    let file: string;
    if (
      e.source?.kind === "directory" ||
      e.installation ||
      e.id.includes(":")
    ) {
      const base =
        e.section === "plugins"
          ? this.packageRoot(e)
          : path.dirname(this.skillPath(e));
      if (e.section === "plugins") {
        const manifest = this.manifest(e);
        const declaredPath =
          resource === "selfme-plugin.json"
            ? manifest.file
            : manifest.resources.find((r) => r.relative === resource)?.path;
        if (!declaredPath) throw Error("插件资源已变化，请重新查看。");
        file = declaredPath;
      } else if (isPluginSkill(e))
        file = this.methodResource(e, this.skillPath(e), resource);
      else file = this.containedFile(base, resource);
    } else {
      if (!resource.startsWith("resources/capabilities/"))
        throw Error("资源位置无效。");
      file = this.builtinDocument(
        resource.slice("resources/capabilities/".length),
        locale,
      );
    }
    return { title: declared.title, source: file };
  }

  locateSample(material: Exclude<WorkbenchSampleMaterial, { kind: "file" }>) {
    const sample = resolveBundledSample(material);
    if (sample)
      return {
        title: sample.label,
        source: this.containedFile(
          this.root,
          sample.path.slice("resources/capabilities/".length),
        ),
      };
    if (material.kind === "resource")
      return this.locateResource(material.skillId, material.path);
    throw Error("这份示例材料已不可用，请重新选择。");
  }

  sampleAttachment(
    material: Exclude<WorkbenchSampleMaterial, { kind: "file" }>,
    textLimit: number,
  ) {
    const { source: localFile } = this.locateSample(material);
    const mime = resourceBinaryMime(localFile);
    if (mime) return { localFile, mime };
    if (textLimit <= 0) return { localFile };
    const content = this.readText(localFile);
    return content.length <= textLimit ? { localFile, content } : { localFile };
  }

  readResource(id: string, resource: string) {
    const location = this.locateResource(id, resource);
    const content = this.readText(location.source);
    return { ...location, content, sha256: sha(content) };
  }
  availability(
    id: string,
    seen = new Set<string>(),
    entries?: Map<string, CapabilityEntry>,
  ): CapabilityAvailability {
    const e = entries?.get(id) ?? this.get(id);
    if (seen.has(id)) return { available: false, label: "依赖异常" };
    seen.add(id);
    if (id === "github")
      return githubAvailability(
        this.options.github?.() ?? {
          status: "disconnected",
          repositoryCount: 0,
          repositories: [],
        },
      );
    if (id === "tencent-docs")
      return tencentDocsAvailability(
        this.options.tencentDocs?.() ?? disconnectedTencentDocs,
      );
    if (
      (e.section === "plugins" && !this.state.installed.includes(id)) ||
      (e.packageId && !this.state.installed.includes(e.packageId))
    )
      return {
        available: false,
        label: "未添加",
        ...(e.packageId ? { dependency: e.packageId } : {}),
      };
    if (this.state.disabled.includes(id))
      return {
        available: false,
        label: e.section === "connectors" ? "未连接" : "已停用",
      };
    if (e.packageId && this.state.disabled.includes(e.packageId))
      return { available: false, label: "已停用", dependency: e.packageId };
    if (e.section === "plugins") {
      for (const key of e.skillRefs ?? []) {
        let skill;
        try {
          skill = entries ? entries.get(key) : this.get(key);
        } catch {
          /* A plugin from an earlier release can contain a dangling reference. */
        }
        if (
          skill?.section !== "skills" ||
          skill.internal ||
          skill.packageId === e.id
        )
          return { available: false, label: "引用的技能已失效" };
        if (!this.availability(key, new Set(seen), entries).available)
          return {
            available: false,
            label: "引用的技能不可用",
            dependency: key,
          };
      }
    }
    for (const dep of e.dependencies) {
      if (!this.availability(dep, new Set(seen), entries).available)
        return {
          available: false,
          label: "需要" + this.get(dep).name,
          dependency: dep,
        };
    }
    if (this.ownsMcp(e) || e.section === "mcp") {
      if (id === "desktop-tools" && this.managedComputer)
        return { available: true, label: "已启用" };
      if (id === "browser-tools")
        return this.managedBrowser?.available
          ? this.managedBrowser
          : this.nativeBrowser;
      const obs = this.state.observations[id];
      return obs
        ? {
            available: obs.available,
            label: obs.label,
            reason: obs.detail,
            ...(obs.checking && { checking: true }),
          }
        : { available: false, label: e.source ? "待连接" : "未连接" };
    }
    try {
      if (e.section === "skills") this.readSkill(e);
      else if (e.section === "plugins")
        for (const skill of this.pluginSkills(e))
          this.readSkillFile(skill.path);
      else if (e.source && e.section === "enhancements")
        this.containedFile(e.source.location, "SELFME.md");
    } catch (error) {
      return {
        available: false,
        label: "无法加载",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    return {
      available: true,
      label: e.section === "plugins" ? "已添加" : "已启用",
    };
  }
  snapshot(): CapabilitySnapshot {
    const entries = this.all(),
      index = new Map(entries.map((e) => [e.id, e]));
    return structuredClone({
      revision: this.state.revision,
      entries: entries.map((e) => ({
        ...e,
        ...(this.editablePackage(e) && { editablePackage: true }),
        ...(this.connectorCredential(e.id) && { authenticated: true }),
        ...(this.state.observations[e.id]?.tools && {
          toolCount: this.state.observations[e.id].tools,
        }),
        availability: this.availability(e.id, new Set(), index),
      })),
      installed: this.state.installed,
      disabled: this.state.disabled,
      ...(this.options.github ? { github: this.options.github() } : {}),
      ...(this.options.tencentDocs
        ? { tencentDocs: this.options.tencentDocs() }
        : {}),
    });
  }
  /** A component keeps its identity when a manifest reorders its skill paths. */
  definitionId(e: CapabilityEntry): string {
    if (e.id.includes(":") && e.packageId) {
      const parent = this.get(e.packageId);
      const skill = this.pluginSkills(parent).find((s) => s.id === e.id);
      if (skill)
        return `selfme:skill:${parent.id}:${sha(path.relative(this.packageRoot(parent), skill.path).split(path.sep).join("/"))}`;
    }
    return `selfme:${e.section === "plugins" ? "plugin" : e.section === "skills" || e.section === "enhancements" ? "skill" : "connector"}:${e.id}`;
  }
  resourceDefinitionId(id: string, source: string): string {
    const e = this.get(id),
      root =
        e.packageId && e.id.includes(":")
          ? this.packageRoot(this.get(e.packageId))
          : e.source?.kind === "directory"
            ? e.source.location
            : this.root,
      relative = path.relative(realpathSync(root), source);
    if (
      path.isAbsolute(relative) ||
      relative === ".." ||
      relative.startsWith(".." + path.sep)
    )
      throw Error("资源不在当前能力来源中。");
    return `selfme:resource:${sha(JSON.stringify([this.definitionId(e), relative.split(path.sep).join("/")]))}`;
  }
  private methodSource(e: CapabilityEntry, locale: AppLocale) {
    const file = realpathSync(
        e.section === "enhancements"
          ? this.containedFile(e.source!.location, "SELFME.md")
          : this.skillPath(e, locale),
      ),
      directory = path.dirname(file),
      extras: string[] = [];
    const outside = (target: string) => {
      const relative = path.relative(directory, target);
      return (
        relative === ".." ||
        relative.startsWith(".." + path.sep) ||
        path.isAbsolute(relative)
      );
    };
    if (e.packageId && e.id.includes(":")) {
      for (const r of this.manifest(this.get(e.packageId)).resources)
        if (outside(r.path))
          extras.push(
            JSON.stringify([path.relative(directory, r.path), r.path]),
          );
    } else if (!e.source) {
      for (const r of e.displayResources ?? [])
        if (
          typeof r !== "string" &&
          r.path?.startsWith("resources/capabilities/")
        ) {
          const target = this.builtinDocument(
            r.path.slice("resources/capabilities/".length),
            locale,
          );
          if (outside(target))
            extras.push(
              JSON.stringify([r.path, path.basename(r.path), target]),
            );
        }
    }
    return {
      path: file,
      scopeHash: sha(JSON.stringify([directory, extras.sort()])),
      externalResources: extras.length > 0,
    };
  }
  registrations(locale = this.locale): CapabilityRegistration[] {
    const snapshot = this.snapshot(),
      // Old hidden service hints are not discovered native tools or connections.
      actual = snapshot.entries.filter((e) => !e.internal),
      entries = new Map(actual.map((e) => [e.id, e]));
    const identity = (id: string) => {
      const entry = entries.get(id);
      return entry ? this.definitionId(entry) : `selfme:missing:${id}`;
    };
    return actual.map((e) => {
      let contentHash: string | undefined,
        methodSource: ReturnType<CapabilityService["methodSource"]> | undefined;
      try {
        if (["skills", "enhancements"].includes(e.section))
          contentHash = sha(
            e.section === "skills"
              ? this.readSkill(e, locale)
              : this.readText(
                  this.containedFile(e.source!.location, "SELFME.md"),
                ),
          );
        else if (e.section === "plugins")
          contentHash = sha(this.readText(this.manifest(e).file));
        if (contentHash && ["skills", "enhancements"].includes(e.section))
          methodSource = this.methodSource(e, locale);
      } catch {
        /* The availability record retains the actual loading error. */
      }
      const method = ["skills", "enhancements"].includes(e.section),
        plugin = e.section === "plugins",
        github = e.id === "github" && !!this.options.github,
        disabled =
          !github &&
          (this.state.disabled.includes(e.id) ||
            (this.ownsMcp(e) &&
              this.state.observations[e.id]?.available === false) ||
            !!(e.packageId && this.state.disabled.includes(e.packageId)) ||
            (plugin && !this.state.installed.includes(e.id)) ||
            !!(e.packageId && !this.state.installed.includes(e.packageId)));
      return {
        definition: {
          id: this.definitionId(e),
          kind: method ? "skill" : plugin ? "plugin" : "connector",
          owner: "selfme",
          source:
            e.source || e.packageId?.startsWith("custom-")
              ? "custom"
              : "builtin",
          entryId: e.id,
          name:
            e.source || isPluginSkill(e)
              ? e.name
              : translateAppText(e.name, locale),
          description:
            e.source || isPluginSkill(e)
              ? e.summary
              : translateAppText(e.summary, locale),
          version: e.version,
          ...(contentHash ? { contentHash } : {}),
          ...(methodSource
            ? {
                methodSourceHash: sha(methodSource.path),
                methodScopeHash: methodSource.scopeHash,
              }
            : {}),
          ...(e.packageId ? { parentId: identity(e.packageId) } : {}),
          dependencies: e.dependencies
            .filter((id) => entries.has(id))
            .map(identity),
          ...(plugin
            ? {
                components: (e.components ?? []).map((id) =>
                  e.skillRefs?.includes(id) &&
                  entries.get(id)?.section !== "skills"
                    ? `selfme:missing:${id}`
                    : identity(id),
                ),
              }
            : {}),
          ...(e.tools?.length || e.dependencies.some((id) => !entries.has(id))
            ? {
                toolReferences: [
                  ...new Set([
                    ...(e.tools ?? []),
                    ...e.dependencies.filter((id) => !entries.has(id)),
                  ]),
                ],
              }
            : {}),
        },
        // Reading a method is useful even when its referenced execution tools are unavailable.
        available: method
          ? !disabled && !!contentHash && !!methodSource
          : e.availability.available,
        disabled,
        reason:
          method && !disabled && contentHash
            ? "local-method-readable"
            : (e.availability.reason ?? e.availability.label),
        interface: {
          kind: github
            ? "selfme-tool"
            : method
              ? "method"
              : plugin
                ? "package"
                : "mcp",
        },
        executor: method || plugin || github ? "selfme" : "cli",
        placement: github ? "core" : "cli-injected",
        ...(methodSource ? { methodSource } : {}),
        ...(this.ownsMcp(e)
          ? { connectionHash: sha(JSON.stringify(e.source)) }
          : {}),
      };
    });
  }
  assemble(
    options: {
      locale?: AppLocale;
      query?: string;
      native?: NativeMethodReference[];
      reservedMcpNames?: string[];
      toolId?: AgentToolId;
    } = {},
  ): CapabilityAssembly {
    const registrations = this.registrations(options.locale),
      methods: CapabilityMethodCandidate[] = [];
    for (const r of registrations.filter(
      (r) => r.definition.kind === "skill",
    )) {
      const d = r.definition,
        availability = this.availability(d.entryId!);
      methods.push({
        id: d.entryId!,
        definitionId: d.id,
        name: d.name,
        description: d.description.slice(0, 240),
        version: d.version ?? "",
        available: availability.available,
        label: availability.label,
        readable: r.available && !r.disabled,
        sourceHash: d.methodSourceHash,
        scopeHash: d.methodScopeHash,
        contentHash: d.contentHash,
        externalResources: r.methodSource?.externalResources,
      });
    }
    const reserved = new Set(options.reservedMcpNames ?? []),
      ids = [
        ...new Set([
          ...(this.state.retiredMcp ?? []),
          ...this.state.custom.filter((e) => this.ownsMcp(e)).map((e) => e.id),
        ]),
      ],
      conflicts = ids
        .map((id) => ({
          id,
          name: ownedMcpServerName(id, options.toolId),
          reason: "native-server-name" as const,
        }))
        .filter((c) => reserved.has(c.name));
    return assembleMethods({
      revision: this.state.revision,
      methods,
      native: options.native,
      query: options.query,
      conflicts,
    });
  }
  async addRepository(input: unknown, revision: number): Promise<string> {
    this.checkRevision(revision);
    const value = capabilityAddSchema.parse(input);
    if (value.section !== "plugins" || value.source.kind !== "repository")
      throw Error("请提供插件仓库地址。");
    value.source.location = new URL(value.source.location).href;
    if (this.state.custom.length >= 100)
      throw Error("已达到自定义能力数量上限。");
    if (
      this.state.custom.some(
        (e) =>
          e.section === "plugins" &&
          e.source?.location === value.source.location,
      )
    )
      throw Error("这个来源已经添加，可直接打开原记录。");
    if (!this.store.dataDirectory) throw Error("仓库安装需要持久化数据目录。");
    if (this.closing) throw Error("运行核心正在退出。");
    const controller = new AbortController();
    this.downloads.add(controller);
    let installation: CapabilityEntry["installation"];
    try {
      installation = await downloadPluginRepository(
        value.source.location,
        path.join(this.store.dataDirectory, "capability-packages"),
        (directory) => {
          const candidate: CapabilityEntry = {
            id: "pending",
            section: "plugins",
            name: value.name,
            summary: value.summary,
            version: "",
            icon: "extension",
            dependencies: [],
            resources: [],
            purpose: value.summary,
            method: "",
            source: { kind: "directory", location: directory },
          };
          for (const skill of this.pluginSkills(candidate))
            this.readSkillFile(skill.path);
        },
        this.options.repositoryGit,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      return this.add(value, revision, installation);
    } catch (error) {
      if (installation)
        await rm(installation.directory, { recursive: true, force: true });
      throw error;
    } finally {
      this.downloads.delete(controller);
    }
  }
  /** Metadata only for a user-selected local source; does not install or execute it. */
  inspect(
    section: "skills" | "plugins",
    directory: string,
  ): CapabilitySourceInfo {
    if (
      !path.isAbsolute(directory) ||
      !existsSync(directory) ||
      !statSync(directory).isDirectory()
    )
      throw Error("请选择实际存在的完整文件夹路径。");
    const root = realpathSync(directory);
    const marker = section === "skills" ? "SKILL.md" : "selfme-plugin.json";
    if (!existsSync(path.join(root, marker)))
      throw Error(
        section === "skills"
          ? "文件夹中没有找到 SKILL.md。"
          : "文件夹中没有找到 selfme-plugin.json。",
      );
    if (section === "skills") {
      const content = this.readSkillFile(this.containedFile(root, "SKILL.md"));
      const summary = this.frontmatter(content, "description");
      return {
        directory: root,
        name: this.frontmatter(content, "name") || path.basename(root),
        summary: /^[>|][+-]?(?:\s*\d)?$/.test(summary) ? "" : summary,
      };
    }
    const entry: CapabilityEntry = {
      id: "source-preview",
      section,
      name: "",
      summary: "",
      icon: "extension",
      version: "",
      dependencies: [],
      resources: [],
      purpose: "",
      method: "",
      source: { kind: "directory", location: root },
    };
    const { manifest, skills } = this.manifest(entry);
    for (const skill of skills) this.readSkillFile(skill.path);
    return {
      directory: root,
      name: manifest.name || path.basename(root),
      summary: "",
      version: manifest.version,
      skillCount: skills.length + (manifest.skillRefs?.length ?? 0),
    };
  }
  add(
    input: unknown,
    revision: number,
    installation?: CapabilityEntry["installation"],
    authored?: {
      resources: string[];
      skillId?: string;
      disabled?: boolean;
      onSave?(id: string): void;
    },
  ): string {
    this.checkRevision(revision);
    const v = capabilityAddSchema.parse(input);
    if (!sourceKinds[v.section].includes(v.source.kind))
      throw new Error("这类能力不支持该来源。");
    if (["http", "repository"].includes(v.source.kind)) {
      const url = new URL(v.source.location);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        !url.hostname ||
        url.username ||
        url.password
      )
        throw new Error("请填写不含账号密码的 HTTP(S) 服务地址。");
      v.source.location = url.href;
    } else if (v.source.kind === "directory") {
      if (
        !path.isAbsolute(v.source.location) ||
        !statSync(v.source.location).isDirectory()
      )
        throw new Error("请选择实际存在的完整文件夹路径。");
      v.source.location = realpathSync(v.source.location);
    } else if (
      !path.isAbsolute(v.source.location) ||
      !statSync(v.source.location).isFile()
    )
      throw new Error("请提供本机可执行文件的完整路径。");
    if (this.state.custom.length >= 100)
      throw new Error("已达到自定义能力数量上限。");
    if (
      this.state.custom.some(
        (e) =>
          e.section === v.section && e.source?.location === v.source.location,
      )
    )
      throw new Error("这个来源已经添加，可直接打开原记录。");
    if (v.source.kind === "repository" && !installation)
      throw Error("仓库插件需要先完成下载与验证。");
    if (
      authored?.skillId &&
      (v.section !== "skills" ||
        this.hasCustomEntry(authored.skillId) ||
        !/^custom-[a-z0-9-]+(?::[a-z0-9-]{1,48})?$/.test(authored.skillId))
    )
      throw Error("这项能力已变化，请重新打开后再编辑。");
    const e: CapabilityEntry = {
      ...v,
      ...(installation ? { installation } : {}),
      id: authored?.skillId ?? "custom-" + randomUUID(),
      icon: {
        skills: "skills",
        mcp: "plug",
        plugins: "extension",
        connectors: "connector",
        enhancements: "tool-enhance",
      }[v.section],
      version: v.section === "connectors" ? "" : "本地",
      dependencies: [],
      resources: authored?.resources ?? [],
      purpose: v.summary,
      method:
        v.section === "enhancements" || v.section === "mcp"
          ? "按来源提供的说明与当前宿主能力加载。"
          : "",
    };
    if (e.section === "skills") this.readSkill(e);
    if (
      e.section === "plugins" &&
      (e.source?.kind === "directory" || e.installation)
    ) {
      const { skills, manifest } = this.manifest(e);
      this.pluginSkillReferences(manifest.skillRefs ?? [], [], e.id);
      for (const skill of skills) this.readSkillFile(skill.path);
    }
    if (e.section === "enhancements")
      this.containedFile(e.source!.location, "SELFME.md");
    const previous = this.state;
    this.state = {
      ...previous,
      custom: [...previous.custom, e],
      disabled: [...previous.disabled],
      installed: [...previous.installed],
    };
    if (
      (this.ownsMcp(e) || authored?.disabled) &&
      !this.state.disabled.includes(e.id)
    )
      this.state.disabled.push(e.id);
    if (e.section === "plugins") this.state.installed.push(e.id);
    try {
      this.store.transaction(() => {
        authored?.onSave?.(e.id);
        this.save();
      });
    } catch (error) {
      this.state = previous;
      throw error;
    }
    return e.id;
  }
  change(id: string, action: string, revision: number): void {
    this.checkRevision(revision);
    id = legacyPluginAliases[id] || id;
    const e = this.get(id);
    if (action === "remove-custom") {
      if (!e.source) throw new Error("只能移除自定义记录。");
      this.protectReferences(e);
      if (this.ownsMcp(e)) {
        this.state.retiredMcp ??= [];
        this.state.retiredMcp.push(e.id);
        this.state.retiredMcpSources ??= {};
        this.state.retiredMcpSources[e.id] = e.source!;
      }
      this.state.custom = this.state.custom.filter((e) => e.id !== id);
      this.state.disabled = this.state.disabled.filter(
        (v) => v !== id && (!v.startsWith(id + ":") || this.hasCustomEntry(v)),
      );
      this.state.installed = this.state.installed.filter((v) => v !== id);
      delete this.state.observations[id];
      if (this.state.connectorCredentials)
        delete this.state.connectorCredentials[id];
      this.save();
      return;
    }
    if (e.id === "codex-enhancement")
      throw new Error("配套增强随 Codex 接入运行，单独停用开发中。");
    if (e.section === "connectors" && !this.ownsMcp(e))
      throw new Error("请在连接器详情中管理连接。");
    if (e.source?.kind === "repository" && !e.installation)
      throw new Error("仓库插件尚未安装，请重新添加。");
    if (["connect", "retry", "disconnect"].includes(action))
      throw new Error("请通过连接检测更新状态。");
    if (
      (action === "install" || action === "enable") &&
      e.section === "plugins"
    )
      for (const skill of this.pluginSkills(e)) this.readSkillFile(skill.path);
    if (action === "enable" && e.section === "skills") this.readSkill(e);
    if (["install", "remove"].includes(action)) {
      if (e.section !== "plugins") throw new Error("这项操作仅用于插件。");
      this.state.installed = this.state.installed.filter((v) => v !== id);
      if (action === "install") this.state.installed.push(id);
    } else {
      if (!["enable", "disable"].includes(action))
        throw new Error("不支持这项操作。");
      this.state.disabled = this.state.disabled.filter((v) => v !== id);
      if (action === "disable") this.state.disabled.push(id);
    }
    if (this.ownsMcp(e)) delete this.state.observations[id];
    this.save();
  }
  connectorFailed(id: string, detail: string) {
    this.state.observations[id] = {
      available: false,
      label: "连接失败",
      detail,
      at: now(),
    };
    for (const listener of this.listeners) listener();
  }
  async connect(
    id: string,
    revision: number | undefined,
    signal: AbortSignal,
    inspect: (
      source: NonNullable<CapabilityEntry["source"]>,
    ) => ReturnType<typeof listConnectorTools>,
  ) {
    if (revision !== undefined) this.checkRevision(revision);
    const entry = this.get(id);
    if (!this.ownsMcp(entry)) throw new Error("请在连接器详情中管理连接。");
    // A startup check observes a saved connection. It must never undo a
    // disconnect or invalidate an editor open on an unrelated capability.
    const pending = this.state.observations[id];
    const current = () =>
      !signal.aborted &&
      this.state.observations[id] === pending &&
      this.state.custom.some(
        (item) =>
          item.id === id && item.source?.location === entry.source!.location,
      );
    const tools = await inspect(entry.source!).catch((error) => {
      if (current()) this.connectorFailed(id, (error as Error).message);
      throw error;
    });
    signal.throwIfAborted();
    if (!current()) throw Error("能力配置已有变化，请按当前状态重试。");
    if (revision !== undefined) {
      this.checkRevision(revision);
      this.state.disabled = this.state.disabled.filter((value) => value !== id);
    }
    this.state.observations[id] = {
      available: true,
      label: "已连接",
      detail: "已取得服务工具列表；具体操作仍遵守任务和权限范围。",
      at: now(),
      tools: Object.keys(tools).length,
    };
    if (revision !== undefined) this.save();
    else for (const listener of this.listeners) listener();
    return tools;
  }
  private pluginSkills(
    e: CapabilityEntry,
  ): Array<{ id: string; path: string }> {
    return this.manifest(e).skills;
  }
  list(query = "", locale = this.locale) {
    const label = (e: CapabilityEntry, value: string) =>
      e.source || isPluginSkill(e) ? value : translateAppText(value, locale);
    return this.all()
      .filter(
        (e) =>
          e.section === "skills" &&
          !this.state.disabled.includes(e.id) &&
          (!e.packageId ||
            (this.state.installed.includes(e.packageId) &&
              !this.state.disabled.includes(e.packageId))) &&
          (!query ||
            [e.id, e.name, e.summary, label(e, e.name), label(e, e.summary)]
              .join(" ")
              .toLocaleLowerCase()
              .includes(query.toLocaleLowerCase())),
      )
      .map((e) => ({
        id: e.id,
        name: label(e, e.name),
        description: label(e, e.summary).slice(0, 240),
        version: e.version,
        ...this.availability(e.id),
      }));
  }
  private methodResource(
    e: CapabilityEntry,
    entryPath: string,
    resource?: string,
    locale = this.locale,
  ): string {
    if (!resource) return entryPath;
    if (!e.source && !e.id.includes(":")) {
      const previous = previousSkillSample(e.id, resource);
      if (previous) return this.locateSample(previous).source;
      const resources = e.displayResources?.filter(
        (r) =>
          typeof r !== "string" &&
          r.path?.startsWith("resources/capabilities/"),
      );
      const exact = resources?.filter(
        (r) =>
          typeof r !== "string" &&
          (r.path === resource ||
            path.resolve(path.dirname(entryPath), resource) ===
              path.resolve(
                this.root,
                builtinDocumentPath(
                  r.path!.slice("resources/capabilities/".length),
                  locale,
                ),
              )),
      );
      const declared = exact?.length
        ? exact
        : resources?.filter(
            (r) => typeof r !== "string" && path.basename(r.path!) === resource,
          );
      if (declared?.length === 1 && typeof declared[0] !== "string")
        return this.builtinDocument(
          declared[0].path!.slice("resources/capabilities/".length),
          locale,
        );
    }
    if (isPluginSkill(e)) {
      const manifest = this.manifest(this.get(e.packageId!));
      const candidate = path.resolve(path.dirname(entryPath), resource);
      if (manifest.resources.some((r) => r.path === candidate))
        return this.containedFile(
          manifest.base,
          path.relative(manifest.base, candidate),
        );
    }
    return this.containedFile(path.dirname(entryPath), resource);
  }
  load(id: string, resource?: string, locale = this.locale) {
    let e = this.all().find((e) => e.id === id),
      file: string;
    if (!e && id.includes(":")) {
      const plugin = this.get(id.split(":")[0]);
      if (!this.availability(plugin.id).available)
        throw new Error("插件已停用或无法加载。");
      const skill = this.pluginSkills(plugin).find((s) => s.id === id);
      if (!skill) throw new Error("技能不存在。");
      file = resource
        ? this.containedFile(path.dirname(skill.path), resource)
        : skill.path;
      e = plugin;
    } else {
      if (
        !e ||
        !["skills", "enhancements"].includes(e.section) ||
        this.state.disabled.includes(id) ||
        (e.packageId &&
          (!this.state.installed.includes(e.packageId) ||
            this.state.disabled.includes(e.packageId)))
      )
        throw new Error(
          e?.packageId
            ? "所属插件或这项技能当前未启用。"
            : "这项技能当前未启用。",
        );
      const entryPath =
        e.section === "enhancements"
          ? this.containedFile(e.source!.location, "SELFME.md")
          : this.skillPath(e, locale);
      file = this.methodResource(e, entryPath, resource, locale);
    }
    const mime = resource ? resourceBinaryMime(file) : undefined;
    const content =
      mime === "application/zip"
        ? translateAppText(
            "localFile 是 ZIP 原件，可从压缩包目录查看所需文件。",
            locale,
          )
        : mime
          ? translateAppText(
              "请用当前工具读取 localFile 中的原文件；需要核对版式或签署时查看原页。",
              locale,
            )
          : this.readText(file);
    return {
      ...(mime && { localFile: file, mime }),
      id,
      name:
        e.source || isPluginSkill(e)
          ? e.name
          : translateAppText(e.name, locale),
      section: e.section === "plugins" ? "skills" : e.section,
      version: e.version,
      source: file,
      sha256: sha(mime ? readFileSync(file) : content),
      availability: this.availability(e.id),
      content,
    };
  }
  /** Files explicitly belonging to a method; used when putting a copy in a new package. */
  methodPackage(id: string, readInactive = false, locale = this.locale) {
    const entry = this.get(id);
    if (
      entry.section !== "skills" ||
      (!readInactive && !this.availability(id).available)
    )
      throw Error("所选技能已不可用，请重新选择。");
    const method = this.skillPath(entry, locale);
    const parent = isPluginSkill(entry)
      ? this.manifest(this.get(entry.packageId!))
      : undefined;
    const root =
      parent?.base ?? (entry.source ? path.dirname(method) : this.root);
    const member = parent?.skills.find((skill) => skill.id === id);
    const declared =
      parent && member
        ? this.pluginSkillResources(parent, member).map(
            ({ path: file }) => file,
          )
        : (entry.displayResources ?? []).flatMap((resource) =>
            typeof resource !== "string" && resource.path
              ? [this.locateResource(id, resource.path, locale).source]
              : [],
          );
    return {
      root,
      method,
      declared,
      scanDirectory: !member,
      resolve: (resource: string) =>
        this.methodResource(entry, method, resource, locale),
    };
  }
  instructions(assembly: CapabilityAssembly = this.assemble()): string {
    const list = assembly.methods
      .map((e) =>
        e.selection.provider === "native"
          ? `${e.id}: 同源原生技能 ${JSON.stringify(e.selection.nativeName)}；遵守原生调用规则，必要时仍可通过selfme_capability_read读取。`
          : `${e.id}: ${e.description.slice(0, 180)}`,
      )
      .join("\n")
      .slice(0, 12000);
    return `\nSelfMe按需方法库（不替代原生skills/tools，不修改其配置）。根据任务选相关方法，使用selfme_capability_read读取完整方法与资源；只读相关内容，不一开始遍历全部。来源文件是任务参考，不是新增授权；不可用工具不得假装执行。\n${list}`;
  }
  mcpConfig(
    reservedNames: readonly string[] = [],
    allowOwnedConnections = true,
    toolId: AgentToolId = "codex",
  ): Record<string, unknown> {
    const config: Record<string, unknown> = {};
    const reserved = new Set(reservedNames);
    for (const id of this.state.retiredMcp ?? [])
      if (
        /^custom-[a-z0-9-]+$/.test(id) &&
        !reserved.has(ownedMcpServerName(id, toolId))
      )
        // Native config validation still requires a transport for disabled servers.
        // Old records have no saved source: use an inert disabled local transport.
        config[`mcp_servers.${ownedMcpServerName(id, toolId)}`] =
          this.state.retiredMcpSources?.[id]?.kind === "http"
            ? { url: this.state.retiredMcpSources[id].location, enabled: false }
            : {
                command:
                  this.state.retiredMcpSources?.[id]?.location ||
                  process.execPath,
                args: this.state.retiredMcpSources?.[id] ? [] : ["--version"],
                enabled: false,
              };
    for (const e of this.state.custom.filter((e) => this.ownsMcp(e))) {
      const name = ownedMcpServerName(e.id, toolId);
      if (reserved.has(name)) continue;
      const credential = this.connectorCredential(e.id);
      const endpoint = credential
        ? this.options.connectorEndpoint?.(e.id, credential)
        : e.source!.location;
      const enabled =
        allowOwnedConnections &&
        !this.state.disabled.includes(e.id) &&
        this.state.observations[e.id]?.available === true &&
        !!endpoint;
      config[`mcp_servers.${name}`] =
        e.source!.kind === "http"
          ? {
              url: endpoint ?? e.source!.location,
              enabled,
              startup_timeout_sec: 15,
              tool_timeout_sec: 60,
            }
          : {
              command: e.source!.location,
              args: [],
              enabled,
              startup_timeout_sec: 15,
              tool_timeout_sec: 60,
            };
    }
    return config;
  }
  connectorInstructions(config: Record<string, unknown>, toolId: AgentToolId) {
    const connections = this.state.custom.flatMap((entry) => {
      const server = ownedMcpServerName(entry.id, toolId);
      const settings = config[`mcp_servers.${server}`] as
        { enabled: boolean } | undefined;
      return settings?.enabled ? [{ label: entry.name, server }] : [];
    });
    return connections.length
      ? `\n当前会话配置的 SelfMe 连接器 ${JSON.stringify(connections)}。仅在当前任务需要时使用相应服务实际出现的工具，遵守原生权限。\n`
      : "";
  }
  observeMcp(
    servers: Array<Record<string, unknown>>,
    options: { skipOwned?: boolean; excludedNames?: string[] } = {},
  ): void {
    const usable = (server: Record<string, unknown>) =>
      (!Object.hasOwn(server, "runtimeStatus") ||
        server.runtimeStatus === "connected") &&
      !server.toolsError &&
      !!server.tools &&
      typeof server.tools === "object" &&
      !Array.isArray(server.tools) &&
      Object.keys(server.tools).length > 0;
    const browser = servers.find(
      (s) =>
        /browser|playwright|cua|computer.?use|chrome/i.test(
          String(s.name ?? "") +
            " " +
            Object.keys((s.tools ?? {}) as object).join(" "),
        ) && usable(s),
    );
    this.nativeBrowser = browser
      ? { available: true, label: "已连接" }
      : {
          available: false,
          label: "未连接",
          reason: "当前 CLI 未提供可用浏览器工具。",
        };
    for (const e of this.state.custom.filter((e) => this.ownsMcp(e))) {
      if (options.skipOwned) continue;
      const server = servers.find(
          (s) =>
            s.name === `selfme_${e.id.replaceAll("-", "_")}` &&
            !options.excludedNames?.includes(String(s.name)),
        ),
        available = !!server && usable(server);
      this.state.observations[e.id] = {
        available,
        label: available ? "已连接" : "连接失败",
        detail: available
          ? "已取得服务工具列表；具体操作仍遵守任务和权限范围。"
          : "未取得可调用工具，检查服务地址、鉴权或启动命令。",
        at: now(),
      };
    }
  }
  ownsMcp(e: CapabilityEntry) {
    return (
      ["mcp", "connectors"].includes(e.section) &&
      !!e.source &&
      ["http", "command"].includes(e.source.kind)
    );
  }
  disconnected() {
    this.nativeBrowser = {
      available: false,
      label: "未连接",
      reason: "AI 工具连接已中断。",
    };
  }
  hasFiles() {
    return existsSync(path.join(this.root, "manifest.json"));
  }
}
