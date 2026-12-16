import { z } from "zod";
import { isSelfMeExecutionActivity } from "../../contracts/src/tool-identity.ts";
import { experienceFindingInputSchema } from "../../contracts/src/product-experience.ts";
import { createHash, randomUUID } from "node:crypto";
import type {
  Run,
  Artifact,
  UserInput,
  WorkItem,
} from "../../contracts/src/contracts.ts";
import {
  experienceReportSchema,
  experienceCurrentFailedChecks,
  type DiscoveryInquiry,
  type ExperienceState,
  type ExperienceEvidence,
  type ExperienceFinding,
  type ExperienceCheck,
  type ExperienceReport,
  type OpportunityRequest,
} from "../../contracts/src/product-experience.ts";
import { captureFiles } from "./file-observation.ts";
import { outlineResourceExtensions } from "./outline-content.ts";
import { Store } from "./store.ts";
import type { ProjectOutlineService } from "./product-outline.ts";

const now = () => new Date().toISOString();
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clone = <T>(value: T): T => structuredClone(value);
const actual = (evidence: ExperienceEvidence) =>
  ["interaction", "test"].includes(evidence.kind);
const findingKey = (key: string) => key.normalize("NFKC").trim().toLowerCase();
const phases = new Set(["starting", "running", "pausing"]);
function inquiryTrigger(run: Run): DiscoveryInquiry["trigger"] {
  const trigger = run.evolution?.trigger;
  if (trigger === "files" || trigger === "context") return "change";
  if (trigger === "enabled") return "manual";
  return trigger ?? "manual";
}
export type ExperienceTargetArtifact = Artifact & {
  currentUrl: string;
  currentState: "running" | "stopped" | "failed" | "remote" | "local";
};
const evidenceItem = (item: WorkItem): boolean => {
  if (["agentMessage", "reasoning"].includes(item.type)) return false;
  if (item.type !== "dynamicToolCall") return true;
  try {
    const raw = JSON.parse(item.details);
    if (
      isSelfMeExecutionActivity(raw) &&
      typeof raw.receiptId === "string" &&
      item.id ===
        (raw.source === "selfme.web" ? "selfme-web:" : "selfme-browser:") +
          raw.receiptId
    )
      return true;
    return !(
      typeof raw.tool === "string" &&
      raw.tool.startsWith("selfme_") &&
      (!raw.namespace || raw.namespace === "selfme")
    );
  } catch {
    return false;
  }
};

/** Versioned application-experience workflow. Reports cite native evidence; they do not grant work. */
export class ProductExperienceService {
  constructor(
    private readonly store: Store,
    private readonly targetArtifact?: (
      run: Run,
    ) => ExperienceTargetArtifact | null,
    private readonly outline?: ProjectOutlineService,
  ) {}

  assertAvailable(projectId: string, except?: string): void {
    if (
      this.store.runs().some((r) => {
        if (
          r.id === except ||
          r.projectId !== projectId ||
          !r.experience ||
          !["running", "review", "paused"].includes(r.experience.status)
        )
          return false;
        const c = this.store.conversation(r.conversationId ?? r.id);
        return (
          !c.archivedAt &&
          !c.deletedAt &&
          (c.scopeId ?? c.projectId) === r.projectId &&
          (c.executionEpoch ?? 0) === (r.executionEpoch ?? 0)
        );
      })
    )
      throw new Error("这个项目已有一轮尚未结束的体验，请先处理现有记录。");
  }

  current(runId: string): Run & { experience: ExperienceState } {
    const run = this.store.run(runId),
      c = this.store.conversation(run.conversationId ?? run.id),
      p = this.store.project(run.projectId);
    if (!run.experience) throw new Error("这段工作不是应用体验。");
    if (
      (c.scopeId ?? c.projectId) !== run.projectId ||
      (c.executionEpoch ?? 0) !== (run.executionEpoch ?? 0) ||
      c.deletedAt ||
      c.archivedAt ||
      p.archivedAt ||
      p.removedAt
    )
      throw new Error("体验所属的项目或对话已变化，目前只能查阅记录。");
    const source = this.store.run(run.experience.targetRunId);
    const sourceConversation = this.store.conversation(
      source.conversationId ?? source.id,
    );
    if (
      source.projectId !== run.projectId ||
      (source.conversationId !== run.conversationId &&
        run.evolution?.kind !== "cycle") ||
      (run.evolution?.kind === "cycle" &&
        sourceConversation.projectId !== run.projectId) ||
      sourceConversation.deletedAt ||
      sourceConversation.archivedAt ||
      (sourceConversation.scopeId ?? sourceConversation.projectId) !==
        run.projectId ||
      (sourceConversation.executionEpoch ?? 0) !==
        (source.executionEpoch ?? 0) ||
      (!run.experience.intent &&
        !source.artifacts?.some((a) => a.id === run.experience!.artifactId))
    )
      throw new Error("原成果来源已经变化，不能继续这次体验。");
    if (["repair", "verify"].includes(run.experience.phase)) {
      const e = run.experience,
        authorization = e.authorization;
      const input =
        authorization && this.store.input(authorization.sourceInputId);
      const grantRun =
        run.evolution?.kind === "cycle"
          ? this.store.run(run.evolution.grantRunId)
          : null;
      const inheritedGrant =
        !!input &&
        run.evolution?.kind === "cycle" &&
        input.id === run.evolution.grantInputId &&
        input.runId === grantRun?.id &&
        grantRun.evolution?.kind === "control" &&
        grantRun.projectId === run.projectId &&
        grantRun.conversationId === run.conversationId &&
        grantRun.evolution.grantMode === "automatic" &&
        run.evolution.grantMode === "automatic";
      if (
        !authorization ||
        !input ||
        (input.runId !== run.id && !inheritedGrant) ||
        !["goal", "answer"].includes(input.kind) ||
        !authorization.findingIds.length ||
        new Set(authorization.findingIds).size !==
          authorization.findingIds.length ||
        !e.selectedFindingIds.length ||
        new Set(e.selectedFindingIds).size !== e.selectedFindingIds.length ||
        e.selectedFindingIds.some(
          (id) =>
            !authorization.findingIds.includes(id) ||
            !e.findings.some(
              (f) =>
                f.id === id &&
                (f.kind === "reproduced" ||
                  (authorization.kind === "proposal" &&
                    f.decision?.kind === "accepted" &&
                    f.decision.source.messageId === input.id &&
                    f.decision.sourceVersion === authorization.sourceVersion)),
            ),
        )
      )
        throw new Error(
          "当前修改或复验对象不符合本次明确授权的已复现问题范围。",
        );
    }
    return run as Run & { experience: ExperienceState };
  }

  initialize(
    run: Run,
    target: Run,
    artifact: Artifact,
    identity: string,
    mode: "confirm" | "automatic",
    inputId: string,
  ): void {
    const at = now();
    run.threadId = null;
    run.experience = {
      schema: 1,
      id: randomUUID(),
      targetRunId: target.id,
      artifactId: artifact.id,
      artifactIdentity: identity,
      ...(artifact.id ? { targetKind: artifact.kind } : {}),
      title: artifact.title,
      mode,
      status: "running",
      phase: "discover",
      revision: 1,
      token: randomUUID(),
      scope:
        "检查现有成果和使用流程。自动修复限于本次复现、且属于已有目标和行为的问题。",
      summary: "",
      findings: clone(
        (this.store.project(run.projectId).experience?.findings ?? []).filter(
          (f) => f.artifactIdentity === identity,
        ),
      ),
      checks: [],
      changes: [],
      selectedFindingIds: [],
      observedFindingIds: [],
      startedAt: at,
      updatedAt: at,
      turnId: null,
      messageId: null,
      history: [],
      ...(mode === "automatic"
        ? {
            authorization: {
              sourceInputId: inputId,
              createdAt: at,
              findingIds: [],
            },
          }
        : {}),
    };
    this.store.putRun(run);
  }

  initializeInquiry(
    run: Run,
    target: Run,
    intent: "planning" | "exploration",
    question: string,
    mode: "confirm" | "automatic" = "confirm",
    inputId = "",
  ): void {
    this.initialize(
      run,
      target,
      {
        id: "",
        title: this.store.project(run.projectId).name,
        kind: "folder",
        path: null,
        url: null,
        createdAt: now(),
      },
      "project:" + run.projectId,
      mode,
      inputId,
    );
    run.experience!.intent = intent;
    run.experience!.scope =
      "围绕现有目标调查可行范围与有依据的改进；候选建议确认后才实施。";
    run.experience!.summary = question;
    run.experience!.inquiry = {
      question,
      trigger: inquiryTrigger(run),
      sourceVersion: "",
      sources: [],
      capabilities: [],
    };
    this.store.putRun(run);
  }

  /** An initial proposal is assembled from actual reads in the existing dialogue,
   * not from a fabricated application or a prefilled product template. */
  propose(
    runId: string,
    turnId: string,
    input: unknown,
  ): { accepted: true; note: string } {
    const data = z
      .object({
        question: z.string().trim().min(1).max(1200),
        summary: z.string().trim().min(1).max(6000),
        findings: z.array(experienceFindingInputSchema).min(1).max(12),
      })
      .strict()
      .parse(input);
    const run = this.store.run(runId);
    if (run.experience || run.status !== "running" || run.turnId !== turnId)
      throw new Error("当前回合不适合创建新的调查方案。");
    if (this.store.pendingContext(runId)?.proposal.decision)
      throw new Error(
        "已有待决定的问题，请保留当前选择，不要另建一套方案确认；用户决定后再继续调查。",
      );
    if (data.findings.some((f) => f.kind !== "inferred"))
      throw new Error("初始范围使用候选建议；已复现故障通过体验流程记录。");
    this.assertAvailable(run.projectId, run.id);
    if (
      this.store
        .items(run.id, true)
        .some(
          (i) =>
            i.turnId === turnId &&
            i.type === "fileChange" &&
            i.status === "completed",
        )
    )
      throw new Error(
        "本回合已经发生文件修改，不能事后改成尚未实施的方案确认。",
      );
    const original = clone(run);
    try {
      this.initializeInquiry(run, run, "planning", data.question);
      run.threadId = original.threadId;
      run.turnId = turnId;
      run.experience!.turnId = turnId;
      this.store.putRun(run);
      return this.stage(runId, turnId, {
        basisRevision: run.experience!.revision,
        phase: "discover",
        token: run.experience!.token,
        experienced: false,
        summary: data.summary,
        inquiry: { question: data.question },
        findings: data.findings,
        checks: [],
        changes: [],
      });
    } catch (error) {
      this.store.putRun(original);
      throw error;
    }
  }

  async scopeVersion(run: Run): Promise<string> {
    const p = this.store.project(run.projectId);
    const baseline = await captureFiles(
      [
        ...new Set(
          [run.cwd ?? p.path, ...(p.directories ?? [])].filter(Boolean),
        ),
      ],
      {},
      outlineResourceExtensions,
    );
    return hash({
      directories: p.directories ?? [p.path],
      epoch: run.executionEpoch ?? 0,
      context: this.store.projectContext(run.projectId).revision,
      files: [...baseline.files]
        .map(([file, value]) => [file, hash(value.content)])
        .sort(),
      directoriesSeen: [...baseline.directories]
        .map(([dir, entries]) => [dir, [...entries].sort()])
        .sort(),
      resources: [...(baseline.resources ?? [])]
        .map(([file, stamp]) => [file, stamp.size, stamp.modifiedAt])
        .sort(),
      partial: baseline.partial,
      others: this.store
        .runs()
        .filter(
          (r) =>
            r.projectId === run.projectId &&
            r.id !== run.id &&
            !r.experience &&
            r.evolution?.kind !== "control",
        )
        .map((r) => [r.id, r.revision, r.updatedAt, r.status])
        .sort(),
    });
  }

  /** A handoff from observation to write access is bounded to the checked workspace. */
  async checkRepairBasis(
    run: Run & { experience: ExperienceState },
  ): Promise<Run> {
    const snapshot = await this.scopeVersion(run);
    const latest = this.current(run.id);
    const e = latest.experience;
    if (
      !["starting", "running"].includes(latest.status) ||
      e.token !== run.experience.token ||
      e.phase !== "repair" ||
      !e.scopeVersion ||
      e.scopeVersion === snapshot
    )
      return latest;
    this.checkpoint(latest);
    e.mode = "confirm";
    e.selectedFindingIds = [];
    delete e.authorization;
    this.nextPhase(latest, "discover");
    latest.summary = e.summary =
      "成果在修改开始前已变化，先重新检查，再确认处理范围。";
    this.store.transaction(() => {
      this.store.putRun(latest);
      this.store.event(run.id, "experience.scope.rechecking", {
        revision: e.revision,
      });
    });
    return latest;
  }

  private requestSource(projectId: string, run: Run): boolean {
    if (
      run.projectId !== projectId ||
      run.agent ||
      run.localDiscussion ||
      run.evolution ||
      run.followUpSetupOnly ||
      !["completed", "failed"].includes(run.status)
    )
      return false;
    const owner = this.store.conversation(run.conversationId ?? run.id);
    return (
      !owner.archivedAt &&
      !owner.deletedAt &&
      owner.projectId === projectId &&
      (owner.scopeId ?? owner.projectId) === projectId &&
      (owner.executionEpoch ?? 0) === (run.executionEpoch ?? 0)
    );
  }

  private requestInput(input: UserInput): boolean {
    return (
      input.delivery === "delivered" &&
      (input.kind === "goal" ||
        input.kind === "supplement" ||
        (input.kind === "answer" && !!input.questionId)) &&
      input.runningMessageState !== "adjustment-ended"
    );
  }

  private validateRequests(
    run: Run,
    requests: readonly OpportunityRequest[],
  ): void {
    if (
      new Set(requests.map((source) => source.inputId)).size !== requests.length
    )
      throw Error("同一条用户原话只能作为一条线索。");
    for (const source of requests) {
      const input = this.store.input(source.inputId);
      if (
        !input ||
        input.runId !== source.runId ||
        !this.requestInput(input) ||
        !input.text.includes(source.quote) ||
        !this.requestSource(run.projectId, this.store.run(input.runId))
      )
        throw Error("请使用当前项目可回查的用户原话和正确的来源标识。");
    }
  }

  private priorFinding(
    run: Run & { experience: ExperienceState },
    input: z.infer<typeof experienceFindingInputSchema>,
    known: readonly ExperienceFinding[],
  ): ExperienceFinding | undefined {
    const inScope = (entry: ExperienceFinding) =>
      entry.kind === input.kind &&
      (entry.artifactIdentity === run.experience.artifactIdentity ||
        (!!entry.opportunity && !!input.opportunity));
    if (input.priorFindingId) {
      const prior = known.find((entry) => entry.id === input.priorFindingId);
      if (!prior || !inScope(prior))
        throw Error("旧发现与本次的成果、行为或类别不匹配。");
      return prior;
    }
    const matching = known.filter(
      (entry) =>
        inScope(entry) && findingKey(entry.key) === findingKey(input.key),
    );
    return (
      matching.find(
        (entry) => entry.artifactIdentity === run.experience.artifactIdentity,
      ) ?? (matching.length === 1 ? matching[0] : undefined)
    );
  }

  private followUp(run: Run & { experience: ExperienceState }) {
    const e = run.experience;
    const projectRuns = this.store.runs(run.projectId);
    const recentRequests = projectRuns
      .filter(
        (source) =>
          source.id !== run.id && this.requestSource(run.projectId, source),
      )
      .slice(0, 18)
      .flatMap((source) =>
        this.store
          .inputs(source.id)
          .filter((input) => this.requestInput(input))
          .slice(-4)
          .map((input) => ({
            runId: source.id,
            inputId: input.id,
            text: input.text.slice(0, 1000),
            at: input.createdAt,
          })),
      )
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 20);
    const prior = [
      ...(this.store.project(run.projectId).experience?.findings ?? []),
    ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const histories = projectRuns
      .filter(
        (source) =>
          source.id !== run.id &&
          source.experience?.artifactIdentity === e.artifactIdentity &&
          source.experience.history.some((entry) => entry.checks.length),
      )
      .slice(0, 4);
    const recentChecks = histories.flatMap((source) =>
      source.experience!.history.slice(-3).flatMap((entry) =>
        entry.checks.slice(0, 6).map((check) => ({
          id: check.id,
          label: check.label,
          status: check.status,
          at: entry.at,
        })),
      ),
    );
    return {
      changedPaths: e.changedPaths ?? [],
      requests: recentRequests,
      recentChecks: [
        ...new Map(
          recentChecks.reverse().map((check) => [check.id, check]),
        ).values(),
      ]
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, 10),
      knownIssues: prior
        .filter(
          (f) =>
            f.kind === "reproduced" &&
            f.artifactIdentity === e.artifactIdentity,
        )
        .slice(0, 12)
        .map((f) => ({
          id: f.id,
          key: f.key,
          title: f.title,
          status: f.status,
          steps: f.steps.slice(0, 8).map((s) => s.slice(0, 360)),
          expected: f.expected.slice(0, 420),
          lastCheck: f.verification?.label,
        })),
      knownOpportunities: prior
        .filter(
          (f) =>
            f.kind === "inferred" &&
            (f.opportunity || f.artifactIdentity === e.artifactIdentity),
        )
        .slice(0, 12)
        .map((f) => ({
          id: f.id,
          key: f.key,
          title: f.title,
          status: f.status,
          goal: f.opportunity?.goal.slice(0, 420),
          requests: f.opportunity?.requests?.map(({ inputId }) => inputId),
        })),
    };
  }

  private evidence(
    run: Run & { experience: ExperienceState },
    evidence: ExperienceEvidence,
    turnId: string,
    passed = false,
  ): void {
    if (evidence.runId !== run.id || evidence.turnId !== turnId)
      throw new Error("体验证据必须来自当前阶段的真实执行回合。");
    const item = this.store.item(run.id, evidence.itemId);
    if (
      item.turnId !== turnId ||
      !["completed", "failed"].includes(item.status) ||
      !evidenceItem(item)
    )
      throw new Error(
        "请引用当前阶段已结束的实际操作，不能引用报告自身或计划文字。",
      );
    if (
      evidence.target &&
      /^https?:\/\//.test(evidence.target) &&
      ![item.text, item.command ?? "", item.details].some((body) =>
        body.includes(evidence.target!),
      )
    )
      throw new Error(
        "外部资料地址不在原始操作记录中，不能当作已经取得的依据。",
      );
    if (
      !actual(evidence) &&
      evidence.target &&
      /^https?:\/\//i.test(evidence.target)
    ) {
      const raw = JSON.parse(item.details);
      if (
        item.status === "failed" ||
        raw.success === false ||
        raw.isError === true ||
        raw.result?.isError === true ||
        (item.exitCode ?? 0) !== 0
      )
        throw Error("网页读取失败，不能作为已查实的依据。");
      if (raw.source === "selfme.browser" || raw.source === "selfme.web") {
        let page;
        try {
          page = JSON.parse(raw.contentItems?.[0]?.text ?? "null");
        } catch {
          /* no page receipt */
        }
        const target = new URL(evidence.target);
        target.hash = "";
        const url = typeof page?.url === "string" ? URL.parse(page.url) : null;
        if (url) url.hash = "";
        if (
          url?.href !== target.href ||
          page?.sourceKind !== "page" ||
          page.httpStatus >= 400 ||
          typeof page.snapshot !== "string" ||
          !page.snapshot.includes(evidence.quote)
        )
          throw Error("请引用实际读到的原文页面及正文摘录。");
      } else {
        const name = String(raw.tool ?? raw.name ?? "")
          .toLowerCase()
          .replaceAll("_", "");
        const output = [
          item.text,
          raw.aggregatedOutput,
          raw.result,
          raw.rawOutput,
          raw.native?.rawOutput,
          raw.contentItems,
          raw.native?.content,
        ];
        if (
          raw.action?.type === "search" ||
          ["websearch", "searchweb", "googlesearch"].includes(name) ||
          !output.some((value) =>
            typeof value === "string"
              ? value.includes(evidence.quote)
              : JSON.stringify(value ?? "").includes(evidence.quote),
          )
        )
          throw Error("请引用实际读到的原文页面及正文摘录。");
      }
    }
    if (actual(evidence)) {
      const raw = JSON.parse(item.details);
      if (
        item.type === "fileChange" ||
        (item.type === "commandExecution" &&
          Array.isArray(raw.commandActions) &&
          raw.commandActions.length > 0 &&
          raw.commandActions.every((action: { type?: unknown }) =>
            ["read", "search", "listFiles"].includes(String(action?.type)),
          ))
      )
        throw new Error(
          "原生活动仅记录文件变更或源码阅读，不能标作功能体验或复验测试。",
        );
    }
    if (
      ![item.text, item.command ?? "", item.details].some((body) =>
        body.includes(evidence.quote),
      )
    )
      throw new Error("证据摘录不是原始操作记录中的连续内容。");
    if (
      passed &&
      (!actual(evidence) ||
        item.status !== "completed" ||
        (item.exitCode !== null && item.exitCode !== 0))
    )
      throw new Error(
        "通过结论需要实际交互或测试的成功证据，代码阅读或失败命令不能代替复验。",
      );
    if (passed) {
      try {
        const raw = JSON.parse(item.details);
        if (
          raw.success === false ||
          raw.error ||
          raw.isError === true ||
          raw.result?.isError === true
        )
          throw new Error("原始操作记录包含失败，不能用于证明检查通过。");
      } catch (error) {
        if (error instanceof SyntaxError)
          throw new Error("原始操作记录无法核对，不能证明检查通过。");
        throw error;
      }
    }
  }

  /** Prefetch identities and the current phase; complete reports remain explicitly readable. */
  context(runId: string) {
    const run = this.current(runId),
      e = run.experience;
    const {
      findings,
      checks,
      history,
      changes,
      pendingReport: _pendingReport,
      ...current
    } = e;
    return {
      runRevision: run.revision,
      experience: {
        ...clone(current),
        findings: findings.map((f) => ({
          id: f.id,
          key: f.key,
          title: f.title.slice(0, 120),
          kind: f.kind,
          status: f.status,
          decision: f.decision,
          detailsOmitted: true,
        })),
        checks: checks.map((c) => ({
          id: c.id,
          findingId: c.findingId,
          status: c.status,
          evidence: c.evidence.map((s) => ({
            runId: s.runId,
            itemId: s.itemId,
            turnId: s.turnId,
            kind: s.kind,
          })),
        })),
        history: history.slice(-12).map((h) => ({
          id: h.id,
          phase: h.phase,
          status: h.status,
          at: h.at,
          checkCount: h.checks.length,
          checks: h.checks.slice(0, 8).map((c) => ({
            id: c.id,
            status: c.status,
            findingId: c.findingId,
          })),
          checksOmitted: Math.max(0, h.checks.length - 8),
        })),
      },
      historyCount: history.length,
      changesCount: changes.length,
      readWith: "selfme_experience_state",
      notice:
        "这是当前阶段与历史身份索引，不是完整报告。实施或复验前读取 selfme_experience_state，核对实际授权、问题详情、来源版本和本回合证据；旧失败与旧通过不能代替本回合结果。",
    };
  }

  state(runId: string) {
    const run = this.current(runId),
      e = run.experience;
    return {
      ...(run.evolution?.kind === "cycle" && e.phase === "discover"
        ? { followUp: this.followUp(run) }
        : {}),
      outline: this.outline?.current(run.projectId),
      deferredSuggestionIds: [
        ...new Set([
          ...(this.store.project(run.projectId).evolution?.deferredIds ?? []),
          ...(this.store.project(run.projectId).experience?.findings ?? [])
            .filter((f) => f.decision?.kind === "deferred")
            .map((f) => f.id),
        ]),
      ],
      experience: {
        ...clone(e),
        findings: e.findings.map((finding) => ({
          ...clone(finding),
          featureIds:
            finding.featureIds ??
            this.store
              .project(run.projectId)
              .experience?.findings.find((item) => item.id === finding.id)
              ?.featureIds,
        })),
        pendingReport: undefined,
      },
      targetArtifact:
        this.targetArtifact?.(run) ??
        (() => {
          const artifact = this.store
            .run(e.targetRunId)
            .artifacts?.find((a) => a.id === e.artifactId);
          return artifact
            ? {
                ...clone(artifact),
                currentUrl: artifact.kind === "web" ? (artifact.url ?? "") : "",
                currentState:
                  artifact.kind === "web"
                    ? ("remote" as const)
                    : artifact.kind === "preview"
                      ? ("stopped" as const)
                      : ("local" as const),
              }
            : null;
        })(),
      runRevision: run.revision,
      inputs: this.store
        .inputs(run.id)
        .slice(-20)
        .map(({ id, text, revision, delivery }) => ({
          id,
          text,
          revision,
          delivery,
        })),
      evidence: this.store
        .items(run.id, true)
        .filter(
          (i) =>
            i.turnId === run.turnId &&
            ["completed", "failed"].includes(i.status) &&
            evidenceItem(i),
        )
        .slice(-40)
        .map((i) => ({
          runId: run.id,
          itemId: i.id,
          turnId: i.turnId,
          type: i.type,
          status: i.status,
          exitCode: i.exitCode,
          text: i.text.slice(0, 6000),
          command: i.command,
          details: i.details.slice(0, 6000),
          truncated: i.totalLength > 6000,
        })),
    };
  }

  stage(
    runId: string,
    turnId: string,
    untrusted: unknown,
  ): { accepted: true; note: string } {
    const run = this.current(runId),
      e = run.experience,
      report = experienceReportSchema.parse(untrusted);
    this.outline?.validateExperience(run.projectId, report);
    if (
      run.status !== "running" ||
      e.status !== "running" ||
      report.basisRevision !== e.revision ||
      report.phase !== e.phase ||
      report.token !== e.token ||
      run.turnId !== turnId
    )
      throw new Error(
        "体验阶段或版本已经变化，请读取 selfme_experience_state 后重新判断。",
      );
    if (e.phase !== "discover" && report.findings.length)
      throw new Error("当前阶段不能追加新的修复范围；新建议留待后续体验。");
    if (report.continuation) {
      if (
        e.phase !== "verify" ||
        !e.recovery ||
        !e.authorization ||
        !e.selectedFindingIds.length ||
        report.experienced ||
        report.changes.length ||
        report.checks.some((c) => c.status === "passed")
      )
        throw new Error(
          "只有明确接续中断实施后的只读核对，才能请求完成原授权工作；不能冒充复验通过。",
        );
      for (const evidence of report.continuation.evidence)
        this.evidence(run, evidence, turnId);
    }
    if (
      new Set(report.findings.map((f) => findingKey(f.key))).size !==
        report.findings.length ||
      new Set(report.checks.map((c) => c.id)).size !== report.checks.length
    )
      throw new Error("同一报告中的发现标识或检查标识不能重复。");
    if (
      !report.experienced &&
      report.findings.some((f) => f.kind === "reproduced")
    )
      throw new Error("尚未实际体验时，不能把推导或阅读结果登记为已复现问题。");
    const known = this.store.project(run.projectId).experience?.findings ?? [];
    const repeated = new Set<string>();
    for (const finding of report.findings) {
      for (const evidence of finding.evidence)
        this.evidence(run, evidence, turnId);
      if (finding.opportunity) {
        if (finding.kind !== "inferred")
          throw Error("新机会只作为候选建议，不能纳入自动修复。");
        this.validateRequests(run, finding.opportunity.requests ?? []);
      }
      const prior = this.priorFinding(run, finding, known);
      if (prior && repeated.has(prior.id))
        throw Error("同一项旧发现不能在一轮中用不同名称重复提交。");
      if (prior) repeated.add(prior.id);
      if (
        finding.kind === "reproduced" &&
        (!finding.steps.length || !finding.evidence.some(actual))
      )
        throw new Error("可复现问题必须给出实际操作步骤与交互或测试证据。");
    }
    for (const check of report.checks) {
      if (check.status !== "unavailable" && !check.evidence.length)
        throw new Error(
          "已通过或失败的检查必须保留实际操作证据，未知结果请用unavailable。",
        );
      if (check.status === "passed" && !report.experienced)
        throw new Error("尚未实际体验，不能报告通过。");
      for (const evidence of check.evidence)
        this.evidence(run, evidence, turnId, check.status === "passed");
      if (
        e.phase === "verify" &&
        check.findingId &&
        !e.selectedFindingIds.includes(check.findingId)
      )
        throw new Error("复验对象超出本次已经授权的修复范围。");
      if (
        e.phase === "discover" &&
        check.findingId &&
        !known.some(
          (f) =>
            f.id === check.findingId &&
            f.kind === "reproduced" &&
            f.artifactIdentity === e.artifactIdentity,
        )
      )
        throw Error("发现阶段只能关联同一成果已记录的问题。");
    }
    e.pendingReport = { turnId, report };
    delete e.reportInvalidated;
    this.store.putRun(run);
    this.store.event(run.id, "experience.report.staged", {
      phase: e.phase,
      revision: e.revision,
      turnId,
    });
    return {
      accepted: true,
      note: "报告已暂存；当前原生回合正常结束后才会形成结论，不能提前宣称已确认或已解决。",
    };
  }

  checkpoint(run: Run & { experience: ExperienceState }): void {
    const e = run.experience;
    e.messageId =
      this.store
        .items(run.id)
        .filter((i) => i.turnId === e.turnId && i.type === "agentMessage")
        .at(-1)?.id ?? null;
    e.updatedAt = now();
    e.history.push({
      id: randomUUID(),
      phase: e.phase,
      status: e.status,
      revision: e.revision,
      turnId: e.turnId,
      messageId: e.messageId,
      summary: e.summary,
      findings: clone(e.findings),
      checks: clone(e.checks),
      changes: [...e.changes],
      at: e.updatedAt,
      mode: e.mode,
      observedFindingIds: e.observedFindingIds
        ? [...e.observedFindingIds]
        : undefined,
      recommendedOpportunityId: e.recommendedOpportunityId,
      inquiry: e.inquiry ? clone(e.inquiry) : undefined,
      intent: e.intent,
    });
    e.history = e.history.slice(-60);
  }

  private ledger(
    run: Run & { experience: ExperienceState },
    changed: readonly string[],
  ): void {
    if (!changed.length) return;
    const ids = new Set(changed);
    const p = this.store.project(run.projectId),
      ledger = p.experience ?? {
        schema: 1 as const,
        revision: 0,
        findings: [],
      };
    for (const finding of run.experience.findings) {
      if (!ids.has(finding.id)) continue;
      const index = ledger.findings.findIndex((f) => f.id === finding.id);
      if (finding.featureIds === undefined && index >= 0)
        finding.featureIds = ledger.findings[index].featureIds;
      if (index < 0) ledger.findings.push(clone(finding));
      else ledger.findings[index] = clone(finding);
    }
    ledger.revision++;
    p.experience = ledger;
    this.store.putProject(p);
  }

  nextPhase(
    run: Run & { experience: ExperienceState },
    phase: ExperienceState["phase"],
  ): void {
    const e = run.experience;
    e.phase = phase;
    e.status = "running";
    e.revision++;
    e.token = randomUUID();
    e.turnId = null;
    if (phase === "discover") {
      e.observedFindingIds = [];
      delete e.recommendedOpportunityId;
    }
    e.messageId = null;
    if (phase !== "verify") delete e.recovery;
    if (phase !== "verify") delete e.verificationFollowUp;
    delete e.pendingReport;
    delete e.failure;
    run.threadId = null;
    run.turnId = null;
    run.status = "starting";
    run.handoff = null;
    run.error = null;
  }

  private recordDiscovery(
    run: Run & { experience: ExperienceState },
    report: ExperienceReport,
  ): string[] {
    const e = run.experience;
    const project = this.store.project(run.projectId);
    const known = project.experience?.findings ?? [];
    const recorded = new Map<string, ExperienceFinding>();
    const ranked: Array<{ finding: ExperienceFinding; score: number }> = [];
    const reported = new Set<string>();
    const at = now();
    for (const input of report.findings) {
      const prior = this.priorFinding(run, input, known);
      if (prior) reported.add(prior.id);
      // An already delivered feature does not become an unimplemented idea
      // just because another investigation suggests it again.
      if (input.kind === "inferred" && prior?.status === "resolved") continue;
      const requests = input.opportunity?.requests ?? [];
      const newRequests = requests.filter(
        (source) =>
          !prior?.opportunity?.requests?.some(
            (old) => old.inputId === source.inputId,
          ),
      );
      const deferred =
        prior?.decision?.kind === "deferred" ? prior.decision : undefined;
      const renewed =
        deferred &&
        newRequests.some((source) =>
          this.store.inputPrecedes(deferred.source.messageId, source.inputId),
        );
      const held =
        (deferred && !renewed) ||
        (prior &&
          input.kind === "inferred" &&
          project.evolution?.deferredIds.includes(prior.id));
      const inspectedWorkflow =
        input.steps.length > 0 && input.evidence.some(actual);
      const revisiting = prior?.originRunIds.at(-1) === run.id;
      // A repeated inference does not make the earlier actionable card stale.
      // A new request, stronger proof or explicit recheck may update it.
      if (
        run.evolution?.kind === "cycle" &&
        input.kind === "inferred" &&
        prior &&
        !revisiting
      ) {
        if (held && prior.status === "deferred") continue;
        if (
          !held &&
          prior.status === "candidate" &&
          !newRequests.length &&
          (!input.opportunity ||
            prior.recommendedAt ||
            (!inspectedWorkflow && !requests.length))
        )
          continue;
      }
      const { priorFindingId: _prior, ...data } = input;
      const finding: ExperienceFinding = {
        ...data,
        key: prior?.key ?? input.key,
        featureIds: input.featureIds ?? prior?.featureIds,
        observedSourceVersion: report.outline?.sourceVersion,
        id: prior?.id ?? randomUUID(),
        fingerprint:
          prior?.fingerprint ??
          hash([
            input.opportunity ? "project:" + run.projectId : e.artifactIdentity,
            input.kind,
            findingKey(input.key),
          ]),
        artifactIdentity: e.artifactIdentity,
        status: held
          ? "deferred"
          : input.kind === "reproduced"
            ? "open"
            : "candidate",
        decision: renewed ? undefined : deferred,
        firstSeenAt: prior?.firstSeenAt ?? at,
        updatedAt: at,
        originRunIds: [...new Set([...(prior?.originRunIds ?? []), run.id])],
        ...(input.kind === "reproduced" &&
        (prior?.status === "resolved" || prior?.regressed)
          ? { regressed: true as const }
          : {}),
        recommendedAt: prior?.recommendedAt,
      };
      recorded.set(finding.id, finding);
      if (
        run.evolution?.kind === "cycle" &&
        finding.status === "candidate" &&
        input.opportunity &&
        (!prior?.recommendedAt ||
          revisiting ||
          renewed ||
          newRequests.length) &&
        (inspectedWorkflow || requests.length)
      ) {
        const score = 2 * requests.length + Number(inspectedWorkflow);
        ranked.push({ finding, score });
      }
    }
    // Discovery can confirm that the same previously observed behavior now
    // works. That is a recheck, with no new repair authorization.
    const checked = Map.groupBy(
      report.checks.filter(
        (check) => check.findingId && !reported.has(check.findingId),
      ),
      (check) => check.findingId!,
    );
    for (const [id, checks] of checked) {
      const prior = known.find((finding) => finding.id === id);
      if (!prior || !checks.every((check) => check.status === "passed"))
        continue;
      recorded.set(id, {
        ...prior,
        status: "resolved",
        regressed: undefined,
        verification: clone(checks[0]),
        verificationSourceVersion: report.outline?.sourceVersion,
        updatedAt: at,
      });
    }
    const recommended = ranked.sort((a, b) => b.score - a.score)[0]?.finding;
    if (recommended) recommended.recommendedAt = at;
    e.recommendedOpportunityId = recommended?.id;
    e.observedFindingIds = [...recorded.keys()];
    e.findings = [
      ...e.findings.filter((finding) => !recorded.has(finding.id)),
      ...recorded.values(),
    ];
    return e.observedFindingIds;
  }

  async complete(runId: string, turnId: string): Promise<boolean> {
    const run = this.current(runId),
      e = run.experience;
    if (
      run.status !== "running" ||
      e.status !== "running" ||
      run.turnId !== turnId ||
      e.turnId !== turnId
    )
      return false;
    const initialRevision = e.revision,
      initialToken = e.token;
    const failReport = (error: unknown) => {
      const latest = this.current(runId);
      if (
        latest.status !== "running" ||
        latest.experience.revision !== initialRevision ||
        latest.experience.token !== initialToken
      )
        return false;
      latest.experience.status = "failed";
      latest.experience.failure =
        error instanceof Error ? error.message : "功能关联的来源版本无法核对。";
      latest.experience.summary = latest.experience.failure;
      delete latest.experience.pendingReport;
      latest.status = "failed";
      latest.error = latest.experience.failure;
      this.checkpoint(latest);
      this.store.putRun(latest);
      return false;
    };
    e.turnId = turnId;
    const pending = e.pendingReport;
    delete e.pendingReport;
    if (
      !pending ||
      pending.turnId !== turnId ||
      pending.report.basisRevision !== e.revision ||
      pending.report.token !== e.token
    ) {
      e.status = "failed";
      e.failure = "本阶段没有形成可核对的实际体验报告，已有记录已保留。";
      e.summary = e.failure;
      run.status = "failed";
      run.error = e.failure;
      this.checkpoint(run);
      this.store.putRun(run);
      return false;
    }
    const report = pending.report;
    let changedFindings: string[] = [];
    for (const finding of e.findings)
      if (finding.featureIds === undefined)
        finding.featureIds = this.store
          .project(run.projectId)
          .experience?.findings.find(
            (item) => item.id === finding.id,
          )?.featureIds;
    let applyOutline = () => {};
    try {
      for (const finding of report.findings)
        if (finding.opportunity?.requests)
          this.validateRequests(run, finding.opportunity.requests);
      applyOutline =
        (await this.outline?.prepareExperience(run, report)) ?? applyOutline;
    } catch (error) {
      return failReport(error);
    }
    const observedChanges = this.store
      .items(run.id, true)
      .filter(
        (i) =>
          i.turnId === turnId &&
          i.type === "fileChange" &&
          i.status === "completed",
      )
      .flatMap((item) => {
        try {
          const body = JSON.parse(item.details);
          return Array.isArray(body.changes)
            ? body.changes
                .filter(
                  (c: unknown): c is { path: string } =>
                    !!c &&
                    typeof c === "object" &&
                    typeof (c as { path?: unknown }).path === "string",
                )
                .map((c: { path: string }) => c.path)
            : [];
        } catch {
          return [];
        }
      });
    if (e.phase !== "repair" && observedChanges.length) {
      e.status = "failed";
      e.failure =
        "只读体验期间检测到项目文件变化，不能据此确认原体验结论；请核对现场后重新体验。";
      e.summary = e.failure;
      run.status = "failed";
      run.error = e.failure;
      this.checkpoint(run);
      this.store.putRun(run);
      return false;
    }
    e.summary = report.summary;
    e.checks = clone(report.checks);
    if (report.continuation) {
      const version = await this.scopeVersion(run);
      if (!e.recovery || e.recovery.sourceVersion !== version)
        return failReport(
          new Error(
            "中断现场在核对期间已变化，未恢复写入权限；请按最新现场继续核对。",
          ),
        );
      e.summary = report.continuation.summary;
      e.scopeVersion = version;
      this.checkpoint(run);
      this.nextPhase(run, "repair");
    } else if (e.phase === "discover") {
      e.observedFindingIds = [];
      if (report.inquiry || e.inquiry) {
        e.inquiry = {
          ...(e.inquiry ?? {
            trigger: inquiryTrigger(run),
            capabilities: [],
          }),
          capabilities: (run.capabilityUses ?? [])
            .filter((use) => use.turnId === turnId)
            .map((use) => ({
              id: use.id,
              name: use.name,
              section: use.section,
              version: use.version,
              available: use.available,
              status: use.status,
            })),
          question: report.inquiry?.question ?? e.inquiry!.question,
          sourceVersion: await this.scopeVersion(run),
          sources: report.findings
            .flatMap((f) => f.evidence)
            .slice(0, 12)
            .map((ev) => ({
              kind:
                ev.kind === "interaction" || ev.kind === "test"
                  ? ("experience" as const)
                  : ev.target && /^https?:\/\//.test(ev.target)
                    ? ("network" as const)
                    : ("project" as const),
              ...(ev.target && /^https?:\/\//.test(ev.target)
                ? { url: ev.target }
                : {}),
              label: ev.label,
              detail: ev.quote.slice(0, 1200),
            })),
        };
      }
      const experienced =
        report.experienced &&
        [
          ...report.findings.flatMap((f) => f.evidence),
          ...report.checks.flatMap((c) => c.evidence),
        ].some(actual);
      const investigated =
        (!!e.intent ||
          e.targetKind === "file" ||
          e.targetKind === "folder" ||
          run.evolution?.kind === "cycle") &&
        [
          ...report.findings.flatMap((f) => f.evidence),
          ...report.checks.flatMap((c) => c.evidence),
        ].length > 0;
      if (!experienced && !investigated) {
        e.status = "failed";
        e.failure =
          "尚未取得实际体验的证据，当前不能确认问题已复现或检查已通过。";
        e.summary = report.summary;
        run.status = "failed";
        run.error = e.failure;
      } else {
        changedFindings = this.recordDiscovery(run, report);
        const recommended = e.findings.filter(
          (f) =>
            f.kind === "reproduced" &&
            f.status === "open" &&
            e.observedFindingIds!.includes(f.id),
        );
        const pending =
          run.evolution?.kind === "cycle"
            ? e.mode === "confirm" && recommended.length > 0
            : e.findings.some(
                (f) =>
                  e.observedFindingIds!.includes(f.id) &&
                  ["open", "candidate"].includes(f.status),
              );
        e.status = pending ? "review" : "completed";
        run.status = pending ? "awaiting_input" : "completed";
        e.scopeVersion = await this.scopeVersion(run);
        this.checkpoint(run);
        if (e.mode === "automatic" && recommended.length) {
          e.selectedFindingIds = recommended.map((f) => f.id);
          e.authorization!.findingIds = [...e.selectedFindingIds];
          for (const f of e.findings)
            if (e.selectedFindingIds.includes(f.id)) f.status = "repairing";
          this.nextPhase(run, "repair");
        }
      }
    } else if (e.phase === "repair") {
      this.bindInitialDelivery(run);
      e.changes = [
        ...new Set([
          ...e.changes,
          ...observedChanges.map((file) => `变更 ${file}`),
        ]),
      ];
      this.checkpoint(run);
      e.scopeVersion = await this.scopeVersion(run);
      this.nextPhase(run, "verify");
    } else {
      let omittedProof = false;
      for (const id of e.selectedFindingIds) {
        const finding = e.findings.find((f) => f.id === id)!;
        const checks = report.checks.filter((c) => c.findingId === id);
        const outcome = checks.filter((check) => check.purpose === "outcome");
        const outcomeEvidence = new Set(
          outcome.flatMap((check) =>
            check.evidence.map((source) =>
              JSON.stringify([source.itemId, source.quote]),
            ),
          ),
        );
        const independentRegression = checks.some(
          (check) =>
            check.purpose === "regression" &&
            check.evidence.some(
              (source) =>
                !outcomeEvidence.has(
                  JSON.stringify([source.itemId, source.quote]),
                ),
            ),
        );
        const proofMissing =
          finding.opportunity &&
          (!outcome.length ||
            ((e.authorization?.verifyExisting ?? !!e.artifactId) &&
              !independentRegression));
        const passed =
          !proofMissing &&
          report.experienced &&
          checks.length > 0 &&
          checks.every((c) => c.status === "passed");
        omittedProof ||=
          !!proofMissing &&
          checks.length > 0 &&
          checks.every((check) => check.status === "passed");
        const verification: ExperienceCheck = checks.find(
          (c) => c.status !== "passed",
        ) ??
          (!proofMissing ? checks[0] : undefined) ?? {
            id: randomUUID(),
            findingId: id,
            label: finding.title,
            status: "unavailable",
            detail: proofMissing
              ? "还需核对新增结果及受影响的既有行为。"
              : "本轮没有取得针对该问题的实际复验结果。",
            evidence: [],
          };
        finding.verification = clone(verification);
        finding.verificationSourceVersion = report.outline?.sourceVersion;
        finding.status = passed
          ? "resolved"
          : finding.kind === "inferred"
            ? "candidate"
            : "open";
        if (passed) delete finding.regressed;
        finding.updatedAt = now();
      }
      changedFindings = e.selectedFindingIds;
      const failed = e.findings.some(
        (f) => e.selectedFindingIds.includes(f.id) && f.status !== "resolved",
      );
      e.status = failed ? "failed" : "completed";
      run.status = failed ? "failed" : "completed";
      if (failed) {
        const knownFailure =
          experienceCurrentFailedChecks(e, e.selectedFindingIds).length > 0;
        e.failure = knownFailure
          ? "仍有问题未通过复验，尚未解决；可以明确继续修复。"
          : "复验还有结果待核对，可以继续检查。";
        run.error = e.failure;
      }
      e.scopeVersion = await this.scopeVersion(run);
      this.checkpoint(run);
      if (
        failed &&
        omittedProof &&
        !e.verificationFollowUp &&
        e.selectedFindingIds.every((id) =>
          report.checks
            .filter((check) => check.findingId === id)
            .every((check) => check.status === "passed"),
        )
      ) {
        this.nextPhase(run, "verify");
        e.verificationFollowUp = true;
        e.summary = "已核对到部分结果，正在补查新增效果与既有行为。";
      }
    }
    run.summary = e.summary;
    if (e.status === "failed" && e.history.at(-1)?.revision !== e.revision)
      this.checkpoint(run);
    const latest = this.store.run(runId);
    if (
      latest.status !== "running" ||
      latest.experience?.revision !== initialRevision ||
      latest.experience.token !== initialToken
    )
      return false;
    try {
      this.store.transaction(() => {
        this.ledger(run, changedFindings);
        this.store.putRun(run);
        applyOutline();
        this.store.event(run.id, "experience.phase.completed", {
          phase: report.phase,
          status: e.status,
          revision: e.revision,
        });
      });
    } catch (error) {
      return failReport(error);
    }
    return phases.has(run.status);
  }
  async stateWithOutline(runId: string, raw: unknown = {}) {
    const query = z
      .object({
        historyId: z.string().uuid().optional(),
        offset: z.number().int().min(0).max(10000000).optional(),
        limit: z.number().int().min(1).max(12000).optional(),
      })
      .strict()
      .parse(raw);
    if (query.historyId) {
      const record = this.current(runId).experience.history.find(
        (h) => h.id === query.historyId,
      );
      if (!record) throw Error("这条历史报告不属于当前体验工作。");
      const text = JSON.stringify(record),
        offset = query.offset ?? 0,
        limit = query.limit ?? 4000;
      return {
        historyId: record.id,
        phase: record.phase,
        status: record.status,
        text: text.slice(offset, offset + limit),
        offset,
        totalLength: text.length,
        nextOffset: offset + limit < text.length ? offset + limit : null,
        notice: "这是当时的完整报告片段，不是当前执行授权或当前核对结论。",
      };
    }
    if (this.outline) await this.outline.read(this.current(runId).projectId);
    const state = this.state(runId),
      context = this.context(runId);
    return {
      ...state,
      experience: { ...state.experience, history: context.experience.history },
      historyCount: context.historyCount,
      historyNotice:
        "history 仅含近期报告身份与结果索引；用 selfme_experience_state 的 historyId、offset、limit 分页读取原报告。原始证据通过 selfme_context_source 读取，历史结果不代表当前已通过。",
      inputs: state.inputs.map((i) => ({
        ...i,
        text: i.text.slice(0, 800),
        truncated: i.text.length > 800,
      })),
      evidence: state.evidence.map((e) => ({
        ...e,
        text: e.text.slice(0, 800),
        details: e.details.slice(0, 800),
        truncated: e.truncated || e.text.length > 800 || e.details.length > 800,
      })),
      sourceReadWith: "selfme_context_source",
    };
  }

  private bindInitialDelivery(
    run: Run & { experience: ExperienceState },
  ): void {
    const e = run.experience;
    if (!e.intent || e.artifactId || !e.authorization) return;
    const repairTurns = new Set(
      e.history.filter((h) => h.phase === "repair").map((h) => h.turnId),
    );
    if (e.phase === "repair") repairTurns.add(e.turnId);
    const deliveries = run.artifacts?.filter(
      (a) => a.sourceTurnId && repairTurns.has(a.sourceTurnId),
    );
    const delivered =
      deliveries?.find(
        (artifact) => artifact.kind === "preview" || artifact.kind === "web",
      ) ?? deliveries?.[0];
    if (delivered) {
      e.targetRunId = run.id;
      e.artifactId = delivered.id;
      e.targetKind = delivered.kind;
    }
  }

  async choose(
    runId: string,
    revision: number,
    choice: "recommended" | "later" | "accept" | "defer",
    inputId: string,
    findingIds?: string[],
    onAccepted: () => void = () => {},
  ): Promise<void> {
    const run = this.current(runId),
      e = run.experience;
    const proposalDecision = choice === "accept" || choice === "defer";
    const proposalAvailable = (state: ExperienceState) =>
      proposalDecision &&
      (state.status === "completed" ||
        (state.status === "deferred" && run.evolution?.kind === "cycle"));
    if (
      (e.status !== "review" && !proposalAvailable(e)) ||
      e.revision !== revision
    )
      throw new Error("这项选择已经变化，请按当前体验结论继续。");
    this.assertAvailable(run.projectId, run.id);
    const project = this.store.project(run.projectId);
    const known = project.experience?.findings ?? [];
    const liveFinding = (finding: ExperienceFinding) => {
      const current = known.find((entry) => entry.id === finding.id);
      return (
        (!current ||
          (current.updatedAt === finding.updatedAt &&
            current.status === finding.status &&
            current.originRunIds.at(-1) === finding.originRunIds.at(-1) &&
            current.decision?.source.messageId ===
              finding.decision?.source.messageId)) &&
        !(
          proposalDecision &&
          project.evolution?.deferredIds.includes(finding.id)
        )
      );
    };
    const observed = new Set(
      e.observedFindingIds ??
        e.findings
          .filter((finding) => finding.originRunIds.includes(run.id))
          .map((finding) => finding.id),
    );
    const candidates = e.findings.filter(
      (finding) =>
        observed.has(finding.id) &&
        liveFinding(finding) &&
        finding.kind === "inferred" &&
        finding.status === "candidate",
    );
    if (
      choice === "accept" &&
      run.evolution?.kind === "cycle" &&
      e.status === "review" &&
      e.findings.some(
        (finding) =>
          finding.kind === "reproduced" &&
          finding.status === "open" &&
          observed.has(finding.id),
      )
    )
      throw Error("先决定如何处理本轮已复现的问题，再实施新建议。");
    if (choice === "defer") {
      if (
        !findingIds?.length ||
        new Set(findingIds).size !== findingIds.length ||
        findingIds.some((id) => !candidates.some((f) => f.id === id))
      )
        throw new Error("建议已经变化，请使用当前入口。");
      for (const f of e.findings)
        if (findingIds.includes(f.id)) {
          f.status = "deferred";
          f.decision = {
            kind: "deferred",
            source: {
              conversationId: run.conversationId ?? run.id,
              messageId: inputId,
              actor: "user",
            },
            sourceVersion: e.scopeVersion ?? "",
          };
        }
      e.revision++;
      if (
        e.status === "review" &&
        !e.findings.some(
          (f) => observed.has(f.id) && ["candidate", "open"].includes(f.status),
        )
      ) {
        e.status = "deferred";
        run.status = "completed";
      }
      this.checkpoint(run);
      this.store.transaction(() => {
        this.ledger(run, findingIds);
        this.store.putRun(run);
        onAccepted();
      });
      return;
    }
    if (choice === "later") {
      // A decision to postpone fixing existing issues is separate from the
      // choice on any opportunity detected in the same continuous round.
      const deferred = run.evolution?.kind === "cycle" ? [] : candidates;
      for (const f of deferred) {
        f.status = "deferred";
        f.decision = {
          kind: "deferred",
          source: {
            conversationId: run.conversationId ?? run.id,
            messageId: inputId,
            actor: "user",
          },
          sourceVersion: e.scopeVersion ?? "",
        };
      }
      e.status = "deferred";
      e.revision++;
      e.summary = "本次发现已保留，尚未授权修改。";
      run.status = "completed";
      this.checkpoint(run);
      this.store.transaction(() => {
        this.ledger(
          run,
          deferred.map((finding) => finding.id),
        );
        this.store.putRun(run);
        onAccepted();
      });
      return;
    }
    const selectable =
      choice === "accept"
        ? candidates
        : e.findings.filter(
            (finding) =>
              finding.kind === "reproduced" &&
              finding.status === "open" &&
              observed.has(finding.id) &&
              liveFinding(finding),
          );
    const selected =
      findingIds === undefined && choice !== "accept"
        ? selectable.map((finding) => finding.id)
        : findingIds;
    if (
      !Array.isArray(selected) ||
      !selected.length ||
      selected.length > 24 ||
      new Set(selected).size !== selected.length ||
      selected.some((id) => !selectable.some((finding) => finding.id === id))
    )
      throw new Error(
        choice === "accept"
          ? "建议已更新，请使用最新的建议记录。"
          : "请选择本轮尚未解决的已复现问题；范围外建议保留，不在本次修复中处理。",
      );
    let unchanged =
      !!e.scopeVersion && e.scopeVersion === (await this.scopeVersion(run));
    if (unchanged && choice === "accept") {
      try {
        for (const finding of selectable)
          if (selected.includes(finding.id) && finding.opportunity?.requests)
            this.validateRequests(run, finding.opportunity.requests);
      } catch {
        unchanged = false;
      }
    }
    const latest = this.current(runId).experience;
    if (
      latest.revision !== revision ||
      (latest.status !== "review" && !proposalAvailable(latest))
    )
      throw new Error("这项选择已经变化，请使用当前入口。");
    this.assertAvailable(run.projectId, run.id);
    if (!unchanged) {
      this.checkpoint(run);
      e.mode = "confirm";
      e.selectedFindingIds = [];
      delete e.authorization;
      this.nextPhase(run, "discover");
      e.summary = "现场已有变化，先重新体验并核对；新的修改范围仍需你确认。";
      run.summary = e.summary;
      this.store.transaction(() => {
        this.store.putRun(run);
        onAccepted();
        this.store.event(run.id, "experience.scope.rechecking", {
          revision: e.revision,
        });
      });
      return;
    }
    e.selectedFindingIds = [...selected];
    if (choice === "accept")
      for (const f of e.findings)
        if (selected.includes(f.id))
          f.decision = {
            kind: "accepted",
            source: {
              conversationId: run.conversationId ?? run.id,
              messageId: inputId,
              actor: "user",
            },
            sourceVersion: e.scopeVersion!,
          };
    e.authorization = {
      ...(choice === "accept"
        ? {
            kind: "proposal" as const,
            sourceVersion: e.scopeVersion,
            verifyExisting: !!e.artifactId,
            scope: e.findings
              .filter((f) => selected.includes(f.id))
              .map((f) =>
                [
                  `${f.title}：${f.description}。预期：${f.expected}`,
                  ...(f.opportunity
                    ? [
                        `使用目标：${f.opportunity.goal}。验收：${f.opportunity.validation}`,
                      ]
                    : []),
                ].join("\n"),
              )
              .join("\n"),
          }
        : {}),
      sourceInputId: inputId,
      createdAt: now(),
      findingIds: [...selected],
    };
    for (const f of e.findings)
      if (selected.includes(f.id)) f.status = "repairing";
    this.checkpoint(run);
    this.nextPhase(run, "repair");
    this.store.transaction(() => {
      this.ledger(run, selected);
      this.store.putRun(run);
      onAccepted();
    });
  }

  suspend(runId: string, failure?: string): void {
    const run = this.store.run(runId);
    if (!run.experience) return;
    const e = run.experience;
    e.status = failure ? "failed" : "paused";
    e.revision++;
    e.token = randomUUID();
    if (failure) e.failure = failure;
    delete e.pendingReport;
    this.checkpoint(run as Run & { experience: ExperienceState });
    this.store.putRun(run);
  }

  async resume(
    runId: string,
    revision: number,
    retry: boolean,
    onAccepted: () => void = () => {},
  ): Promise<void> {
    const run = this.current(runId),
      e = run.experience;
    if (e.revision !== revision || !["paused", "failed"].includes(e.status))
      throw new Error("体验状态已经变化，不能使用旧的继续入口。");
    this.bindInitialDelivery(run);
    this.assertAvailable(run.projectId, run.id);
    if (
      retry &&
      e.phase === "verify" &&
      experienceCurrentFailedChecks(e, e.selectedFindingIds).length > 0
    ) {
      if (
        !e.authorization ||
        !e.selectedFindingIds.length ||
        e.scopeVersion !== (await this.scopeVersion(run))
      )
        throw new Error("修复依据已变化，请重新体验后确认范围。");
      e.selectedFindingIds = e.selectedFindingIds.filter(
        (id) => e.findings.find((f) => f.id === id)?.status !== "resolved",
      );
      if (this.current(runId).experience.revision !== revision)
        throw new Error("体验状态已经变化。");
      this.assertAvailable(run.projectId, run.id);
      this.nextPhase(run, "repair");
    } else {
      // Reopening never replays writes. The first resumed turn inspects the
      // current files with read-only access. It can cite incomplete authorized
      // work and return to repair, independently of whether it can yet test it.
      const lastRepair = e.history.findLast((h) => h.phase === "repair");
      const interruptedRepair =
        !!e.authorization &&
        e.selectedFindingIds.length > 0 &&
        (e.phase === "repair" ||
          !!e.recovery ||
          (e.phase === "verify" &&
            !!lastRepair &&
            ["paused", "failed"].includes(lastRepair.status)));
      const version = interruptedRepair ? await this.scopeVersion(run) : "";
      if (this.current(runId).experience.revision !== revision)
        throw new Error("体验状态已经变化。");
      this.assertAvailable(run.projectId, run.id);
      this.nextPhase(run, e.phase === "repair" ? "verify" : e.phase);
      if (interruptedRepair)
        e.recovery = { phase: "repair", sourceVersion: version };
    }
    this.store.transaction(() => {
      this.store.putRun(run);
      onAccepted();
    });
  }
}
