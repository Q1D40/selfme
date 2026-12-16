import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { Store, type NativeItem } from "./store.ts";
import { captureFiles, type FileBaseline } from "./file-observation.ts";
import {
  analyzedOutline,
  outlineContent,
  outlineResourceExtensions,
  outlineSourcePriority,
} from "./outline-content.ts";
import type {
  Project,
  ResourceView,
  Run,
  WorkItem,
} from "../../contracts/src/contracts.ts";
import { outlineRunInstructions } from "./codex/outline-tools.ts";
import type { ExperienceReport } from "../../contracts/src/product-experience.ts";
import {
  outlineFeatures,
  outlineReportSchema,
  outlineRunCheckReportSchema,
  type OutlineCheck,
  type OutlineContext,
  type OutlineFeature,
  type OutlineReport,
  type OutlineSnapshot,
  type ProjectOutlineSummary,
  type ProjectOutlineView,
} from "../../contracts/src/product-outline.ts";

const now = () => new Date().toISOString();
const clone = <T>(value: T): T => structuredClone(value);
const readableTypes = new Set([
  "commandExecution",
  "mcpToolCall",
  "webSearch",
  "imageView",
  "localImageView",
]);
interface OutlineLedger extends ProjectOutlineView {
  history: OutlineSnapshot[];
  analysisVersion?: string;
}
interface Operation {
  id: string;
  turnId: string;
  type: string;
  status: string;
  text: string;
  details: string;
  exitCode: number | null;
}
export interface OutlineJob {
  id: string;
  projectId: string;
  token: string;
  basisRevision: number;
  sourceVersion: string;
  startedAt: string;
  cwd: string;
  roots: string[];
  threadId: string | null;
  turnId: string | null;
}
interface LiveJob extends OutlineJob {
  baseline: FileBaseline;
  items: Map<string, Operation>;
  report?: { turnId: string; value: OutlineReport };
  readFiles: Set<string>;
  lastProgressAt: number;
  lastActivityAt: string;
  activity: string;
  progressTimer: NodeJS.Timeout | null;
}
interface RunCheckReport {
  projectId: string;
  runId: string;
  turnId: string;
  context: OutlineContext;
  runRevision: number;
  executionEpoch: number;
  value: ReturnType<typeof outlineRunCheckReportSchema.parse>;
  checks: OutlineCheck[];
}
function version(baseline: FileBaseline): string {
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify({
      roots: baseline.roots,
      partial: baseline.partial,
      omitted: baseline.omitted,
    }),
  );
  for (const [file, entry] of [...baseline.files].sort(([a], [b]) =>
    a.localeCompare(b),
  ))
    hash.update(file + "\0" + entry.content + "\0");
  for (const [file, resource] of [...(baseline.resources ?? [])].sort(
    ([a], [b]) => a.localeCompare(b),
  ))
    hash.update(JSON.stringify([file, resource.size, resource.modifiedAt]));
  for (const [directory, entries] of [...baseline.directories].sort(
    ([a], [b]) => a.localeCompare(b),
  ))
    hash.update(directory + "\0" + [...entries].sort().join("\0"));
  return "sha256:" + hash.digest("hex");
}
function operation(item: WorkItem): Operation {
  return {
    id: item.id,
    turnId: item.turnId,
    type: item.type,
    status: item.status,
    text: item.text,
    details: item.details,
    exitCode: item.exitCode,
  };
}
function retainedExcerpt(text: string, quote: string): string {
  if (text.length <= 10000) return text;
  const at = text.indexOf(quote);
  if (at < 0) return text.slice(0, 2000);
  return text.slice(Math.max(0, at - 1000), Math.max(0, at - 1000) + 10000);
}
function sourceHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}
/** A repeated quote is not enough evidence to invent a source location. */
function sourceRange(content: string, quote: string) {
  const source = content.replace(/\r\n?/g, "\n"),
    value = quote.replace(/\r\n?/g, "\n"),
    at = source.indexOf(value);
  if (!value.trim() || at < 0 || source.indexOf(value, at + 1) >= 0)
    return undefined;
  const last = at + Math.max(0, value.replace(/\n+$/, "").length - 1);
  return {
    startLine: source.slice(0, at).split("\n").length,
    endLine: source.slice(0, last).split("\n").length,
  };
}
function status(ledger: OutlineLedger): ProjectOutlineView["status"] {
  if (ledger.job) return "updating";
  if (!ledger.snapshot) return ledger.error ? "failed" : "empty";
  if (ledger.snapshot.sourceVersion !== ledger.currentVersion) return "stale";
  return ledger.error ? "failed" : "ready";
}

/** Project-level source indexing. Reading/refreshing never allocates a Conversation or Run. */
export class ProjectOutlineService {
  private readonly jobs = new Map<string, LiveJob>();
  private readonly preparing = new Map<string, string>();
  private readonly runReports = new Map<string, RunCheckReport>();
  private readonly observations = new Map<string, number>();

  constructor(
    private readonly store: Store,
    private readonly onChange?: () => void,
    private readonly automatic = false,
  ) {
    for (const project of store.projects()) {
      const ledger = this.load(project.id);
      if (ledger.job) {
        delete ledger.job;
        ledger.error = "上次整理已中断，已保留之前的结果，可以重新整理。";
        this.save(ledger);
      }
    }
  }

  private project(projectId: string, editable = false): Project {
    const project = this.store.project(projectId);
    if (project.internal || project.removedAt)
      throw new Error("项目已不存在，请重新选择项目。");
    if (editable && project.archivedAt)
      throw new Error("项目已归档，恢复后可以继续整理。");
    return project;
  }
  private activeRun(projectId: string, run: Run): boolean {
    if (
      run.projectId !== projectId ||
      !["starting", "running", "pausing", "awaiting_input"].includes(run.status)
    )
      return false;
    const conversation = this.store.conversation(run.conversationId ?? run.id);
    return (
      !conversation.deletedAt &&
      !conversation.archivedAt &&
      (conversation.scopeId ?? conversation.projectId) === projectId &&
      (conversation.executionEpoch ?? 0) === (run.executionEpoch ?? 0)
    );
  }
  private load(projectId: string): OutlineLedger {
    const row = this.store.db
      .prepare("SELECT data FROM project_outlines WHERE project_id=?")
      .get(projectId);
    if (row && typeof row.data === "string")
      return JSON.parse(row.data) as OutlineLedger;
    return {
      schema: 1,
      projectId,
      revision: 0,
      status: "empty",
      currentVersion: "",
      snapshot: null,
      changes: [],
      error: "",
      updatedAt: "",
      history: [],
    };
  }
  private save(ledger: OutlineLedger, baseline?: FileBaseline): void {
    this.observations.set(
      ledger.projectId,
      (this.observations.get(ledger.projectId) ?? 0) + 1,
    );
    ledger.status = status(ledger);
    let serialized = JSON.stringify(ledger);
    while (serialized.length > 12 * 1024 * 1024 && ledger.history.length) {
      ledger.history.shift();
      serialized = JSON.stringify(ledger);
    }
    if (serialized.length > 12 * 1024 * 1024)
      throw new Error("功能大纲记录过大，请分组精简说明与证据摘录后重新整理。");
    this.store.transaction(() => {
      if (baseline && ledger.snapshot)
        this.retainSources(ledger.projectId, ledger.snapshot, baseline);
      this.store.db
        .prepare(
          "INSERT INTO project_outlines(project_id,data) VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET data=excluded.data",
        )
        .run(ledger.projectId, serialized);
      const versions = [
        ...new Set(
          [ledger.snapshot, ...ledger.history]
            .filter((snapshot) => snapshot !== null)
            .map((snapshot) => snapshot.sourceVersion),
        ),
      ];
      this.store.db
        .prepare(
          `DELETE FROM project_outline_sources WHERE project_id=?${versions.length ? ` AND source_version NOT IN (${versions.map(() => "?").join(",")})` : ""}`,
        )
        .run(ledger.projectId, ...versions);
      this.store.event(null, "outline.updated", {
        projectId: ledger.projectId,
        revision: ledger.revision,
        status: ledger.status,
      });
    });
    this.onChange?.();
  }
  /** Store each referenced file once per project/version, never in streamed outline records. */
  private retainSources(
    projectId: string,
    snapshot: OutlineSnapshot,
    baseline: FileBaseline,
  ): void {
    if (version(baseline) !== snapshot.sourceVersion) return;
    const insert = this.store.db.prepare(
      "INSERT INTO project_outline_sources(project_id,source_version,path,root,content,content_hash) VALUES(?,?,?,?,?,?) ON CONFLICT(project_id,source_version,path) DO NOTHING",
    );
    for (const file of new Set(
      outlineFeatures(snapshot).flatMap((feature) =>
        feature.evidence.map((evidence) => evidence.path),
      ),
    )) {
      const source = baseline.files.get(file);
      if (source)
        insert.run(
          projectId,
          snapshot.sourceVersion,
          file,
          source.root,
          source.content,
          sourceHash(source.content),
        );
    }
  }
  private view(ledger: OutlineLedger): ProjectOutlineView {
    const { history: _, analysisVersion: _analysisVersion, ...view } = ledger;
    return clone(view);
  }
  /** Cheap full-view read after a known mutation; does not touch files or the CLI. */
  current(projectId: string): ProjectOutlineView {
    this.project(projectId);
    return this.view(this.load(projectId));
  }
  summaries(): ProjectOutlineSummary[] {
    return this.store
      .projects()
      .filter((p) => !p.internal && !p.removedAt)
      .map((project) => {
        const ledger = this.load(project.id);
        return {
          projectId: project.id,
          revision: ledger.revision,
          status: ledger.status,
          currentVersion: ledger.currentVersion,
          snapshotVersion: ledger.snapshot?.sourceVersion ?? null,
          groupCount: ledger.snapshot?.groups.length ?? 0,
          featureCount: outlineFeatures(ledger.snapshot).length,
          updatedAt: ledger.updatedAt,
          error: ledger.error,
          ...(ledger.job ? { job: clone(ledger.job) } : {}),
        };
      });
  }
  private async capture(
    projectId: string,
    allowMissing = false,
  ): Promise<FileBaseline> {
    const p = this.project(projectId);
    const roots = p.directories?.length
      ? p.directories
      : p.path
        ? [p.path]
        : [];
    if (!roots.length && !allowMissing)
      throw new Error("项目还没有关联目录，请先添加目录。");
    const baseline = await captureFiles(
      roots,
      {
        fileBytes: 1024 * 1024,
        bytes: 8 * 1024 * 1024,
        characters: 1024 * 1024,
        milliseconds: 5000,
      },
      this.automatic ? outlineResourceExtensions : undefined,
    );
    const current = this.project(projectId);
    const currentRoots = current.directories?.length
      ? current.directories
      : current.path
        ? [current.path]
        : [];
    if (JSON.stringify(currentRoots) !== JSON.stringify(roots))
      throw new Error("项目目录已变化，请重新读取功能大纲。");
    if (!baseline.roots.length && !allowMissing)
      throw new Error("项目目录已不可读取，请先核对目录位置。");
    return baseline;
  }

  async refreshFromRecords(
    projectId: string,
    canPublish: () => boolean,
  ): Promise<ProjectOutlineView> {
    this.project(projectId, true);
    const started = this.load(projectId);
    const busy = () =>
      this.store.runs(projectId).some((run) => this.activeRun(projectId, run));
    if (started.job || busy()) return this.view(started);
    const observation = this.observations.get(projectId) ?? 0;
    const baseline = await this.capture(projectId, true);
    const ledger = this.load(projectId);
    this.project(projectId, true);
    if (
      !canPublish() ||
      ledger.job ||
      busy() ||
      (this.observations.get(projectId) ?? 0) !== observation
    )
      return this.view(ledger);
    const observed = version(baseline);
    // An unavailable directory is different from a successfully observed empty one.
    if (!baseline.roots.length && baseline.partial && ledger.snapshot) {
      if (ledger.currentVersion !== observed) {
        ledger.currentVersion = observed;
        this.save(ledger);
      }
      return this.view(ledger);
    }
    const snapshot = outlineContent(
      this.store,
      projectId,
      baseline,
      observed,
      ledger.snapshot,
    );
    if (snapshot === null && ledger.snapshot === null) return this.view(ledger);
    const signature = (value: OutlineSnapshot | null) =>
      JSON.stringify(value && { ...value, checkedAt: undefined });
    if (signature(ledger.snapshot) !== signature(snapshot)) {
      ledger.currentVersion = observed;
      this.replaceSnapshot(ledger, snapshot);
      this.save(ledger, baseline);
    } else if (ledger.currentVersion !== observed || ledger.error) {
      ledger.currentVersion = observed;
      ledger.error = "";
      this.save(ledger, baseline);
    }
    return this.view(ledger);
  }
  /** Refresh the actual file version even when changes came from outside SelfMe. */
  async read(projectId: string): Promise<ProjectOutlineView> {
    this.project(projectId);
    const observation = (this.observations.get(projectId) ?? 0) + 1;
    this.observations.set(projectId, observation);
    const baseline = await this.capture(projectId),
      ledger = this.load(projectId);
    if (this.observations.get(projectId) !== observation)
      return this.view(ledger);
    const observed = version(baseline);
    // Upgrade quote-only records only when the whole captured project matches the saved version.
    if (ledger.snapshot?.sourceVersion === observed)
      this.store.transaction(() =>
        this.retainSources(projectId, ledger.snapshot!, baseline),
      );
    if (ledger.currentVersion !== observed) {
      ledger.currentVersion = observed;
      this.save(ledger);
    }
    return this.view(ledger);
  }
  async begin(
    projectId: string,
    expectedRevision?: number,
  ): Promise<OutlineJob> {
    this.project(projectId, true);
    const existing = this.load(projectId);
    if (
      expectedRevision !== undefined &&
      expectedRevision !== existing.revision
    )
      throw new Error("功能大纲已更新，请读取最新内容后重新整理。");
    if (existing.job || this.preparing.has(projectId))
      throw new Error("这个项目正在整理功能大纲。");
    if (this.store.runs().some((run) => this.activeRun(projectId, run)))
      throw new Error("项目正在执行其他工作，请完成或暂停后再整理功能大纲。");
    const id = randomUUID(),
      startedAt = now();
    this.preparing.set(projectId, id);
    existing.job = { id, startedAt, phase: "starting" };
    existing.error = "";
    this.save(existing);
    try {
      const baseline = await this.capture(projectId),
        ledger = this.load(projectId);
      if (ledger.job?.id !== id || this.preparing.get(projectId) !== id)
        throw new Error("这次整理已经取消。");
      this.project(projectId, true);
      const sourceVersion = version(baseline);
      ledger.analysisVersion = sourceVersion;
      const job: LiveJob = {
        id,
        projectId,
        token: randomUUID(),
        basisRevision: ledger.revision,
        sourceVersion,
        startedAt,
        cwd: baseline.roots[0]!,
        roots: baseline.roots,
        threadId: null,
        turnId: null,
        baseline,
        items: new Map(),
        readFiles: new Set(),
        lastProgressAt: 0,
        lastActivityAt: startedAt,
        activity: "正在读取项目资料",
        progressTimer: null,
      };
      this.jobs.set(id, job);
      ledger.currentVersion = sourceVersion;
      ledger.job!.phase = "reading";
      this.save(ledger);
      this.store.event(null, "outline.started", {
        projectId,
        jobId: id,
        sourceVersion,
      });
      return this.publicJob(job);
    } catch (error) {
      const ledger = this.load(projectId);
      if (ledger.job?.id === id) {
        delete ledger.job;
        ledger.error = error instanceof Error ? error.message : String(error);
        this.save(ledger);
      }
      throw error;
    } finally {
      if (this.preparing.get(projectId) === id)
        this.preparing.delete(projectId);
    }
  }

  needsAnalysis(projectId: string, sourceVersion: string): boolean {
    const ledger = this.load(projectId);
    return (
      ledger.currentVersion === sourceVersion &&
      ledger.analysisVersion !== sourceVersion
    );
  }
  private job(jobId: string): LiveJob {
    const job = this.jobs.get(jobId);
    if (!job || this.load(job.projectId).job?.id !== jobId)
      throw new Error("这次整理已经结束或取消。");
    const p = this.project(job.projectId, true);
    const roots = p.directories?.length ? p.directories : [p.path];
    if (JSON.stringify(roots) !== JSON.stringify(job.roots))
      throw new Error("项目目录已变化，请重新整理功能大纲。");
    return job;
  }
  ownsThread(threadId: unknown): boolean {
    return (
      typeof threadId === "string" &&
      [...this.jobs.values()].some((job) => job.threadId === threadId)
    );
  }
  private publicJob(job: LiveJob): OutlineJob {
    return {
      id: job.id,
      projectId: job.projectId,
      token: job.token,
      basisRevision: job.basisRevision,
      sourceVersion: job.sourceVersion,
      startedAt: job.startedAt,
      cwd: job.cwd,
      roots: [...job.roots],
      threadId: job.threadId,
      turnId: job.turnId,
    };
  }
  forThread(threadId: unknown): OutlineJob | null {
    const job = [...this.jobs.values()].find(
      (job) => job.threadId === threadId,
    );
    if (!job) return null;
    return this.publicJob(job);
  }
  attach(jobId: string, threadId: string, turnId?: string): void {
    const job = this.job(jobId);
    const changed =
      job.threadId !== threadId || (!!turnId && job.turnId !== turnId);
    job.threadId = threadId;
    if (turnId) job.turnId = turnId;
    if (changed) {
      this.store.event(null, "outline.thread.attached", {
        projectId: job.projectId,
        jobId,
        threadId,
        turnId: job.turnId,
      });
      this.progress(
        job,
        turnId ? "正在理解项目功能" : "已连接工具，正在开始整理",
      );
    }
  }
  private progress(job: LiveJob, activity: string, immediate = false): void {
    job.lastActivityAt = now();
    job.activity = activity;
    const flush = () => {
      job.progressTimer = null;
      if (this.jobs.get(job.id) !== job) return;
      const ledger = this.load(job.projectId);
      if (ledger.job?.id !== job.id) return;
      ledger.job.lastActivityAt = job.lastActivityAt;
      ledger.job.filesRead = job.readFiles.size;
      ledger.job.activity = job.activity;
      job.lastProgressAt = Date.now();
      this.save(ledger);
      this.store.event(null, "outline.progress", {
        projectId: job.projectId,
        jobId: job.id,
        filesRead: job.readFiles.size,
        lastActivityAt: job.lastActivityAt,
        activity: job.activity,
      });
    };
    const elapsed = Date.now() - job.lastProgressAt;
    if (immediate || elapsed >= 500) {
      if (job.progressTimer) clearTimeout(job.progressTimer);
      flush();
    } else if (!job.progressTimer) {
      job.progressTimer = setTimeout(flush, 500 - elapsed);
      job.progressTimer.unref();
    }
  }
  private clearProgress(job: LiveJob): void {
    if (job.progressTimer) clearTimeout(job.progressTimer);
    job.progressTimer = null;
  }
  record(
    jobId: string,
    turnId: string,
    item: NativeItem,
    completed: boolean,
  ): void {
    const job = this.job(jobId);
    const previous = job.items.get(item.id);
    const text =
      typeof item.text === "string"
        ? item.text
        : typeof item.aggregatedOutput === "string"
          ? item.aggregatedOutput
          : (previous?.text ?? "");
    job.items.set(item.id, {
      id: item.id,
      turnId,
      type: item.type,
      status: completed
        ? item.status === "failed" || item.status === "error"
          ? "failed"
          : "completed"
        : "inProgress",
      text: text.slice(-65536),
      details: JSON.stringify(item).slice(0, 131072),
      exitCode: typeof item.exitCode === "number" ? item.exitCode : null,
    });
    if (job.items.size > 150) job.items.delete(job.items.keys().next().value!);
    if (item.type !== "reasoning")
      this.progress(
        job,
        item.type === "collabAgentToolCall" || item.type === "subAgentActivity"
          ? "正在协调并行资料分析"
          : "正在分析项目资料",
      );
  }
  append(
    jobId: string,
    turnId: string,
    itemId: string,
    type: string,
    delta: string,
  ): void {
    const job = this.job(jobId),
      item = job.items.get(itemId) ?? {
        id: itemId,
        turnId,
        type,
        status: "inProgress",
        text: "",
        details: "{}",
        exitCode: null,
      };
    item.text = (item.text + delta).slice(-65536);
    job.items.set(itemId, item);
  }
  state(jobId: string) {
    const job = this.job(jobId);
    const files = [...job.baseline.files.keys()].sort(
      (a, b) =>
        outlineSourcePriority(a, job.roots) -
          outlineSourcePriority(b, job.roots) || a.localeCompare(b),
    );
    return {
      jobId,
      projectId: job.projectId,
      token: job.token,
      basisRevision: job.basisRevision,
      sourceVersion: job.sourceVersion,
      roots: job.roots,
      coverage: {
        partial: job.baseline.partial,
        files: job.baseline.files.size,
        omitted: job.baseline.omitted,
      },
      files,
      fileInfo: files.map((file) => ({
        path: file,
        byteLength: Buffer.byteLength(
          job.baseline.files.get(file)!.content,
          "utf8",
        ),
      })),
      previous: analyzedOutline(this.current(job.projectId).snapshot),
      findings: this.store.project(job.projectId).experience?.findings ?? [],
      operations: [...job.items.values()]
        .filter(
          (item) =>
            ["completed", "failed"].includes(item.status) &&
            readableTypes.has(item.type),
        )
        .map((item) => ({
          itemId: item.id,
          turnId: item.turnId,
          type: item.type,
          status: item.status,
          text: item.text.slice(-8000),
          exitCode: item.exitCode,
        })),
    };
  }
  source(jobId: string, file: string, offset = 0, limit = 12000) {
    const job = this.job(jobId),
      absolute = path.isAbsolute(file)
        ? path.normalize(file)
        : path.resolve(job.cwd, file);
    const entry = job.baseline.files.get(absolute);
    if (!entry) throw new Error("该文件不在本次可核对的项目源码快照内。");
    const start = Math.max(0, Math.floor(offset)),
      count = Math.min(12000, Math.max(1, Math.floor(limit)));
    const firstRead = job.readFiles.size === 0;
    job.readFiles.add(absolute);
    this.progress(
      job,
      "正在读取 " + path.relative(entry.root, absolute),
      firstRead,
    );
    return {
      path: absolute,
      sourceVersion: job.sourceVersion,
      content: entry.content.slice(start, start + count),
      offset: start,
      totalLength: entry.content.length,
      hasMore: start + count < entry.content.length,
    };
  }
  private checks(
    inputs: OutlineReport["groups"][number]["features"][number]["checks"],
    turnId: string,
    sourceVersion: string,
    items: Map<string, Operation>,
    owner: { jobId?: string; runId?: string },
  ): OutlineCheck[] {
    if (new Set(inputs.map((check) => check.id)).size !== inputs.length)
      throw new Error("核对记录标识不能重复。");
    return inputs.map((check) => {
      if (["passed", "failed"].includes(check.status) && !check.evidence.length)
        throw new Error(
          "通过或发现问题需要实际核对依据，不能用代码存在代替核对。",
        );
      const evidence = check.evidence.map((reference) => {
        const item = items.get(reference.itemId);
        if (
          !item ||
          item.turnId !== turnId ||
          !["completed", "failed"].includes(item.status) ||
          !readableTypes.has(item.type)
        )
          throw new Error("请引用当前回合已经完成的真实操作记录。");
        if (
          ![item.text, item.details].some((text) =>
            text.includes(reference.quote),
          )
        )
          throw new Error("核对摘录必须是原始操作记录中的连续原文。");
        let raw: Record<string, any>;
        try {
          raw = JSON.parse(item.details);
        } catch {
          throw new Error("原始操作记录无法核对。");
        }
        const reading =
          item.type === "commandExecution" &&
          Array.isArray(raw.commandActions) &&
          raw.commandActions.length &&
          raw.commandActions.every((action: { type?: unknown }) =>
            ["read", "search", "listFiles"].includes(String(action.type)),
          );
        if (
          ["passed", "failed"].includes(check.status) &&
          (reference.kind === "inspection" || reading)
        )
          throw new Error(
            "源码阅读只能说明实现依据，不能作为功能通过或失败的实测结论。",
          );
        if (
          check.status === "failed" &&
          item.type === "commandExecution" &&
          [126, 127].includes(item.exitCode ?? 0)
        )
          throw new Error(
            "命令不可执行或未安装只表示未完成核对，请使用unavailable，不能登记为功能问题。",
          );
        if (
          check.status === "passed" &&
          (item.status !== "completed" ||
            (item.exitCode !== null && item.exitCode !== 0) ||
            raw.success === false ||
            raw.error ||
            raw.isError === true ||
            raw.result?.isError === true)
        )
          throw new Error("失败或未完成的操作不能证明核对通过。");
        return {
          ...reference,
          ...owner,
          turnId,
          record: {
            type: item.type,
            text: retainedExcerpt(item.text, reference.quote),
            details: retainedExcerpt(item.details, reference.quote),
            exitCode: item.exitCode,
            ...(item.text.length > 10000 || item.details.length > 10000
              ? { truncated: true }
              : {}),
          },
        };
      });
      return { ...check, evidence, sourceVersion, checkedAt: now() };
    });
  }
  stage(
    jobId: string,
    turnId: string,
    untrusted: unknown,
  ): { accepted: true; note: string } {
    const job = this.job(jobId),
      report = outlineReportSchema.parse(untrusted);
    if (JSON.stringify(report).length > 2 * 1024 * 1024)
      throw new Error("整理报告过大，请保留功能概述与必要的源码摘录。");
    if (
      report.token !== job.token ||
      report.basisRevision !== job.basisRevision ||
      report.sourceVersion !== job.sourceVersion ||
      job.turnId !== turnId
    )
      throw new Error("整理的来源版本或执行回合已经变化，请读取最新状态。");
    const features = report.groups.flatMap((group) => group.features),
      ids = new Set(features.map((feature) => feature.id));
    if (
      features.length > 500 ||
      ids.size !== features.length ||
      new Set(report.groups.map((group) => group.id)).size !==
        report.groups.length
    )
      throw new Error("功能和分组需要唯一且稳定的标识。");
    for (const feature of features) {
      if (
        feature.findingIds?.some(
          (id) =>
            !this.store
              .project(job.projectId)
              .experience?.findings.some((finding) => finding.id === id),
        )
      )
        throw new Error("关联发现不属于当前项目。");
      if (
        feature.relatedIds.some((id) => id === feature.id || !ids.has(id)) ||
        new Set(feature.relatedIds).size !== feature.relatedIds.length
      )
        throw new Error("关联功能必须指向本次实际存在的其他功能。");
      for (const evidence of feature.evidence) {
        const absolute = path.isAbsolute(evidence.path)
          ? path.normalize(evidence.path)
          : path.resolve(job.cwd, evidence.path);
        const source = job.baseline.files.get(absolute);
        if (!source || !source.content.includes(evidence.content))
          throw new Error(
            "实现依据必须逐字对应本次项目源码快照，不能编造文件或摘录。",
          );
        evidence.path = absolute;
      }
      this.checks(feature.checks, turnId, job.sourceVersion, job.items, {
        jobId,
      });
    }
    job.report = { turnId, value: report };
    const ledger = this.load(job.projectId);
    ledger.job!.phase = "organizing";
    this.save(ledger);
    return {
      accepted: true,
      note: "报告已暂存；只有本回合正常完成且源码版本仍一致后才会应用。",
    };
  }
  private replaceSnapshot(
    ledger: OutlineLedger,
    snapshot: OutlineSnapshot | null,
  ): void {
    const prior = new Map(
      outlineFeatures(ledger.snapshot).map((feature) => [feature.id, feature]),
    );
    const next = new Map(
      outlineFeatures(snapshot).map((feature) => [feature.id, feature]),
    );
    const signature = (feature: OutlineFeature) =>
      JSON.stringify({
        ...feature,
        checks: undefined,
        evidence: feature.evidence.map((e) => ({
          ...e,
          sourceVersion: undefined,
        })),
      });
    ledger.changes = [];
    for (const feature of next.values()) {
      if (!prior.has(feature.id))
        ledger.changes.push({
          kind: "added",
          title: feature.title,
          featureId: feature.id,
        });
      else if (signature(feature) !== signature(prior.get(feature.id)!))
        ledger.changes.push({
          kind: "changed",
          title: feature.title,
          featureId: feature.id,
        });
    }
    for (const feature of prior.values())
      if (!next.has(feature.id))
        ledger.changes.push({
          kind: "removed",
          title: feature.title,
          featureId: feature.id,
        });
    if (ledger.snapshot)
      ledger.history = [...ledger.history, ledger.snapshot].slice(-8);
    ledger.snapshot = snapshot;
    ledger.revision++;
    ledger.updatedAt = now();
    ledger.error = "";
    delete ledger.job;
  }

  async complete(jobId: string, turnId: string): Promise<ProjectOutlineView> {
    const job = this.job(jobId),
      staged = job.report;
    if (!staged || staged.turnId !== turnId || job.turnId !== turnId)
      throw new Error("本次没有形成可核对的功能大纲报告，已保留之前的结果。");
    const captured = await this.capture(job.projectId);
    this.job(jobId);
    const ledger = this.load(job.projectId),
      currentVersion = version(captured);
    ledger.currentVersion = currentVersion;
    if (
      ledger.revision !== job.basisRevision ||
      currentVersion !== job.sourceVersion
    ) {
      this.save(ledger);
      this.fail(
        jobId,
        "整理期间项目内容已变化，已保留之前的结果，请重新整理。",
      );
      throw new Error("整理期间项目内容已变化，不能把旧版本当作当前结果。");
    }
    const prior = new Map(
      outlineFeatures(ledger.snapshot).map((feature) => [feature.id, feature]),
    );
    const snapshot: OutlineSnapshot = {
      sourceVersion: job.sourceVersion,
      checkedAt: Date.now(),
      summary: staged.value.summary,
      coverage: {
        partial: captured.partial,
        files: captured.files.size,
        omitted: captured.omitted,
      },
      groups: staged.value.groups.map((group) => ({
        ...group,
        features: group.features.map((feature) => {
          const nextChecks = this.checks(
            feature.checks,
            turnId,
            job.sourceVersion,
            job.items,
            { jobId },
          );
          const previous = prior.get(feature.id)?.checks ?? [];
          const replacements = new Set(nextChecks.map((check) => check.id));
          const { findingIds: _findingIds, ...definition } = feature;
          return {
            ...definition,
            evidence: feature.evidence.map((e) => ({
              ...e,
              sourceVersion: job.sourceVersion,
            })),
            checks: [
              ...previous.filter((check) => !replacements.has(check.id)),
              ...nextChecks,
            ].slice(-80),
          };
        }),
      })),
    };
    this.replaceSnapshot(
      ledger,
      this.automatic
        ? outlineContent(
            this.store,
            job.projectId,
            captured,
            job.sourceVersion,
            ledger.snapshot,
            snapshot,
          )
        : snapshot,
    );
    this.store.transaction(() => {
      this.save(ledger, job.baseline);
      const project = this.store.project(job.projectId);
      if (project.experience) {
        let changed = false;
        for (const finding of project.experience.findings) {
          const linked = staged.value.groups
            .flatMap((group) => group.features)
            .filter((feature) => feature.findingIds?.includes(finding.id))
            .map((feature) => feature.id);
          if (!linked.length) continue;
          const ids = [...new Set([...(finding.featureIds ?? []), ...linked])];
          if (JSON.stringify(ids) !== JSON.stringify(finding.featureIds)) {
            finding.featureIds = ids;
            changed = true;
          }
        }
        if (changed) {
          project.experience.revision++;
          this.store.putProject(project);
        }
      }
    });
    this.clearProgress(job);
    this.jobs.delete(jobId);
    this.store.event(null, "outline.completed", {
      projectId: job.projectId,
      jobId,
      revision: ledger.revision,
      sourceVersion: job.sourceVersion,
    });
    return this.view(ledger);
  }
  cancel(
    projectId: string,
    jobId: string,
  ): { threadId: string | null; turnId: string | null } | null {
    this.project(projectId);
    const ledger = this.load(projectId);
    if (ledger.job?.id !== jobId) return null;
    const job = this.jobs.get(jobId);
    if (job) this.clearProgress(job);
    this.jobs.delete(jobId);
    this.preparing.delete(projectId);
    delete ledger.job;
    // User cancellation restores the cached reading state; it is not a failure.
    ledger.error = "";
    this.save(ledger);
    this.store.event(null, "outline.cancelled", { projectId, jobId });
    return { threadId: job?.threadId ?? null, turnId: job?.turnId ?? null };
  }
  fail(jobId: string, error: string): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    this.clearProgress(job);
    const ledger = this.load(job.projectId);
    if (ledger.job?.id === jobId) {
      delete ledger.job;
      ledger.error = error.slice(0, 1800);
      this.save(ledger);
    }
    this.jobs.delete(jobId);
    this.store.event(null, "outline.failed", {
      projectId: job.projectId,
      jobId,
      error,
    });
  }
  interruptAll(message: string): void {
    for (const job of [...this.jobs.values()]) this.fail(job.id, message);
    for (const [projectId, jobId] of this.preparing) {
      const ledger = this.load(projectId);
      if (ledger.job?.id === jobId) {
        delete ledger.job;
        ledger.error = message;
        this.save(ledger);
      }
    }
    this.preparing.clear();
    this.runReports.clear();
  }
  interruptThreads(
    matches: (threadId: string) => boolean,
    message: string,
  ): string[] {
    const affected = [...this.jobs.values()].filter(
      (job) => job.threadId && matches(job.threadId),
    );
    for (const job of affected) this.fail(job.id, message);
    return affected.map((job) => job.id);
  }
  hasProjectJob(projectId: string): boolean {
    return !!this.load(projectId).job;
  }
  /** Source is the retained exact quote, never a reread that could silently show a different revision. */
  evidence(
    projectId: string,
    revision: number,
    featureId: string,
    index: number,
  ) {
    const ledger = this.load(projectId);
    this.project(projectId);
    if (ledger.revision !== revision)
      throw new Error("功能大纲已更新，请重新打开实现依据。");
    const evidence = outlineFeatures(ledger.snapshot).find(
      (feature) => feature.id === featureId,
    )?.evidence[index];
    if (!evidence) throw new Error("这条实现依据已不存在。");
    return clone(evidence);
  }
  sourceEvidence(
    projectId: string,
    revision: number,
    featureId: string,
    index: number,
  ): Extract<ResourceView, { kind: "text" | "markdown" }> {
    const evidence = this.evidence(projectId, revision, featureId, index);
    const row = this.store.db
      .prepare(
        "SELECT root,content,content_hash FROM project_outline_sources WHERE project_id=? AND source_version=? AND path=?",
      )
      .get(projectId, evidence.sourceVersion, evidence.path);
    const content =
      typeof row?.content === "string" &&
      sourceHash(row.content) === row.content_hash
        ? row.content
        : null;
    const range =
      content !== null ? sourceRange(content, evidence.content) : undefined;
    const relative =
      typeof row?.root === "string"
        ? path.relative(row.root, evidence.path)
        : "";
    const displayPath =
      relative &&
      !relative.startsWith(".." + path.sep) &&
      relative !== ".." &&
      !path.isAbsolute(relative)
        ? relative
        : evidence.path;
    return {
      kind: "text",
      title: path.basename(evidence.path),
      path: evidence.path,
      content: content !== null && range ? content : evidence.content,
      truncated: false,
      baseUrl: "",
      source: {
        projectId,
        sourceVersion: evidence.sourceVersion,
        description: evidence.label,
        displayPath,
        excerpt: !range,
        ...(range ? { range } : {}),
      },
    };
  }
  context(
    projectId: string,
    revision: number,
    featureId: string,
    action: OutlineContext["action"],
  ): {
    context: OutlineContext;
    feature: OutlineFeature | null;
    snapshot: OutlineSnapshot;
  } {
    this.project(projectId, true);
    const ledger = this.load(projectId);
    if (!ledger.snapshot || ledger.revision !== revision)
      throw new Error("功能大纲已更新，请重新选择功能。");
    const feature = featureId
      ? outlineFeatures(ledger.snapshot).find(
          (feature) => feature.id === featureId,
        )
      : null;
    if (action !== "overview" && !feature)
      throw new Error("这项功能已不存在，请重新选择。");
    return {
      context: { schema: 1, projectId, revision, featureId, action },
      feature: clone(feature ?? null),
      snapshot: clone(ledger.snapshot),
    };
  }
  validateContext(projectId: string, context: OutlineContext): void {
    if (context.projectId !== projectId)
      throw new Error("这项功能不属于当前对话的项目。");
    if (context.findingId) {
      const project = this.project(projectId, true);
      if (
        !project.experience?.findings.some(
          (finding) => finding.id === context.findingId,
        )
      )
        throw new Error("这项建议的引用已变化，请重新关联。");
      return;
    }
    this.context(
      projectId,
      context.revision,
      context.featureId,
      context.action,
    );
  }
  runInstructions(run: Run & { outlineContext?: OutlineContext }): string {
    if (!run.outlineContext) return "";
    if (run.outlineContext.findingId) {
      const finding = this.store
        .project(run.projectId)
        .experience?.findings.find(
          (finding) => finding.id === run.outlineContext!.findingId,
        );
      return finding
        ? "\n本次输入关联已有项目发现，仅为讨论语境，不自动授权开发或继续原体验流程：" +
            JSON.stringify(finding) +
            "。保留原有依据与未知范围，按用户实际输入继续讨论；建议不等于已复现故障。"
        : "\n原建议已不可用，不得猜测替代；按用户本次文字继续交流。";
    }
    let selected: ReturnType<ProjectOutlineService["context"]>;
    try {
      selected = this.context(
        run.projectId,
        run.outlineContext.revision,
        run.outlineContext.featureId,
        run.outlineContext.action,
      );
    } catch {
      this.project(run.projectId, true);
      const current = this.load(run.projectId);
      return (
        "\n本次输入曾关联功能大纲的历史语境：" +
        JSON.stringify(run.outlineContext) +
        "。当前项目功能大纲已更新到第" +
        current.revision +
        "版，原引用不代表当前实现或授权。用户本次文字仍按实际意图正常处理；不要把历史检查结论套到当前产物，不要因大纲更新自动扩张或改变工作范围。可以继续讨论、调查及完成已有明确授权。只有用户重新关联最新功能引用后才能通过selfme_outline_check_report登记核对；当前旧引用不可提交核对报告。"
      );
    }
    const { feature, snapshot } = selected;
    return (
      outlineRunInstructions(run.outlineContext) +
      "\n本次关联的功能事实：" +
      JSON.stringify({
        sourceVersion: snapshot.sourceVersion,
        summary: snapshot.summary,
        feature,
      })
    );
  }
  private runContext(runId: string): OutlineContext {
    const run = this.store.run(runId) as Run & {
      outlineContext?: OutlineContext;
    };
    if (!run.outlineContext) throw new Error("当前工作没有关联功能大纲。");
    this.validateContext(run.projectId, run.outlineContext);
    return run.outlineContext;
  }
  async checkState(runId: string) {
    const context = this.runContext(runId);
    const run = this.store.run(runId);
    if (run.projectId !== context.projectId)
      throw new Error("对话已不属于这项功能的项目。");
    const view = await this.read(context.projectId);
    const currentRun = this.store.run(runId);
    if (
      currentRun.revision !== run.revision ||
      currentRun.turnId !== run.turnId ||
      JSON.stringify(currentRun.outlineContext) !== JSON.stringify(context)
    )
      throw new Error("当前输入或关联功能已变化，请重新读取核对状态。");
    this.context(
      context.projectId,
      context.revision,
      context.featureId,
      context.action,
    );
    return {
      ...context,
      basisRevision: view.revision,
      basisRunRevision: run.revision,
      sourceVersion: view.currentVersion,
      feature: outlineFeatures(view.snapshot).find(
        (feature) => feature.id === context.featureId,
      ),
      operations: this.store
        .items(runId)
        .filter(
          (item) =>
            item.turnId === run.turnId &&
            ["completed", "failed"].includes(item.status) &&
            readableTypes.has(item.type),
        )
        .map((item) => ({
          itemId: item.id,
          type: item.type,
          text: item.text.slice(-8000),
          exitCode: item.exitCode,
        })),
    };
  }
  stageRunChecks(
    runId: string,
    turnId: string,
    untrusted: unknown,
  ): { accepted: true; note: string } {
    const context = this.runContext(runId);
    const run = this.store.run(runId),
      value = outlineRunCheckReportSchema.parse(untrusted);
    if (
      run.projectId !== context.projectId ||
      run.turnId !== turnId ||
      run.status !== "running" ||
      !["check", "modify"].includes(context.action)
    )
      throw new Error("当前工作没有关联这项功能的检查或修改。");
    this.context(
      context.projectId,
      context.revision,
      context.featureId,
      context.action,
    );
    if (
      value.basisRevision !== context.revision ||
      value.basisRunRevision !== run.revision ||
      value.featureId !== context.featureId
    )
      throw new Error("功能或大纲版本已变化。");
    const items = new Map(
      this.store.items(runId, true).map((item) => [item.id, operation(item)]),
    );
    const checks = this.checks(
      value.checks,
      turnId,
      value.sourceVersion,
      items,
      { runId },
    );
    this.runReports.set(runId, {
      projectId: context.projectId,
      runId,
      turnId,
      context: clone(context),
      runRevision: run.revision,
      executionEpoch: run.executionEpoch ?? 0,
      value,
      checks,
    });
    return {
      accepted: true,
      note: "核对报告已暂存，当前回合正常完成并核对来源版本后才会应用。",
    };
  }
  async completeRunChecks(runId: string, turnId: string): Promise<boolean> {
    const report = this.runReports.get(runId);
    if (!report || report.turnId !== turnId) return false;
    let baseline: FileBaseline;
    try {
      baseline = await this.capture(report.projectId);
    } catch (error) {
      if (this.runReports.get(runId) === report) this.runReports.delete(runId);
      throw error;
    }
    if (this.runReports.get(runId) !== report) return false;
    this.runReports.delete(runId);
    const run = this.store.run(runId),
      conversation = this.store.conversation(run.conversationId ?? run.id);
    if (
      run.projectId !== report.projectId ||
      run.status !== "running" ||
      run.turnId !== turnId ||
      run.revision !== report.runRevision ||
      JSON.stringify(run.outlineContext) !== JSON.stringify(report.context) ||
      (run.executionEpoch ?? 0) !== report.executionEpoch ||
      conversation.deletedAt ||
      conversation.archivedAt ||
      (conversation.scopeId ?? conversation.projectId) !== report.projectId ||
      (conversation.executionEpoch ?? 0) !== (run.executionEpoch ?? 0)
    )
      return false;
    this.project(report.projectId, true);
    const ledger = this.load(report.projectId);
    ledger.currentVersion = version(baseline);
    if (
      ledger.revision !== report.context.revision ||
      ledger.currentVersion !== report.value.sourceVersion
    ) {
      this.save(ledger);
      return false;
    }
    const feature = outlineFeatures(ledger.snapshot).find(
      (feature) => feature.id === report.context.featureId,
    );
    if (!feature) return false;
    if (ledger.snapshot)
      ledger.history = [...ledger.history, clone(ledger.snapshot)].slice(-8);
    const replacements = new Set(report.checks.map((check) => check.id));
    feature.checks = [
      ...feature.checks.filter((check) => !replacements.has(check.id)),
      ...report.checks,
    ].slice(-80);
    ledger.revision++;
    ledger.updatedAt = now();
    this.save(ledger);
    this.store.event(runId, "outline.checks.applied", {
      projectId: report.projectId,
      featureId: feature.id,
      revision: ledger.revision,
    });
    return true;
  }
  discardRunChecks(runId: string): void {
    this.runReports.delete(runId);
  }
  validateExperience(projectId: string, report: ExperienceReport): void {
    const references =
      report.findings.some((finding) => finding.featureIds?.length) ||
      report.checks.some((check) => check.featureId || check.outlineCheckId);
    if (!report.outline) {
      if (references)
        throw new Error("关联功能前请读取当前体验状态中的功能大纲。");
      return;
    }
    const view = this.current(projectId),
      features = outlineFeatures(view.snapshot);
    if (
      view.revision !== report.outline.revision ||
      view.currentVersion !== report.outline.sourceVersion
    )
      throw new Error("功能大纲版本已变化，请重新读取体验状态。");
    for (const finding of report.findings)
      if (
        new Set(finding.featureIds).size !==
          (finding.featureIds?.length ?? 0) ||
        finding.featureIds?.some(
          (id) => !features.some((feature) => feature.id === id),
        )
      )
        throw new Error("关联功能不在当前项目大纲中。");
    const targets = new Set<string>();
    for (const check of report.checks) {
      const finding = this.store
        .project(projectId)
        .experience?.findings.find((finding) => finding.id === check.findingId);
      const feature = features.find(
        (feature) =>
          feature.id ===
          (check.featureId ??
            (finding?.featureIds?.length === 1
              ? finding.featureIds[0]
              : undefined)),
      );
      if (
        (check.featureId && !feature) ||
        (check.outlineCheckId &&
          !feature?.checks.some((item) => item.id === check.outlineCheckId))
      )
        throw new Error("功能核对需要引用实际存在的功能与检查标识。");
      if (
        report.phase === "verify" &&
        check.findingId &&
        (check.featureId || check.outlineCheckId) &&
        (!finding || !feature || !finding.featureIds?.includes(feature.id))
      )
        throw new Error("这项复验只能更新该发现实际关联的功能。");
      if (feature && check.outlineCheckId) {
        const target = JSON.stringify([feature.id, check.outlineCheckId]);
        if (targets.has(target))
          throw new Error("同一功能检查不能在一份复验报告中重复提交。");
        targets.add(target);
      }
    }
  }
  async prepareExperience(
    run: Run,
    report: ExperienceReport,
  ): Promise<() => void> {
    if (!report.outline) return () => {};
    const view = await this.read(run.projectId);
    this.validateExperience(run.projectId, report);
    const version = view.currentVersion,
      revision = view.revision;
    return () => {
      const ledger = this.load(run.projectId);
      if (ledger.revision !== revision || ledger.currentVersion !== version)
        throw new Error("功能大纲版本已变化，请重新读取体验状态。");
      if (!ledger.snapshot || report.phase !== "verify") return;
      const findings = run.experience?.findings ?? [],
        items = this.store.items(run.id, true);
      let changed = false;
      const before = clone(ledger.snapshot);
      for (const check of report.checks) {
        const finding = findings.find(
          (finding) => finding.id === check.findingId,
        );
        const id =
          check.featureId ??
          (finding?.featureIds?.length === 1
            ? finding.featureIds[0]
            : undefined);
        const feature = outlineFeatures(ledger.snapshot).find(
          (feature) => feature.id === id,
        );
        if (
          !feature ||
          !finding ||
          !run.experience?.selectedFindingIds.includes(finding.id) ||
          !finding.featureIds?.includes(feature.id)
        )
          continue;
        if (
          check.status !== "unavailable" &&
          !check.evidence.some((evidence) =>
            ["test", "interaction"].includes(evidence.kind),
          )
        )
          continue;
        const checkId =
          check.outlineCheckId ?? `experience:${finding.id}:${check.id}`;
        const previous = feature.checks.find((item) => item.id === checkId);
        const receipt: OutlineCheck = {
          id: checkId,
          label: check.label,
          status: check.status,
          expected: previous?.expected ?? finding.expected,
          observed: check.detail,
          sourceVersion: version,
          checkedAt: now(),
          evidence: check.evidence.map((evidence) => {
            const item = items.find(
              (item) =>
                item.id === evidence.itemId && item.turnId === evidence.turnId,
            );
            return {
              itemId: evidence.itemId,
              turnId: evidence.turnId,
              runId: evidence.runId,
              kind:
                evidence.kind === "observation"
                  ? ("inspection" as const)
                  : evidence.kind,
              quote: evidence.quote,
              ...(item
                ? {
                    record: {
                      type: item.type,
                      text: retainedExcerpt(item.text, evidence.quote),
                      details: retainedExcerpt(item.details, evidence.quote),
                      exitCode: item.exitCode,
                      ...(item.text.length > 10000 ||
                      item.details.length > 10000
                        ? { truncated: true }
                        : {}),
                    },
                  }
                : {}),
            };
          }),
        };
        feature.checks = [
          ...feature.checks.filter((item) => item.id !== checkId),
          receipt,
        ];
        changed = true;
      }
      if (changed) {
        ledger.history = [...ledger.history, before].slice(-8);
        ledger.revision++;
        ledger.updatedAt = now();
        this.save(ledger);
      }
    };
  }
}
