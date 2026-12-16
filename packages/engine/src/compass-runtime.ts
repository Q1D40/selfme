import { rm } from "node:fs/promises";
import type { CompassJob } from "../../contracts/src/compass.ts";
import type {
  AgentToolId,
  ExecutionConfiguration,
} from "../../contracts/src/ui-services.ts";
import type { AgentRouter } from "./agent-client.ts";
import type { Notification, ServerRequest } from "./codex/rpc.ts";
import { configurationThread, configurationTurn } from "./tool-settings.ts";
import { nativePermissionPolicy } from "./codex/permissions.ts";
import {
  backgroundSessionConfig,
  BackgroundTextOutput,
  createBackgroundWorkspace,
} from "./background-session.ts";
import type { CapabilityRegistry } from "./capability-registry.ts";
import type { CompassService } from "./compass.ts";

export const COMPASS_INSTRUCTIONS = `你为 SelfMe 指南针预先准备通用工作短句。这是一次后台文字生成，不是用户的项目任务。
只根据下面的语言、方向、数量和表达要求直接输出 JSON。不读取项目、磁盘或历史，不运行命令、不联网、不调用任何工具、不委派任务、不提问、不请求权限。
四个方向：encouragement 鼓励小步推进与积累；judgment 帮助判断目标、取舍与下一步；focus 关注实际问题、范围和使用者负担；verification 提醒核对事实、依据和失败恢复。鼓励和温和方向提醒为主，警句适量穿插。四个方向均应覆盖，句式和角度自然多样。
不使用空泛口号、命令式说教、无依据的赞美，不假装已经观察了用户的进展、心情或项目。不把建议写成正在执行的动作。不要输出项目名称、账号、路径、链接、代码、标题、解释或 Markdown。每条是一句可独立理解的话，可以是简短问句。中文约15—35字，英文按接近的阅读长度表达。
输出恰好一个 JSON 对象：{"language":"指定语言","quotes":[{"text":"一句短句","direction":"四个英文方向之一"}]}。每条 text 是单行纯文字。没有历史文案需要排重，不比较用户历史或调用搜索。`;

interface Host {
  workspaceRoot: string;
  registry?: CapabilityRegistry;
  connect(tool: AgentToolId): Promise<void>;
  configuration(
    tool: AgentToolId,
    cwd: string,
  ): Promise<ExecutionConfiguration>;
}
interface Owner {
  job: CompassJob;
  cwd: string;
  model: string | null;
  timer: NodeJS.Timeout;
  output: BackgroundTextOutput;
}

/** A separate ephemeral read-only session. Its output never becomes a user message or project memory. */
export class CompassExecution {
  private owned = new Map<string, Owner>();
  private closing = false;
  private cleanups = new Set<Promise<void>>();
  constructor(
    private service: CompassService,
    private client: AgentRouter,
    private host: Host,
    private timeoutMs = 120000,
  ) {}
  owns(threadId: unknown) {
    return typeof threadId === "string" && this.owned.has(threadId);
  }
  async launch(job: CompassJob) {
    let threadId: string | null = null,
      cwd = "",
      registered = false;
    const timer = setTimeout(() => {
      if (this.service.matches(job)) {
        this.service.fail(job, "timeout");
        void this.interrupt(job);
      }
    }, this.timeoutMs);
    timer.unref();
    try {
      await this.host.connect(job.toolId);
      if (this.closing || !this.service.matches(job)) return;
      cwd = await createBackgroundWorkspace(this.host.workspaceRoot);
      const configuration = await this.host.configuration(job.toolId, cwd);
      const config = await backgroundSessionConfig(
        this.client,
        job.toolId,
        cwd,
        configuration,
      );
      if (this.closing || !this.service.matches(job)) return;
      const started = await this.client.request<
        { thread: { id: string } } & Record<string, unknown>
      >("thread/start", {
        agentTool: job.toolId,
        ...configurationThread(configuration),
        cwd,
        config,
        ephemeral: true,
        backgroundText: true,
        readOnly: true,
        sandbox: "read-only",
        approvalPolicy: "never",
        dynamicTools: [],
        developerInstructions: COMPASS_INSTRUCTIONS,
        allowProviderModelFallback: false,
      });
      threadId = started.thread.id;
      const policy = nativePermissionPolicy(started);
      if (policy.sandbox.type !== "readOnly" && !policy.readOnly)
        throw Error(
          "The native tool did not confirm a read-only background session.",
        );
      if (this.closing || !this.service.matches(job)) {
        await this.release(threadId, job.toolId);
        return;
      }
      const owner: Owner = {
        job: { ...job, threadId },
        cwd,
        model: configuration.effective.model ?? null,
        timer,
        output: new BackgroundTextOutput(),
      };
      this.owned.set(threadId, owner);
      registered = true;
      this.service.attach(job, threadId);
      this.host.registry?.open(
        {
          kind: "compass",
          workId: `${job.id}/${job.attempt}`,
          toolId: job.toolId,
          cwd,
        },
        threadId,
        [],
      );
      const turn = await this.client.request<{
        turn: { id: string; status: string };
      }>("turn/start", {
        agentTool: job.toolId,
        threadId,
        ...configurationTurn(configuration),
        input: [
          {
            type: "text",
            text: `语言：${job.locale}。数量：${job.count}条。按要求直接返回JSON；只写通用工作短句，不需要查看任何文件或调用工具。`,
          },
        ],
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        approvalPolicy: "never",
      });
      if (this.service.matches(job)) {
        owner.job.turnId = turn.turn.id;
        this.service.attach(job, threadId, turn.turn.id);
      } else if (turn.turn.status === "inProgress") {
        await this.client
          .request(
            "turn/interrupt",
            { agentTool: job.toolId, threadId, turnId: turn.turn.id },
            5000,
          )
          .catch(() => {});
        await this.release(threadId, job.toolId);
      }
    } catch (error) {
      this.service.fail(
        job,
        error instanceof Error ? error.message : "generation-failed",
      );
      if (threadId) await this.release(threadId, job.toolId);
    } finally {
      if (!threadId || !this.owned.has(threadId)) {
        clearTimeout(timer);
        if (cwd && !registered)
          await rm(cwd, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
  notification(message: Notification) {
    const threadId = message.params.threadId;
    if (typeof threadId !== "string") return false;
    const owner = this.owned.get(threadId);
    if (!owner) return false;
    const job = owner.job;
    if (!this.service.matches(job)) return true;
    if (message.method === "turn/started") {
      const turn = message.params.turn as { id: string };
      owner.job.turnId = turn.id;
      this.service.attach(job, threadId, turn.id);
    }
    const turn =
      message.method === "turn/completed"
        ? (message.params.turn as { id: string; status: string })
        : null;
    if (turn && owner.job.turnId && owner.job.turnId !== turn.id) return true;
    try {
      owner.output.observe(message);
    } catch (error) {
      this.service.fail(
        job,
        error instanceof Error ? error.message : "invalid-batch",
      );
      void this.interrupt(job);
      return true;
    }
    if (turn) {
      try {
        if (turn.status !== "completed")
          throw Error("native-turn-not-completed");
        this.service.complete(job, turn.id, owner.output.text(), owner.model);
      } catch (error) {
        this.service.fail(
          job,
          error instanceof Error ? error.message : "invalid-batch",
        );
      }
      void this.release(threadId, job.toolId);
    }
    return true;
  }
  request(request: ServerRequest) {
    const threadId = request.params.threadId;
    if (typeof threadId !== "string" || !this.owned.has(threadId)) return false;
    const job = this.owned.get(threadId)!.job;
    this.client.reject(
      request.id,
      "Compass text generation does not request tools, permissions or user input.",
    );
    this.service.fail(job, "unexpected-native-request");
    void this.interrupt(job);
    return true;
  }
  async interrupt(job: CompassJob) {
    const owned = [...this.owned.entries()].find(
      ([, o]) => o.job.id === job.id && o.job.attempt === job.attempt,
    );
    if (!owned) return;
    const [threadId, owner] = owned;
    if (owner.job.turnId)
      await this.client
        .request(
          "turn/interrupt",
          { agentTool: job.toolId, threadId, turnId: owner.job.turnId },
          5000,
        )
        .catch(() => {});
    await this.release(threadId, job.toolId);
  }
  private release(threadId: string, tool: AgentToolId) {
    const operation = this.dispose(threadId, tool);
    this.cleanups.add(operation);
    void operation
      .finally(() => this.cleanups.delete(operation))
      .catch(() => {});
    return operation;
  }
  private async dispose(threadId: string, tool: AgentToolId) {
    const owner = this.owned.get(threadId);
    if (owner) clearTimeout(owner.timer);
    this.owned.delete(threadId);
    if (owner)
      this.host.registry?.endWork(
        "compass",
        `${owner.job.id}/${owner.job.attempt}`,
        "compass-finished",
      );
    await this.client
      .request("thread/unsubscribe", { agentTool: tool, threadId }, 5000)
      .catch(() => {});
    await this.client
      .request("thread/delete", { agentTool: tool, threadId }, 5000)
      .catch(() => {});
    if (owner)
      await rm(owner.cwd, { recursive: true, force: true }).catch(() => {});
  }
  disconnected(tool: AgentToolId) {
    for (const [threadId, owner] of [...this.owned])
      if (owner.job.toolId === tool) {
        this.service.fail(owner.job, "native-disconnected");
        void this.release(threadId, tool);
      }
  }
  async close() {
    this.closing = true;
    this.service.shutdown();
    for (const [, owner] of [...this.owned]) await this.interrupt(owner.job);
    await Promise.allSettled([...this.cleanups]);
  }
}
