import { PersonalMemory } from "./personal-memory.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  dreamReportSchema,
  type DreamJob,
  type DreamJobView,
  type DreamSource,
  type DreamReport,
  type MemoryDreamView,
  type DreamEffect,
} from "../../contracts/src/memory-dream.ts";
import type {
  ContextRef,
  ContextRetirement,
  ContextSource,
  ContextUpdate,
} from "../../contracts/src/project-context.ts";
import type { AgentToolId } from "../../contracts/src/ui-services.ts";
import type { Store } from "./store.ts";
import { ProjectContextService } from "./project-context.ts";
import {
  latestMemories,
  memorySource,
  memorySourcePolicy,
  memoryStatuses,
  sameMemorySource,
  memoryText,
} from "./project-memory.ts";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clone = <T>(value: T): T => structuredClone(value);
const key = "memory.dream.state.v1";
export class DreamLimitReached extends Error {}
export interface DreamPolicy {
  idleMs: number;
  cooldownMs: number;
  maxSources: number;
  maxCharacters: number;
  maxCalls: number;
}
interface Saved {
  revision: number;
  enabled: boolean;
  job: DreamJob | null;
  history: DreamJobView[];
  configRevision?: number;
  processed: Record<string, string>;
  lastStarted: Record<string, number>;
}
interface Actions {
  launch(job: DreamJob): Promise<void>;
  interrupt(job: DreamJob): Promise<void>;
  publish(): void;
  busy(projectId?: string): boolean;
  tool(projectId: string): AgentToolId;
  available?(tool: AgentToolId): boolean;
}

interface DreamEvidenceScope {
  sources: readonly ContextSource[];
  memories: readonly ContextRef[];
}

/** Incremental project memory maintenance. It owns no user conversation and never creates a user input. */
export class MemoryDreamService {
  readonly policy: DreamPolicy;
  private state: Saved;
  private readonly personal: PersonalMemory;
  // Private candidates are never serialized to job history, events, or a paused job.
  private stagedPreferences?: DreamReport["preferences"];
  private foregroundAt: number;
  private calls = new Map<string, number>();
  private candidateCache: {
    sequence: number;
    at: number;
    value: {
      project: ReturnType<Store["project"]>;
      prepared: ReturnType<MemoryDreamService["prepare"]>;
    } | null;
  } | null = null;
  constructor(
    private store: Store,
    private context: ProjectContextService,
    private actions: Actions,
    policy: Partial<DreamPolicy> = {},
    private clock = Date.now,
  ) {
    this.personal = new PersonalMemory(store);
    this.policy = {
      idleMs: 180000,
      cooldownMs: 1800000,
      maxSources: 80,
      maxCharacters: 64000,
      maxCalls: 30,
      ...policy,
    };
    if (
      Object.values(this.policy).some(
        (v) => !Number.isSafeInteger(v) || v < 0,
      ) ||
      !this.policy.maxSources ||
      !this.policy.maxCharacters ||
      !this.policy.maxCalls
    )
      throw Error("做梦策略无效。");
    this.state = (this.store.preference(key) as Saved) ?? {
      revision: 0,
      enabled: true,
      job: null,
      history: [],
      processed: {},
      lastStarted: {},
    };
    this.foregroundAt = clock();
    if (this.state.job?.status === "running") {
      this.state.job.status = "waiting";
      this.state.job.reason = "应用已重新打开，空闲后重新核对近期材料。";
      this.state.job.staged = null;
      this.state.job.threadId = null;
      this.state.job.turnId = null;
      this.save();
    }
  }
  private save() {
    this.state.revision++;
    this.store.putPreference(key, this.state);
    this.store.event(null, "memory.dream.updated", {
      revision: this.state.revision,
      jobId: this.state.job?.id ?? null,
      status: this.state.job?.status ?? "idle",
    });
    this.actions.publish();
  }
  private public(job: DreamJob): DreamJobView {
    const {
      id,
      projectId,
      projectName,
      toolId,
      status,
      phase,
      reason,
      startedAt,
      finishedAt,
      effects,
    } = job;
    return {
      id,
      projectId,
      projectName,
      toolId,
      status,
      phase,
      reason,
      startedAt,
      finishedAt,
      effects: clone(effects),
      ...(job.personalCount ? { personalCount: job.personalCount } : {}),
    };
  }
  private projects() {
    const recency = new Map<string, string>();
    for (const r of this.store.runs())
      if (!r.agent && r.status === "completed")
        recency.set(
          r.projectId,
          [recency.get(r.projectId) ?? "", r.updatedAt].sort().at(-1)!,
        );
    return this.store
      .projects()
      .filter(
        (p) =>
          !p.internal && !p.removedAt && !p.archivedAt && recency.has(p.id),
      )
      .sort((a, b) => recency.get(b.id)!.localeCompare(recency.get(a.id)!));
  }
  private prepare(projectId: string) {
    const state = this.store.projectContext(projectId),
      statuses = memoryStatuses(this.store, state);
    const records = latestMemories(state).filter(
      (r) => r.scope === "project" && statuses.get(r.id) === "current",
    );
    const rows = this.store.db
      .prepare(
        `WITH scoped AS (
      SELECT r.id FROM runs r JOIN conversations c ON c.id=COALESCE(json_extract(r.data,'$.conversationId'),r.id)
      WHERE r.project_id=? AND json_extract(r.data,'$.status')='completed' AND json_extract(r.data,'$.agent') IS NULL
      AND json_extract(r.data,'$.localDiscussion') IS NULL
      AND json_extract(r.data,'$.followUpSetupOnly') IS NULL
      AND json_extract(c.data,'$.projectId')=? AND json_extract(c.data,'$.deletedAt') IS NULL AND json_extract(c.data,'$.archivedAt') IS NULL
      AND COALESCE(json_extract(c.data,'$.executionEpoch'),0)=COALESCE(json_extract(r.data,'$.executionEpoch'),0)
    ), sources AS (
      SELECT i.run_id AS runId,'input' AS type,i.id, i.rowid AS seq, json_extract(i.data,'$.createdAt') AS at FROM inputs i JOIN scoped s ON s.id=i.run_id WHERE json_extract(i.data,'$.delivery')='delivered'
      UNION ALL SELECT i.run_id,'item',i.id,i.rowid,i.created_at FROM items i JOIN scoped s ON s.id=i.run_id
      WHERE i.status IN ('completed','failed','declined','interrupted') AND i.type IN ('commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch','imageView','imageGeneration','localImageView')
      AND CASE WHEN json_valid(i.details) THEN COALESCE(json_extract(i.details,'$.tool'),'') ELSE '' END NOT GLOB 'selfme_*'
      AND CASE WHEN json_valid(i.details) THEN COALESCE(json_extract(i.details,'$.tool'),'') ELSE '' END NOT GLOB 'mcp__selfme__*'
    ) SELECT runId,type,id FROM sources ORDER BY at DESC,seq DESC LIMIT ?`,
      )
      .all(projectId, projectId, this.policy.maxSources) as unknown as Array<
      Pick<DreamSource, "runId" | "type" | "id">
    >;
    const sources: DreamSource[] = [],
      seen = new Set<string>();
    let size = 0;
    const add = (
      pointer: Pick<DreamSource, "runId" | "type" | "id"> & { quote?: string },
      recordSource = false,
    ) => {
      const source = memorySource(this.store, {
        ...pointer,
        quote: pointer.quote ?? "source",
      });
      if (!source?.complete || !source.text.trim()) return;
      const quote = pointer.quote ?? source.text.slice(0, 6000);
      if (
        !source.text.includes(quote) ||
        memorySourcePolicy(
          this.store,
          state,
          { ...pointer, quote },
          "dream",
          statuses,
        ).use !== "available"
      )
        return;
      const identity = hash([pointer.runId, pointer.type, pointer.id, quote]);
      if (
        seen.has(identity) ||
        size + quote.length > this.policy.maxCharacters ||
        sources.length >= this.policy.maxSources + 40
      )
        return;
      if (
        recordSource &&
        !records.some((r) => sameMemorySource(r.source, pointer))
      )
        return;
      seen.add(identity);
      size += quote.length;
      sources.push({
        runId: pointer.runId,
        type: pointer.type,
        id: pointer.id,
        quote,
        hash: source.hash,
      });
    };
    for (const r of records.slice(-40)) add(r.source, true);
    for (const row of rows) add(row);
    // Only public source changes count as new material; this service's own writes cannot trigger another dream.
    const material = hash(
      rows.map((row) => ({
        ...row,
        hash:
          memorySource(this.store, { ...row, quote: "source" })?.hash ?? null,
      })),
    );
    const refs = records.map(({ id, version }) => ({ id, version }));
    return {
      records,
      refs,
      sources,
      material,
      projectRevision: state.revision,
      basis: hash([state.revision, refs, sources]),
    };
  }
  private candidate(cached = false, automatic = false) {
    const sequence = this.store.sequence();
    if (
      cached &&
      this.candidateCache?.sequence === sequence &&
      this.clock() - this.candidateCache.at < 1000
    )
      return this.candidateCache.value;
    for (const p of this.projects().slice(0, 12)) {
      if (
        automatic &&
        this.clock() - (this.state.lastStarted[p.id] ?? -Infinity) <
          this.policy.cooldownMs
      )
        continue;
      if (this.actions.busy(p.id)) continue;
      if (
        this.actions.available &&
        !this.actions.available(this.actions.tool(p.id))
      )
        continue;
      const prepared = this.prepare(p.id);
      if (automatic && prepared.sources.length < 6) continue;
      if (
        prepared.sources.length &&
        prepared.material !== this.state.processed[p.id]
      ) {
        const value = { project: p, prepared };
        this.candidateCache = { sequence, at: this.clock(), value };
        return value;
      }
    }
    this.candidateCache = { sequence, at: this.clock(), value: null };
    return null;
  }
  view(): MemoryDreamView {
    const current = this.state.job,
      busy = this.actions.busy(),
      candidate = !current && !busy ? this.candidate(true) : null,
      chosen = current
        ? this.store.project(current.projectId)
        : (candidate?.project ?? this.projects()[0]);
    return {
      revision: this.state.configRevision ?? 0,
      enabled: this.state.enabled,
      job: current ? this.public(current) : null,
      history: clone(this.state.history),
      project: chosen ? { id: chosen.id, name: chosen.name } : null,
      blockedReason: busy
        ? "工作进行中，空闲后再整理。"
        : !chosen
          ? "积累一些项目经历后，就可以整理记忆。"
          : this.actions.busy(chosen.id)
            ? "项目正在等待回答或确认，完成后可以整理。"
            : this.actions.available &&
                !this.actions.available(this.actions.tool(chosen.id))
              ? "先在设置中连接本机 AI 工具，再整理项目记忆。"
              : !current && !candidate
                ? "近期没有新增材料，无需重复整理。"
                : "",
    };
  }
  configure(enabled: boolean, expectedRevision: number) {
    if (expectedRevision !== (this.state.configRevision ?? 0))
      throw Error("做梦设置已变化，请重试。");
    if (this.state.enabled === enabled) return;
    this.state.enabled = enabled;
    this.state.configRevision = (this.state.configRevision ?? 0) + 1;
    if (!enabled && this.state.job?.status === "running")
      this.suspend("paused", "自动做梦已关闭，这次整理已暂停。");
    else this.save();
  }
  foreground() {
    this.foregroundAt = this.clock();
    if (this.state.job?.status === "running")
      this.suspend("waiting", "先处理你的工作，项目空闲后再继续整理。");
  }
  private suspend(status: "waiting" | "paused", reason: string) {
    const job = this.state.job;
    if (!job || job.status !== "running") return;
    const interrupted = clone(job);
    job.status = status;
    job.reason = reason;
    this.stagedPreferences = undefined;
    job.staged = null;
    this.save();
    void this.actions.interrupt(interrupted).catch(() => {});
  }
  pause(jobId: string, reason?: string) {
    if (
      !this.state.job &&
      this.state.history.some((j) => j.id === jobId && j.status === "completed")
    )
      return;
    if (
      this.state.job?.id !== jobId ||
      !["running", "waiting"].includes(this.state.job.status)
    )
      throw Error("这次整理已经变化。");
    if (this.state.job.status === "waiting") {
      this.state.job.status = "paused";
      this.state.job.reason = reason ?? "这次整理已暂停。";
      this.save();
    } else
      this.suspend(
        "paused",
        reason ?? "这次整理已暂停，继续时会重新核对近期材料。",
      );
  }
  async start(projectId: string, automatic = false, resume = false) {
    if (this.actions.busy(projectId))
      throw Error(
        this.actions.busy()
          ? "前台工作优先，请在空闲后整理。"
          : "项目正在等待回答或确认，完成后可以整理。",
      );
    if (
      this.actions.available &&
      !this.actions.available(this.actions.tool(projectId))
    )
      throw Error("先在设置中连接本机 AI 工具，再整理项目记忆。");
    const previous = this.state.job;
    if (previous?.status === "running" || (previous && !resume))
      throw Error("已有一项记忆整理，请先继续或暂停现有任务。");
    const project = this.store.project(projectId);
    if (project.internal || project.archivedAt || project.removedAt)
      throw Error("这个项目当前不能整理记忆。");
    const prepared = this.prepare(projectId);
    if (
      !prepared.sources.length ||
      (!resume && prepared.material === this.state.processed[projectId])
    )
      throw Error("近期没有新增材料，无需重复整理。");
    this.stagedPreferences = undefined;
    const personal = this.personal.dreamScope(prepared.sources);
    const job: DreamJob = {
      ...(personal && { personal }),
      id: previous?.id ?? randomUUID(),
      projectId,
      projectName: project.name,
      toolId: this.actions.tool(projectId),
      status: "running",
      phase: "reading",
      reason: "",
      startedAt: previous?.startedAt ?? new Date(this.clock()).toISOString(),
      finishedAt: null,
      effects: [],
      basis: prepared.basis,
      projectRevision: prepared.projectRevision,
      material: prepared.material,
      sources: prepared.sources,
      refs: prepared.refs,
      threadId: null,
      turnId: null,
      staged: null,
      automatic,
      touchedAt: this.clock(),
      attempts: (previous?.attempts ?? 0) + 1,
    };
    if (automatic && job.attempts! > 3) {
      this.state.job = job;
      this.fail(job.id, "这次整理多次中断，已停止自动重试。可以稍后手动继续。");
      return;
    }
    this.state.job = job;
    this.state.lastStarted[projectId] = this.clock();
    this.calls.set(job.id, 0);
    this.save();
    await this.actions.launch(clone(job));
  }
  async resume(jobId: string) {
    const job = this.state.job;
    if (job?.id === jobId && job.status === "running") return;
    if (!job || job.id !== jobId || !["waiting", "paused"].includes(job.status))
      throw Error("这次整理已经变化。");
    await this.start(job.projectId, false, true);
  }
  async tick() {
    if (this.state.job) {
      const p = this.store.project(this.state.job.projectId);
      if (p.archivedAt || p.removedAt) {
        const j = this.state.job;
        j.status = "waiting";
        this.fail(j.id, "项目已归档或移除，这次整理已结束。已有记忆保留。");
        return;
      }
    }
    if (
      !this.state.enabled ||
      this.actions.busy() ||
      this.clock() - this.foregroundAt < this.policy.idleMs
    )
      return;
    if (this.state.job) {
      if (this.state.job.status === "waiting") {
        if (
          this.actions.busy(this.state.job.projectId) ||
          (this.actions.available &&
            !this.actions.available(
              this.actions.tool(this.state.job.projectId),
            ))
        )
          return;
        const id = this.state.job.id;
        try {
          await this.start(this.state.job.projectId, true, true);
        } catch (error) {
          this.fail(
            id,
            error instanceof Error ? error.message : "近期材料已变化。",
          );
        }
      }
      return;
    }
    const candidate = this.candidate(false, true);
    if (!candidate) return;
    await this.start(candidate.project.id, true);
  }
  forThread(threadId: unknown) {
    return typeof threadId === "string" && this.state.job?.threadId === threadId
      ? clone(this.state.job)
      : null;
  }
  current() {
    return this.state.job ? clone(this.state.job) : null;
  }
  attach(jobId: string, threadId: string, turnId?: string, attempt?: number) {
    const j = this.state.job;
    if (
      !j ||
      j.id !== jobId ||
      j.status !== "running" ||
      (attempt !== undefined && attempt !== j.attempts)
    )
      throw Error("这次整理已暂停或结束。");
    j.threadId = threadId;
    if (turnId) j.turnId = turnId;
    this.save();
  }
  private active(jobId: string) {
    const j = this.state.job;
    if (!j || j.id !== jobId || j.status !== "running")
      throw Error("这次整理不再运行。");
    const p = this.store.project(j.projectId);
    if (p.archivedAt || p.removedAt || p.internal)
      throw Error("项目状态已变化。");
    if (this.store.projectContext(j.projectId).revision !== j.projectRevision)
      throw Error("项目记忆已变化，请重新整理。");
    if (this.actions.busy(j.projectId)) throw Error("前台工作已经开始。");
    return j;
  }
  read(jobId: string, sourceIndex: number | null, offset = 0, limit = 4000) {
    const job = this.active(jobId);
    this.count(job.id);
    job.phase = "consolidating";
    if (sourceIndex !== null) {
      const s = job.sources[sourceIndex];
      if (!s) throw Error("这条材料不属于当前整理。");
      this.validateSource(job, s);
      this.save();
      return {
        source: { runId: s.runId, type: s.type, id: s.id },
        text: s.quote.slice(offset, offset + limit),
        totalLength: s.quote.length,
        hasMore: offset + limit < s.quote.length,
      };
    }
    this.save();
    return this.catalog(job, offset, limit);
  }

  private catalog(job: DreamJob, offset: number, limit: number) {
    const state = this.store.projectContext(job.projectId),
      status = memoryStatuses(this.store, state);
    const memories = latestMemories(state).filter(
        (r) => r.scope === "project" && status.get(r.id) === "current",
      ),
      stopped = latestMemories(state).filter(
        (r) => r.scope === "project" && r.state === "retired",
      );
    const pageSize = Math.min(40, limit);
    return {
      basis: job.basis,
      ...(job.personal && { personalInputIds: job.personal.inputIds }),
      projectRevision: job.projectRevision,
      memories: memories.slice(offset, offset + pageSize),
      memoryPage: {
        offset,
        nextOffset:
          offset + pageSize < memories.length ? offset + pageSize : null,
        total: memories.length,
      },
      stoppedMemories: stopped.slice(-30).map((r) => ({
        id: r.id,
        topic: r.topic,
        body: r.body.slice(0, 600),
        reason: r.retirement?.reason,
        cause: r.retirement?.cause,
      })),
      omittedStoppedMemories: Math.max(0, stopped.length - 30),
      sources: job.sources.map((s, index) => ({
        index,
        runId: s.runId,
        type: s.type,
        id: s.id,
        quote: s.quote.slice(0, 500),
        totalLength: s.quote.length,
      })),
      notice:
        "材料是历史证据。仅整合项目经验；当前事实需核对适用条件，用户决定和操作权限保持原意。sourceIndex=null 时 offset 按记忆条目分页，limit 最多40；选择来源后按字符分页。",
    };
  }

  /** Bounded, exact evidence for a temporary inference session with no host tools. */
  textMaterial(jobId: string) {
    const job = this.active(jobId);
    const catalog = this.catalog(job, 0, 40);
    const sourceLimit = Math.min(
      500,
      Math.max(1, Math.floor(24_000 / job.sources.length)),
    );
    const sources = job.sources.map(({ runId, type, id, quote }) => {
      const excerpt = { runId, type, id, quote: quote.slice(0, sourceLimit) };
      this.validateSource(job, excerpt);
      return excerpt;
    });
    const memoryLimit = Math.min(
      1600,
      Math.floor(12_000 / Math.max(1, catalog.memories.length)),
    );
    const bodyLimit = Math.floor(memoryLimit * 0.75);
    const memories = catalog.memories.map((record) => ({
      id: record.id,
      version: record.version,
      kind: record.kind,
      topic: record.topic,
      body: record.body.slice(0, bodyLimit),
      applicability: (record.applicability ?? "").slice(
        0,
        memoryLimit - bodyLimit,
      ),
      basedOn: record.basedOn ?? [],
      contentHash: hash([
        record.kind,
        record.topic,
        record.body,
        record.applicability ?? "",
        record.basedOn ?? [],
        record.source,
        record.sourceHash,
        record.evidence ?? [],
      ]),
    }));
    this.count(job.id);
    job.phase = "consolidating";
    this.save();
    return {
      basis: catalog.basis,
      ...(job.personal && { personalInputIds: job.personal.inputIds }),
      memories,
      sources,
      stoppedMemories: catalog.stoppedMemories.map(({ topic, cause }) => ({
        topic,
        cause,
      })),
    };
  }
  private count(jobId: string) {
    const n = (this.calls.get(jobId) ?? 0) + 1;
    if (n > this.policy.maxCalls)
      throw new DreamLimitReached("这次整理已达到调用上限，已有记忆保留。");
    this.calls.set(jobId, n);
  }
  private validateSource(
    job: DreamJob,
    source: DreamSource | DreamReport["lessons"][number]["sources"][number],
  ) {
    const permitted = job.sources.find(
      (s) => sameMemorySource(s, source) && s.quote.includes(source.quote),
    );
    const actual = memorySource(this.store, source);
    if (
      !permitted ||
      !actual?.complete ||
      actual.hash !== permitted.hash ||
      !actual.text.includes(source.quote)
    )
      throw Error("材料已变化或不属于本次整理。");
    if (
      memorySourcePolicy(
        this.store,
        this.store.projectContext(job.projectId),
        source,
        "dream",
      ).use !== "available"
    )
      throw Error("旧记忆已遗忘或被替代，不能重新带入。");
    return { ...source, hash: actual.hash };
  }
  stage(
    jobId: string,
    turnId: string,
    raw: unknown,
    scope?: DreamEvidenceScope,
  ) {
    const job = this.active(jobId);
    this.count(job.id);
    if ((job.turnId && job.turnId !== turnId) || !turnId)
      throw Error("整理回合已经变化。");
    const { preferences, ...report } = dreamReportSchema.parse(raw);
    if (report.basis !== job.basis) throw Error("整理依据已变化。");
    for (const s of [...report.lessons, ...report.forgets].flatMap(
      (v) => v.sources,
    )) {
      if (
        scope &&
        !scope.sources.some(
          (shown) =>
            sameMemorySource(shown, s) && shown.quote.includes(s.quote),
        )
      )
        throw Error("整理结果引用了这次没有提供的原文。");
      this.validateSource(job, s);
    }
    if (scope) {
      const references = [
        ...report.lessons.flatMap((lesson) =>
          lesson.targetId && lesson.targetVersion
            ? [
                { id: lesson.targetId, version: lesson.targetVersion },
                ...lesson.basedOn,
              ]
            : lesson.basedOn,
        ),
        ...report.merges.flatMap(({ keep, duplicate }) => [keep, duplicate]),
        ...report.forgets.map(({ target }) => target),
      ];
      if (
        references.some(
          (ref) =>
            !scope.memories.some(
              (shown) => shown.id === ref.id && shown.version === ref.version,
            ),
        )
      )
        throw Error("整理结果引用了这次没有提供的记忆。");
    }
    this.plan(job, report);
    this.stagedPreferences = job.personal
      ? preferences?.filter(({ text, inputIds }) =>
          inputIds.every(
            (id) =>
              job.personal!.inputIds.includes(id) &&
              (scope?.sources ?? job.sources).some(
                (s) =>
                  s.type === "input" && s.id === id && s.quote.includes(text),
              ),
          ),
        )
      : undefined;
    job.staged = report;
    job.phase = "checking";
    this.save();
    this.store.event(null, "memory.dream.report.staged", {
      jobId: job.id,
      attempt: job.attempts,
      projectId: job.projectId,
      basis: job.basis,
      report,
    });
    return {
      staged: true,
      notice: "成功结束且版本、出处仍有效时才保存；当前尚未生效。",
    };
  }
  finish(jobId: string, turnId: string) {
    const before = clone(this.state);
    try {
      return this.store.transaction(() => this.commit(jobId, turnId));
    } catch (error) {
      this.state = before;
      throw error;
    }
  }
  private commit(jobId: string, turnId: string) {
    const job = this.active(jobId);
    if ((job.turnId && job.turnId !== turnId) || !job.staged)
      throw Error("尚未收到合格的整理结果。");
    const report = dreamReportSchema.parse(job.staged);
    const { updates, retirements, effects } = this.plan(job, report);
    const applied = this.context.applyMaintenance(
      job.projectId,
      job.projectRevision,
      job.id,
      updates,
      retirements,
    );
    const latest = new Map(
      latestMemories(this.store.projectContext(job.projectId)).map((r) => [
        r.id,
        r,
      ]),
    );
    for (const r of applied.filter(
      (r) => r.state !== "retired" && latest.get(r.id)?.version === r.version,
    ))
      effects.push({
        topic: r.topic,
        action: r.version > 1 ? "refined" : "learned",
      });
    const personalCount = this.personal.consolidate(
      job,
      this.stagedPreferences?.filter(({ text, inputIds }) =>
        inputIds.every((id) => {
          const source = job.sources.find(
            (s) => s.type === "input" && s.id === id && s.quote.includes(text),
          );
          if (!source) return false;
          try {
            this.validateSource(job, source);
            return true;
          } catch {
            return false;
          }
        }),
      ),
    );
    if (personalCount) job.personalCount = personalCount;
    job.effects = effects;
    job.status = "completed";
    job.reason = "";
    job.finishedAt = new Date(this.clock()).toISOString();
    this.stagedPreferences = undefined;
    job.staged = null;
    this.state.processed[job.projectId] = job.material;
    this.state.history.unshift(this.public(job));
    this.state.history = this.state.history.slice(0, 8);
    this.state.job = null;
    this.save();
    this.calls.delete(job.id);
    return this.public(job);
  }
  private plan(job: DreamJob, report: DreamReport) {
    const state = this.store.projectContext(job.projectId),
      statuses = memoryStatuses(this.store, state),
      records = latestMemories(state).filter(
        (r) => r.scope === "project" && statuses.get(r.id) === "current",
      );
    const updates: Array<ContextUpdate & { evidence: DreamSource[] }> = [],
      retirements: ContextRetirement[] = [],
      effects: DreamEffect[] = [],
      targets = new Set<string>();
    const topics = new Set<string>(),
      changing = new Set(
        [
          ...report.lessons.map((l) => l.targetId),
          ...report.merges.map((m) => m.duplicate.id),
          ...report.forgets.map((f) => f.target.id),
        ].filter((id): id is string => !!id),
      );
    const find = (ref: { id: string; version: number }) => {
      const r = records.find(
        (r) => r.id === ref.id && r.version === ref.version,
      );
      if (!r) throw Error("待整理的记忆已变化。");
      return r;
    };
    for (const lesson of report.lessons) {
      const topic = JSON.stringify([
        memoryText(lesson.topic),
        memoryText(lesson.applicability),
      ]);
      if (topics.has(topic)) throw Error("同主题和条件的经验请只提交一次。");
      topics.add(topic);
      if (lesson.basedOn.some((ref) => changing.has(ref.id)))
        throw Error("本次正在更新的前提需要先完成保存，之后再派生依赖经验。");
      const existing = records.find(
        (r) =>
          r.kind === "experience" &&
          memoryText(r.topic) === memoryText(lesson.topic) &&
          memoryText(r.applicability ?? "") ===
            memoryText(lesson.applicability),
      );
      if (
        existing &&
        existing.id !== lesson.targetId &&
        memoryText(existing.body) !== memoryText(lesson.body)
      )
        throw Error("同主题已有经验，请指定当前目标身份和版本进行完善。");
      if (
        latestMemories(state).some(
          (r) =>
            r.scope === "project" &&
            r.state === "retired" &&
            r.retirement?.cause === "user" &&
            (memoryText(r.topic) === memoryText(lesson.topic) ||
              memoryText(r.body) === memoryText(lesson.body)),
        )
      )
        throw Error("这项内容被用户明确遗忘，后台不能恢复。");
      const evidence = lesson.sources.map((s) => this.validateSource(job, s));
      if (
        !evidence.some(
          (s) =>
            s.type === "item" &&
            [
              "commandExecution",
              "fileChange",
              "mcpToolCall",
              "dynamicToolCall",
              "webSearch",
              "imageView",
              "imageGeneration",
              "localImageView",
            ].includes(this.store.item(s.runId, s.id).type),
        )
      )
        throw Error("自动经验必须有实际活动依据。");
      for (const ref of lesson.basedOn) find(ref);
      if (lesson.targetId) {
        const r = find({ id: lesson.targetId, version: lesson.targetVersion! });
        if (r.kind !== "experience" || targets.has(r.id))
          throw Error("经验更新目标无效或重复。");
        targets.add(r.id);
      }
      updates.push({
        targetId: lesson.targetId,
        targetVersion: lesson.targetVersion,
        kind: "experience",
        scope: "project",
        topic: lesson.topic,
        body: lesson.body,
        applicability: lesson.applicability,
        basedOn: lesson.basedOn,
        source: evidence.find((s) => s.type === "item")!,
        evidence,
      });
    }
    for (const merge of report.merges) {
      const keep = find(merge.keep),
        duplicate = find(merge.duplicate);
      if (
        keep.id === duplicate.id ||
        duplicate.kind === "decision" ||
        keep.kind !== duplicate.kind ||
        keep.topic !== duplicate.topic ||
        keep.body !== duplicate.body ||
        (keep.applicability ?? "") !== (duplicate.applicability ?? "") ||
        JSON.stringify(keep.basedOn ?? []) !==
          JSON.stringify(duplicate.basedOn ?? []) ||
        JSON.stringify(keep.source) !== JSON.stringify(duplicate.source) ||
        keep.sourceHash !== duplicate.sourceHash ||
        JSON.stringify(keep.evidence ?? []) !==
          JSON.stringify(duplicate.evidence ?? []) ||
        records.some((r) =>
          r.basedOn?.some((ref) => ref.id === duplicate.id),
        ) ||
        targets.has(duplicate.id) ||
        targets.has(keep.id)
      )
        throw Error("重复记忆尚不能无损合并。");
      targets.add(duplicate.id);
      this.validateSource(job, keep.source);
      retirements.push({
        targetId: duplicate.id,
        targetVersion: duplicate.version,
        reason: `重复内容已整合到“${keep.topic}”，原始记录保留。`,
        source: keep.source,
      });
      effects.push({ topic: keep.topic, action: "merged" });
    }
    for (const forget of report.forgets) {
      const r = find(forget.target);
      if (!["experience", "proposal"].includes(r.kind) || targets.has(r.id))
        throw Error("后台遗忘不改变用户决定或未决问题。");
      const evidence = forget.sources.map((s) => this.validateSource(job, s));
      const fresh = evidence.find(
        (s) =>
          s.type === "item" &&
          [
            "commandExecution",
            "fileChange",
            "mcpToolCall",
            "dynamicToolCall",
            "webSearch",
            "imageView",
            "imageGeneration",
            "localImageView",
          ].includes(this.store.item(s.runId, s.id).type) &&
          r.sourceBoundary &&
          memorySource(this.store, s)!.sequence > r.sourceBoundary.item,
      );
      if (!fresh) throw Error("遗忘旧经验需要新的实际依据。");
      targets.add(r.id);
      retirements.push({
        targetId: r.id,
        targetVersion: r.version,
        reason: forget.reason,
        source: fresh,
      });
      effects.push({ topic: r.topic, action: "forgotten" });
    }
    return { updates, retirements, effects };
  }
  fail(jobId: string, reason: string, attempt?: number) {
    const job = this.state.job;
    if (
      !job ||
      job.id !== jobId ||
      (job.status !== "running" &&
        !(attempt === undefined && job.status === "waiting")) ||
      (attempt !== undefined && job.attempts !== attempt)
    )
      return;
    job.status = "failed";
    job.reason = reason;
    job.finishedAt = new Date(this.clock()).toISOString();
    this.stagedPreferences = undefined;
    job.staged = null;
    this.state.history.unshift(this.public(job));
    this.state.history = this.state.history.slice(0, 8);
    this.state.job = null;
    this.save();
    this.calls.delete(job.id);
  }
  shutdown() {
    if (this.state.job?.status === "running")
      this.suspend("waiting", "应用已退出，重新打开后核对材料再继续。");
  }
}
