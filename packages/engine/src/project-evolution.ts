import {
  formatAppText,
  translateAppText,
} from "../../contracts/src/localization.ts";
import type { AppLocale } from "../../contracts/src/language.ts";
import { randomUUID, createHash } from "node:crypto";
import type {
  CoreCommand,
  Project,
  Conversation,
  Run,
  Artifact,
  EvolutionReceipt,
  ProjectEvolution,
} from "../../contracts/src/contracts.ts";
import { z } from "zod";
import {
  currentEvolutionIntent,
  EVOLUTION_INTENT_TOOL_NAME,
  EVOLUTION_SCOPE,
  evolutionIntentCallSchema,
  evolutionRoundResult,
  verifiedExperienceRepair,
} from "../../contracts/src/project-evolution.ts";
import { captureFiles } from "./file-observation.ts";
import { outlineResourceExtensions } from "./outline-content.ts";
import { Store } from "./store.ts";

type Mutation = Extract<
  CoreCommand,
  { type: "evolution.configure" | "evolution.control" | "evolution.defer" }
>;
type Target = { run: Run; artifact?: Artifact; key: string };
export const EVOLUTION_INTENT_TOOL = {
  type: "function",
  name: EVOLUTION_INTENT_TOOL_NAME,
  description:
    "按当前用户的原话记录项目的持续维护方向，或在对话中提供一次持续改进设置入口。该工具不启动检查、不授予任何权限。",
  inputSchema: z.toJSONSchema(evolutionIntentCallSchema, { target: "draft-7" }),
};
export const EVOLUTION_INTENT_INSTRUCTIONS = `
如果本轮提供 selfme_project_follow_up 且有 projectFollowUp.inputId，只在当前用户明确说明项目会长期维护（ongoing）、以后不再继续维护（one-off），或主动要求以后持续检查或自动改进（request）时调用。用当前消息的 inputId 和连续原文作 quote。只修一次、普通后续计划、引用别人发言、征询可能性、助手自己的建议和旧记忆均不表示这三类明确意图。行为根据意思判断，可使用任意语言。工具返回 setup-shown 时界面会给出配置入口，简短说明等用户在界面选择和开启，不能宣称已经开始；同一条消息只记录一次。projectFollowUp.setupOffered 为真时，本轮设置已在界面显示，只处理这条消息的其余请求。返回 already-enabled 时说明可以管理原安排，返回 requires-project 时说明持续改进需要实际项目。其它用户任务照常处理。
`;
export class EvolutionDeferred extends Error {}
interface Actions {
  locale?: () => AppLocale;
  start(
    project: Project,
    conversation: Conversation,
    target: Target,
    policy: ProjectEvolution,
  ): Promise<string>;
  pause(runId: string): Promise<void>;
  resume(runId: string): Promise<void>;
  wake(): void;
  publish(): void;
  busy(projectId: string): boolean;
}
const now = () => new Date().toISOString();
const clone = <T>(v: T): T => structuredClone(v);

/** Project policy arranges existing experience runs. It never manufactures user inputs or native evidence. */
export class ProjectEvolutionService {
  private syncing = false;
  private again = false;
  private launches = new Set<string>();
  constructor(
    private readonly store: Store,
    private readonly actions: Actions,
    private readonly clock: () => number = Date.now,
  ) {}
  private owner(p: Project): Conversation | undefined {
    return this.store
      .conversations()
      .find((c) => c.id === p.evolution?.conversationId);
  }
  private writable(p: Project, c: Conversation | undefined): boolean {
    return (
      !!c &&
      c.projectId === p.id &&
      (c.scopeId ?? c.projectId) === p.id &&
      (c.executionEpoch ?? 0) === p.evolution?.executionEpoch &&
      !c.archivedAt &&
      !c.deletedAt &&
      !p.archivedAt &&
      !p.removedAt
    );
  }
  private save(p: Project): void {
    p.evolution!.revision++;
    this.store.transaction(() => {
      this.store.putProject(p);
      this.store.event(
        p.evolution!.runId ?? p.evolution!.grant.runId,
        "evolution.updated",
        {
          projectId: p.id,
          revision: p.evolution!.revision,
          status: p.evolution!.status,
        },
      );
    });
    this.actions.publish();
  }
  private receipt(
    p: Project,
    runId: string,
    kind: EvolutionReceipt["kind"],
    text: string,
    result?: EvolutionReceipt["result"],
  ): void {
    const e = p.evolution!;
    e.receipts.push({
      id: randomUUID(),
      runId,
      kind,
      text,
      createdAt: now(),
      ...(result ? { result } : {}),
    });
    e.receipts = e.receipts.slice(-120);
  }
  private eligibleSource(r: Run): boolean {
    if (r.status !== "completed" || r.followUpSetupOnly) return false;
    if (!r.experience) return !r.evolution;
    return (
      r.experience.authorization?.kind === "proposal" &&
      verifiedExperienceRepair(r.experience)
    );
  }

  recordIntent(
    run: Run,
    args: unknown,
    currentInputId?: string,
    { setupOnly = false }: { setupOnly?: boolean } = {},
  ) {
    const { kind, inputId, quote } = evolutionIntentCallSchema.parse(args);
    const source = this.store.input(inputId);
    if (
      run.agent ||
      run.experience ||
      run.evolution ||
      inputId !== currentInputId ||
      source?.runId !== run.id ||
      source.kind === "answer" ||
      source.revision !== run.revision ||
      !source.text.includes(quote) ||
      (setupOnly &&
        (kind !== "request" ||
          run.status !== "starting" ||
          run.turnId ||
          source.kind !== "goal" ||
          source.delivery !== "queued"))
    )
      throw Error("请使用本轮用户的原话确认项目后续安排。");
    const conversation = this.store.conversation(run.conversationId ?? run.id);
    if (
      conversation.deletedAt ||
      conversation.archivedAt ||
      (conversation.scopeId ?? conversation.projectId) !== run.projectId ||
      (conversation.executionEpoch ?? 0) !== (run.executionEpoch ?? 0)
    )
      throw Error("对话的项目归属已变化，请在当前项目中重试。");
    if (!conversation.projectId) return { status: "requires-project" };
    const project = this.store.project(conversation.projectId);
    if (
      project.internal ||
      project.archivedAt ||
      project.removedAt ||
      project.id !== run.projectId
    )
      throw Error("请恢复所属项目后再管理持续改进。");
    if (kind === "request" && project.evolution?.enabled)
      return { status: "already-enabled" };
    const previous = project.evolutionIntent;
    if (previous?.inputId === inputId)
      return {
        status:
          previous.kind === "request" && !previous.handled
            ? "setup-shown"
            : "recorded",
      };
    if (previous && this.store.inputPrecedes(inputId, previous.inputId))
      return { status: "superseded" };
    this.store.transaction(() => {
      project.evolutionIntent = {
        kind,
        inputId,
        runId: run.id,
        conversationId: conversation.id,
        executionEpoch: conversation.executionEpoch ?? 0,
        createdAt: now(),
      };
      this.store.putProject(project);
      this.store.event(run.id, "evolution.intent.recorded", { inputId, kind });
      if (setupOnly) {
        this.store.putInput({ ...source, delivery: "delivered" });
        this.store.putRun({
          ...run,
          status: "completed",
          followUpSetupOnly: true,
          updatedAt: project.evolutionIntent.createdAt,
        });
        this.store.event(run.id, "evolution.setup.offered", { inputId });
      }
    });
    this.actions.publish();
    return { status: kind === "request" ? "setup-shown" : "recorded" };
  }

  private pendingRequest(project: Project, inputId: string) {
    const current = project.evolutionIntent;
    if (
      current?.kind !== "request" ||
      current.inputId !== inputId ||
      current.handled
    )
      return undefined;
    const owner = this.store.conversation(current.conversationId);
    return currentEvolutionIntent(project, owner);
  }

  dismissRequest(projectId: string, inputId: string): void {
    const project = this.store.project(projectId);
    const request = this.pendingRequest(project, inputId);
    if (!request) return;
    request.handled = true;
    this.store.transaction(() => {
      this.store.putProject(project);
      this.store.event(request.runId, "evolution.intent.dismissed", {
        inputId,
      });
    });
    this.actions.publish();
  }
  private target(p: Project): Target | null {
    for (const r of this.store
      .runs()
      .filter((r) => r.projectId === p.id && this.eligibleSource(r))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
      const c = this.store.conversation(r.conversationId ?? r.id);
      if (
        c.archivedAt ||
        c.deletedAt ||
        c.projectId !== p.id ||
        (c.scopeId ?? c.projectId) !== p.id ||
        (c.executionEpoch ?? 0) !== (r.executionEpoch ?? 0)
      )
        continue;
      const artifact =
        r.artifacts?.find((a) => ["preview", "web"].includes(a.kind)) ??
        r.artifacts?.find((a) => a.kind === "file" || a.kind === "folder");
      if (artifact) return { run: r, artifact, key: `${r.id}:${artifact.id}` };
    }
    // A real completed dialogue can supply the goal even before a deliverable exists.
    const source = this.store
      .runs()
      .filter((r) => r.projectId === p.id && this.eligibleSource(r))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .find((r) => {
        const c = this.store.conversation(r.conversationId ?? r.id);
        return (
          !c.archivedAt &&
          !c.deletedAt &&
          c.projectId === p.id &&
          (c.executionEpoch ?? 0) === (r.executionEpoch ?? 0)
        );
      });
    return source
      ? { run: source, key: `goal:${source.id}:${source.revision}` }
      : null;
  }
  private blockedByWork(p: Project): boolean {
    return (
      this.actions.busy(p.id) ||
      this.store.runs().some((r) => {
        if (
          r.projectId !== p.id ||
          r.id === p.evolution?.runId ||
          r.evolution?.kind === "control"
        )
          return false;
        const c = this.store.conversation(r.conversationId ?? r.id);
        if (
          c.deletedAt ||
          c.archivedAt ||
          c.projectId !== p.id ||
          (c.executionEpoch ?? 0) !== (r.executionEpoch ?? 0)
        )
          return false;
        return r.experience
          ? ["running", "review", "paused"].includes(r.experience.status)
          : [
              "starting",
              "running",
              "pausing",
              "awaiting_input",
              "recoverable",
              "paused",
            ].includes(r.status);
      })
    );
  }
  private async observeFiles(p: Project, c: Conversation) {
    const files = await captureFiles(
      [...new Set([c.cwd ?? p.path, ...(p.directories ?? [])].filter(Boolean))],
      {},
      outlineResourceExtensions,
    );
    const resources = [...(files.resources ?? [])].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const observed: Array<[string, string]> = [
      ...[...files.files].map(([file, value]): [string, string] => [
        file,
        createHash("sha256").update(value.content).digest("hex"),
      ]),
      ...resources.map(([file, stamp]): [string, string] => [
        file,
        `${stamp.size}:${stamp.modifiedAt}`,
      ]),
    ];
    const version = createHash("sha256")
      .update(
        JSON.stringify({
          roots: files.roots,
          partial: files.partial,
          omitted: files.omitted,
          files: [...files.files]
            .map(([file, v]) => [file, v.content])
            .sort((a, b) => a[0].localeCompare(b[0])),
          directories: [...files.directories]
            .map(([dir, entries]) => [dir, [...entries].sort()])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          ...(resources.length ? { resources } : {}),
        }),
      )
      .digest("hex");
    return { version, observed, partial: files.partial };
  }
  private actionRun(
    p: Project,
    c: Conversation,
    command: Mutation,
    hash: string,
    text: string,
  ): Run {
    const at = now(),
      runId = randomUUID();
    const r: Run = {
      id: runId,
      projectId: p.id,
      conversationId: c.id,
      executionEpoch: c.executionEpoch ?? 0,
      cwd: c.cwd ?? p.path,
      goal: text,
      revision: 1,
      status: "completed",
      threadId: null,
      turnId: null,
      createdAt: at,
      updatedAt: at,
      summary: "",
      error: null,
      continuationCount: 0,
      emptyContinuations: 0,
      question: null,
      prompts: [],
      handoff: null,
      artifacts: [],
      evolution: {
        kind: "control",
        projectId: p.id,
        grantRunId: runId,
        grantInputId: command.commandId,
        grantMode:
          command.type === "evolution.configure"
            ? command.mode
            : p.evolution!.mode,
      },
    };
    this.store.putConversation({ ...c, updatedAt: at });
    this.store.putRun(r);
    this.store.putInput({
      id: command.commandId,
      runId,
      text,
      kind: "goal",
      delivery: "delivered",
      revision: 1,
      createdAt: at,
    });
    this.store.putReceipt(command.commandId, command.type, r.id, hash);
    this.store.event(r.id, command.type, { projectId: p.id });
    return r;
  }
  async command(
    command: Mutation,
    hash: string,
  ): Promise<{ runId: string; conversationId: string }> {
    let p = this.store.project(command.projectId),
      e = p.evolution;
    if (p.internal || p.removedAt || p.archivedAt)
      throw new Error("请恢复所属项目后再管理持续改进。");
    if (command.type === "evolution.configure" && command.requestInputId) {
      const request = this.pendingRequest(p, command.requestInputId);
      if (
        !request ||
        request.conversationId !== command.conversationId ||
        e?.enabled
      )
        throw Error("这项持续改进请求已变化，请查看当前状态。");
    }
    if (
      command.expectedRevision !== undefined &&
      command.expectedRevision !== e?.revision
    )
      throw new Error("持续改进状态已变化，请按当前状态继续。");
    if (e && command.expectedRevision === undefined)
      throw new Error("请先读取当前持续改进状态。");
    const locale = this.actions.locale?.() ?? "zh-CN";
    const tr = (s: string) => translateAppText(s, locale);
    let c: Conversation;
    if (command.type === "evolution.configure" && !e?.enabled) {
      c = command.conversationId
        ? this.store.conversation(command.conversationId)
        : (this.store
            .conversations(p.id)
            .filter((c) => !c.archivedAt && !c.deletedAt)
            .at(-1) ?? {
            id: randomUUID(),
            projectId: p.id,
            scopeId: p.id,
            cwd: p.path || undefined,
            executionEpoch: 0,
            title: tr("持续改进"),
            threadId: null,
            createdAt: now(),
            updatedAt: now(),
          });
      if (
        c.projectId !== p.id ||
        (c.scopeId ?? c.projectId) !== p.id ||
        c.deletedAt ||
        c.archivedAt
      )
        throw new Error("请选择这个项目中可继续的对话。");
    } else {
      const owner = this.owner(p);
      if (!owner || !this.writable(p, owner))
        throw new Error("请恢复所属项目与对话后继续。");
      c = owner;
    }
    const existing = e?.enabled;
    if (command.type !== "evolution.configure" && !existing)
      throw new Error("这个项目尚未开启持续改进。");
    if (command.type === "evolution.defer") {
      const finding = p.experience?.findings.find(
        (f) => f.id === command.findingId,
      );
      if (!finding || finding.kind !== "inferred")
        throw new Error("这项建议当前不可处理。");
      if (e!.deferredIds.includes(finding.id))
        throw new Error("这项建议已经决定先不做。");
    }
    if (command.type === "evolution.control") {
      if (
        command.action === "resume" &&
        !["paused", "blocked"].includes(e!.status)
      )
        throw new Error("当前没有需要继续的暂停工作。");
      if (command.action === "extend" && e!.status !== "limit")
        throw new Error("当前没有需要追加的工作额度。");
      if (["resume", "check"].includes(command.action) && e!.status === "limit")
        throw new Error("已达到工作上限，请明确选择继续一轮。");
      if (command.action === "check" && e!.status !== "waiting")
        throw new Error("当前一轮尚未收尾，请先处理已有工作。");
    }
    const text =
      command.type === "evolution.configure"
        ? existing
          ? formatAppText(
              "将持续改进调整为{0}，沿用已有范围与边界。",
              [tr(command.mode === "automatic" ? "自动改进" : "先确认")],
              locale,
            )
          : formatAppText(
              "为这个项目开启持续改进。{0}新方向、持续费用、删除重要数据与对外发布先与我确认。",
              [
                command.mode === "automatic"
                  ? tr("已有范围内的可复现问题可以自行处理并复验。")
                  : tr("先调查和判断，再由我选择要处理的问题。"),
              ],
              locale,
            )
        : command.type === "evolution.defer"
          ? formatAppText(
              "这项建议先不做：{0}。",
              [
                p.experience!.findings.find((f) => f.id === command.findingId)!
                  .title,
              ],
              locale,
            )
          : {
              pause: tr("暂停持续改进，保留已有进度。"),
              disable: tr("关闭持续改进，保留已有记录。"),
              resume: tr("继续已有持续改进安排。"),
              check: tr("主动检查一次当前成果。"),
              extend: tr("再继续一轮持续改进，沿用原有范围与边界。"),
            }[command.action];
    let action!: Run;
    this.store.transaction(() => {
      action = this.actionRun(p, c, command, hash, text);
      if (command.type === "evolution.configure") {
        if (p.evolutionIntent?.kind === "request")
          p.evolutionIntent.handled = true;
        if (existing) {
          e!.mode = command.mode;
          e!.grant = {
            runId: action.id,
            inputId: command.commandId,
            mode: command.mode,
          };
          this.receipt(
            p,
            action.id,
            "configured",
            "已保存处理方式，下一轮采用新设置；本轮继续沿用已经取得的范围。",
          );
        } else {
          const previous = e;
          e = p.evolution = {
            schema: 1,
            revision: (previous?.revision ?? 0) + 1,
            projectId: p.id,
            conversationId: c.id,
            executionEpoch: c.executionEpoch ?? 0,
            enabled: true,
            mode: command.mode,
            status: "queued",
            reason: "",
            scope: EVOLUTION_SCOPE,
            grant: {
              runId: action.id,
              inputId: command.commandId,
              mode: command.mode,
            },
            runId: null,
            cycles: 0,
            allowance: 3,
            lastVersion: "",
            signalRevision: 1,
            runSignal: 0,
            nextTrigger: "enabled",
            seenContextRevision: this.store.projectContext(p.id).revision,
            lastDeliveryKey: this.target(p)?.key ?? "",
            settledRunIds: [],
            deferredIds: previous?.deferredIds ?? [],
            receipts: previous?.receipts ?? [],
          };
          const adopted = this.store
            .runsByConversation(c.id)
            .filter(
              (r) =>
                r.projectId === p.id &&
                (r.executionEpoch ?? 0) === (c.executionEpoch ?? 0) &&
                r.experience &&
                ["running", "review", "paused"].includes(r.experience.status),
            )
            .at(-1);
          if (adopted) {
            e.runId = adopted.id;
            e.status =
              adopted.experience!.status === "review"
                ? "review"
                : adopted.experience!.status === "paused"
                  ? "paused"
                  : "checking";
            e.runSignal = e.signalRevision;
          }
          this.receipt(
            p,
            action.id,
            "enabled",
            adopted
              ? "持续改进已开启。当前这轮沿用已有范围和进度，之后等待新的变化。"
              : "持续改进已开启。我会先核对当前产物，完成后等待新的变化；每次只推进已有目标内值得处理的事情。",
          );
        }
        if (command.periodic !== undefined) {
          const previous = e!.schedule;
          e!.schedule = {
            enabled: command.periodic,
            nextAt:
              previous?.enabled === command.periodic
                ? previous.nextAt
                : new Date(this.clock() + 7 * 86400000).toISOString(),
          };
        }
      } else if (command.type === "evolution.defer") {
        e!.deferredIds.push(command.findingId);
        this.receipt(
          p,
          action.id,
          "deferred",
          "已有依据和这个决定已保留，同样的建议不会再次催你决定。",
        );
      } else if (["pause", "disable"].includes(command.action)) {
        e!.pausedFrom = e!.status;
        e!.enabled = command.action !== "disable";
        e!.status = command.action === "disable" ? "off" : "paused";
        e!.reason = "你已暂停，现有进度和发现保留。";
        this.receipt(
          p,
          action.id,
          "paused",
          command.action === "disable"
            ? "持续改进已关闭。已有对话、发现、改动和复验记录都保留，不再自动发起新工作。"
            : "持续改进已暂停。已经完成的部分保留，继续时会从本轮现场接回。",
        );
      } else {
        if (command.action === "extend")
          e!.allowance = Math.max(e!.allowance, e!.cycles + 1);
        const original = e!.runId ? this.store.run(e!.runId) : null;
        if (
          original?.experience?.status === "running" ||
          (original?.experience &&
            ["completed", "deferred"].includes(original.experience.status) &&
            !e!.settledRunIds.includes(original.id))
        ) {
          e!.status = "checking";
          e!.phase = original.experience.phase;
        } else if (
          original?.experience &&
          ["paused", "failed"].includes(original.experience.status)
        ) {
          e!.status = "paused";
          e!.phase = original.experience.phase;
        } else if (original?.experience?.status === "review")
          e!.status = "review";
        else if (
          command.action === "resume" &&
          e!.signalRevision === e!.runSignal
        )
          e!.status = "waiting";
        else {
          e!.status = "queued";
          if (["check", "extend"].includes(command.action)) {
            e!.signalRevision++;
            e!.nextTrigger = "manual";
          }
        }
        e!.reason = "";
      }
      this.save(p);
    });
    if (command.type === "evolution.control" && e!.runId) {
      const r = this.store.run(e!.runId);
      if (
        ["pause", "disable"].includes(command.action) &&
        ["starting", "running", "pausing"].includes(r.status)
      )
        await this.actions.pause(r.id);
      else if (
        ["resume", "extend"].includes(command.action) &&
        r.experience &&
        ["paused", "failed"].includes(r.experience.status)
      ) {
        const revision = e!.revision;
        try {
          await this.actions.resume(r.id);
          p = this.store.project(p.id);
          if (p.evolution?.revision === revision && p.evolution.enabled) {
            p.evolution.status = "checking";
            p.evolution.reason = "";
            this.save(p);
          }
        } catch (error) {
          p = this.store.project(p.id);
          if (p.evolution?.revision === revision) {
            p.evolution.status = "blocked";
            p.evolution.reason =
              error instanceof Error ? error.message : String(error);
            this.save(p);
          }
        }
      }
    }
    this.actions.wake();
    return { runId: action.id, conversationId: c.id };
  }
  /** All explicit resume entries reconnect the same owned run. They do not
   * manufacture a change signal or queue an additional experience. */
  workContinued(runId: string): void {
    const r = this.store.run(runId),
      p = this.store.project(r.projectId),
      e = p.evolution,
      c = this.owner(p);
    if (
      !e?.enabled ||
      e.runId !== r.id ||
      e.conversationId !== r.conversationId ||
      !this.writable(p, c) ||
      r.experience?.status !== "running"
    )
      return;
    if (e.status === "checking" && e.phase === r.experience.phase) return;
    e.status = "checking";
    e.phase = r.experience.phase;
    e.reason = "";
    e.settledRunIds = e.settledRunIds.filter((id) => id !== runId);
    delete e.pausedFrom;
    this.save(p);
    this.actions.wake();
  }
  restore(): void {
    for (const p of this.store.projects())
      if (
        p.evolution?.enabled &&
        !["waiting", "off", "paused", "limit", "awaiting-product"].includes(
          p.evolution.status,
        )
      ) {
        p.evolution.status = "paused";
        p.evolution.reason = "上次工作已中断，确认后从已有进度继续。";
        this.save(p);
      }
  }
  async observe(projectId: string): Promise<void> {
    const p = this.store.project(projectId),
      e = p.evolution,
      c = this.owner(p);
    if (!e?.enabled || !c || !this.writable(p, c) || e.status === "checking")
      return;
    if (e.schedule?.enabled && Date.parse(e.schedule.nextAt) <= this.clock()) {
      // One due signal, never a replay of every missed period. Waiting reviews,
      // paused work and limits keep their state until explicitly handled.
      e.schedule.nextAt = new Date(this.clock() + 7 * 86400000).toISOString();
      e.signalRevision++;
      e.nextTrigger ??= "schedule";
      if (e.status === "waiting") e.status = "queued";
      this.save(p);
      this.actions.wake();
    }
    const basis = this.store.project(projectId);
    const { version, observed, partial } = await this.observeFiles(basis, c),
      latest = this.store.project(projectId),
      v = latest.evolution;
    if (
      !v?.enabled ||
      v.revision !== basis.evolution!.revision ||
      !v.lastVersion ||
      version === v.lastVersion ||
      version === v.lastObservedVersion
    )
      return;
    v.lastObservedVersion = version;
    if (v.observedFiles) {
      const before = new Map(v.observedFiles);
      const after = new Map(observed);
      const paths = observed
        .filter(([file, value]) => before.get(file) !== value)
        .map(([file]) => file);
      if (!partial)
        for (const file of before.keys())
          if (!after.has(file)) paths.push(file);
      v.changedPaths = [
        ...new Set([...(v.changedPaths ?? []), ...paths]),
      ].slice(-24);
    }
    v.observedFiles = observed;
    v.signalRevision++;
    v.nextTrigger ??= "files";
    if (v.status === "waiting") v.status = "queued";
    this.save(latest);
    this.actions.wake();
  }
  async synchronize(): Promise<void> {
    if (this.syncing) {
      this.again = true;
      return;
    }
    this.syncing = true;
    try {
      for (const saved of this.store.projects()) {
        let p = this.store.project(saved.id),
          e = p.evolution,
          c = this.owner(p);
        if (!e) continue;
        if (e.deletedOwner && c && !c.deletedAt) {
          e.enabled = true;
          e.status = "paused";
          e.reason = "对话已恢复，确认后继续已有工作。";
          delete e.deletedOwner;
          this.save(p);
          continue;
        }
        if (!e.enabled) continue;
        if (!c || !this.writable(p, c)) {
          if (c?.deletedAt) {
            e.enabled = false;
            e.deletedOwner = true;
            e.status = "off";
          } else if (
            !c ||
            c.projectId !== p.id ||
            (c.scopeId ?? c.projectId) !== p.id ||
            (c.executionEpoch ?? 0) !== e.executionEpoch
          ) {
            e.enabled = false;
            e.status = "off";
          } else e.status = "paused";
          e.reason = "项目或对话归属已变化，原记录保留。";
          this.saveIfDifferent(saved, p);
          continue;
        }
        const context = this.store.projectContext(p.id).revision,
          target = this.target(p);
        if (context !== e.seenContextRevision) {
          e.seenContextRevision = context;
          e.signalRevision++;
          e.nextTrigger ??= "context";
          if (e.status === "waiting") e.status = "queued";
        }
        if (target && target.key !== e.lastDeliveryKey) {
          e.lastDeliveryKey = target.key;
          e.signalRevision++;
          e.nextTrigger ??= target.artifact ? "delivery" : "context";
          if (["waiting", "awaiting-product"].includes(e.status))
            e.status = "queued";
        }
        if (["checking", "review"].includes(e.status) && e.runId) {
          const r = this.store.run(e.runId),
            x = r.experience;
          if (
            x?.status === "running" &&
            ["starting", "running", "pausing"].includes(r.status)
          ) {
            e.status = "checking";
            e.phase = x.phase;
          } else if (x?.status === "review") {
            e.status = "review";
            e.phase = x.phase;
          } else if (x?.status === "paused" || r.status === "recoverable") {
            e.status = "paused";
            e.reason = "本轮已暂停，确认后从已有进度继续。";
          } else if (x?.status === "failed" || r.status === "failed") {
            e.status = "blocked";
            e.reason =
              x?.failure ?? r.error ?? "本轮尚未完成，保留现场等待继续。";
          } else if (
            x &&
            ["completed", "deferred"].includes(x.status) &&
            !e.settledRunIds.includes(r.id)
          ) {
            const revision = e.revision,
              accumulated = clone(e),
              { version, observed } = await this.observeFiles(p, c),
              latest = this.store.project(p.id);
            if (latest.evolution?.revision !== revision) continue;
            p = latest;
            e = p.evolution = accumulated;
            e.settledRunIds.push(r.id);
            e.lastVersion = version;
            e.lastObservedVersion = version;
            e.observedFiles = observed;
            e.status =
              e.cycles >= e.allowance
                ? "limit"
                : e.signalRevision > e.runSignal
                  ? "queued"
                  : "waiting";
            e.reason =
              e.status === "limit"
                ? "已达到本次工作上限，等待你决定是否继续。"
                : "";
            this.receipt(
              p,
              r.id,
              e.status === "limit" ? "limit" : "waiting",
              x.status === "deferred"
                ? "本轮未选的问题和依据已保留。我会等待项目变化，避免反复提出同一组问题。"
                : x.selectedFindingIds.length
                  ? "本轮所选改进已完成复验，功能记录已同步。我会等待下一次交付或新的线索；当前产物不重复检查。"
                  : "这轮已收尾，调查依据与决定保留。接下来等待新的产物或线索。",
              evolutionRoundResult(r, e.status),
            );
          }
        }
        if (e.status === "queued") {
          if (e.cycles >= e.allowance) {
            e.status = "limit";
            e.reason = "已达到本次工作上限，等待你决定是否继续。";
          } else if (this.blockedByWork(p)) {
            e.reason = "当前工作结束后再检查，已有工作不被打断。";
          } else if (!target) {
            e.status = "awaiting-product";
            e.reason = "说明项目目标后，再开始有依据的调查与改进。";
          } else if (!this.launches.has(p.id)) {
            if (!e.lastVersion) {
              const revision = e.revision,
                accumulated = clone(e),
                { version, observed } = await this.observeFiles(p, c),
                latest = this.store.project(p.id);
              if (latest.evolution?.revision !== revision) continue;
              p = latest;
              e = p.evolution = accumulated;
              e.lastVersion = version;
              e.lastObservedVersion = version;
              e.observedFiles = observed;
            }
            this.saveIfDifferent(saved, p);
            const basis = this.store.project(p.id),
              policy = clone(basis.evolution!);
            this.launches.add(p.id);
            try {
              await this.actions.start(basis, c, target, policy);
            } catch (error) {
              const latest = this.store.project(p.id);
              if (
                latest.evolution?.revision === policy.revision &&
                latest.evolution.status === "queued"
              ) {
                latest.evolution.status =
                  error instanceof EvolutionDeferred ? "queued" : "blocked";
                latest.evolution.reason =
                  error instanceof Error ? error.message : String(error);
                this.saveIfDifferent(basis, latest);
              }
            } finally {
              this.launches.delete(p.id);
            }
            continue;
          }
        }
        this.saveIfDifferent(saved, p);
        if (e.status === "queued" && saved.evolution?.status !== "queued")
          this.actions.wake();
      }
    } finally {
      this.syncing = false;
      if (this.again) {
        this.again = false;
        this.actions.wake();
      }
    }
  }
  private saveIfDifferent(before: Project, after: Project): void {
    if (JSON.stringify(before.evolution) !== JSON.stringify(after.evolution))
      this.save(after);
  }
}
