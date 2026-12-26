import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveWorkbenchBinding } from "../packages/contracts/src/workbenches.ts";
import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  realpath,
  rm,
  mkdir,
  readFile,
  readdir,
  writeFile,
  symlink,
  stat,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import {
  Runtime,
  type RuntimeOptions,
} from "../packages/engine/src/runtime.ts";
import { Store, type NativeItem } from "../packages/engine/src/store.ts";
import {
  CodexRPC,
  UncertainCodexRequest,
} from "../packages/engine/src/codex/rpc.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
} from "../packages/contracts/src/ui-services.ts";
import type { AppLocale } from "../packages/contracts/src/language.ts";
import type {
  ComputerDriver,
  NativeComputerRequest,
} from "../packages/engine/src/computer-driver.ts";
import { antigravityWorkspaceScope } from "../packages/engine/src/antigravity/workspace.ts";
import { TASK_REQUIRES_UNLOCK } from "../packages/contracts/src/screen-work.ts";
import {
  availableProjectEvolutions,
  EVOLUTION_INTENT_TOOL_NAME,
} from "../packages/contracts/src/project-evolution.ts";
import { bidReviewSampleMaterials } from "../packages/contracts/src/professional-workbench-catalog.ts";
import { conversationOutcome } from "../packages/contracts/src/conversation-completion.ts";
import {
  agentRoles,
  roleDisplayName,
  type AgentRole,
  type RoleTuning,
} from "../packages/contracts/src/agent-roles.ts";
import {
  LOCAL_ATTACHMENTS_HEADER,
  type Run,
  type RunningMessageDraft,
} from "../packages/contracts/src/contracts.ts";
import {
  CREATION_TOOL_NAME,
  creationPurpose,
  type CreationContent,
  type CreationDraftDetail,
  type CreationDraftSummary,
} from "../packages/contracts/src/creation-drafts.ts";
import {
  referenceToken,
  type ComposerReferenceSource,
} from "../packages/contracts/src/composer-references.ts";

const [bidReviewSampleMaterial] = bidReviewSampleMaterials;

// The SDK-to-native translation is tested separately. Here the adapters feed
// the real Runtime so cross-tool ownership, permissions and recovery are checked.
class NativeFixture extends CodexRPC {
  intakeThreads = new Map<string, "discussion" | "followUp">();
  discussionIntakes: Array<Record<string, unknown>> = [];
  interpretDiscussion: (context: any) => unknown = () => ({
    mode: "conversation",
  });
  followUpIntakes: Array<Record<string, unknown>> = [];
  interpretFollowUp: (context: any) => unknown = () => ({
    mode: "conversation",
  });
  calls: Array<{ method: string; p: Record<string, any> }> = [];
  turns = new Map<
    string,
    { id: string; status: string; items: NativeItem[] }
  >();
  responses = new Map<string, unknown>();
  dropSessionOnInterrupt = false;
  workspaceRequiresConsent = false;
  networkAccess = false;
  private suspendedThreads = new Set<string>();
  steerFailure: Error | undefined;
  waitForSteerReceipt?: Promise<void>;
  closed = 0;
  mismatchReceipt = false;
  extraModels: string[] = [];
  constructor(readonly tool: AgentToolId) {
    super(process.execPath, []);
  }
  override async connect() {}
  override async close() {
    this.closed++;
  }
  override respond(id: string | number, value: unknown) {
    this.responses.set(String(id), value);
  }
  override reject(id: string | number, value: string) {
    this.responses.set(String(id), { error: value });
  }
  override async request<T = unknown>(
    method: string,
    raw: unknown,
  ): Promise<T> {
    const p = raw as Record<string, any>;
    if (
      method === "thread/start" &&
      p.backgroundText &&
      (String(p.developerInstructions).includes("待讨论意图理解") ||
        String(p.developerInstructions).includes("setup 引用全部请求"))
    ) {
      const id =
        this.tool === "codex" ? randomUUID() : this.tool + ":" + randomUUID();
      this.intakeThreads.set(
        id,
        String(p.developerInstructions).includes("待讨论意图理解")
          ? "discussion"
          : "followUp",
      );
      assert.deepEqual(p.dynamicTools, []);
      assert.equal(p.ephemeral, true);
      assert.equal(p.readOnly, true);
      return {
        thread: { id },
        sandbox: { type: "readOnly" },
        approvalPolicy: "never",
      } as T;
    }
    const intake = this.intakeThreads.get(p.threadId);
    if (intake) {
      if (method === "turn/start") {
        const context = JSON.parse(p.input[0].text);
        assert.deepEqual(p.sandboxPolicy, {
          type: "readOnly",
          networkAccess: false,
        });
        assert.equal(p.approvalPolicy, "never");
        const intakes =
          intake === "discussion"
            ? this.discussionIntakes
            : this.followUpIntakes;
        intakes.push(context);
        const plan =
          intake === "discussion"
            ? this.interpretDiscussion(context)
            : this.interpretFollowUp(context);
        const turnId = randomUUID();
        return {
          turn:
            plan === undefined
              ? { id: turnId, status: "inProgress" }
              : {
                  id: turnId,
                  status: "completed",
                  items: [
                    {
                      id: "semantic-reply",
                      type: "agentMessage",
                      text: JSON.stringify(plan),
                    },
                  ],
                },
        } as T;
      }
      if (method === "thread/delete") this.intakeThreads.delete(p.threadId);
      return {} as T;
    }
    this.calls.push({ method, p: structuredClone(p) });
    let value: unknown = {};
    if (method === "account/read")
      value = { account: { type: "native" }, requiresOpenaiAuth: false };
    else if (method === "config/read")
      value = {
        config: {
          model: this.tool + "-model",
          model_provider: this.tool,
          model_reasoning_effort: "high",
          service_tier: "default",
          sandbox_mode: "workspace-write",
          approval_policy: "on-request",
        },
      };
    else if (method === "model/list")
      value = {
        data: [
          ...this.extraModels.map((model) => ({
            model,
            supportedReasoningEfforts:
              this.tool === "kimi"
                ? [{ reasoningEffort: "on" }, { reasoningEffort: "off" }]
                : [{ reasoningEffort: "low" }],
          })),
          {
            model: this.tool + "-model",
            supportedReasoningEfforts: [
              { reasoningEffort: "high" },
              { reasoningEffort: "low" },
            ],
            serviceTiers: [
              {
                id: this.tool === "claude" ? "fast" : "priority",
                name: "Fast",
              },
            ],
          },
        ],
        nextCursor: null,
      };
    else if (method === "configRequirements/read")
      value = { requirements: null };
    else if (method === "permissions/read")
      value = {
        policy: {
          toolId: this.tool,
          nativeMode:
            p.mode === "full-access" ? "bypassPermissions" : "default",
          sandbox: { type: "externalSandbox" },
          approvalPolicy: p.mode === "full-access" ? "never" : "on-request",
          approvalsReviewer: "user",
        },
        requirements: null,
      };
    else if (method === "workspace/prepare") {
      value = this.workspaceRequiresConsent
        ? {
            ready: false,
            id: randomUUID(),
            ...(await antigravityWorkspaceScope(p.cwd, p.roots)),
          }
        : { ready: true };
    } else if (method === "workspace/respond") {
      if (p.accept) this.workspaceRequiresConsent = false;
    } else if (method === "thread/start" || method === "thread/resume") {
      const prefix = this.tool === "codex" ? "" : `${this.tool}:`;
      const id =
        method === "thread/resume" ? p.threadId : prefix + randomUUID();
      if (method === "thread/resume") this.suspendedThreads.delete(id);
      assert.equal(
        id.split(":").length > 1 ? id.split(":")[0] : "codex",
        this.tool,
        "native IDs cannot cross adapters",
      );
      const profile = p.config?.permissions?.[p.permissions];
      value = {
        thread: {
          id,
          turns: this.turns.has(id) ? [this.turns.get(id)] : [],
          status: { type: "idle" },
        },
        model: p.model ?? this.tool + "-model",
        ...(["claude", "dsh"].includes(this.tool) && {
          modelSource: "configuration",
        }),
        modelProvider: this.tool,
        reasoningEffort: p.config?.model_reasoning_effort ?? "high",
        serviceTier: p.serviceTier ?? "default",
        ...(this.tool !== "codex"
          ? {
              toolId: this.mismatchReceipt ? "other-tool" : this.tool,
              nativeMode: p.nativePermissionMode ?? "default",
              readOnly: p.readOnly === true,
              sandbox: { type: "externalSandbox" },
            }
          : {
              sandbox: {
                type:
                  p.sandbox === "danger-full-access"
                    ? "dangerFullAccess"
                    : p.sandbox === "read-only"
                      ? "readOnly"
                      : "workspaceWrite",
                ...(p.sandbox !== "read-only" && { writableRoots: [p.cwd] }),
                networkAccess: this.networkAccess,
              },
            }),
        approvalPolicy:
          p.approvalPolicy ??
          (p.nativePermissionMode === "bypassPermissions"
            ? "never"
            : "on-request"),
        approvalsReviewer: "user",
        ...(profile?.extends === ":read-only"
          ? {
              activePermissionProfile: {
                id: p.permissions,
                extends: ":read-only",
              },
              sandbox: {
                type: "workspaceWrite",
                writableRoots: Object.entries(profile.filesystem)
                  .filter(([, access]) => access === "write")
                  .map(([root]) => root),
                networkAccess: profile.network.enabled,
                excludeTmpdirEnvVar: true,
                excludeSlashTmp: true,
              },
            }
          : {}),
      };
    } else if (method === "turn/start") {
      if (this.suspendedThreads.has(p.threadId))
        throw Error("Native thread needs to be resumed");
      if (this.tool === "codex") assert.ok(!p.threadId.includes(":"));
      else assert.ok(p.threadId.startsWith(`${this.tool}:`));
      const turn = { id: randomUUID(), status: "inProgress", items: [] };
      this.turns.set(p.threadId, turn);
      this.emit("notification", {
        method: "turn/started",
        params: { threadId: p.threadId, turn },
      });
      value = { turn };
    } else if (method === "thread/read")
      value = {
        thread: {
          id: p.threadId,
          turns: [this.turns.get(p.threadId)].filter(Boolean),
          status: { type: "idle" },
        },
      };
    else if (method === "turn/steer") {
      if (this.steerFailure) throw this.steerFailure;
      assert.equal(p.expectedTurnId, this.turns.get(p.threadId)?.id);
      await this.waitForSteerReceipt;
      value =
        this.tool === "grok"
          ? { status: "queued" }
          : {
              turnId: p.expectedTurnId,
              accepted: true,
            };
    } else if (method === "turn/interrupt") {
      const t = this.turns.get(p.threadId)!;
      t.status = "interrupted";
      if (this.dropSessionOnInterrupt) this.suspendedThreads.add(p.threadId);
      this.emit("notification", {
        method: "turn/completed",
        params: { threadId: p.threadId, turn: t },
      });
    } else if (method === "mcpServerStatus/list")
      value = { data: [], nextCursor: null };
    return value as T;
  }
  async finish(
    threadId: string,
    summary: string,
    revision = 1,
    nextTask: string | null = null,
  ) {
    const turn = this.turns.get(threadId)!;
    this.emit("notification", {
      method: "item/completed",
      params: {
        threadId,
        turnId: turn.id,
        item: {
          id: randomUUID(),
          type: "agentMessage",
          text: summary,
          status: "completed",
        },
      },
    });
    const requestId = randomUUID();
    this.emit("request", {
      id: requestId,
      method: "item/tool/call",
      params: {
        threadId,
        turnId: turn.id,
        tool: "selfme_handoff",
        callId: randomUUID(),
        arguments: {
          basisRevision: revision,
          action: nextTask ? "continue" : "finish",
          summary,
          nextTask,
          question: null,
        },
      },
    });
    await until(() => this.responses.has(requestId));
    assert.equal((this.responses.get(requestId) as any).success, true);
    turn.status = "completed";
    this.emit("notification", {
      method: "turn/completed",
      params: { threadId, turn },
    });
  }
}
async function until(check: () => boolean) {
  const end = Date.now() + 5000;
  while (!check()) {
    assert.ok(Date.now() < end, "Timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function setup(
  computer?: ComputerDriver,
  overrides: Partial<RuntimeOptions> = {},
) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-multi-tool-")),
  );
  const store = new Store(path.join(root, "data", "selfme.sqlite"));
  const fixtures = Object.fromEntries(
    AGENT_TOOL_IDS.map((tool) => [tool, new NativeFixture(tool)]),
  ) as Record<AgentToolId, NativeFixture>;
  const { codex, claude, antigravity, grok, qwen, kimi, minimax, dsh } =
    fixtures;
  const info = (tool: AgentToolId) => ({
    path: `/owned/${tool}`,
    version: "fixture",
  });
  const options: RuntimeOptions = {
    computer,
    client: codex,
    toolInfo: info("codex"),
    claudeClient: claude,
    claudeToolInfo: info("claude"),
    antigravityClient: antigravity,
    antigravityToolInfo: info("antigravity"),
    grokClient: grok,
    grokToolInfo: info("grok"),
    qwenClient: qwen,
    qwenToolInfo: info("qwen"),
    kimiClient: kimi,
    kimiToolInfo: info("kimi"),
    minimaxClient: minimax,
    minimaxToolInfo: info("minimax"),
    dshClient: dsh,
    dshToolInfo: info("dsh"),
    workspaceRoot: path.join(root, "conversations"),
    ...overrides,
  };
  const runtime = new Runtime(store, options);
  const project = path.join(root, "project");
  await mkdir(project);
  const added = await runtime.command({ type: "project.add", path: project });
  return {
    root,
    store,
    codex,
    claude,
    fixtures,
    options,
    runtime,
    projectId: added.projectId!,
    async close() {
      await runtime.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

function callCreation(cli: NativeFixture, run: Run, args: unknown) {
  return callNativeTool(cli, run, CREATION_TOOL_NAME, args);
}

async function callNativeTool(
  cli: NativeFixture,
  run: Run,
  tool: string,
  args: unknown,
) {
  const id = randomUUID();
  cli.emit("request", {
    id,
    method: "item/tool/call",
    params: {
      threadId: run.threadId,
      turnId: run.turnId,
      tool,
      callId: id,
      arguments: args,
    },
  });
  await until(() => cli.responses.has(id));
  return cli.responses.get(id) as {
    success: boolean;
    contentItems: { text: string }[];
  };
}

test("assistant and direct experts pin different models on every CLI, without mutating its defaults", async () => {
  const f = await setup();
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      cli.extraModels = [tool + "-one", tool + "-two"];
      await f.runtime.connect(tool);
      const thinking = tool === "kimi";
      const task = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolOverride: tool,
        modelOverride: tool + "-one",
        ...(thinking && { tuningOverride: { effort: "on" } }),
        expertIds: ["research"],
        expertToolOverrides: { research: tool },
        expertModelOverrides: { research: tool + "-two" },
        ...(thinking && {
          expertTuningOverrides: { research: { effort: "off" } },
        }),
        text: "第一项",
        commandId: randomUUID(),
      });
      const finish = async (id: string, model: string, effort?: string) => {
        await until(
          () => !!f.store.run(id).turnId || f.store.run(id).status === "failed",
        );
        const run = f.store.run(id);
        assert.equal(run.status, "running", tool + " " + run.error);
        assert.equal(run.configuration?.effective.model, model);
        if (tool === "claude" || tool === "dsh") {
          assert.equal(run.configuration?.reportedModel, undefined);
          if (tool === "claude") {
            cli.emit("notification", {
              method: "agent/configuration",
              params: { threadId: run.threadId, model },
            });
            await until(
              () => f.store.run(id).configuration?.reportedModel === model,
            );
          }
        } else assert.equal(run.configuration?.reportedModel, model);
        const turn = cli.calls.findLast((c) => c.method === "turn/start")!.p;
        assert.equal(turn.model, model);
        if (effort) assert.equal(turn.effort, effort);
        await cli.finish(run.threadId!, "已完成", run.revision);
        await until(() => f.store.run(id).status === "completed");
      };
      await finish(task.runId!, tool + "-one", thinking ? "on" : undefined);
      const conversationId = task.conversationId!;
      const direct = await f.runtime.command({
        type: "conversation.message",
        conversationId,
        expertRoleId: "research",
        text: "请检查",
        commandId: randomUUID(),
      });
      await finish(direct.runId!, tool + "-two", thinking ? "off" : undefined);
      await f.runtime.command({
        type: "conversation.role-tool",
        conversationId,
        roleId: "assistant",
        tool,
      });
      const follow = await f.runtime.command({
        type: "conversation.message",
        conversationId,
        text: "总结",
        commandId: randomUUID(),
      });
      await finish(follow.runId!, tool + "-model");
      assert.deepEqual(f.store.run(follow.runId!).configuration?.requested, {
        model: "inherit",
        effort: "inherit",
        speed: "inherit",
      });
      assert.equal(
        f.store.run(task.runId!).configuration?.effective.model,
        tool + "-one",
      );
    }
  } finally {
    await f.close();
  }
});

test("the global model follows the CLI until pinned and separates expert defaults without stale crossover", async () => {
  const f = await setup();
  try {
    f.codex.extraModels = ["primary", "secondary"];
    await f.runtime.connect("codex");
    const defaults = {
      model: "codex-model",
      effort: "high",
      speed: "priority",
    };
    await f.runtime.command({
      type: "role.save",
      role: {
        ...f.store.agentRoles().assistant,
        tool: "codex",
        model: defaults.model,
        tuning: { effort: defaults.effort, speed: defaults.speed },
      },
      expectedRevision: f.store.agentRoles().revision,
    });
    const save = (role: AgentRole) =>
      f.runtime.command({
        type: "role.save",
        role,
        expectedRevision: f.store.agentRoles().revision,
      });
    await save({
      ...f.store.agentRoles().assistant,
      tool: "codex",
      model: "primary",
      tuning: { effort: "low" },
    });
    const base = f.store.agentRoles();
    assert.equal(base.expertDefaultTool, "inherit");
    await save({
      ...base.experts.find((role) => role.id === "research")!,
      tool: "codex",
      model: "secondary",
    });
    const task = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      expertIds: ["research", "verification"],
      text: "第一项",
      commandId: randomUUID(),
    });
    await until(() => !!f.store.run(task.runId!).turnId);
    const run = f.store.run(task.runId!);
    assert.equal(run.role?.model, "primary");
    assert.deepEqual(run.role?.tuning, { effort: "low" });
    assert.deepEqual(run.expertTunings, { verification: { effort: "low" } });
    // The new model supports the role's effort, but lacks a speed control.
    assert.deepEqual(run.configuration?.requested, {
      model: "primary",
      effort: "low",
      speed: "inherit",
    });
    const turn = f.codex.calls.findLast((c) => c.method === "turn/start")!.p;
    assert.equal(turn.effort, "low");
    assert.equal(turn.serviceTier, "default");
    assert.equal("defaults" in f.runtime.snapshot().toolSettings!.codex, false);
    assert.deepEqual(run.expertModels, {
      research: "secondary",
      verification: "primary",
    });
    await f.codex.finish(run.threadId!, "已完成", run.revision);
    await until(() => f.store.run(task.runId!).status === "completed");
    await f.runtime.command({ type: "tool.select", id: "claude" });
    const next = f.store.agentRoles();
    assert.equal(next.assistant.model, undefined);
    assert.equal(next.assistant.tuning, undefined);
    assert.equal(
      next.experts.find((r) => r.id === "research")?.model,
      "secondary",
    );
    assert.equal(next.expertDefaultTool, "inherit");
    assert.equal(f.store.run(task.runId!).role?.model, "primary");
  } finally {
    await f.close();
  }
});

test("all CLI adapters receive the shared reply language rules and current interface fallback", async () => {
  let locale: AppLocale = "en";
  const f = await setup(undefined, { appLocale: () => locale });
  try {
    const request = "请用中文解释改动，README.md 用英文写。";
    for (const tool of AGENT_TOOL_IDS) {
      locale = "en";
      const cli = f.fixtures[tool];
      const started = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: request,
        commandId: randomUUID(),
      });
      const read = (runId: string) => f.store.run(runId);
      const turnContext = async (runId: string) => {
        await until(
          () => !!read(runId).turnId && read(runId).status === "running",
        );
        const frame: string = cli.calls.findLast(
          ({ method }) => method === "turn/start",
        )!.p.input[0].text;
        return JSON.parse(frame.slice(frame.indexOf("\n") + 1));
      };
      const initial = await turnContext(started.runId!);
      assert.equal(initial.replyLanguageFallback, "en", tool);
      assert.equal(initial.userInputs.at(-1).text, request, tool);
      const start = cli.calls.findLast(
        ({ method }) => method === "thread/start",
      )!;
      assert.match(
        start.p.developerInstructions,
        /优先遵从对本轮适用的回复语言要求/,
      );
      assert.match(
        start.p.developerInstructions,
        /沿用同一对话最近有明确语言的用户消息/,
      );
      assert.match(start.p.developerInstructions, /replyLanguageFallback/);
      assert.match(start.p.developerInstructions, /同一进展只报一次/);

      const first = read(started.runId!);
      locale = "zh-CN";
      assert.equal(read(first.id).executionLocale, "en", tool);
      await cli.finish(first.threadId!, "README.md 已更新。", first.revision);
      await until(() => read(first.id).status === "completed");
      const replied = await f.runtime.command({
        type: "conversation.message",
        conversationId: started.conversationId!,
        text: "OK",
        commandId: randomUUID(),
      });
      const follow = await turnContext(replied.runId!);
      assert.equal(follow.replyLanguageFallback, "zh-CN", tool);
      assert.equal(read(replied.runId!).executionLocale, "zh-CN", tool);
      assert.equal(follow.userInputs.at(-1).text, "OK", tool);
      const next = read(replied.runId!);
      assert.equal(next.threadId, first.threadId, tool);
      await cli.finish(next.threadId!, "已确认。", next.revision);
      await until(() => read(next.id).status === "completed");
    }
  } finally {
    await f.close();
  }
});

test(
  "saving a SelfMe skill draft retains execution for its captured program files",
  { skip: process.platform === "win32" },
  async () => {
    const f = await setup();
    try {
      const start = await f.runtime.command({
        type: "conversation.start",
        toolId: "codex",
        projectId: f.projectId,
        text: "Create a method for repeating the total check.",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(start.runId!);
      await until(() => !!run().turnId);
      const file = path.join(run().cwd!, "total.sh");
      const script = "#!/bin/sh\nprintf '84\\n'\n";
      await writeFile(file, script);
      await chmod(file, 0o755);
      const original = { path: "scripts/total.sh", fromFile: "total.sh" };
      const draftContent: CreationContent = {
        kind: "skill",
        name: "Total check",
        slug: "total-check",
        summary: "Check the total",
        instructions: "Run the total check.",
        files: [original, { path: "plain.sh", text: script }],
      };
      const staged = await callCreation(f.codex, run(), {
        action: "stage",
        draft: JSON.stringify(draftContent),
      });
      assert.ok(staged.success, staged.contentItems[0].text);
      const draft = JSON.parse(
        staged.contentItems[0].text,
      ) as CreationDraftDetail;
      await f.codex.finish(
        run().threadId!,
        "The draft is ready.",
        run().revision,
      );
      await until(() => run().status === "completed");
      await rm(file);
      const edited = {
        ...original,
        path: "scripts/review-total.sh",
        text: script.replace("84", "85"),
      };
      const saved = (
        await f.runtime.command({
          type: "creation.save",
          id: draft.id,
          revision: draft.revision,
          content: { ...draftContent, files: [edited, draftContent.files[1]] },
        })
      ).creationDraft!;
      const location = f.runtime.capabilities.get(saved.savedId!).source!
        .location;
      const installed = path.join(location, edited.path);
      assert.equal((await stat(installed)).mode & 0o777, 0o700);
      assert.equal((await promisify(execFile)(installed)).stdout.trim(), "85");
      assert.equal(
        (await stat(path.join(location, "plain.sh"))).mode & 0o777,
        0o600,
      );
    } finally {
      await f.close();
    }
  },
);

test("every CLI can read files from its sole current draft without a redundant ID", async () => {
  const f = await setup();
  try {
    const manifest = { action: "file", path: "selfme-plugin.json" };
    const note = { action: "file", path: "assets/review.txt" };
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const started = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: "Bundle the review procedure and notes so I can reuse them.",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(started.runId!);
      await until(() => !!run().turnId);
      const call = (args: unknown) => callCreation(cli, run(), args);
      const draft = {
        kind: "plugin",
        name: "Review bundle",
        slug: "review-bundle",
        summary: "Share a checklist",
        version: "1.0.0",
        skillIds: [],
        toolIds: [],
        files: [{ path: note.path, text: "Check the source rows.\n" }],
      };
      if (tool === "codex") {
        const missing = await call(manifest);
        assert.equal(missing.success, false);
        assert.match(missing.contentItems[0].text, /草稿 ID/);
      }
      const staged = await call({
        action: "stage",
        draft: JSON.stringify(draft),
      });
      assert.ok(staged.success, staged.contentItems[0].text);
      const initial = JSON.parse(
        staged.contentItems[0].text,
      ) as CreationDraftDetail;
      const [manifestFile, noteFile] = await Promise.all([
        call(manifest),
        call(note),
      ]);
      for (const reply of [manifestFile, noteFile])
        assert.ok(reply.success, reply.contentItems[0].text);
      assert.deepEqual(
        JSON.parse(JSON.parse(manifestFile.contentItems[0].text).text)
          .resources,
        [note.path],
      );
      assert.equal(
        JSON.parse(noteFile.contentItems[0].text).text,
        draft.files[0].text,
      );
      if (tool === "codex") {
        const second = await call({
          action: "stage",
          draft: JSON.stringify({ ...draft, name: "Second bundle" }),
        });
        assert.ok(second.success, second.contentItems[0].text);
        const ambiguous = await call(manifest);
        assert.equal(ambiguous.success, false);
        assert.match(ambiguous.contentItems[0].text, /草稿 ID/);
        const explicit = await call({ ...manifest, id: initial.id });
        assert.ok(explicit.success, explicit.contentItems[0].text);
        assert.equal(
          JSON.parse(JSON.parse(explicit.contentItems[0].text).text).name,
          draft.name,
        );
      }
      await cli.finish(
        run().threadId!,
        "Draft ready to review.",
        run().revision,
      );
      await until(() => run().status === "completed");
      if (tool === "codex") {
        const next = await f.runtime.command({
          type: "conversation.message",
          conversationId: started.conversationId!,
          text: "Check the previous draft file again.",
          commandId: randomUUID(),
        });
        const followUp = () => f.store.run(next.runId!);
        await until(
          () => !!followUp().turnId && followUp().status === "running",
        );
        const uncited = await callCreation(cli, followUp(), manifest);
        assert.equal(uncited.success, false);
        const byId = await callCreation(cli, followUp(), {
          ...manifest,
          id: initial.id,
        });
        assert.ok(byId.success, byId.contentItems[0].text);
        await cli.finish(
          followUp().threadId!,
          "Checked the draft.",
          followUp().revision,
        );
        await until(() => followUp().status === "completed");
      }
    }
  } finally {
    await f.close();
  }
});

test("AI plugin drafts preview source files, follow source edits and write only references", async () => {
  const f = await setup();
  try {
    const started = await f.runtime.command({
      type: "conversation.start",
      toolId: "codex",
      projectId: f.projectId,
      text: "Create a plugin using the product writing skill.",
      commandId: randomUUID(),
    });
    const run = () => f.store.run(started.runId!);
    await until(() => !!run().turnId);
    const content: CreationContent = {
      kind: "plugin",
      name: "Copy review",
      slug: "copy-review",
      summary: "Review interface wording",
      version: "1.0.0",
      skillIds: ["product-writing"],
      toolIds: [],
      files: [],
    };
    const staged = await callCreation(f.codex, run(), {
      action: "stage",
      draft: JSON.stringify(content),
    });
    assert.ok(staged.success, staged.contentItems[0].text);
    const draft = JSON.parse(
      staged.contentItems[0].text,
    ) as CreationDraftDetail;
    const preview = {
      type: "creation.skill" as const,
      id: draft.id,
      revision: draft.revision,
      skillId: "product-writing",
    };
    const captured = (await f.runtime.command(preview)).creationSkill!;
    const script = "../../plugins/documents/scripts/render_document.py";
    assert.equal(captured.files[0], "SKILL.md");
    assert.ok(
      captured.files.includes(
        "../../plugins/documents/assets/report-outline.md",
      ),
    );
    assert.ok(captured.files.includes("../../templates/task-check.md"));
    const read = (path: string) =>
      f.runtime.command({
        ...preview,
        file: { path, digest: captured.digest },
      });
    assert.match(
      (await read(captured.files[0])).creationFile!.text!,
      /name: product-writing/,
    );
    assert.match((await read(script)).creationFile!.text!, /import argparse/);
    assert.deepEqual(
      draft.previewFiles.map(({ path }) => path),
      ["selfme-plugin.json"],
    );
    await assert.rejects(read("selfme-plugin.json"), /没有这份资源/);
    await assert.rejects(read("../../../../private.txt"), /没有这份资源/);

    const editor = (
      await f.runtime.command({
        type: "capabilities.editor.open",
        kind: "skill",
        mode: "new",
      })
    ).capabilityEditor!;
    const added = (
      await f.runtime.command({
        type: "capabilities.editor.save",
        id: editor.id,
        content: {
          ...editor.content,
          kind: "skill",
          name: "Review checklist",
          summary: "Write short labels",
          instructions: "Check original labels.",
          files: [],
        },
      })
    ).capabilityEntryId!;
    const pathToMethod = f.runtime.capabilities.methodPackage(added).method;
    const second = { ...preview, skillId: added };
    const original = (await f.runtime.command(second)).creationSkill!;
    const changed = (await readFile(pathToMethod, "utf8")).replace(
      "Check original labels.",
      "Read the final labels.",
    );
    await writeFile(pathToMethod, changed);
    await assert.rejects(
      f.runtime.command({
        ...second,
        file: { path: "SKILL.md", digest: original.digest },
      }),
      /重新展开技能/,
    );
    const save = {
      type: "creation.save" as const,
      id: draft.id,
      revision: draft.revision,
      content: { ...content, skillIds: [...content.skillIds, added] },
    };
    const fresh = (await f.runtime.command(second)).creationSkill!;
    const freshFile = (
      await f.runtime.command({
        ...second,
        file: { path: "SKILL.md", digest: fresh.digest },
      })
    ).creationFile;
    assert.equal(freshFile?.text, changed);
    const withMember = {
      ...save.content,
      name: "Copy review with a local method",
      bundledSkills: [
        {
          directory: "skills/evidence",
          definition: {
            kind: "skill" as const,
            name: "本地核验",
            slug: "evidence",
            summary: "核对最终材料。",
            instructions:
              "## 处理步骤\n[查看指南](references/guide.md)\n\n## 完成前核对\n核对来源。",
            files: [{ path: "references/guide.md", text: "实际核对依据" }],
          },
        },
      ],
    };
    const manifestPreview = (
      await f.runtime.command({
        type: "creation.preview",
        id: draft.id,
        revision: draft.revision,
        content: withMember,
      })
    ).creationFile!.text!;
    assert.equal(JSON.parse(manifestPreview).name, withMember.name);
    assert.deepEqual(JSON.parse(manifestPreview).skills, []);
    assert.equal(JSON.parse(manifestPreview).authoredSkills, undefined);
    assert.deepEqual(JSON.parse(manifestPreview).skillRefs.slice(1), [
      "product-writing",
      added,
    ]);
    assert.equal(
      (await f.runtime.command({ type: "creation.read", id: draft.id }))
        .creationDraft!.revision,
      draft.revision,
    );
    const saved = (await f.runtime.command({ ...save, content: withMember }))
      .creationDraft!;
    assert.ok(saved.savedId);
    const installed = f.runtime.capabilities.get(saved.savedId).source!
      .location;
    assert.deepEqual(await readdir(installed), ["selfme-plugin.json"]);
    assert.equal(
      await readFile(path.join(installed, "selfme-plugin.json"), "utf8"),
      manifestPreview,
    );
    const [local, product, linked] = f.runtime.capabilities.get(
      saved.savedId,
    ).components!;
    assert.equal(product, "product-writing");
    assert.equal(linked, added);
    assert.equal(f.runtime.capabilities.load(linked).content, changed);
    assert.equal(f.runtime.capabilities.get(local).name, "本地核验");
    assert.ok(
      f.runtime.capabilities.editablePackage(f.runtime.capabilities.get(local)),
    );
    assert.equal(f.runtime.capabilities.get(local).packageId, undefined);
    assert.equal(saved.content.kind, "plugin");
    assert.deepEqual(saved.content.skillIds, [local, product, linked]);
    assert.deepEqual(saved.content.bundledSkills, []);
    assert.equal(
      f.runtime.capabilities.readResource(local, "references/guide.md").content,
      "实际核对依据",
    );
    await f.codex.finish(run().threadId!, "Draft is ready.", run().revision);
    await until(() => run().status === "completed");
    await f.runtime.command({
      type: "capabilities.change",
      action: "remove-custom",
      id: saved.savedId,
      expectedRevision: f.runtime.capabilities.revision,
    });
    const reopened = (
      await f.runtime.command({ type: "creation.read", id: saved.id })
    ).creationDraft!;
    assert.equal(reopened.entryRemoved, true);
    const restored = (
      await f.runtime.command({
        type: "creation.save",
        id: reopened.id,
        revision: reopened.revision,
        content: reopened.content,
      })
    ).creationDraft!;
    assert.ok(restored.savedId && restored.savedId !== saved.savedId);
    assert.deepEqual(f.runtime.capabilities.get(restored.savedId).skillRefs, [
      local,
      product,
      linked,
    ]);
    assert.equal(
      f.runtime.capabilities.readResource(local, "references/guide.md").content,
      "实际核对依据",
    );
  } finally {
    await f.close();
  }
});

test("an in-progress legacy AI plugin draft still saves the exact captured skill", async () => {
  const f = await setup();
  try {
    const started = await f.runtime.command({
      type: "conversation.start",
      toolId: "codex",
      projectId: f.projectId,
      text: "Create a writing plugin.",
      commandId: randomUUID(),
    });
    const run = () => f.store.run(started.runId!);
    await until(() => !!run().turnId);
    const content: CreationContent = {
      kind: "plugin",
      name: "Previous draft",
      slug: "previous-draft",
      summary: "Review interface copy",
      version: "1.0.0",
      skillIds: ["product-writing"],
      toolIds: [],
      files: [],
    };
    const staged = await callCreation(f.codex, run(), {
      action: "stage",
      draft: JSON.stringify(content),
    });
    assert.ok(staged.success);
    const draft = JSON.parse(
      staged.contentItems[0].text,
    ) as CreationDraftDetail;
    const original =
      "---\nname: product-writing\ndescription: Captured description\n---\n\nReview the previous wording.\n";
    const stored = f.store.db
      .prepare("SELECT data FROM creation_drafts WHERE id=?")
      .get(draft.id)!;
    const data = JSON.parse(String(stored.data));
    data.skills["product-writing"] = {
      folder: "skills/product-writing",
      files: [
        {
          path: "skills/product-writing/SKILL.md",
          base64: Buffer.from(original).toString("base64"),
        },
      ],
      name: "产品内容",
      originId: "product-writing",
    };
    f.store.db
      .prepare("UPDATE creation_drafts SET data=? WHERE id=?")
      .run(JSON.stringify(data), draft.id);
    const restored = (
      await f.runtime.command({ type: "creation.read", id: draft.id })
    ).creationDraft!;
    assert.deepEqual(restored.capturedSkillIds, ["product-writing"]);
    const saved = (
      await f.runtime.command({
        type: "creation.save",
        id: draft.id,
        revision: draft.revision,
        content,
      })
    ).creationDraft!;
    const [member] = f.runtime.capabilities.get(saved.savedId!).components!;
    assert.notEqual(member, "product-writing");
    assert.equal(
      f.runtime.capabilities.readResource(member, "SKILL.md").content,
      original,
    );
    assert.equal(
      f.runtime.capabilities.get(member).originId,
      "product-writing",
    );
    assert.equal(
      f.runtime.capabilities.get(member).authoredInPlugin,
      undefined,
    );
    await f.codex.finish(run().threadId!, "Draft is ready.", run().revision);
    await until(() => run().status === "completed");
  } finally {
    await f.close();
  }
});

test("all adapters revise the saved workbench, preserving members and binding only confirmed drafts", async () => {
  const f = await setup(undefined, { appLocale: () => "zh-CN" });
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const root = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: "帮我创建一个工作台，整理周报。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(root.runId!);
      await until(() => !!run().turnId && run().status === "running");
      const call = async (args: unknown) => {
        const reply = await callCreation(cli, run(), args);
        assert.ok(reply.success, tool + " " + reply.contentItems[0]?.text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const save = async (
        draft: CreationDraftDetail,
        members?: CreationDraftSummary[],
      ) =>
        (
          await f.runtime.command({
            type: "creation.save",
            id: draft.id,
            revision: draft.revision,
            content: draft.content,
            reviewedMembers: members?.map(({ id, revision }) => ({
              id,
              revision,
            })),
          })
        ).creationDraft!;
      const title = "周报整理 " + tool;
      const initial = await call({
        action: "stage",
        kind: "workbench",
        draft: {
          workbench: {
            title,
            category: "analysis",
            description: "根据有出处的材料整理团队周报",
            materials: "",
            deliverables: "",
            exampleTask: "",
            composition: {
              instructions: { "zh-CN": "核对原始记录", en: "Check records" },
              skills: [{ id: "data-validation" }],
              experts: [],
            },
          },
        },
      });
      assert.equal(initial.ui.save, "保存工作台");
      for (const args of [
        { kind: "workbench", draft: initial.content.workbench },
        { draft: { workbench: initial.content.workbench } },
        { kind: "workbench", draft: initial.content },
      ])
        assert.equal((await call({ action: "stage", ...args })).id, initial.id);
      const saved = await save(initial);
      const { id, revision, sourceVersion } = await call({
        action: "read",
        kind: "workbench",
        id: initial.id,
      });
      const format = await call({ action: "format", kind: "workbench" });
      const experts = format.experts
        .slice(0, 2)
        .map((item: { id: string }) => item.id);
      const revise = await call({
        action: "stage",
        id,
        revision,
        sourceVersion,
        mode: "update",
        draft: JSON.stringify({
          workbench: { addSkills: ["product-writing"], addExperts: experts },
        }),
      });
      assert.equal(revise.ui.open, "查看修订稿");
      assert.equal(revise.ui.save, "更新工作台");
      assert.equal(revise.ui.updatesExistingId, saved.savedId);
      assert.equal(revise.ui.trial, "试用");
      assert.deepEqual(revise.compositionStatus.skillIds, [
        "data-validation",
        "product-writing",
      ]);
      assert.deepEqual(revise.compositionStatus.expertIds, experts);
      assert.match(format.compositionGuide, /optional/);
      assert.equal(initial.compositionStatus.expertInstructions, undefined);
      assert.deepEqual(
        revise.compositionStatus.expertInstructions,
        f.store
          .agentRoles()
          .experts.slice(0, 2)
          .map(({ id, name, instructions }) => ({ id, name, instructions })),
      );
      const focused = await call({
        action: "read",
        id: revise.id,
        expertId: experts[1],
      });
      const [other, chosen] = focused.compositionStatus.expertInstructions;
      assert.equal(other.instructions, undefined);
      assert.equal(other.readWith.expertId, experts[0]);
      assert.deepEqual(chosen, revise.compositionStatus.expertInstructions[1]);
      const unrelated = await callCreation(cli, run(), {
        action: "read",
        id: revise.id,
        expertId: format.experts[2].id,
      });
      assert.equal(unrelated.success, false);
      const savedAgain = await save(revise);
      assert.equal(savedAgain.savedId, saved.savedId);
      assert.equal(
        f.store.workbenches().items.filter((item) => item.title === title)
          .length,
        1,
      );
      const existing = await call({ action: "read", id: revise.id });
      assert.equal(
        existing.content.workbench.composition.instructions.en,
        "Check records",
      );
      const definition = {
        name: "素材归并 " + tool,
        slug: "notes-" + tool,
        summary: "从每日记录中提取任务",
        instructions: "合并重复工作并保留出处。",
        files: [],
      };
      const skill = await call({
        action: "stage",
        kind: "skill",
        draft: JSON.stringify(JSON.stringify(definition)),
      });
      const expert = await call({
        action: "stage",
        kind: "expert",
        draft: {
          kind: "expert",
          name: "复核 " + tool,
          summary: "核对进展",
          instructions: "核对原始记录，列出缺失内容。",
          tool: "inherit",
        },
      });
      const spare = await call({
        action: "stage",
        kind: "expert",
        draft: {
          name: "其他 " + tool,
          summary: "校对报告",
          instructions: "检查报告的结构。",
          tool: "inherit",
        },
      });
      const linked = await call({
        action: "stage",
        id: existing.id,
        revision: existing.revision,
        sourceVersion: existing.sourceVersion,
        draft: {
          kind: "workbench",
          workbench: {
            composition: {
              skills: [{ id: skill.id }],
              experts: [{ id: expert.id }],
            },
          },
        },
      });
      assert.deepEqual(linked.compositionStatus.skillIds, [
        "data-validation",
        "product-writing",
        skill.id,
      ]);
      assert.deepEqual(linked.compositionStatus.expertIds, [
        ...experts,
        expert.id,
      ]);
      assert.equal(linked.ui.trial, null);
      assert.equal(linked.compositionStatus.saveTogether.length, 2);
      await assert.rejects(save(linked), /重新打开并确认/);
      await assert.rejects(
        save(linked, [skill, expert, spare]),
        /重新打开并确认/,
      );
      await assert.rejects(
        save(linked, [skill, { ...expert, revision: expert.revision + 1 }]),
        /重新打开并确认/,
      );
      const installed = await save(linked, [skill, expert]);
      assert.equal(installed.savedId, saved.savedId);
      assert.equal(
        (await save(linked, [skill, expert])).savedId,
        installed.savedId,
      );
      const skillEntry = await call({ action: "read", id: skill.id });
      assert.notEqual(skillEntry.savedId, skill.id);
      assert.equal(
        f.runtime.capabilities.get(skillEntry.savedId).name,
        definition.name,
      );
      assert.equal(
        (await call({ action: "read", id: spare.id })).savedId,
        undefined,
      );
      const binding = resolveWorkbenchBinding(
        saved.savedId!,
        f.store.workbenches(),
        f.store.agentRoles(),
      )!;
      assert.deepEqual(
        binding.composition.skills.map(({ id }) => id),
        ["data-validation", "product-writing", skillEntry.savedId],
      );
      assert.deepEqual(
        binding.composition.experts.map(({ id }) => id),
        [...experts, expert.id],
      );
      const latest = await call({ action: "read", id: installed.id });
      const replacement = await call({
        action: "stage",
        id: latest.id,
        revision: latest.revision,
        sourceVersion: latest.sourceVersion,
        draft: {
          workbench: { replaceMembers: true, composition: { experts: [] } },
        },
      });
      assert.deepEqual(replacement.compositionStatus.expertIds, []);
      assert.deepEqual(
        replacement.compositionStatus.skillIds,
        latest.compositionStatus.skillIds,
      );
      assert.equal(
        (
          await callCreation(cli, run(), {
            action: "stage",
            kind: "skill",
            draft: { kind: "expert" },
          })
        ).success,
        false,
      );
      await cli.finish(run().threadId!, "工作台已更新。", run().revision);
      await until(() => run().status === "completed");
    }
  } finally {
    await f.close();
  }
});

test("all CLI adapters stage complete examples, retain attachments and let the user trial the unsaved workbench", async () => {
  const f = await setup(undefined, { appLocale: () => "zh-CN" });
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const started = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: "帮我随便创建一个工作台，简单点就好",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(started.runId!);
      await until(() => !!run().turnId && run().status === "running");
      const call = (args: unknown) => callCreation(cli, run(), args);
      const ok = async (args: unknown) => {
        const result = await call(args);
        assert.ok(result.success, tool + " " + result.contentItems[0]?.text);
        return JSON.parse(result.contentItems[0].text);
      };
      const format = await ok({ action: "format", kind: "workbench" });
      assert.ok(format.draft.properties.workbench.properties.sampleFiles);
      assert.match(format.exampleGuide, /empty chat/);
      const base = {
        title: "随手整理 " + tool,
        category: "personal",
        description: "整理一页摘要",
        materials: "零散笔记、聊天记录",
        deliverables: "摘要",
        exampleTask:
          "把下面这段会议记录整理成一页：下周要交的三件事分别是什么、各自负责人和时间。",
      };
      const stage = (workbench: unknown, draft?: CreationDraftDetail) => ({
        action: "stage",
        kind: "workbench",
        ...(draft && { id: draft.id, revision: draft.revision }),
        draft: JSON.stringify({ workbench }),
      });
      const invalid = await call(stage(base));
      assert.equal(invalid.success, false);
      assert.match(invalid.contentItems[0].text, /原文/);
      assert.equal(
        f.runtime
          .snapshot()
          .creationDrafts?.some((item) => item.runId === run().id),
        false,
      );
      const inline = await ok(
        stage({
          ...base,
          exampleTask:
            base.exampleTask +
            "\n\n周一林青交方案，周三陈放交样图，周五阿杰交预算。",
        }),
      );
      assert.equal(inline.ui.trial, "试用样例");
      assert.equal(inline.content.workbench.sampleMaterials, undefined);
      assert.equal(
        (
          await call(
            stage(
              {
                sampleMaterials: [
                  {
                    kind: "file",
                    path: path.join(f.root, "other.txt"),
                    label: "other.txt",
                  },
                ],
              },
              inline,
            ),
          )
        ).success,
        false,
      );
      const data = "负责人,任务\n林青,方案\n陈放,样图";
      const revised = await ok(
        stage(
          {
            exampleTask: "按附件整理分工。",
            sampleFiles: [{ path: "分工.csv", text: data }],
          },
          inline,
        ),
      );
      const [sample] = revised.content.workbench.sampleMaterials;
      assert.equal(sample.kind, "file");
      assert.equal(await readFile(sample.path, "utf8"), data);
      const preview = (
        await f.runtime.command({
          type: "workbench.samplePreview",
          material: sample,
        })
      ).resource;
      assert.ok(preview?.kind === "text" && preview.content === data);
      const next = await ok(stage({ description: "按负责人整理" }, revised));
      assert.deepEqual(next.content.workbench.sampleMaterials, [sample]);
      const trial = await f.runtime.command({
        type: "creation.update",
        trial: true,
        id: next.id,
        revision: next.revision,
        content: next.content,
      });
      assert.deepEqual(trial.selectedSampleFiles, [sample.path]);
      assert.equal(trial.creationDraft!.savedId, undefined);
      const chatPreview = (
        await f.runtime.command({
          type: "attachment.preview",
          path: sample.path,
        })
      ).resource;
      assert.ok(chatPreview?.kind === "text" && chatPreview.content === data);
      await cli.finish(run().threadId!, "草稿已准备好。", run().revision);
      await until(() => run().status === "completed");
      const draft = trial.creationDraft!;
      const source: ComposerReferenceSource = {
        kind: "creation",
        id: draft.id,
        label: draft.name,
        revision: String(draft.revision),
      };
      const token = referenceToken(source);
      const text =
        token +
        " 按附件整理分工。" +
        LOCAL_ATTACHMENTS_HEADER +
        "- " +
        JSON.stringify(sample.path);
      const sent = await f.runtime.command({
        type: "conversation.message",
        commandId: randomUUID(),
        conversationId: draft.conversationId,
        text,
        references: [{ start: 0, end: token.length, source }],
      });
      const trialRun = () => f.store.run(sent.runId!);
      await until(() => !!trialRun().turnId);
      assert.equal(trialRun().workbench?.id, draft.id);
      assert.equal(trialRun().trialExpertIds, undefined);
      assert.deepEqual(
        f.runtime.collaboration.delegationContext(trialRun().id).experts,
        [],
      );
      assert.equal(f.store.inputs(sent.runId!)[0].text, text);
      await cli.finish(
        trialRun().threadId!,
        "已按负责人整理。",
        trialRun().revision,
      );
      await until(() => trialRun().status === "completed");
      const saved = (
        await f.runtime.command({
          type: "creation.save",
          id: draft.id,
          revision: draft.revision,
          content: draft.content,
        })
      ).creationDraft!;
      assert.deepEqual(
        resolveWorkbenchBinding(saved.savedId!, f.store.workbenches())
          ?.sampleMaterials,
        [sample],
      );
      await f.runtime.command({
        type: "workbench.remove",
        id: saved.savedId!,
        expectedRevision: f.store.workbenches().revision,
      });
      const reopened = (
        await f.runtime.command({ type: "creation.read", id: draft.id })
      ).creationDraft!;
      assert.equal(reopened.entryRemoved, true);
      const restored = (
        await f.runtime.command({
          type: "workbench.samplePreview",
          material: sample,
        })
      ).resource;
      assert.ok(restored?.kind === "text" && restored.content === data);
    }
  } finally {
    await f.close();
  }
});

test("all adapters offer draft experts on demand for queued trials without changing conversation membership", async () => {
  const f = await setup(undefined, { appLocale: () => "zh-CN" });
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const start = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: null,
        text: "帮我创建一个工作台",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(start.runId!);
      await until(() => !!run().turnId && run().status === "running");
      const workbench = {
        title: "整理 " + tool,
        category: "personal",
        description: "整理后核对",
        materials: "笔记",
        deliverables: "结论",
        exampleTask: "请整理以下记录。\n\n周五阿明交文档。",
        composition: {
          instructions: {
            "zh-CN": "需要时请专家核对。",
            en: "Review if needed.",
          },
          skills: [{ id: "data-validation" }],
          experts: [{ id: "verification" }],
        },
      };
      const reply = await callCreation(cli, run(), {
        action: "stage",
        kind: "workbench",
        draft: { workbench },
      });
      assert.ok(reply.success, reply.contentItems[0].text);
      const entry = JSON.parse(reply.contentItems[0].text);
      const draft = (
        await f.runtime.command({
          type: "creation.update",
          id: entry.id,
          revision: entry.revision,
          content: entry.content,
          trial: true,
        })
      ).creationDraft!;
      const conversationId = draft.conversationId;
      const source: ComposerReferenceSource = {
        kind: "creation",
        id: draft.id,
        label: draft.name,
        revision: String(draft.revision),
      };
      const token = referenceToken(source),
        text = token + " " + workbench.exampleTask;
      const references = [{ start: 0, end: token.length, source }];
      const queued = queueMessage(f.runtime, start, text, { text, references });
      await queued.saved;
      await cli.finish(run().threadId!, "已生成草稿。", run().revision);
      await until(() => !!f.store.input(queued.command.commandId));
      const trial = () =>
        f.store.run(f.store.input(queued.command.commandId)!.runId);
      await until(() => !!trial().turnId);
      assert.deepEqual(trial().trialExpertIds, ["verification"]);
      assert.equal(trial().expertTeam, undefined);
      assert.deepEqual(
        f.store.conversation(conversationId).expertIds ?? [],
        [],
      );
      const prompt = cli.calls.findLast((c) => c.method === "turn/start")!.p
        .input[0].text;
      const frame = JSON.parse(prompt.slice(prompt.indexOf("{")));
      assert.deepEqual(frame.workbench.experts, [{ id: "verification" }]);
      assert.deepEqual(
        frame.delegation.experts.map((e: { id: string }) => e.id),
        ["verification"],
      );
      assert.equal(frame.referencedCapabilities[0].available, true);
      await cli.finish(trial().threadId!, "已试用。", trial().revision);
      await until(() => trial().status === "completed");
      const next = await f.runtime.command({
        type: "conversation.message",
        commandId: randomUUID(),
        conversationId,
        text: "你好",
      });
      const normal = () => f.store.run(next.runId!);
      await until(() => !!normal().turnId);
      assert.deepEqual(
        f.runtime.collaboration.delegationContext(normal().id).experts,
        [],
      );
      assert.equal(normal().workbench, null);
      await cli.finish(normal().threadId!, "你好。", normal().revision);
      await until(() => normal().status === "completed");
      if (tool !== "codex") continue;
      await f.runtime.connect("claude");
      await f.runtime.command({
        type: "conversation.experts.add",
        conversationId,
        roleIds: ["verification"],
        expertToolOverrides: { verification: "claude" },
      });
      const repeat = await f.runtime.command({
        type: "conversation.message",
        commandId: randomUUID(),
        conversationId,
        text,
        references,
      });
      const existing = () => f.store.run(repeat.runId!);
      await until(() => !!existing().turnId);
      assert.equal(existing().trialExpertIds, undefined);
      assert.equal(existing().expertTools?.verification, "claude");
      assert.deepEqual(
        f.runtime.collaboration
          .delegationContext(existing().id)
          .experts.map(({ id }) => id),
        ["verification"],
      );
      await cli.finish(existing().threadId!, "已复核。", existing().revision);
      await until(() => existing().status === "completed");
    }
  } finally {
    await f.close();
  }
});

test("expert drafts validate new tool parameters before saving without blocking unrelated edits after a catalog change", async () => {
  const f = await setup();
  try {
    const root = await f.runtime.command({
      type: "conversation.start",
      toolId: "codex",
      projectId: f.projectId,
      text: "创建核查专家",
      commandId: randomUUID(),
    });
    const run = () => f.store.run(root.runId!);
    await until(() => !!run().turnId && run().status === "running");
    const response = await callCreation(f.codex, run(), {
      action: "stage",
      draft: {
        kind: "expert",
        name: "记录核查",
        summary: "核对引文",
        instructions: "核对来源并标记存疑条目。",
        tool: "inherit",
      },
    });
    assert.ok(response.success, response.contentItems[0].text);
    const draft = JSON.parse(
      response.contentItems[0].text,
    ) as CreationDraftDetail;
    assert.ok(draft.content.kind === "expert");
    const role = { ...draft.content, tool: "codex" as const };
    const save = (model: string) =>
      f.runtime.command({
        type: "creation.save",
        id: draft.id,
        revision: draft.revision,
        content: { ...role, model },
      });
    const before = f.store.agentRoles();
    await assert.rejects(save("retired-model"), /不在 CLI 的模型列表/);
    assert.deepEqual(f.store.agentRoles(), before);
    const success = await save("codex-model");
    const current = f.store.agentRoles();
    const saved = current.experts.find(
      (r) => r.id === success.creationDraft?.savedId,
    );
    assert.equal(saved?.model, "codex-model");
    assert.ok(saved);
    const old = { ...saved, model: "retired-model" };
    f.store.putPreference("agent.roles.v1", {
      ...current,
      experts: current.experts.map((r) => (r.id === saved.id ? old : r)),
    });
    await f.runtime.command({
      type: "role.save",
      expectedRevision: current.revision,
      role: { ...old, name: "核查引用" },
    });
    const edited = f.store.agentRoles().experts.find((r) => r.id === saved.id);
    assert.equal(edited?.name, "核查引用");
    assert.equal(edited?.model, "retired-model");
  } finally {
    await f.close();
  }
});

test("a late expert collision rolls back the entire workbench save including skill files", async () => {
  const f = await setup();
  try {
    const root = await f.runtime.command({
      type: "conversation.start",
      toolId: "minimax",
      projectId: f.projectId,
      text: "创建工作台和新成员",
      commandId: randomUUID(),
    });
    const run = () => f.store.run(root.runId!);
    await until(() => !!run().turnId && run().status === "running");
    const stage = async (draft: unknown) => {
      const reply = await callCreation(f.fixtures.minimax, run(), {
        action: "stage",
        draft,
      });
      assert.ok(reply.success, reply.contentItems[0].text);
      return JSON.parse(reply.contentItems[0].text) as CreationDraftDetail;
    };
    const skill = await stage({
      kind: "skill",
      name: "整理任务",
      summary: "依据出处整理任务",
      slug: "weekly-merge",
      instructions: "收集并核对记录。",
      files: [],
    });
    const role = {
      kind: "expert",
      name: "归并核查",
      summary: "核查记录",
      instructions: "核查来源。",
      tool: "inherit",
    };
    const expert = await stage(role);
    const duplicate = await stage({ ...role, instructions: "检查真实性。" });
    const candidate = await stage({
      kind: "workbench",
      workbench: {
        title: "整理周报",
        category: "analysis",
        description: "整理周报并核对来源",
        materials: "",
        deliverables: "",
        exampleTask: "",
        addSkills: [skill.id],
        addExperts: [expert.id, duplicate.id],
      },
    });
    const save = (draft: CreationDraftDetail, members: CreationDraftDetail[]) =>
      f.runtime.command({
        type: "creation.save",
        id: draft.id,
        revision: draft.revision,
        content: draft.content,
        reviewedMembers: members.map(({ id, revision }) => ({ id, revision })),
      });
    const revision = f.runtime.capabilities.snapshot().revision;
    await assert.rejects(
      save(candidate, [skill, expert, duplicate]),
      /相同名称/,
    );
    assert.equal(f.runtime.capabilities.snapshot().revision, revision);
    assert.deepEqual(
      await readdir(path.join(f.root, "data/capability-packages")),
      [],
    );
    assert.ok(
      !f.store.agentRoles().experts.some((entry) => entry.id === expert.id),
    );
    assert.ok(
      !f.runtime.snapshot().creationDrafts!.some((entry) => entry.savedId),
    );
    const separate = (await save(skill, [])).creationDraft!;
    const reopened = (
      await f.runtime.command({ type: "creation.read", id: candidate.id })
    ).creationDraft!;
    assert.ok(reopened.content.kind === "workbench");
    assert.equal(
      reopened.content.workbench.composition?.skills[0].id,
      separate.savedId,
    );
    assert.ok(!reopened.memberDrafts?.some((draft) => draft.id === skill.id));
  } finally {
    await f.close();
  }
});

test("every CLI can stage and revise an editable creation draft; only Save installs it", async () => {
  const f = await setup();
  try {
    const cwd = path.join(f.root, "project");
    await writeFile(path.join(cwd, "sample.csv"), "ticket,status\nA81,open\n");
    await writeFile(
      path.join(f.root, "outside.txt"),
      "outside the work directory",
    );
    const local = (value: string) => ({ "zh-CN": value, en: value });
    const saved: string[] = [];
    for (const [index, tool] of AGENT_TOOL_IDS.entries()) {
      const cli = f.fixtures[tool],
        name = `Draft for ${tool}`;
      const content: CreationContent =
        index % 4 === 0
          ? {
              kind: "skill",
              name,
              slug: `refund-review-${tool}`,
              summary: "Reconcile refunds",
              instructions:
                "Compare the amounts and read [the sample](assets/sample.csv).",
              files: [{ path: "assets/sample.csv", fromFile: "sample.csv" }],
            }
          : index % 4 === 1
            ? {
                kind: "plugin",
                name,
                slug: `review-package-${tool}`,
                summary: "Include a real refund method",
                version: "1.0.0",
                skillIds: [saved.at(-1)!],
                toolIds: [],
                files: [],
              }
            : index % 4 === 2
              ? {
                  kind: "expert",
                  name,
                  summary: "Review the quote",
                  instructions: "Cite the schedule and itemize missing prices.",
                  tool: "inherit",
                }
              : {
                  kind: "workbench",
                  workbench: {
                    title: name,
                    category: "analysis",
                    description: "Reconcile tickets",
                    materials: "sample.csv",
                    exampleTask: "Reconcile this week's open tickets.",
                    deliverables: "review.csv",
                    workflowMode: "whole",
                    workflow: [
                      {
                        id: "deliver",
                        title: local("Prepare review"),
                        inputs: local("Tickets"),
                        output: local("CSV"),
                        acceptance: local("Retain source rows"),
                        requires: [],
                        check: "file",
                      },
                    ],
                    composition: {
                      skills: [{ id: saved[index - 3] }],
                      experts: [{ id: saved[index - 1] }],
                      instructions: local("List missing data."),
                    },
                  },
                };
      const result = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: "Put what we've been doing into something reusable for the team.",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(result.runId!);
      await until(() => !!run().turnId);
      const { threadId } = run();
      const tools = cli.calls.findLast(
        (call) => call.method === "thread/start" && call.p.dynamicTools?.length,
      )?.p.dynamicTools;
      assert.ok(
        tools?.some(
          (entry: { name: string }) => entry.name === CREATION_TOOL_NAME,
        ),
        tool,
      );
      const call = (args: unknown) => callCreation(cli, run(), args);
      const outcome = await call({
        action: "stage",
        draft: JSON.stringify(content),
      });
      assert.ok(outcome.success, outcome.contentItems[0]?.text);
      const draft = JSON.parse(
        outcome.contentItems[0].text,
      ) as CreationDraftDetail;
      assert.equal(draft.name, name);
      assert.equal(draft.conversationId, result.conversationId);
      assert.equal(draft.savedId, undefined);
      assert.equal(draft.entryRemoved, undefined);
      assert.equal(
        f.runtime
          .snapshot()
          .capabilities!.entries.some((entry) => entry.name === name),
        false,
      );
      assert.equal(
        f.runtime
          .snapshot()
          .agentRoles!.experts.some((role) => role.name === name),
        false,
      );
      assert.equal(
        f.runtime
          .snapshot()
          .workbenches!.items.some((workbench) => workbench.title === name),
        false,
      );
      if (index === 0) {
        const selectedFile = path.join(f.root, "supplement.md");
        const supplement = "# Supplemental checklist\n";
        await writeFile(selectedFile, supplement);
        const preview = {
          type: "creation.file" as const,
          id: draft.id,
          revision: draft.revision,
          path: "assets/supplement.md",
          selectedFile,
        };
        await assert.rejects(f.runtime.command(preview), /文件选择器/);
        await f.runtime.command({
          type: "attachment.grant",
          paths: [selectedFile],
        });
        assert.deepEqual((await f.runtime.command(preview)).creationFile, {
          text: supplement,
          bytes: Buffer.byteLength(supplement),
        });
        assert.equal(
          (
            await f.runtime.command({
              type: "creation.file",
              id: draft.id,
              revision: draft.revision,
              path: "assets/sample.csv",
            })
          ).creationFile?.text,
          "ticket,status\nA81,open\n",
        );
        const repeated = JSON.parse(
          (await call({ action: "stage", draft: JSON.stringify(content) }))
            .contentItems[0].text,
        );
        assert.equal(repeated.id, draft.id);
        assert.equal(
          (await call({ action: "save", id: draft.id })).success,
          false,
        );
        const change = {
          ...content,
          summary: "Reconcile refunds with sources",
        } as CreationContent;
        const revised = JSON.parse(
          (
            await call({
              action: "stage",
              id: draft.id,
              revision: draft.revision,
              draft: JSON.stringify(change),
            })
          ).contentItems[0].text,
        );
        assert.equal(revised.id, draft.id);
        assert.equal(revised.revision, 2);
        await assert.rejects(
          f.runtime.command({
            type: "creation.save",
            id: draft.id,
            revision: 1,
            content,
          }),
          /草稿已更新/,
        );
        draft.revision = revised.revision;
        draft.content = revised.content;
        await writeFile(
          path.join(cwd, "sample.csv"),
          "ticket,status\nA81,closed\n",
        );
      }
      if (index === 1)
        assert.equal(
          (
            await call({
              action: "read",
              id: f.runtime.snapshot().creationDrafts!.at(0)!.id,
            })
          ).success,
          false,
        );
      if (index === 4)
        await assert.rejects(
          f.runtime.command({
            type: "creation.save",
            id: draft.id,
            revision: draft.revision,
            content: {
              ...content,
              files: [
                {
                  path: "assets/private.txt",
                  fromFile: path.join(f.root, "outside.txt"),
                },
              ],
            },
          }),
          /文件/,
        );
      await cli.finish(
        threadId!,
        "The draft is ready to review.",
        run().revision,
      );
      await until(() => run().status === "completed");
      if (index === 3) {
        const source: ComposerReferenceSource = {
          kind: "creation",
          id: draft.id,
          label: draft.name,
          revision: String(draft.revision),
        };
        const token = referenceToken(source);
        const trial = await f.runtime.command({
          type: "conversation.message",
          conversationId: draft.conversationId,
          text: `${token} test this draft on sample.csv.`,
          references: [{ start: 0, end: token.length, source }],
          commandId: randomUUID(),
        });
        const trialRun = () => f.store.run(trial.runId!);
        await until(() => !!trialRun().turnId);
        assert.equal(trialRun().workbench?.id, draft.id);
        assert.deepEqual(
          f.runtime.collaboration
            .delegationContext(trialRun().id)
            .experts.map(({ id }) => id),
          [saved[index - 1]],
        );
        assert.equal(
          f.store.conversation(draft.conversationId).workbench,
          undefined,
        );
        await writeFile(
          path.join(cwd, "review.csv"),
          "ticket,owner\nA81,Sam\n",
        );
        async function workflow(args: object) {
          const id = randomUUID(),
            task = trialRun();
          cli.emit("request", {
            id,
            method: "item/tool/call",
            params: {
              threadId: task.threadId,
              turnId: task.turnId,
              tool: "selfme_workflow",
              callId: id,
              arguments: args,
            },
          });
          await until(() => cli.responses.has(id));
          const outcome = cli.responses.get(id) as {
            success: boolean;
            contentItems: { text: string }[];
          };
          assert.ok(outcome.success, outcome.contentItems[0]?.text);
          return JSON.parse(outcome.contentItems[0].text);
        }
        const job = await workflow({
          action: "start",
          title: "Trial check",
          steps: ["deliver"],
        });
        await workflow({
          action: "record",
          assignmentId: job.id,
          revision: job.revision,
          stepId: "deliver",
          state: "done",
          note: "Verified open ticket",
          source: "sample.csv line 2",
          files: ["review.csv"],
        });
        assert.ok(
          f.runtime
            .snapshot()
            .workbenchAssignments?.find((entry) => entry.id === job.id)?.records
            .deliver.files[0].digest,
        );
        await cli.finish(
          trialRun().threadId!,
          "The trial verified the CSV.",
          trialRun().revision,
        );
        await until(() => trialRun().status === "completed");
      }
      const command = {
        type: "creation.save" as const,
        id: draft.id,
        revision: draft.revision,
        content: draft.content,
      };
      const entry = (await f.runtime.command(command)).creationDraft!;
      assert.ok(entry.savedId);
      assert.equal(entry.entryRemoved, undefined);
      assert.equal(
        (await f.runtime.command(command)).creationDraft!.savedId,
        entry.savedId,
      );
      if (content.kind === "expert")
        assert.equal(
          f.store.agentRoles().experts.find((role) => role.id === entry.savedId)
            ?.instructions,
          content.instructions,
        );
      else if (content.kind === "workbench")
        assert.equal(
          resolveWorkbenchBinding(
            entry.savedId,
            f.store.workbenches(),
            f.store.agentRoles(),
          )?.workflow?.[0].check,
          "file",
        );
      else {
        const e = f.runtime.capabilities.get(entry.savedId);
        assert.ok(e.source?.location);
        assert.ok(f.runtime.capabilities.availability(e.id).available);
        if (content.kind === "skill") {
          const method = f.runtime.capabilities.load(e.id, "assets/sample.csv");
          assert.match(method.content, index === 0 ? /A81,open/ : /A81,closed/);
        } else {
          const manifest = JSON.parse(
            await readFile(
              path.join(e.source.location, "selfme-plugin.json"),
              "utf8",
            ),
          );
          assert.deepEqual(manifest.skills, []);
          assert.deepEqual(manifest.skillRefs, content.skillIds);
          assert.deepEqual(e.components, content.skillIds);
          assert.match(
            f.runtime.capabilities.load(
              content.skillIds[0],
              "assets/sample.csv",
            ).content,
            /A81,(?:open|closed)/,
          );
        }
      }

      if (index >= 4) {
        saved.push(entry.savedId);
        continue;
      }
      const card = () =>
        f.runtime
          .snapshot()
          .creationDrafts!.find((item) => item.id === draft.id)!;
      if (content.kind === "skill" || content.kind === "plugin") {
        const change = (action: "disable" | "remove" | "remove-custom") =>
          f.runtime.command({
            type: "capabilities.change",
            action,
            id: entry.savedId!,
            expectedRevision: f.runtime.capabilities.snapshot().revision,
          });
        await change("disable");
        assert.equal(card().savedId, entry.savedId);
        assert.equal(card().entryRemoved, undefined);
        if (content.kind === "plugin") {
          await change("remove");
          assert.equal(card().savedId, entry.savedId);
        }
        await change("remove-custom");
      } else if (content.kind === "expert") {
        await f.runtime.command({
          type: "role.remove",
          roleId: entry.savedId,
          expectedRevision: f.store.agentRoles().revision,
        });
      } else {
        await f.runtime.command({
          type: "workbench.remove",
          id: entry.savedId,
          expectedRevision: f.store.workbenches().revision,
        });
      }
      assert.equal(card().savedId, undefined);
      assert.equal(card().entryRemoved, true);
      const reopened = (
        await f.runtime.command({ type: "creation.read", id: draft.id })
      ).creationDraft!;
      assert.equal(reopened.savedId, undefined);
      assert.equal(reopened.entryRemoved, true);
      assert.equal(reopened.conversationId, draft.conversationId);
      assert.deepEqual(reopened.content, entry.content);
      await assert.rejects(f.runtime.command(command), /草稿已更新/);

      const revisedContent: CreationContent =
        reopened.content.kind === "workbench"
          ? {
              ...reopened.content,
              workbench: {
                ...reopened.content.workbench,
                description: "Check tickets and cite sources",
              },
            }
          : { ...reopened.content, summary: "Revised after removal" };
      const revised = (
        await f.runtime.command({
          type: "creation.update",
          id: reopened.id,
          revision: reopened.revision,
          content: revisedContent,
        })
      ).creationDraft!;
      assert.equal(revised.savedId, undefined);
      assert.equal(revised.revision, reopened.revision + 1);
      const resaved = (
        await f.runtime.command({
          type: "creation.save",
          id: revised.id,
          revision: revised.revision,
          content: revised.content,
        })
      ).creationDraft!;
      assert.equal(resaved.id, draft.id);
      assert.ok(resaved.savedId);
      assert.notEqual(resaved.savedId, entry.savedId);
      assert.equal(card().savedId, resaved.savedId);
      assert.equal(card().entryRemoved, undefined);
      if (content.kind === "skill")
        assert.match(
          f.runtime.capabilities.load(resaved.savedId, "assets/sample.csv")
            .content,
          /A81,open/,
        );
      saved.push(resaved.savedId);
    }
  } finally {
    await f.close();
  }
});

async function verifyExpertDelivery(tool: AgentToolId) {
  const f = await setup();
  try {
    const originals = f.runtime
      .snapshot()
      .agentRoles!.experts.filter((role) => role.builtin);
    assert.equal(originals.length, 15);
    for (const id of [
      "visual-design",
      "creative-planning",
      "workflow-improvement",
    ]) {
      assert.ok(
        originals.some((role) => role.id === id && role.builtin === id),
        id,
      );
    }
    await f.runtime.connect(tool);
    async function deliver(role: AgentRole, text: string) {
      const inputId = randomUUID();
      const result = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        text,
        expertIds: [role.id],
        expertRoleId: role.id,
        commandId: inputId,
      });
      const runId = result.runId!;
      await until(
        () =>
          f.store.run(runId).status === "running" &&
          !!f.store.run(runId).turnId,
      );
      const started = f.store.run(runId);
      assert.equal(started.configuration?.tool, tool);
      assert.equal(started.role?.id, role.id);
      assert.equal(started.role?.sourceRoleId, role.sourceRoleId);
      assert.equal(started.role?.instructions, role.instructions);
      const request = f.fixtures[tool].calls.findLast(
        (call) => call.method === "turn/start",
      )!;
      const prompt: string = request.p.input[0].text;
      const frame = JSON.parse(prompt.slice(prompt.indexOf("{")));
      assert.equal(frame.execution.toolId, tool);
      assert.equal(frame.execution.role.id, role.id);
      assert.equal(frame.execution.role.builtin, role.builtin);
      assert.equal(frame.execution.role.sourceRoleId, role.sourceRoleId);
      assert.equal(frame.execution.role.name, role.name);
      assert.equal(frame.execution.role.instructions, role.instructions, tool);
      assert.equal(
        Object.hasOwn(frame.execution.role, "workMethod"),
        false,
        tool,
      );
      assert.equal(
        prompt.split(JSON.stringify(role.instructions)).length - 1,
        1,
        tool,
      );
      assert.ok(
        prompt.includes(text),
        "The user's requested scope must reach the expert unchanged",
      );
      assert.equal(f.store.input(inputId)?.expertRoleId, role.id);
      await f.fixtures[tool].finish(started.threadId!, "已回复。");
      await until(() => f.store.run(runId).status === "completed");
      const saved = f.store.conversation(result.conversationId!);
      assert.equal(saved.toolId, "codex");
      assert.equal(saved.threadId, null);
      assert.deepEqual(saved.expertIds, [role.id]);
      return prompt;
    }
    for (const original of originals) {
      const bound = { ...original, tool };
      const { revision } = f.runtime.snapshot().agentRoles!;
      await f.runtime.command({
        type: "role.save",
        expectedRevision: revision,
        role: bound,
      });
      await deliver(bound, "先讨论你会怎样做，这一步只需要答复。");
      const personal = {
        id: "custom-" + original.id,
        name: original.name + "工作副本",
        tool,
        summary: "核对对话作者。",
        instructions: `记录${original.name}核对的实际作者与签名，解释任何不一致。`,
      };
      const updated = await f.runtime.command({
        type: "role.clone",
        expectedRevision: f.runtime.store.agentRoles().revision,
        sourceRoleId: original.id,
        role: personal,
      });
      const copied = updated.snapshot.agentRoles!.experts.find(
        (role) => role.id === personal.id,
      )!;
      assert.equal(copied.sourceRoleId, original.builtin);
      const prompt = await deliver(copied, "核对这条对话的作者。");
      assert.ok(
        !prompt.includes(JSON.stringify(original.instructions)),
        "A copy must not inherit hidden original instructions",
      );
    }
  } finally {
    await f.close();
  }
}

for (const tool of AGENT_TOOL_IDS) {
  test(`all original and copied experts deliver their own instructions on ${tool} and keep the assistant session independent`, () =>
    verifyExpertDelivery(tool));
}

test("all CLI adapters can revise a saved catalog item in place or make a distinctly named copy", async () => {
  const f = await setup();
  const file = path.join(f.root, "project", "review-sample.txt");
  try {
    await writeFile(file, "Original sample.");
    await f.runtime.command({
      type: "workbench.grantSampleFiles",
      paths: [file],
    });
    for (const [index, tool] of AGENT_TOOL_IDS.entries()) {
      const cli = f.fixtures[tool];
      const name = `Authoring review ${tool}`;
      const base = {
        name,
        summary: "Initial purpose",
        slug: `authoring-${tool}`,
      };
      const content: CreationContent =
        index % 4 === 0
          ? {
              kind: "skill",
              ...base,
              instructions: "Read [the original](assets/sample.txt).",
              files: [
                { path: "assets/sample.txt", fromFile: "review-sample.txt" },
              ],
            }
          : index % 4 === 1
            ? {
                kind: "plugin",
                ...base,
                version: "2.7.3",
                skillIds: ["product-writing"],
                toolIds: [],
                files: [],
                bundledSkills: [
                  {
                    directory: "skills/source-check",
                    definition: {
                      kind: "skill",
                      name: "Source review " + tool,
                      slug: "source-check",
                      summary: "Check the source",
                      instructions: "Validate sources.",
                      files: [],
                    },
                  },
                ],
              }
            : index % 4 === 2
              ? {
                  kind: "expert",
                  name,
                  summary: base.summary,
                  instructions: "Inspect the quoted price.",
                  tool: "inherit",
                }
              : {
                  kind: "workbench",
                  workbench: {
                    title: name,
                    description: base.summary,
                    category: "analysis",
                    materials: "Source note",
                    deliverables: "Review",
                    exampleTask: "Review a note.",
                  },
                };
      const started = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: `Make a reusable ${content.kind}.`,
        commandId: randomUUID(),
      });
      let active = started.runId!;
      const run = () => f.store.run(active);
      const ready = () =>
        until(() => !!run().turnId && run().status === "running");
      const call = (args: unknown) => callCreation(cli, run(), args);
      const result = async (args: unknown) => {
        const reply = await call(args);
        assert.ok(reply.success, `${tool}: ${reply.contentItems[0]?.text}`);
        return JSON.parse(reply.contentItems[0].text) as CreationDraftDetail;
      };
      const stage = (
        draft: unknown,
        source?: CreationDraftDetail,
        mode?: "copy",
      ) => ({
        action: "stage",
        draft: JSON.stringify(draft),
        ...(source && {
          id: source.id,
          revision: source.revision,
          sourceVersion: source.sourceVersion,
          mode,
        }),
      });
      const save = (draft: CreationDraftDetail, value = draft.content) =>
        f.runtime.command({
          type: "creation.save",
          id: draft.id,
          revision: draft.revision,
          content: value,
        });
      await ready();
      let initial = await result(stage(content));
      if (initial.content.kind === "workbench") {
        const draft = initial.content;
        const response = await f.runtime.command({
          type: "creation.update",
          id: initial.id,
          revision: initial.revision,
          content: {
            ...draft,
            workbench: {
              ...draft.workbench,
              sampleMaterials: [
                { kind: "file", path: file, label: "review-sample.txt" },
              ],
            },
          },
        });
        initial = await result(
          stage(
            {
              kind: "workbench",
              workbench: { description: "Before first save" },
            },
            response.creationDraft,
          ),
        );
        assert.equal(
          initial.content.kind === "workbench" &&
            initial.content.workbench.sampleMaterials?.[0]?.path,
          file,
        );
      }
      const saved = (await save(initial)).creationDraft!;
      const savedId = saved.savedId!;
      const priorPlugin =
        content.kind === "plugin"
          ? f.runtime.capabilities.get(savedId)
          : undefined;
      if (content.kind === "skill" || content.kind === "plugin") {
        await f.runtime.command({
          type: "capabilities.change",
          action: "disable",
          id: savedId,
          expectedRevision: f.runtime.capabilities.snapshot().revision,
        });
      }
      await cli.finish(run().threadId!, "Draft created.", run().revision);
      await until(() => run().status === "completed");
      const sent = await f.runtime.command({
        type: "conversation.message",
        conversationId: started.conversationId!,
        text: "Keep the name and improve the description.",
        commandId: randomUUID(),
      });
      active = sent.runId!;
      await ready();
      const read = () => result({ action: "read", id: saved.id });
      let current = await read();
      assert.match(current.sourceVersion!, /^[a-f0-9]{64}$/);
      const update =
        content.kind === "workbench"
          ? {
              kind: content.kind,
              workbench: { description: "Revised purpose" },
            }
          : { kind: content.kind, summary: "Revised purpose" };
      let proposal = await result(stage(update, current));
      assert.notEqual(proposal.id, saved.id);
      assert.equal(proposal.turnId, run().turnId);
      assert.deepEqual(proposal.target, { id: savedId, name, mode: "update" });
      assert.equal(
        creationPurpose((await read()).content),
        creationPurpose(current.content),
      );

      if (proposal.content.kind === "plugin") {
        const member = priorPlugin!.components![0];
        const catalog = f.store.workbenches();
        const workbench = {
          id: randomUUID(),
          title: "Linked bench " + tool,
          category: null,
          description: "Use the plugin's method",
          materials: "",
          deliverables: "",
          exampleTask: "",
          composition: {
            instructions: { "zh-CN": "", en: "" },
            skills: [{ id: member }],
            experts: [],
          },
        };
        await f.runtime.command({
          type: "workbench.create",
          workbench,
          expectedRevision: catalog.revision,
        });
        assert.deepEqual(proposal.content.bundledSkills, []);
        assert.deepEqual(proposal.content.skillIds, [
          member,
          "product-writing",
        ]);
        assert.ok(f.runtime.capabilities.availability(member).available);
        assert.throws(
          () =>
            f.runtime.capabilities.change(
              member,
              "remove-custom",
              f.runtime.capabilities.revision,
            ),
          /Linked bench/,
        );
        assert.equal(
          (await f.runtime.command({ type: "creation.read", id: proposal.id }))
            .creationDraft?.savedId,
          undefined,
        );
        assert.equal(
          f.runtime.capabilities.get(savedId).components![0],
          member,
        );
        await f.runtime.command({
          type: "workbench.remove",
          id: workbench.id,
          expectedRevision: catalog.revision + 1,
        });
      }
      if (content.kind === "expert") {
        const roles = f.store.agentRoles();
        const inCatalog = roles.experts.find(({ id }) => id === savedId)!;
        const tuning = { effort: "low", speed: "priority" };
        await f.runtime.command({
          type: "role.save",
          role: {
            ...inCatalog,
            instructions: "A newer manual instruction.",
            tool: "codex",
            model: "codex-model",
            tuning,
          },
          expectedRevision: roles.revision,
        });
        await assert.rejects(save(proposal), /原条目已有修改/);
        assert.equal((await call(stage(update, current))).success, false);
        assert.equal(
          (await f.runtime.command({ type: "creation.read", id: proposal.id }))
            .creationDraft?.savedId,
          undefined,
        );
        current = await read();
        assert.equal(
          current.content.kind === "expert" && current.content.instructions,
          "A newer manual instruction.",
        );
        proposal = await result(stage(update, current));
        assert.deepEqual(
          proposal.content.kind === "expert" && proposal.content.tuning,
          tuning,
        );
      }

      const revised = (await save(proposal)).creationDraft!;
      assert.equal(revised.savedId, savedId);
      assert.equal((await save(proposal)).creationDraft?.savedId, savedId);
      current = await read();
      assert.equal(current.name, name);
      assert.equal(creationPurpose(current.content), "Revised purpose");
      if (current.content.kind === "workbench")
        assert.equal(
          current.content.workbench.sampleMaterials?.[0]?.path,
          file,
        );
      if (
        current.content.kind === "skill" ||
        current.content.kind === "plugin"
      ) {
        assert.ok(f.runtime.capabilities.snapshot().disabled.includes(savedId));
        if (current.content.kind === "plugin") {
          const live = f.runtime.capabilities.get(savedId);
          assert.equal(live.version, "2.7.3");
          assert.deepEqual(live.components, priorPlugin?.components);
          assert.deepEqual(live.skillRefs, priorPlugin?.components);
        } else {
          const fileReply = await call({
            action: "file",
            id: saved.id,
            path: "assets/sample.txt",
            sourceVersion: current.sourceVersion,
          });
          assert.equal(
            JSON.parse(fileReply.contentItems[0].text).text,
            "Original sample.",
          );
        }
      }

      const copy = await result(stage({ kind: content.kind }, current, "copy"));
      assert.equal(copy.name, `${name} Copy`);
      assert.equal(copy.target?.mode, "copy");
      assert.equal(
        (await result(stage({ kind: content.kind }, current, "copy"))).id,
        copy.id,
      );
      const copied = (
        await save(
          copy,
          copy.content.kind === "plugin"
            ? { ...copy.content, version: "3.0.0" }
            : copy.content,
        )
      ).creationDraft!;
      assert.notEqual(copied.savedId, savedId);
      if (copied.content.kind === "expert") {
        for (const id of [savedId, copied.savedId]) {
          const entry = f.store
            .agentRoles()
            .experts.find((role) => role.id === id);
          assert.deepEqual(entry?.tuning, { effort: "low", speed: "priority" });
        }
      }
      if (copied.content.kind === "plugin") {
        assert.deepEqual(
          f.runtime.capabilities.get(copied.savedId!).skillRefs,
          priorPlugin!.skillRefs,
        );
        assert.equal(
          copy.content.kind === "plugin" && copy.content.version,
          "2.7.3",
        );
        assert.equal(
          f.runtime.capabilities.get(copied.savedId!).version,
          "3.0.0",
        );
        assert.equal(f.runtime.capabilities.get(savedId).version, "2.7.3");
      }
      await cli.finish(
        run().threadId!,
        "Revision and copy ready.",
        run().revision,
      );
      await until(() => run().status === "completed");
      const anotherCopy = await f.runtime.command({
        type: "conversation.message",
        conversationId: started.conversationId!,
        text: "Make one more copy of the original.",
        commandId: randomUUID(),
      });
      active = anotherCopy.runId!;
      await ready();
      const second = await result(
        stage({ kind: content.kind }, current, "copy"),
      );
      assert.equal(second.name, `${name} Copy 2`);
      const rename =
        content.kind === "workbench"
          ? { kind: content.kind, workbench: { title: copy.name } }
          : { kind: content.kind, name: copy.name };
      assert.equal((await call(stage(rename, current))).success, false);
      await cli.finish(
        run().threadId!,
        "Revision and copy ready.",
        run().revision,
      );
      await until(() => run().status === "completed");
    }
  } finally {
    await f.close();
  }
});

test("a direct expert starts with the shared read-only policy on every CLI, even in the first turn", async () => {
  const f = await setup();
  try {
    for (const tool of AGENT_TOOL_IDS) {
      await f.runtime.connect(tool);
      const created = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        commandId: randomUUID(),
        text: "检查当前项目。",
        expertIds: ["verification"],
        expertRoleId: "verification",
        expertToolOverrides: { verification: tool },
        permissionMode: "plan",
      });
      const id = created.runId!;
      await until(
        () => !!f.store.run(id).turnId || f.store.run(id).status === "failed",
      );
      const run = f.store.run(id);
      assert.ok(run.turnId, tool + ": " + run.error);
      assert.equal(run.role?.id, "verification");
      assert.equal(run.toolId, tool);
      assert.equal(run.permissionSnapshot?.selection, "plan");
      assert.ok(
        run.permissionSnapshot?.policy.readOnly ||
          run.permissionSnapshot?.policy.sandbox.type === "readOnly",
        tool,
      );
      const saved = f.store.conversation(created.conversationId!);
      assert.equal(saved.approvalPolicy?.selection, "plan");
      const view = await f.runtime.command({
        type: "permissions.read",
        conversationId: saved.id,
      });
      assert.equal(view.permissions?.selection, "plan");
      assert.equal(view.permissions?.active.label, "仅查看");
      await f.fixtures[tool].finish(run.threadId!, "检查完毕。");
      await until(() => f.store.run(id).status === "completed");
    }
  } finally {
    await f.close();
  }
});

test("an inherited role refuses a native session reporting a different adapter's permissions", async () => {
  const f = await setup();
  try {
    await f.runtime.connect("claude");
    f.claude.mismatchReceipt = true;
    const result = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      toolId: "claude",
      text: "先看已有项目。",
      commandId: randomUUID(),
    });
    await until(() => !!f.store.run(result.runId!).error);
    assert.match(f.store.run(result.runId!).error!, /未确认预期权限/);
    assert.equal(
      f.claude.calls.some((call) => call.method === "turn/start"),
      false,
    );
  } finally {
    await f.close();
  }
});

test("a queued policy change is activated by the next direct expert without changing the original requester's run", async () => {
  const f = await setup();
  try {
    await f.runtime.connect("claude");
    const initial = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      commandId: randomUUID(),
      text: "先讨论。",
      expertIds: ["verification"],
      expertToolOverrides: { verification: "claude" },
    });
    const id = initial.runId!,
      conversationId = initial.conversationId!;
    await until(() => !!f.store.run(id).turnId);
    const first = f.store.run(id);
    const selected = await f.runtime.command({
      type: "permissions.select",
      conversationId,
      commandId: randomUUID(),
      mode: "plan",
    });
    assert.equal(selected.permissions?.pendingSelection, "plan");
    assert.deepEqual(
      f.store.run(id).permissionSnapshot,
      first.permissionSnapshot,
    );
    await f.codex.finish(first.threadId!, "第一轮完成。");
    await until(() => f.store.run(id).status === "completed");
    const direct = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      commandId: randomUUID(),
      expertRoleId: "verification",
      text: "请进行核对。",
    });
    await until(() => !!f.store.run(direct.runId!).turnId);
    const expert = f.store.run(direct.runId!);
    assert.equal(expert.toolId, "claude");
    assert.equal(expert.permissionSnapshot?.selection, "plan");
    assert.equal(expert.permissionSnapshot?.policy.readOnly, true);
    assert.equal(
      f.store.conversation(conversationId).approvalPolicy?.pending,
      null,
    );
    assert.equal(
      f.store.conversation(conversationId).approvalPolicy?.selection,
      "plan",
    );
    assert.deepEqual(
      f.store.run(id).permissionSnapshot,
      first.permissionSnapshot,
    );
  } finally {
    await f.close();
  }
});

test("a queued message never automatically inherits newly granted full access", async () => {
  const f = await setup();
  try {
    const created = await f.runtime.command({
      type: "conversation.start",
      text: "先分析。",
      projectId: f.projectId,
      permissionMode: "plan",
      commandId: randomUUID(),
    });
    const runId = created.runId!;
    await until(() => !!f.store.run(runId).turnId);
    const queued = queueMessage(f.runtime, created, "下一项工作。");
    await queued.saved;
    await f.runtime.command({
      type: "permissions.select",
      conversationId: created.conversationId,
      mode: "full-access",
      confirmed: true,
      commandId: randomUUID(),
    });
    await f.codex.finish(f.store.run(runId).threadId!, "本轮结束。");
    await until(
      () =>
        f.store.pendingRunningMessage(queued.command.commandId)?.state ===
        "queue-blocked",
    );
    const owner = f.runtime.snapshot().runs.find((run) => run.id === runId)!;
    assert.equal(
      owner.inputs.find((input) => input.id === queued.command.commandId)
        ?.permissionChangedWhileQueued,
      true,
    );
    assert.equal(f.store.runsByConversation(created.conversationId!).length, 1);
    const next = await routeMessage(
      f.runtime,
      runId,
      queued.command.commandId,
      "start",
    );
    await until(() => !!f.store.run(next.runId!).turnId);
    assert.equal(
      f.store.run(next.runId!).permissionSnapshot?.selection,
      "full-access",
    );
    assert.equal(f.store.run(runId).permissionSnapshot?.selection, "plan");
  } finally {
    await f.close();
  }
});

test("legacy SelfMe overrides migrate independently of expert bindings, including explicitly equal defaults", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-role-defaults-"));
  try {
    for (const oldAssistant of ["inherit", "codex", "claude"] as const) {
      const file = path.join(root, oldAssistant + ".sqlite");
      const { expertDefaultTool: _oldField, ...legacy } = agentRoles(null);
      const seed = new Store(file);
      try {
        seed.putPreference("agent.default", "codex");
        seed.putPreference("agent.roles.v1", {
          ...legacy,
          assistantConfigured: true,
          assistant: { ...legacy.assistant, tool: oldAssistant },
          experts: legacy.experts.map((role) =>
            role.id === "verification" ? { ...role, tool: "kimi" } : role,
          ),
        });
        seed.db.exec("PRAGMA user_version=8");
      } finally {
        seed.close();
      }
      // Reopening must not reinterpret a pinned expert default as inheritance.
      for (let i = 0; i < 2; i++) {
        const reopened = new Store(file);
        try {
          const roles = reopened.agentRoles();
          assert.equal(
            reopened.preferredAgentTool(),
            oldAssistant === "inherit" ? "codex" : oldAssistant,
          );
          assert.equal(
            roles.expertDefaultTool,
            oldAssistant === "inherit" ? "inherit" : "codex",
          );
          assert.equal(roles.assistant.tool, "inherit");
          assert.equal(
            roles.experts.find((role) => role.id === "verification")?.tool,
            "kimi",
          );
        } finally {
          reopened.close();
        }
      }
    }
    // An unsupported role record must remain intact for recovery.
    const file = path.join(root, "unsupported.sqlite");
    const unsupported = {
      assistant: { tool: "newer-tool" },
      customMetadata: ["original"],
    };
    const seed = new Store(file);
    try {
      seed.putPreference("agent.roles.v1", unsupported);
      seed.db.exec("PRAGMA user_version=8");
    } finally {
      seed.close();
    }
    const reopened = new Store(file);
    try {
      assert.deepEqual(reopened.preference("agent.roles.v1"), unsupported);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("direct, addressed and delegatable experts resolve their own defaults independently from a conversation CLI", async () => {
  const f = await setup();
  try {
    await f.runtime.connect("claude");
    const members = ["research", "verification", "requirements"];
    const researchTuning = { effort: "low", speed: "priority" };
    const verificationTuning = { effort: "low", speed: "fast" };
    const setExperts = (tool: AgentRole["tool"]) =>
      f.runtime.command({
        type: "role.expert-default",
        tool,
        tuning: tool === "inherit" ? undefined : researchTuning,
        expectedRevision: f.store.agentRoles().revision,
      });
    // Pin experts to the same CLI the app currently uses, then change only SelfMe.
    await f.runtime.connect("codex");
    await setExperts("codex");
    await f.runtime.command({ type: "tool.select", id: "claude" });
    const roles = f.store.agentRoles();
    await f.runtime.command({
      type: "role.save",
      expectedRevision: roles.revision,
      role: {
        ...roles.experts.find((entry) => entry.id === "verification")!,
        tool: "claude",
        tuning: verificationTuning,
      },
    });
    const direct = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      expertIds: members,
      expertRoleId: "research",
      text: "请先答复。",
      commandId: randomUUID(),
    });
    const finish = async (id: string) => {
      await until(() => !!f.store.run(id).turnId);
      const run = f.store.run(id);
      await f.fixtures[run.toolId!].finish(run.threadId!, "已完成。");
      await until(() => f.store.run(id).status === "completed");
    };
    const conversationId = direct.conversationId!;
    assert.equal(f.store.run(direct.runId!).role?.toolId, "codex");
    await finish(direct.runId!);
    assert.deepEqual(f.store.run(direct.runId!).configuration?.requested, {
      model: "inherit",
      ...researchTuning,
    });
    await f.runtime.command({
      type: "tool.select",
      conversationId,
      id: "kimi",
    });
    assert.equal(f.runtime.snapshot().selectedTool, "claude");
    const source = "@调研专家 @验收专家 分别检查。";
    const team = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text: source,
      roleMentions: [
        { roleId: "research", start: 0, end: 5 },
        { roleId: "verification", start: 6, end: 11 },
      ],
      commandId: randomUUID(),
    });
    assert.equal(f.store.run(team.runId!).role?.toolId, "kimi");
    assert.deepEqual(
      f.store.run(team.runId!).expertTeam?.roles.map((role) => role.toolId),
      ["codex", "claude"],
    );
    await setExperts("inherit");
    const available = f.runtime.collaboration.delegationContext(
      team.runId!,
    ).experts;
    assert.deepEqual(
      available.map((role) => role.toolId),
      ["codex", "claude", "codex"],
    );
    // Also freeze unmentioned members in case the coordinator delegates later.
    await until(() => !!f.store.run(team.runId!).turnId);
    const root = f.store.run(team.runId!);
    assert.equal(root.expertTeam?.roles[0].toolId, "codex");
    assert.deepEqual(root.expertTunings, {
      research: researchTuning,
      verification: verificationTuning,
      requirements: researchTuning,
    });
    assert.equal(root.role?.tuning, undefined);
    const context = f.runtime.collaboration.delegationContext(root.id);
    const reply = await callNativeTool(
      f.fixtures.kimi,
      root,
      "selfme_agents_delegate",
      {
        basisRunRevision: context.basisRunRevision,
        basisProjectRevision: context.basisProjectRevision,
        completeWithReplies: true,
        tasks: root.expertTeam!.roles.map(({ id, name }) => ({
          key: id,
          roleId: id,
          title: name,
          task: "分别给出建议。",
          verification: "给出文字答复。",
          access: "read",
          resultKind: "reply",
          sources: [context.availableInputs.at(-1)],
        })),
      },
    );
    assert.ok(reply.success, reply.contentItems[0]?.text);
    const turn = f.fixtures.kimi.turns.get(root.threadId!)!;
    turn.status = "completed";
    f.fixtures.kimi.emit("notification", {
      method: "turn/completed",
      params: { threadId: root.threadId, turn },
    });
    for (const role of root.expertTeam!.roles) {
      const child = () =>
        f.store
          .runs()
          .find(
            (run) =>
              run.agent?.rootRunId === root.id && run.role?.id === role.id,
          );
      await until(() => {
        const run = child();
        return (
          !!run &&
          (!!run.turnId || !["starting", "running"].includes(run.status))
        );
      });
      const run = child()!;
      assert.equal(run.status, "running", run.error ?? role.id);
      const expected =
        role.id === "research" ? researchTuning : verificationTuning;
      assert.deepEqual(run.configuration?.requested, {
        model: "inherit",
        ...expected,
      });
      const params = f.fixtures[role.toolId].calls.find(
        (call) =>
          call.method === "turn/start" && call.p.threadId === run.threadId,
      )!.p;
      assert.equal(params.effort, expected.effort);
      assert.equal(params.serviceTier, expected.speed);
    }
  } finally {
    await f.close();
  }
});

test("conversation role tools stay local across direct delivery, future delegation and queued messages", async () => {
  const f = await setup();
  try {
    for (const tool of ["codex", "kimi", "claude", "qwen"] as const)
      await f.runtime.connect(tool);
    const native = f.runtime.snapshot().toolSettings!.claude.effective;
    const assistantTuning = { speed: "fast" };
    const expertTuning = { effort: "low", speed: "priority" };
    const members = ["research", "verification"];
    const baseline = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      toolOverride: "kimi",
      expertIds: members,
      expertToolOverrides: { research: "claude" },
      expertTuningOverrides: { research: { effort: "high" } },
      text: "First task",
      commandId: randomUUID(),
    });
    const conversationId = baseline.conversationId!;
    const root = () => f.store.run(baseline.runId!);
    const bind = (
      roleId: string,
      tool: AgentRole["tool"],
      tuning?: RoleTuning,
    ) =>
      f.runtime.command({
        type: "conversation.role-tool",
        conversationId,
        roleId,
        tool,
        model: tool === "inherit" ? undefined : tool + "-model",
        tuning,
      });
    const finish = async (id: string) => {
      await until(() => !!f.store.run(id).turnId);
      const run = f.store.run(id);
      await f.fixtures[run.toolId!].finish(run.threadId!, "已完成。");
      await until(() => f.store.run(id).status === "completed");
    };
    await until(() => !!root().turnId);
    assert.equal(root().toolId, "kimi");
    assert.deepEqual(root().expertTools, {
      research: "claude",
      verification: "codex",
    });
    assert.deepEqual(root().expertTunings, { research: { effort: "high" } });
    await assert.rejects(bind("review", "qwen"), /专家/);
    await bind("research", "qwen");
    await bind("assistant", "claude", assistantTuning);
    await bind("verification", "codex", expertTuning);
    assert.equal(f.store.conversation(conversationId).toolId, "kimi");
    assert.equal(
      f.runtime.collaboration
        .delegationContext(root().id)
        .experts.find((r) => r.id === "research")?.toolId,
      "claude",
    );
    const next = queueMessage(f.runtime, baseline, "Second task");
    const expert = queueMessage(f.runtime, baseline, "Check this", {
      text: "Check this",
      expertRoleId: "research",
    });
    const verify = queueMessage(f.runtime, baseline, "Verify this", {
      text: "Verify this",
      expertRoleId: "verification",
    });
    // Mutate before intake finishes, as a user may do while the messages are being saved.
    await bind("assistant", "inherit");
    await bind("research", "inherit");
    await bind("verification", "inherit");
    await Promise.all([next.saved, expert.saved, verify.saved]);
    for (const msg of [next, expert, verify]) {
      const pending = f.store.pendingRunningMessage(msg.command.commandId)!;
      assert.equal(pending.routing?.assistantTool, "claude");
      assert.equal(pending.routing?.assistantModel, "claude-model");
      assert.deepEqual(pending.routing?.assistantTuning, assistantTuning);
      assert.deepEqual(pending.routing?.expertTunings, {
        verification: expertTuning,
      });
      assert.equal(pending.routing?.expertModels?.research, "qwen-model");
      assert.equal(pending.routing?.expertTools.research, "qwen");
    }
    const live = f.store.conversation(conversationId);
    assert.equal(live.toolOverride, undefined);
    assert.equal(live.tuningOverride, undefined);
    assert.equal(live.expertTuningOverrides, undefined);
    assert.deepEqual(live.expertToolOverrides, {});
    assert.equal(f.store.preferredAgentTool(), "codex");
    assert.equal(f.store.agentRoles().expertDefaultTool, "inherit");
    await finish(root().id);
    await until(() => !!f.store.input(next.command.commandId));
    const second = f.store.run(f.store.input(next.command.commandId)!.runId);
    assert.equal(second.role?.toolId, "claude");
    assert.equal(second.role?.model, "claude-model");
    assert.equal(
      f.runtime.collaboration
        .delegationContext(second.id)
        .experts.find((r) => r.id === "research")?.toolId,
      "qwen",
    );
    await finish(second.id);
    assert.deepEqual(f.store.run(second.id).configuration?.requested, {
      model: "claude-model",
      effort: "inherit",
      ...assistantTuning,
    });
    const queuedTurn = f.claude.calls.findLast(
      (call) => call.method === "turn/start",
    )!.p;
    assert.equal(queuedTurn.effort, native!.effort);
    assert.equal(queuedTurn.serviceTier, "fast");
    assert.deepEqual(
      f.runtime.snapshot().toolSettings!.claude.effective,
      native,
    );
    await until(() => !!f.store.input(expert.command.commandId));
    const third = f.store.run(f.store.input(expert.command.commandId)!.runId);
    assert.equal(third.role?.id, "research");
    assert.equal(third.toolId, "qwen");
    assert.equal(third.role?.model, "qwen-model");
    assert.equal(third.role?.tuning, undefined);
    await finish(third.id);
    await until(() => !!f.store.input(verify.command.commandId));
    const fourth = f.store.run(f.store.input(verify.command.commandId)!.runId);
    assert.deepEqual(fourth.role?.tuning, expertTuning);
    await finish(fourth.id);
    assert.deepEqual(f.store.run(fourth.id).configuration?.requested, {
      model: "codex-model",
      ...expertTuning,
    });
    await assert.rejects(
      f.runtime.command({
        type: "conversation.experts.add",
        conversationId,
        roleIds: ["implementation"],
        expertToolOverrides: { diagnosis: "qwen" },
      }),
      /专家/,
    );
    assert.ok(
      !f.store
        .conversation(conversationId)
        .expertIds?.includes("implementation"),
    );
    await f.runtime.command({
      type: "conversation.experts.add",
      conversationId,
      roleIds: ["implementation"],
      expertToolOverrides: { implementation: "claude" },
      expertTuningOverrides: {
        implementation: { effort: "high", speed: "fast" },
      },
    });
    assert.equal(
      f.store.conversation(conversationId).expertToolOverrides?.implementation,
      "claude",
    );
    const staged = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text: "Review the implementation",
      expertRoleId: "implementation",
      commandId: randomUUID(),
    });
    await finish(staged.runId!);
    assert.equal(
      f.store.run(staged.runId!).configuration?.effective.model,
      "claude-model",
    );
    assert.deepEqual(f.store.run(staged.runId!).configuration?.requested, {
      model: "inherit",
      effort: "high",
      speed: "fast",
    });
    await f.runtime.command({
      type: "conversation.expert",
      conversationId,
      roleId: "implementation",
      action: "remove",
    });
    assert.equal(
      f.store.conversation(conversationId).expertToolOverrides?.implementation,
      undefined,
    );
    assert.equal(
      f.store.conversation(conversationId).expertTuningOverrides,
      undefined,
    );
    const after = await f.runtime.command({
      type: "conversation.message",
      conversationId,
      text: "Next independent task",
      commandId: randomUUID(),
    });
    assert.equal(f.store.run(after.runId!).toolId, "codex");
    await finish(after.runId!);
    assert.deepEqual(f.store.run(after.runId!).configuration?.requested, {
      model: "inherit",
      effort: "inherit",
      speed: "inherit",
    });
    const elsewhere = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      expertIds: members,
      expertRoleId: "research",
      text: "Separate conversation",
      commandId: randomUUID(),
    });
    assert.equal(f.store.run(elsewhere.runId!).toolId, "codex");
  } finally {
    await f.close();
  }
});

test("same-source members retain distinct direct routing on all CLIs, including queued work after a rename", async () => {
  const f = await setup();
  try {
    const first = "verification";
    const second = "member-" + randomUUID();
    const text = "@报价验收 核对报价";
    const opened = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      workbenchId: "bid-preparation",
      expertIds: [first, second],
      expertMembers: {
        [first]: { expertId: first, alias: "报价验收" },
        [second]: { expertId: first, ordinal: 2 },
      },
      text,
      roleMentions: [{ roleId: first, start: 0, end: "@报价验收".length }],
      commandId: randomUUID(),
    });
    const conversationId = opened.conversationId!;
    const chat = () => f.store.conversation(conversationId);
    const rename = (memberId: string, alias: string | null) =>
      f.runtime.command({
        type: "conversation.expert.rename",
        conversationId,
        memberId,
        alias,
      });
    const bind = (roleId: string, tool: AgentToolId) =>
      f.runtime.command({
        type: "conversation.role-tool",
        conversationId,
        roleId,
        tool,
      });
    const remove = (roleId: string) =>
      f.runtime.command({
        type: "conversation.expert",
        conversationId,
        roleId,
        action: "remove",
      });
    const finish = async (runId: string) => {
      await until(() => !!f.store.run(runId).turnId);
      const run = f.store.run(runId);
      await f.fixtures[run.toolId!].finish(
        run.threadId!,
        "已完成。噪音已核查。",
      );
      await until(() => f.store.run(runId).status === "completed");
      return run;
    };

    await f.runtime.connect("qwen");
    await bind(second, "qwen");
    await rename(second, "签署验收");
    await assert.rejects(rename(second, "报价验收"), /相同称呼/);
    await assert.rejects(rename(second, "ＳｅｌｆＭｅ"), /相同称呼/);
    const queuedText = "@签署验收 核对授权书";
    const queued = queueMessage(f.runtime, opened, queuedText, {
      text: queuedText,
      roleMentions: [{ roleId: second, start: 0, end: "@签署验收".length }],
    });
    await queued.saved;
    await assert.rejects(remove(second), /待处理的消息/);
    await rename(second, "签章复核");
    await bind(second, "codex");
    const primary = await finish(opened.runId!);
    await until(() => !!f.store.input(queued.command.commandId));
    const queuedRun = await finish(
      f.store.input(queued.command.commandId)!.runId,
    );
    assert.equal(queuedRun.role?.id, second);
    assert.equal(queuedRun.role?.toolId, "qwen");
    assert.equal(roleDisplayName(queuedRun.role!), "签署验收");
    assert.equal(roleDisplayName(primary.role!), "报价验收");
    assert.equal(chat().expertToolOverrides?.[first], undefined);

    for (const tool of AGENT_TOOL_IDS) {
      await f.runtime.connect(tool);
      await bind(second, tool);
      const label = "@签章复核";
      const later = await f.runtime.command({
        type: "conversation.message",
        conversationId,
        text: `${label} 复核这一份`,
        roleMentions: [{ roleId: second, start: 0, end: label.length }],
        commandId: randomUUID(),
      });
      const run = await finish(later.runId!);
      assert.equal(run.role?.id, second);
      assert.equal(run.toolId, tool);
      assert.equal(roleDisplayName(run.role!), "签章复核");
      assert.equal(run.role?.instructions, primary.role?.instructions);
      assert.notEqual(run.threadId, primary.threadId);
    }

    await assert.rejects(remove(first), /固定成员/);
    await rename(second, null);
    assert.equal(chat().expertMembers?.[second]?.ordinal, 2);
    await remove(second);
    assert.equal(chat().expertMembers?.[second], undefined);
    assert.ok(chat().expertIds?.includes(first));
    assert.equal(roleDisplayName(f.store.run(queuedRun.id).role!), "签署验收");
  } finally {
    await f.close();
  }
});

test("paused and queued recipients cannot be removed; older queues with a missing recipient stay blocked", async () => {
  const f = await setup();
  try {
    await f.runtime.connect("kimi");
    await f.runtime.connect("claude");
    const task = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      expertIds: ["research", "verification"],
      expertRoleId: "research",
      expertToolOverrides: { research: "kimi", verification: "claude" },
      text: "Research first",
      commandId: randomUUID(),
    });
    const runId = task.runId!,
      conversationId = task.conversationId!;
    await until(() => !!f.store.run(runId).turnId);
    const originalTurn = f.store.run(runId).turnId;
    const held = queueMessage(f.runtime, task, "Now verify", {
      text: "Now verify",
      expertRoleId: "verification",
    });
    await held.saved;
    await f.runtime.command({
      type: "run.pause",
      runId,
      commandId: randomUUID(),
    });
    await until(() => f.store.run(runId).status === "paused");
    await f.runtime.command({
      type: "conversation.role-tool",
      conversationId,
      roleId: "research",
      tool: "claude",
    });
    await assert.rejects(
      f.runtime.command({
        type: "conversation.expert",
        conversationId,
        roleId: "verification",
        action: "remove",
      }),
      /待处理的消息/,
    );
    await assert.rejects(
      f.runtime.command({
        type: "conversation.expert",
        conversationId,
        roleId: "research",
        action: "remove",
      }),
      /待接续/,
    );
    // A database saved by an older build may already have lost this queued recipient.
    f.store.putConversation({
      ...f.store.conversation(conversationId),
      expertIds: ["research"],
    });
    await f.runtime.command({
      type: "run.resume",
      runId,
      commandId: randomUUID(),
    });
    await until(
      () =>
        f.store.run(runId).status === "running" &&
        !!f.store.run(runId).turnId &&
        f.store.run(runId).turnId !== originalTurn,
    );
    assert.equal(f.store.run(runId).role?.toolId, "kimi");
    await f.fixtures.kimi.finish(
      f.store.run(runId).threadId!,
      "结束。",
      f.store.run(runId).revision,
    );
    await until(
      () =>
        f.store.pendingRunningMessage(held.command.commandId)?.state ===
        "queue-blocked",
    );
    await assert.rejects(
      routeMessage(f.runtime, runId, held.command.commandId, "start"),
      /专家/,
    );
    assert.equal(f.store.input(held.command.commandId), null);
  } finally {
    await f.close();
  }
});

test("deleting a custom expert checks every conversation and releases only after all assignments finish", async () => {
  const f = await setup();
  try {
    await f.runtime.connect("codex");
    const custom = {
      id: "my-proofreader",
      name: "Proofreader",
      summary: "Check copy.",
      instructions: "Read the copy.",
      tool: "inherit" as const,
    };
    await f.runtime.command({
      type: "role.save",
      role: custom,
      expectedRevision: f.store.agentRoles().revision,
    });
    const task = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      expertIds: [custom.id, "research"],
      expertRoleId: custom.id,
      text: "Check copy",
      commandId: randomUUID(),
    });
    const roleId = custom.id;
    const remove = {
      type: "role.remove" as const,
      roleId,
      expectedRevision: f.store.agentRoles().revision,
    };
    const removeMember = (id: string, conversationId = task.conversationId!) =>
      f.runtime.command({
        type: "conversation.expert",
        conversationId,
        roleId: id,
        action: "remove",
      });
    const other = {
      ...f.store.conversation(task.conversationId!),
      id: randomUUID(),
      title: "Elsewhere",
      threadId: null,
    };
    f.store.putConversation(other);
    await removeMember("research");
    await removeMember(roleId, other.id);
    await assert.rejects(removeMember(roleId), /执行任务/);
    await assert.rejects(f.runtime.command(remove), /执行任务/);
    assert.ok(f.store.agentRoles().experts.some((r) => r.id === roleId));
    await until(() => !!f.store.run(task.runId!).turnId);
    await f.codex.finish(f.store.run(task.runId!).threadId!, "Copy checked.");
    await until(() => f.store.run(task.runId!).status === "completed");
    await f.runtime.command(remove);
    assert.ok(!f.store.agentRoles().experts.some((r) => r.id === roleId));
    assert.deepEqual(f.store.conversation(task.conversationId!).expertIds, []);
    assert.equal(f.store.run(task.runId!).role?.name, custom.name);
  } finally {
    await f.close();
  }
});

test("all native CLI bindings use the scoped computer session and keep raw observations out of history", async () => {
  const window = {
    id: "fixture-window",
    pid: 123,
    instance: "fixture-app-lifetime",
    title: "Owned test window",
    application: "Fixture",
    bounds: { x: 30, y: 40, width: 400, height: 300 },
  };
  const privateValue = "computer-native-sensitive-fixture-only";
  const app = {
    id: "fixture.app",
    name: window.application,
    path: "/fixture/app",
    version: "1.0",
    running: true,
  };
  const processIdentity = { pid: window.pid, instance: window.instance };
  const acted: string[] = [];
  let focused = true;
  const driver: ComputerDriver = {
    platform: "win32",
    async call<T>(request: NativeComputerRequest) {
      if (request.operation === "find") return [app] as T;
      if (request.operation === "applicationState")
        return {
          running: true,
          windowReady: true,
          process: processIdentity,
        } as T;
      if (request.operation === "list")
        assert.deepEqual(request.process, processIdentity);
      const result =
        request.operation === "permissions"
          ? { screen: true, input: true }
          : request.operation === "list"
            ? [window]
            : request.operation === "observe"
              ? {
                  window,
                  elements: [
                    {
                      path: [1],
                      name: "Field",
                      role: "Edit",
                      value: privateValue,
                      editable: true,
                      press: false,
                    },
                    {
                      path: [2],
                      name: "First",
                      role: "Button",
                      editable: false,
                      press: true,
                      bounds: { x: 110, y: 100, width: 40, height: 20 },
                    },
                    {
                      path: [3],
                      name: "Second",
                      role: "Button",
                      editable: false,
                      press: true,
                      bounds: { x: 240, y: 100, width: 40, height: 20 },
                    },
                  ],
                  png: "iVBORw0KGgo=",
                  width: 400,
                  height: 300,
                }
              : request.operation === "act"
                ? (acted.push(
                    request.requireControlPress
                      ? request.element!.name
                      : request.action.kind,
                  ),
                  { point: { x: request.element?.bounds?.x ?? 200, y: 100 } })
                : { focused };
      return result as T;
    },
    close() {},
  };
  const f = await setup(driver);
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const task = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: "Read the owned test window",
        commandId: randomUUID(),
      });
      const runId = task.runId!;
      await until(() => !!f.store.run(runId).turnId);
      const { threadId, turnId } = f.store.run(runId);
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId,
            turnId,
            tool: "selfme_computer",
            callId: id,
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        return cli.responses.get(id) as {
          success: boolean;
          contentItems: Array<{ type: string; text: string }>;
        };
      };
      const found = await call({ operation: "find", application: "Fixture" });
      assert.equal(
        JSON.parse(found.contentItems[0].text).apps[0].version,
        "1.0",
      );
      const started = await call({
        operation: "startApplication",
        application: "Fixture",
      });
      const appRun = JSON.parse(started.contentItems[0].text);
      assert.equal(appRun.disposition, "reused");
      assert.equal(f.runtime.snapshot().computerUse?.session, null);
      const status = await call({
        operation: "applicationStatus",
        applicationRunId: appRun.applicationRunId,
      });
      assert.equal(JSON.parse(status.contentItems[0].text).windowReady, true);
      const waiting = call({
        operation: "open",
        applicationRunId: appRun.applicationRunId,
        access: "control",
      });
      void waiting.catch(() => {});
      await until(
        () => f.runtime.snapshot().computerUse?.session?.state === "confirm",
      );
      const initial = f.runtime.snapshot().computerUse!.session!;
      const allow = () =>
        f.runtime.command({
          type: "computer.session.control",
          action: "allow",
          runId,
          sessionId: initial.id,
          revision: f.runtime.snapshot().computerUse!.session!.revision,
          windowId: window.id,
        });
      if (tool === "codex") focused = false;
      await allow();
      if (tool === "codex") {
        assert.equal(
          f.runtime.snapshot().computerUse!.session!.state,
          "resuming",
        );
        focused = true;
      }
      assert.equal((await waiting).success, true);
      const observation = await call({
        operation: "observe",
        sessionId: initial.id,
      });
      assert.equal(observation.success, true);
      assert.equal(observation.contentItems[1]?.type, "inputImage");
      const { observationId } = JSON.parse(observation.contentItems[0].text);
      const refreshed = JSON.parse(
        (
          await call({
            operation: "observe",
            sessionId: initial.id,
            screenshot: false,
          })
        ).contentItems[0].text,
      );
      const previous = await call({
        operation: "act",
        sessionId: initial.id,
        observationId,
        action: { kind: "type", ref: "control-1", text: privateValue },
      });
      assert.equal(
        JSON.parse(previous.contentItems[0].text).code,
        "stale_observation",
      );
      const fresh = await call({
        operation: "act",
        sessionId: initial.id,
        observationId: refreshed.observationId,
        action: { kind: "click", point: { x: 0.5, y: 0.5 } },
      });
      assert.equal(fresh.success, true);
      assert.equal(f.runtime.snapshot().computerUse?.pointer?.mode, "click");
      const repeatSource = JSON.parse(
        (
          await call({
            operation: "observe",
            sessionId: initial.id,
            screenshot: false,
          })
        ).contentItems[0].text,
      );
      const repeated = call({
        operation: "repeat",
        sessionId: initial.id,
        observationId: repeatSource.observationId,
        repeat: { count: 2, intervalMs: 250, refs: ["control-2", "control-3"] },
      });
      await until(() => f.runtime.snapshot().computerUse?.pointer?.x === 110);
      assert.equal(
        f.store
          .items(runId)
          .find((entry) => entry.details.includes('"operation":"repeat"'))
          ?.status,
        "inProgress",
      );
      const reply = await repeated;
      assert.equal(reply.success, true);
      const receipt = JSON.parse(reply.contentItems[0].text);
      assert.equal(receipt.repeat.completed, 2);
      assert.equal(receipt.observeAgain, true);
      assert.equal(f.runtime.snapshot().computerUse?.pointer?.x, 240);
      assert.ok(
        receipt.repeat.actions[1].startedAtMs -
          receipt.repeat.actions[0].startedAtMs >=
          225,
      );
      const stored = f.store
        .items(runId)
        .find((entry) => entry.details.includes('"operation":"repeat"'))!;
      assert.equal(stored.status, "completed");
      assert.deepEqual(
        JSON.parse(stored.details).result.structuredContent.repeat,
        receipt.repeat,
      );
      const echo = {
        id: "fixture-native-echo",
        type: "mcpToolCall",
        tool: "mcp__selfme__selfme_computer",
        status: "completed",
        result: observation,
        arguments: { text: privateValue },
      };
      cli.emit("notification", {
        method: "item/completed",
        params: { threadId, turnId, item: echo },
      });
      cli.turns.get(threadId!)!.items.push(echo);
      const verified = JSON.parse(
        (
          await call({
            operation: "observe",
            sessionId: initial.id,
            screenshot: false,
          })
        ).contentItems[0].text,
      );
      assert.equal(
        JSON.parse(
          (
            await call({
              operation: "close",
              sessionId: initial.id,
              observationId: verified.observationId,
            })
          ).contentItems[0].text,
        ).verified,
        true,
      );
      assert.equal(f.runtime.snapshot().computerUse?.pointer, null);
      await cli.finish(threadId!, "Window checked");
      await until(() => f.store.run(runId).status === "completed");
      assert.ok(f.store.items(runId).some((item) => item.status === "failed"));
      assert.ok(!JSON.stringify(f.store.items(runId)).includes(privateValue));
      assert.ok(!JSON.stringify(f.store.items(runId)).includes("iVBORw0KGgo="));
    }
    assert.deepEqual(
      acted,
      AGENT_TOOL_IDS.flatMap(() => ["click", "First", "Second"]),
    );
  } finally {
    await f.close();
  }
});

function queueMessage(
  runtime: Runtime,
  task: { runId?: string; conversationId?: string },
  text: string,
  draft: RunningMessageDraft = { text },
) {
  const command = {
    type: "conversation.message.queue" as const,
    conversationId: task.conversationId!,
    afterRunId: task.runId!,
    commandId: randomUUID(),
    text,
    draft,
  };
  return { command, saved: runtime.command(command) };
}

function routeMessage(
  runtime: Runtime,
  runId: string,
  inputId: string,
  action: "join" | "requeue" | "cancel" | "start",
) {
  return runtime.command({
    type: "conversation.message.route",
    runId,
    inputId,
    action,
    commandId: randomUUID(),
  });
}

function counterWindow(firstClick?: Promise<void>) {
  const window = {
    id: "counter-window",
    pid: 71,
    instance: "counter-process",
    application: "Counter",
    title: "Counter",
    bounds: { x: 0, y: 0, width: 300, height: 200 },
  };
  const elements = ["First", "Second"].map((name, index) => ({
    path: [index],
    name,
    role: "AXButton",
    press: true,
    editable: false,
    bounds: { x: 25 + index * 50, y: 15, width: 30, height: 20 },
  }));
  const clicks: string[] = [];
  const driver: ComputerDriver = {
    platform: "darwin",
    async call<T>(request: NativeComputerRequest) {
      switch (request.operation) {
        case "permissions":
          return { screen: true, input: true } as T;
        case "list":
          return [window] as T;
        case "observe":
          return { window, elements } as T;
        case "state":
          return { focused: true, pointerVisible: true } as T;
        case "act":
          clicks.push(request.element!.name);
          if (clicks.length === 1) await firstClick;
          return { point: { x: request.element!.bounds!.x, y: 20 } } as T;
        default:
          assert.fail(`Unexpected native request ${request.operation}`);
      }
    },
    close() {},
  };
  return { window, driver, clicks };
}

async function beginCounter(
  f: Awaited<ReturnType<typeof setup>>,
  tool: AgentToolId,
  windowId: string,
) {
  const cli = f.fixtures[tool];
  const task = await f.runtime.command({
    type: "conversation.start",
    toolId: tool,
    projectId: f.projectId,
    text: "Alternate the two buttons in the owned counter",
    commandId: randomUUID(),
  });
  const runId = task.runId!;
  const run = () => f.store.run(runId);
  await until(() => !!run().turnId);
  const threadId = run().threadId!;
  const turn = run().turnId!;
  const call = async (args: object, turnId = run().turnId) => {
    const id = randomUUID();
    cli.emit("request", {
      id,
      method: "item/tool/call",
      params: {
        threadId,
        turnId,
        tool: "selfme_computer",
        callId: id,
        arguments: args,
      },
    });
    await until(() => cli.responses.has(id));
    const reply = cli.responses.get(id) as {
      error?: string;
      success?: boolean;
      contentItems?: Array<{ text: string }>;
    };
    return reply.contentItems ? JSON.parse(reply.contentItems[0].text) : reply;
  };
  const open = (application = "Counter") =>
    call({ operation: "open", application, access: "control" });
  const opening = open();
  void opening.catch(() => {});
  await until(() => f.runtime.computerUse?.view().session?.state === "confirm");
  const session = f.runtime.computerUse!.view().session!;
  await f.runtime.command({
    type: "computer.session.control",
    runId,
    action: "allow",
    sessionId: session.id,
    revision: session.revision,
    windowId,
  });
  assert.equal((await opening).sessionId, session.id);
  const observe = (sessionId = session.id) =>
    call({ operation: "observe", sessionId, screenshot: false });
  const source = await observe();
  const repeat = (
    refs: string[],
    count: number,
    observationId = source.observationId,
    sessionId = session.id,
  ) =>
    call({
      operation: "repeat",
      sessionId,
      observationId,
      repeat: { refs, count, intervalMs: 250 },
    });
  return {
    task,
    runId,
    run,
    cli,
    threadId,
    turn,
    sessionId: session.id,
    call,
    open,
    observe,
    source,
    repeat,
  };
}

test("joining an active timed click drains the current press and replans once in the same task for every CLI", async () => {
  for (const tool of AGENT_TOOL_IDS) {
    const gate = Promise.withResolvers<void>();
    const counter = counterWindow(gate.promise);
    const f = await setup(counter.driver);
    try {
      const job = await beginCounter(f, tool, counter.window.id);
      job.cli.dropSessionOnInterrupt = tool !== "codex";
      const original = job.repeat(["control-1", "control-2"], 3);
      void original.catch(() => {});
      await until(() => counter.clicks.length === 1);
      const independent = queueMessage(
        f.runtime,
        job.task,
        "Independent next task",
      );
      await independent.saved;
      assert.equal(f.runtime.computerUse!.view().session?.state, "active");

      const correction = queueMessage(
        f.runtime,
        job.task,
        "Press only Second for the remaining clicks",
      );
      await correction.saved;
      await routeMessage(
        f.runtime,
        job.runId,
        correction.command.commandId,
        "join",
      );
      const linked = f.store.input(correction.command.commandId)!;
      assert.equal(linked.delivery, "queued");
      assert.ok(linked.computerRepeatItemId);
      assert.equal(
        f.store.pendingRunningMessage(correction.command.commandId),
        null,
      );
      assert.equal(
        job.cli.calls.filter(({ method }) => method === "turn/interrupt")
          .length,
        0,
      );
      assert.ok(
        (
          await job.call(
            { operation: "observe", sessionId: job.sessionId },
            job.turn,
          )
        ).error,
      );

      if (tool === "minimax") {
        const second = queueMessage(
          f.runtime,
          job.task,
          "Keep the same interval",
        );
        await second.saved;
        await routeMessage(
          f.runtime,
          job.runId,
          second.command.commandId,
          "join",
        );
        const old = job.cli.turns.get(job.threadId)!;
        old.status = "completed";
        job.cli.emit("notification", {
          method: "turn/completed",
          params: { threadId: job.threadId, turn: old },
        });
        assert.equal(
          job.cli.calls.filter(({ method }) => method === "turn/start").length,
          1,
        );
      }
      gate.resolve();
      const stopped = await original;
      assert.equal(stopped.code, "work_stopped");
      assert.equal(stopped.repeat.completed, 1);
      await until(() => !!job.run().turnId && job.run().turnId !== job.turn);
      const starts = job.cli.calls.filter(
        ({ method }) => method === "turn/start",
      );
      assert.equal(starts.length, 2);
      const prompt = starts[1].p.input[0].text;
      assert.match(prompt, /Press only Second/);
      assert.match(prompt, /computerAdjustment/);
      assert.match(prompt, /"remaining"\s*:\s*2/);
      assert.doesNotMatch(prompt, /Independent next task/);
      if (tool === "minimax") assert.match(prompt, /Keep the same interval/);
      assert.equal(
        job.cli.calls.some(({ method }) => method === "turn/steer"),
        false,
      );
      assert.equal(
        job.cli.calls.filter(({ method }) => method === "turn/interrupt")
          .length,
        tool === "minimax" ? 0 : 1,
      );
      assert.equal(
        job.cli.calls.filter(({ method }) => method === "thread/resume").length,
        tool === "minimax" ? 0 : 1,
      );
      assert.equal(
        f.store.item(job.runId, linked.computerRepeatItemId).status,
        "interrupted",
      );
      assert.deepEqual(counter.clicks, ["First"]);

      const rebound = await job.open(
        tool === "minimax" ? "Counter Alias" : "Counter",
      );
      assert.notEqual(rebound.sessionId, job.sessionId);
      assert.equal(f.runtime.computerUse!.view().session?.state, "active");
      assert.equal(
        (
          await job.repeat(
            ["control-2"],
            2,
            job.source.observationId,
            rebound.sessionId,
          )
        ).code,
        "stale_observation",
      );
      const current = await job.observe(rebound.sessionId);
      await job.repeat(
        ["control-2"],
        2,
        current.observationId,
        rebound.sessionId,
      );
      assert.deepEqual(counter.clicks, ["First", "Second", "Second"]);
      const final = await job.observe(rebound.sessionId);
      const missing = await job.call({
        operation: "close",
        sessionId: rebound.sessionId,
      });
      assert.equal(missing.closed, false);
      assert.equal(missing.observationId, final.observationId);
      const stale = await job.call({
        operation: "close",
        sessionId: rebound.sessionId,
        observationId: job.source.observationId,
      });
      assert.equal(stale.closed, false);
      assert.equal(
        (
          await job.call({
            operation: "close",
            sessionId: rebound.sessionId,
            observationId: final.observationId,
          })
        ).verified,
        true,
      );
      assert.equal(
        f.store.input(correction.command.commandId)?.delivery,
        "delivered",
      );
      assert.equal(
        f.store.pendingRunningMessage(independent.command.commandId)?.state,
        "queued",
      );
    } finally {
      gate.resolve();
      await f.close();
    }
  }
});

test("a correction made after the final click is delivered with zero remaining clicks", async () => {
  const counter = counterWindow();
  const f = await setup(counter.driver);
  try {
    const job = await beginCounter(f, "minimax", counter.window.id);
    job.cli.dropSessionOnInterrupt = true;
    assert.equal(
      (await job.repeat(["control-1", "control-2"], 2)).repeat.completed,
      2,
    );
    const final = await job.observe();
    await job.call({
      operation: "close",
      sessionId: job.sessionId,
      observationId: final.observationId,
    });
    const late = queueMessage(
      f.runtime,
      job.task,
      "Only press First for the rest of the clicks",
    );
    await late.saved;
    await routeMessage(f.runtime, job.runId, late.command.commandId, "join");
    await until(
      () => f.store.input(late.command.commandId)?.delivery === "delivered",
    );
    const dispatch = job.cli.calls
      .filter(({ method }) => method === "turn/start")
      .at(-1)!;
    const prompt = dispatch.p.input[0].text;
    assert.match(prompt, /"remaining"\s*:\s*0/);
    assert.match(prompt, /指令到达时这一组已经点完/);
    assert.deepEqual(counter.clicks, ["First", "Second"]);
  } finally {
    await f.close();
  }
});

test("a click whose native receipt was lost stays unverified in the adjusted turn", async () => {
  const gate = Promise.withResolvers<void>();
  const counter = counterWindow(gate.promise);
  const f = await setup(counter.driver);
  try {
    const job = await beginCounter(f, "minimax", counter.window.id);
    const original = job.repeat(["control-1"], 3);
    void original.catch(() => {});
    await until(() => counter.clicks.length === 1);
    const correction = queueMessage(
      f.runtime,
      job.task,
      "Press Second from now on",
    );
    await correction.saved;
    await routeMessage(
      f.runtime,
      job.runId,
      correction.command.commandId,
      "join",
    );
    gate.reject(Error("The native response was lost"));
    const stopped = await original;
    assert.equal(stopped.repeat.completed, 0);
    assert.equal(stopped.repeat.lastClickUncertain, true);
    await until(
      () =>
        f.store.input(correction.command.commandId)?.delivery === "delivered",
    );
    const prompt = job.cli.calls
      .filter(({ method }) => method === "turn/start")
      .at(-1)!.p.input[0].text;
    assert.match(prompt, /"lastClickUncertain"\s*:\s*true/);
    assert.match(prompt, /核对实际状态后再决定余下次数/);
    assert.deepEqual(counter.clicks, ["First"]);
  } finally {
    gate.resolve();
    await f.close();
  }
});

function referencedRequest(text: string, id: string) {
  const token = "〔验收记录〕";
  const content = text + " " + token;
  return {
    text: content,
    references: [
      {
        start: content.indexOf(token),
        end: content.length,
        source: {
          kind: "message" as const,
          id,
          label: "验收记录",
          excerpt: "fixture-evidence:" + id,
        },
      },
    ],
  };
}

for (const tool of AGENT_TOOL_IDS) {
  test(`${tool} queues independent tasks, takes a confirmed correction, and withdraws unsent drafts`, async () => {
    const f = await setup();
    const cli = f.fixtures[tool];
    const starts = () =>
      cli.calls.filter((call) => call.method === "turn/start");
    try {
      const task = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        ...referencedRequest("Original requested task", "initial-subject"),
        commandId: randomUUID(),
      });
      const runId = task.runId!;
      await until(() => !!f.store.run(runId).turnId);
      const threadId = f.store.run(runId).threadId!;

      assert.match(
        starts()[0].p.input[0].text,
        /fixture-evidence:initial-subject/,
      );
      const nextDraft = referencedRequest(
        "INDEPENDENT_FIRST_51",
        "next-subject",
      );
      const first = queueMessage(f.runtime, task, nextDraft.text, nextDraft);
      const second = queueMessage(f.runtime, task, "INDEPENDENT_SECOND_52");
      const correctionDraft = referencedRequest(
        "CORRECT_CURRENT_53",
        "adjustment-subject",
      );
      const correction = queueMessage(
        f.runtime,
        task,
        correctionDraft.text,
        correctionDraft,
      );
      const draft = {
        text: "  WITHDRAW_THIS_54\n",
        attachments: ["/local/file with whitespace "],
      };
      const withdrawn = queueMessage(
        f.runtime,
        task,
        "WITHDRAW_THIS_54 and attachment",
        draft,
      );
      const receipts = await Promise.all([
        first.saved,
        second.saved,
        correction.saved,
        withdrawn.saved,
      ]);
      assert.equal(f.store.inputs(runId).length, 1);
      assert.equal(
        receipts
          .at(-1)!
          .snapshot.runs.find((run) => run.id === runId)!
          .inputs.at(-1)?.runningMessageState,
        "queued",
      );
      await f.runtime.command(withdrawn.command);
      assert.equal(f.store.pendingRunningMessages(runId).length, 4);
      await f.runtime.command({
        type: "conversation.bookmark",
        conversationId: task.conversationId!,
        inputId: withdrawn.command.commandId,
        bookmarked: true,
        commandId: randomUUID(),
      });
      assert.deepEqual(
        f.store.conversation(task.conversationId!).bookmarkedInputIds,
        [withdrawn.command.commandId],
      );
      const cancelled = await routeMessage(
        f.runtime,
        runId,
        withdrawn.command.commandId,
        "cancel",
      );
      assert.deepEqual(cancelled.cancelledDraft, draft);
      assert.equal(
        f.store.conversation(task.conversationId!).bookmarkedInputIds,
        undefined,
      );
      assert.ok(
        !cancelled.snapshot.runs
          .flatMap((run) => run.inputs)
          .some((input) => input.id === withdrawn.command.commandId),
      );
      for (const query of [first.command.text, "WITHDRAW_THIS_54"])
        assert.equal(
          (
            await f.runtime.command({
              type: "search",
              filter: "content",
              query,
            })
          ).search?.total,
          0,
        );
      const duplicate = await f.runtime.command(withdrawn.command);
      assert.ok(
        !duplicate.snapshot.runs
          .flatMap((run) => run.inputs)
          .some((input) => input.id === withdrawn.command.commandId),
      );

      await routeMessage(
        f.runtime,
        runId,
        correction.command.commandId,
        "join",
      );
      const acknowledgedLive = [
        "codex",
        "antigravity",
        "grok",
        "minimax",
        "dsh",
      ].includes(tool);
      if (acknowledgedLive) {
        await until(
          () =>
            f.store.input(correction.command.commandId)?.delivery ===
            "delivered",
        );
        const dispatch = cli.calls.find(
          (call) => call.method === "turn/steer",
        )!;
        assert.match(JSON.stringify(dispatch.p.input), /CORRECT_CURRENT_53/);
        assert.match(
          dispatch.p.input[0].text,
          /fixture-evidence:adjustment-subject/,
        );
        assert.doesNotMatch(
          dispatch.p.input[0].text,
          /fixture-evidence:next-subject/,
        );
        assert.doesNotMatch(
          JSON.stringify(dispatch.p.input),
          /INDEPENDENT_|WITHDRAW_THIS/,
        );
      } else {
        assert.equal(
          f.store.pendingRunningMessage(correction.command.commandId)?.state,
          "adjustment-waiting",
        );
        assert.ok(!f.store.input(correction.command.commandId));
        await cli.finish(threadId, "First native turn ended");
        await until(
          () =>
            f.store.input(correction.command.commandId)?.delivery ===
            "delivered",
        );
        assert.equal(
          f.store.runsByConversation(task.conversationId!).length,
          1,
        );
        assert.match(
          JSON.stringify(starts().at(-1)?.p.input),
          /CORRECT_CURRENT_53/,
        );
        assert.ok(!cli.calls.some((call) => call.method === "turn/steer"));
      }
      assert.equal(
        f.store.input(correction.command.commandId)?.runningMessageState,
        "adjustment-delivered",
      );
      await cli.finish(
        threadId,
        "One more step in the same task",
        2,
        "Check current work first",
      );
      const previousTurn = f.store.run(runId).turnId;
      await until(
        () =>
          f.store.run(runId).turnId !== previousTurn &&
          !!f.store.run(runId).turnId,
      );
      assert.equal(f.store.runsByConversation(task.conversationId!).length, 1);
      assert.ok(
        starts().every(
          (call) =>
            !/INDEPENDENT_|WITHDRAW_THIS/.test(JSON.stringify(call.p.input)),
        ),
      );

      await cli.finish(threadId, "Original task complete", 2);
      await until(
        () =>
          !!f.store.input(first.command.commandId) &&
          f.store.input(first.command.commandId)?.delivery === "delivered",
      );
      const next = f.store.run(f.store.input(first.command.commandId)!.runId);
      assert.notEqual(next.id, runId);
      assert.equal(next.goal, first.command.text);
      assert.deepEqual(
        f.store.input(first.command.commandId)?.references,
        nextDraft.references,
      );
      assert.match(
        starts().at(-1)!.p.input[0].text,
        /fixture-evidence:next-subject/,
      );
      assert.equal(
        f.store.pendingRunningMessage(second.command.commandId)?.afterRunId,
        next.id,
      );
      assert.doesNotMatch(
        JSON.stringify(starts().at(-1)?.p.input),
        /INDEPENDENT_SECOND|WITHDRAW_THIS/,
      );
      await cli.finish(next.threadId!, "First queued task complete");
      await until(
        () => f.store.input(second.command.commandId)?.delivery === "delivered",
      );
      const last = f.store.run(f.store.input(second.command.commandId)!.runId);
      assert.notEqual(last.id, next.id);
      assert.equal(last.goal, second.command.text);
      assert.ok(!f.store.input(withdrawn.command.commandId));
    } finally {
      await f.close();
    }
  });
}

test("resuming a paused task picks up its adjustment and leaves independent messages in the queue", async () => {
  const f = await setup();
  try {
    const task = await f.runtime.command({
      type: "conversation.start",
      toolId: "codex",
      projectId: f.projectId,
      text: "Pause this task",
      commandId: randomUUID(),
    });
    const runId = task.runId!;
    await until(() => !!f.store.run(runId).turnId);
    const next = queueMessage(f.runtime, task, "PAUSED_NEXT_56");
    const correction = queueMessage(f.runtime, task, "PAUSED_ADJUSTMENT_57");
    await Promise.all([next.saved, correction.saved]);
    await f.runtime.command({
      type: "run.pause",
      runId,
      commandId: randomUUID(),
    });
    await until(() => f.store.run(runId).status === "paused");
    await routeMessage(f.runtime, runId, correction.command.commandId, "join");
    await routeMessage(
      f.runtime,
      runId,
      correction.command.commandId,
      "requeue",
    );
    assert.equal(
      f.store.pendingRunningMessage(correction.command.commandId)?.state,
      "queued",
    );
    await routeMessage(f.runtime, runId, correction.command.commandId, "join");
    assert.equal(f.store.run(runId).status, "paused");
    assert.equal(f.store.inputs(runId).length, 1);
    await f.runtime.command({
      type: "run.resume",
      runId,
      commandId: randomUUID(),
    });
    await until(
      () =>
        f.store.input(correction.command.commandId)?.delivery === "delivered",
    );
    const dispatch = f.codex.calls
      .filter((call) => call.method === "turn/start")
      .at(-1)!;
    assert.match(JSON.stringify(dispatch.p.input), /PAUSED_ADJUSTMENT_57/);
    assert.doesNotMatch(JSON.stringify(dispatch.p.input), /PAUSED_NEXT_56/);
    assert.equal(
      f.store.pendingRunningMessage(next.command.commandId)?.afterRunId,
      runId,
    );
    assert.equal(f.store.runsByConversation(task.conversationId!).length, 1);
  } finally {
    await f.close();
  }
});

for (const tool of AGENT_TOOL_IDS) {
  test(`${tool}: sending while paused resumes once and keeps the new messages queued`, async () => {
    const f = await setup();
    try {
      const task = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: "Finish the original work.",
        commandId: randomUUID(),
      });
      const runId = task.runId!;
      await until(() => !!f.store.run(runId).turnId);
      const { turnId } = f.store.run(runId);
      await f.runtime.command({
        type: "run.pause",
        runId,
        commandId: randomUUID(),
      });
      await until(() => f.store.run(runId).status === "paused");
      const first = queueMessage(f.runtime, task, "FIRST_QUEUED_ON_RESUME");
      const second = queueMessage(f.runtime, task, "SECOND_QUEUED_ON_RESUME");
      await Promise.all([
        first.saved,
        second.saved,
        f.runtime.command(first.command),
      ]);
      await until(() => {
        const run = f.store.run(runId);
        return (
          run.status === "running" && !!run.turnId && run.turnId !== turnId
        );
      });
      const cli = f.fixtures[tool];
      const starts = cli.calls.filter((call) => call.method === "turn/start");
      assert.equal(starts.length, 2);
      assert.doesNotMatch(
        JSON.stringify(starts[1].p.input),
        /QUEUED_ON_RESUME/,
      );
      const waiting = f.store.pendingRunningMessages(runId);
      assert.deepEqual(
        new Set(waiting.map((message) => message.id)),
        new Set([first.command.commandId, second.command.commandId]),
      );
      assert.ok(waiting.every((message) => message.state === "queued"));
      await cli.finish(f.store.run(runId).threadId!, "Original work finished");
      await until(() => f.store.input(waiting[0].id)?.delivery === "delivered");
      const nextRun = f.store.run(f.store.input(waiting[0].id)!.runId);
      assert.notEqual(nextRun.id, runId);
      assert.equal(nextRun.goal, waiting[0].text);
      assert.equal(
        f.store.pendingRunningMessage(waiting[1].id)?.afterRunId,
        nextRun.id,
      );
    } finally {
      await f.close();
    }
  });
}

test("a paused send respects lock and Antigravity workspace consent before accepting the message", async () => {
  const f = await setup();
  try {
    const task = await f.runtime.command({
      type: "conversation.start",
      toolId: "antigravity",
      projectId: f.projectId,
      text: "Finish the original work.",
      commandId: randomUUID(),
    });
    const runId = task.runId!;
    await until(() => !!f.store.run(runId).turnId);
    await f.runtime.setScreenWorkState({ locked: true, pauseTasks: true });
    await until(() => f.store.run(runId).status === "paused");
    f.fixtures.antigravity.workspaceRequiresConsent = true;
    const queued = queueMessage(f.runtime, task, "AFTER_TRUST_71");
    await assert.rejects(queued.saved, { message: TASK_REQUIRES_UNLOCK });
    assert.equal(f.store.pendingRunningMessages(runId).length, 0);
    await f.runtime.setScreenWorkState({ locked: false, pauseTasks: false });
    const request = await f.runtime.command(queued.command);
    assert.ok(request.workspaceTrust);
    assert.equal(f.store.run(runId).status, "paused");
    assert.equal(f.store.pendingRunningMessages(runId).length, 0);
    const cancelled = await f.runtime.command({
      type: "workspace.trust.respond",
      requestId: request.workspaceTrust.id,
      accept: false,
    });
    assert.equal(cancelled.workspaceCancelled, true);
    assert.equal(f.store.pendingRunningMessages(runId).length, 0);
    const retried = await f.runtime.command(queued.command);
    assert.ok(retried.workspaceTrust);
    const accepted = await f.runtime.command({
      type: "workspace.trust.respond",
      requestId: retried.workspaceTrust.id,
      accept: true,
    });
    assert.equal(accepted.runId, runId);
    assert.equal(f.store.run(runId).pausedForScreenLock, undefined);
    assert.equal(
      f.store.pendingRunningMessage(queued.command.commandId)?.state,
      "queued",
    );
    await until(() => f.store.run(runId).status === "running");
  } finally {
    await f.close();
  }
});

test("an unconfirmed interjection is never sent again or injected into later prompts", async () => {
  const f = await setup();
  try {
    const task = await f.runtime.command({
      type: "conversation.start",
      toolId: "grok",
      projectId: f.projectId,
      text: "Wait for a receipt",
      commandId: randomUUID(),
    });
    const runId = task.runId!;
    await until(() => !!f.store.run(runId).turnId);
    const cli = f.fixtures.grok;
    cli.steerFailure = new UncertainCodexRequest("No acknowledgement");
    const correction = queueMessage(f.runtime, task, "UNKNOWN_DELIVERY_58");
    await correction.saved;
    await routeMessage(f.runtime, runId, correction.command.commandId, "join");
    await until(
      () =>
        f.store.pendingRunningMessage(correction.command.commandId)?.state ===
        "adjustment-unconfirmed",
    );
    const previousTurn = f.store.run(runId).turnId;
    await cli.finish(
      f.store.run(runId).threadId!,
      "Take another step",
      1,
      "Continue original task",
    );
    await until(
      () =>
        f.store.run(runId).turnId !== previousTurn &&
        !!f.store.run(runId).turnId,
    );
    assert.equal(
      cli.calls.filter((call) => call.method === "turn/steer").length,
      1,
    );
    assert.ok(
      cli.calls
        .filter((call) => call.method === "turn/start")
        .every(
          (call) =>
            !JSON.stringify(call.p.input).includes(correction.command.text),
        ),
    );
    assert.ok(!f.store.input(correction.command.commandId));
  } finally {
    await f.close();
  }
});

test("an approval arriving during delivery remains open and still requires its own decision", async () => {
  const f = await setup();
  const receipt = Promise.withResolvers<void>();
  try {
    const task = await f.runtime.command({
      type: "conversation.start",
      toolId: "codex",
      projectId: f.projectId,
      text: "Work with approval",
      commandId: randomUUID(),
    });
    const runId = task.runId!;
    await until(() => !!f.store.run(runId).turnId);
    f.codex.waitForSteerReceipt = receipt.promise;
    const correction = queueMessage(
      f.runtime,
      task,
      "Clarify output formatting",
    );
    await correction.saved;
    await routeMessage(f.runtime, runId, correction.command.commandId, "join");
    const current = f.store.run(runId);
    const approvalId = randomUUID();
    f.codex.emit("request", {
      id: approvalId,
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: current.threadId,
        turnId: current.turnId,
        itemId: randomUUID(),
        command: "echo approval",
        cwd: current.cwd,
      },
    });
    await until(() => f.store.run(runId).prompts.length === 1);
    receipt.resolve();
    await until(
      () =>
        f.store.input(correction.command.commandId)?.delivery === "delivered",
    );
    assert.ok(!f.codex.responses.has(approvalId));
    const [approval] = f.store.run(runId).prompts;
    await f.runtime.command({
      type: "prompt.answer",
      runId,
      promptId: approval.id,
      decision: "decline",
      commandId: randomUUID(),
    });
    assert.deepEqual(f.codex.responses.get(approvalId), {
      decision: "decline",
    });
  } finally {
    receipt.resolve();
    await f.close();
  }
});

test("ending a paused task keeps its history and holds independent messages across every CLI", async () => {
  const f = await setup();
  let reopened: Runtime | undefined;
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const task = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: "Read the original task for background",
        commandId: randomUUID(),
      });
      const runId = task.runId!;
      const conversationId = task.conversationId!;
      await until(() => !!f.store.run(runId).turnId);
      const oldThread = f.store.run(runId).threadId!;
      const end = { type: "run.end", runId, commandId: randomUUID() } as const;
      await assert.rejects(f.runtime.command(end), /先暂停/);
      const held = queueMessage(
        f.runtime,
        task,
        "Keep this separate task on hold",
      );
      const chosen = queueMessage(
        f.runtime,
        task,
        "Start this separate task manually",
      );
      const adjustment = queueMessage(
        f.runtime,
        task,
        "Discard this undelivered adjustment",
      );
      await Promise.all([held.saved, chosen.saved, adjustment.saved]);
      await f.runtime.command({
        type: "run.pause",
        runId,
        commandId: randomUUID(),
      });
      await until(() => f.store.run(runId).status === "paused");
      await routeMessage(
        f.runtime,
        runId,
        adjustment.command.commandId,
        "join",
      );
      await f.runtime.command(end);
      await f.runtime.command(end);
      assert.equal(f.store.run(runId).status, "ended");
      assert.equal(f.store.run(runId).threadId, oldThread);
      assert.equal(f.store.conversation(conversationId).threadId, null);
      assert.equal(
        f.store.conversationCompletions()[conversationId],
        undefined,
      );
      assert.equal(
        f.store.input(adjustment.command.commandId)?.runningMessageState,
        "adjustment-ended",
      );
      assert.equal(
        f.store.pendingRunningMessage(adjustment.command.commandId),
        null,
      );
      for (const item of [held, chosen])
        assert.equal(
          f.store.pendingRunningMessage(item.command.commandId)?.state,
          "queue-blocked",
        );
      await assert.rejects(
        f.runtime.command({
          type: "run.resume",
          runId,
          commandId: randomUUID(),
        }),
        /任务已结束/,
      );

      const next = await f.runtime.command({
        type: "conversation.message",
        conversationId,
        text: "Start an unrelated task in this conversation",
        commandId: randomUUID(),
      });
      assert.notEqual(next.runId, runId);
      const nextRun = () => f.store.run(next.runId!);
      await until(() => !!nextRun().turnId);
      assert.notEqual(nextRun().threadId, oldThread);
      const prompt = JSON.stringify(
        cli.calls.findLast((call) => call.method === "turn/start")?.p,
      );
      assert.match(prompt, /Read the original task for background/);
      assert.doesNotMatch(
        prompt,
        /Discard this undelivered adjustment|Start this separate task manually/,
      );
      await assert.rejects(
        routeMessage(f.runtime, runId, chosen.command.commandId, "start"),
        /任务或对话设置已变化/,
      );
      await cli.finish(nextRun().threadId!, "Finished the new task");
      await until(() => nextRun().status === "completed");
      const manual = await routeMessage(
        f.runtime,
        runId,
        chosen.command.commandId,
        "start",
      );
      assert.equal(f.store.run(manual.runId!).goal, chosen.command.text);
      const manualRun = () => f.store.run(manual.runId!);
      await until(() => !!manualRun().turnId);
      await cli.finish(manualRun().threadId!, "Finished the chosen message");
      await until(() => manualRun().status === "completed");
      assert.equal(f.store.run(runId).status, "ended");
      assert.equal(
        f.store.pendingRunningMessage(held.command.commandId)?.state,
        "queue-blocked",
      );
      assert.equal(f.store.runsByConversation(conversationId).length, 3);
    }
    await f.runtime.close();
    const store = new Store(path.join(f.root, "data", "selfme.sqlite"));
    reopened = new Runtime(store, f.options);
    const ended = store.runs().filter((run) => run.status === "ended");
    assert.equal(ended.length, AGENT_TOOL_IDS.length);
    for (const task of ended)
      assert.equal(
        store.pendingRunningMessages(task.id)[0]?.state,
        "queue-blocked",
      );
  } finally {
    await reopened?.close();
    await f.close();
  }
});

test("reopening a finished task keeps its queued successor dormant until an explicit start", async () => {
  const f = await setup();
  let reopened: Runtime | undefined;
  try {
    const task = await f.runtime.command({
      type: "conversation.start",
      toolId: "codex",
      projectId: f.projectId,
      text: "Work before app exit",
      commandId: randomUUID(),
    });
    const runId = task.runId!;
    await until(() => !!f.store.run(runId).turnId);
    const select = (tool: AgentToolId) =>
      f.runtime.command({
        type: "conversation.role-tool",
        conversationId: task.conversationId,
        roleId: "assistant",
        tool,
      });
    await f.runtime.connect("claude");
    await select("claude");
    const next = queueMessage(f.runtime, task, "Relaunch queued task once");
    await next.saved;
    await select("codex");
    // Persist the exact boundary between finishing the owner and launching the queue.
    f.store.putRun({ ...f.store.run(runId), status: "completed" });
    await f.runtime.close();
    const store = new Store(path.join(f.root, "data", "selfme.sqlite"));
    reopened = new Runtime(store, f.options);
    assert.equal(
      store.pendingRunningMessage(next.command.commandId)?.state,
      "queue-blocked",
    );
    assert.equal(store.runsByConversation(task.conversationId!).length, 1);
    const started = await routeMessage(
      reopened,
      runId,
      next.command.commandId,
      "start",
    );
    await until(
      () => store.input(next.command.commandId)?.delivery === "delivered",
    );
    assert.notEqual(started.runId, runId);
    assert.equal(store.run(started.runId!).toolId, "claude");
    assert.equal(
      store.conversation(task.conversationId!).toolOverride,
      "codex",
    );
    assert.equal(store.run(started.runId!).goal, next.command.text);
    assert.equal(store.runsByConversation(task.conversationId!).length, 2);
  } finally {
    await reopened?.close();
    await f.close();
  }
});

test("the shared approval policy follows a role tool switch while native sessions, receipts and model settings stay isolated", async () => {
  const f = await setup();
  try {
    const a = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      text: "Discuss the existing project",
      commandId: randomUUID(),
    });
    await until(
      () => !!f.runtime.snapshot().runs.find((r) => r.id === a.runId)?.turnId,
    );
    let run = f.runtime.snapshot().runs.find((r) => r.id === a.runId)!;
    const codexId = run.threadId!;
    await assert.rejects(
      f.runtime.command({
        type: "tool.select",
        id: "claude",
        conversationId: a.conversationId,
      }),
      /仍在工作/,
    );
    assert.equal(f.claude.calls.length, 0);
    await f.codex.finish(codexId, "The initial direction is local-only.");
    await until(
      () =>
        f.runtime.snapshot().runs.find((r) => r.id === a.runId)?.status ===
        "completed",
    );
    await f.runtime.command({
      type: "permissions.select",
      conversationId: a.conversationId,
      mode: "full-access",
      confirmed: true,
      commandId: randomUUID(),
    });
    await f.runtime.command({
      type: "tool.select",
      id: "claude",
      conversationId: a.conversationId,
    });
    let c = f.store.conversation(a.conversationId!);
    assert.equal(c.threadId, null);
    assert.equal(c.toolId, "claude");
    assert.equal(
      c.permissions,
      undefined,
      "The old native receipt must not be reused for another CLI",
    );
    const b = await f.runtime.command({
      type: "conversation.message",
      conversationId: a.conversationId!,
      text: "Continue the discussion in the selected tool",
      commandId: randomUUID(),
    });
    await until(
      () => !!f.runtime.snapshot().runs.find((r) => r.id === b.runId)?.turnId,
    );
    run = f.runtime.snapshot().runs.find((r) => r.id === b.runId)!;
    const claudeId = run.threadId!;
    assert.ok(claudeId.startsWith("claude:"));
    assert.equal(run.permissionSnapshot!.selection, "full-access");
    assert.equal(
      run.permissionSnapshot!.policy.nativeMode,
      "bypassPermissions",
    );
    assert.equal(c.approvalPolicy?.selection, "full-access");
    const dispatched = f.claude.calls.find((v) => v.method === "turn/start")!;
    assert.match(
      JSON.stringify(dispatched.p),
      /The initial direction is local-only/,
    );
    assert.equal(run.configuration!.tool, "claude");
    await f.claude.finish(claudeId, "The local-only direction is retained.");
    await until(
      () =>
        f.runtime.snapshot().runs.find((r) => r.id === b.runId)?.status ===
        "completed",
    );
    await f.runtime.command({
      type: "tool.select",
      id: "codex",
      conversationId: a.conversationId,
    });
    c = f.store.conversation(a.conversationId!);
    assert.equal(c.threadId, codexId);
    assert.equal(c.permissions?.selection, "full-access");
    assert.deepEqual(c.nativeSessions, { codex: codexId, claude: claudeId });
    assert.equal(f.runtime.snapshot().selectedTool, "codex");
    const returned = await f.runtime.command({
      type: "conversation.message",
      conversationId: a.conversationId!,
      text: "Use the direction from the intervening tool",
      commandId: randomUUID(),
    });
    await until(() => !!f.store.run(returned.runId!).turnId);
    const returnPayload = f.codex.calls
      .filter((v) => v.method === "turn/start")
      .at(-1)!.p.input[0].text as string;
    const publicHistory = JSON.parse(
      returnPayload.slice(returnPayload.indexOf("{")),
    ).conversationHistory;
    assert.ok(
      publicHistory.messages.some(
        (m: { text: string; toolId: string }) =>
          m.toolId === "claude" &&
          m.text === "The local-only direction is retained.",
      ),
    );
    assert.equal(f.store.run(returned.runId!).threadId, codexId);
    await f.codex.finish(
      codexId,
      "The direction from Claude is retained on return.",
    );
    await until(() => f.store.run(returned.runId!).status === "completed");
    const settings = f.runtime.snapshot().toolSettings!;
    assert.equal(settings.codex.effective?.model, "codex-model");
    assert.equal(settings.claude.effective?.model, "claude-model");
    await f.runtime.command({
      type: "tool.select",
      id: "claude",
      conversationId: a.conversationId,
    });
    c = f.store.conversation(a.conversationId!);
    assert.equal(c.threadId, claudeId);
    assert.equal(c.permissions?.selection, "full-access");
  } finally {
    await f.close();
  }
});

test("each CLI owns its connection failure and reconciles on the same tool when the user retries", async () => {
  for (const tool of AGENT_TOOL_IDS) {
    const f = await setup();
    try {
      const otherTool = tool === "codex" ? "claude" : "codex";
      const client = f.fixtures[tool];
      const other = f.fixtures[otherTool];
      const otherRun = await f.runtime.command({
        type: "conversation.start",
        text: "Independent work",
        toolId: otherTool,
        commandId: randomUUID(),
      });
      const work = await f.runtime.command({
        type: "conversation.start",
        text: "Work bound to the selected tool",
        toolId: tool,
        commandId: randomUUID(),
      });
      const runId = work.runId!;
      await until(
        () =>
          !!f.store.run(runId).turnId && !!f.store.run(otherRun.runId!).turnId,
      );
      const threadId = f.store.run(runId).threadId;
      const otherCalls = other.calls.length;
      const previousCalls = client.calls.length;
      client.emit("disconnected", new Error(`${tool} connection failed`));
      assert.equal(f.store.run(runId).status, "recoverable", tool);
      assert.equal(f.store.run(runId).toolId, tool);
      assert.equal(f.store.conversation(work.conversationId!).toolId, tool);
      assert.equal(f.runtime.snapshot().tools![tool]!.status, "unavailable");
      assert.equal(other.closed, 0);
      assert.equal(f.store.run(otherRun.runId!).status, "running");
      assert.equal(f.runtime.snapshot().tools![otherTool]!.status, "ready");

      await f.runtime.command({
        type: "run.resume",
        runId,
        commandId: randomUUID(),
      });
      await until(() =>
        client.calls
          .slice(previousCalls)
          .some(
            (call) =>
              call.method === "thread/resume" && call.p.threadId === threadId,
          ),
      );
      assert.equal(f.store.run(runId).toolId, tool);
      assert.equal(
        other.calls.length,
        otherCalls,
        `Retry for ${tool} reached ${otherTool}`,
      );
    } finally {
      await f.close();
    }
  }
});

test("switching away from paused work cannot accidentally resume it with the other tool or its permissions", async () => {
  const f = await setup();
  try {
    const tuning = { effort: "low", speed: "fast" };
    const a = await f.runtime.command({
      type: "conversation.start",
      text: "Pause this work",
      toolId: "claude",
      tuningOverride: tuning,
      commandId: randomUUID(),
    });
    await until(
      () => !!f.runtime.snapshot().runs.find((r) => r.id === a.runId)?.turnId,
    );
    const initial = f.store.run(a.runId!);
    assert.deepEqual(initial.configuration?.requested, {
      model: "inherit",
      ...tuning,
    });
    assert.deepEqual(
      f.store.conversation(a.conversationId!).tuningOverride,
      tuning,
    );
    await f.runtime.command({
      type: "run.pause",
      runId: a.runId!,
      commandId: randomUUID(),
    });
    await until(
      () =>
        f.runtime.snapshot().runs.find((r) => r.id === a.runId)?.status ===
        "paused",
    );
    await f.runtime.command({
      type: "tool.select",
      id: "codex",
      conversationId: a.conversationId,
    });
    assert.equal(
      f.store.conversation(a.conversationId!).tuningOverride,
      undefined,
    );
    await assert.rejects(
      f.runtime.command({
        type: "run.resume",
        runId: a.runId!,
        commandId: randomUUID(),
      }),
      /先切换回/,
    );
    assert.equal(
      f.codex.calls.some((v) => v.method === "turn/start"),
      false,
    );
    await f.runtime.command({
      type: "tool.select",
      id: "claude",
      conversationId: a.conversationId,
    });
    await f.runtime.command({
      type: "run.resume",
      runId: a.runId!,
      commandId: randomUUID(),
    });
    await until(() => {
      const current = f.store.run(a.runId!);
      return (
        current.status === "running" &&
        !!current.turnId &&
        current.turnId !== initial.turnId
      );
    });
    assert.equal(f.store.conversation(a.conversationId!).toolId, "claude");
    assert.deepEqual(
      f.store.run(a.runId!).configuration,
      initial.configuration,
    );
    const starts = f.claude.calls.filter(
      (call) => call.method === "turn/start",
    );
    assert.equal(starts.length, 2);
    for (const { p } of starts) {
      assert.equal(p.effort, tuning.effort);
      assert.equal(p.serviceTier, tuning.speed);
    }
  } finally {
    await f.close();
  }
});

test("an explicitly resumed discussion can finish the original delivered request exactly once", async () => {
  const f = await setup();
  try {
    const client = f.fixtures.kimi;
    const source = {
      text: "帮我记个事，后边要做个测试",
      commandId: randomUUID(),
    };
    const result = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      toolId: "kimi",
      ...source,
    });
    const runId = result.runId!;
    const run = () => f.store.run(runId);
    await until(() => !!run().turnId);
    const firstTurn = run().turnId;
    await f.runtime.command({
      type: "run.pause",
      runId,
      commandId: randomUUID(),
    });
    await until(() => run().status === "paused");
    assert.equal(f.store.input(source.commandId)?.delivery, "delivered");
    await f.runtime.command({
      type: "run.resume",
      runId,
      commandId: randomUUID(),
    });
    await until(() => !!run().turnId && run().turnId !== firstTurn);
    const start = client.calls.findLast((call) => call.method === "turn/start");
    assert.ok(start?.p.input[0].text.includes(source.commandId));
    const replyId = randomUUID();
    client.emit("request", {
      id: replyId,
      method: "item/tool/call",
      params: {
        threadId: run().threadId,
        turnId: run().turnId,
        tool: "selfme_discussions",
        itemId: replyId,
        arguments: {
          operation: "apply",
          inputId: source.commandId,
          plan: {
            mode: "discussion",
            quote: source.text,
            language: "zh-CN",
            actions: [{ action: "save", title: "后续测试" }],
          },
        },
      },
    });
    await until(() => client.responses.has(replyId));
    assert.equal(
      (client.responses.get(replyId) as { success: boolean }).success,
      true,
    );
    const threadId = run().threadId!;
    const turn = client.turns.get(threadId)!;
    turn.status = "completed";
    client.emit("notification", {
      method: "turn/completed",
      params: { threadId, turn },
    });
    await until(() => run().status === "completed");
    assert.equal(run().discussionOnly, true);
    assert.equal(
      f.store
        .discussionNotes()
        .filter((note) => note.source.inputId === source.commandId).length,
      1,
    );
  } finally {
    await f.close();
  }
});

test("all eight CLIs can offer project follow-up from current user input without authorizing work", async () => {
  const f = await setup();
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const inputId = randomUUID();
      const text =
        tool === "codex"
          ? "以后有交付就顺手给它过一遍。"
          : "Could you keep checking this whenever we ship an update?";
      const sent = await f.runtime.command({
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text,
        commandId: inputId,
      });
      const run = () => f.store.run(sent.runId!);
      await until(() => !!run().turnId);
      assert.ok(
        cli.calls.some((call) =>
          call.p.dynamicTools?.some(
            (item: { name: string }) =>
              item.name === EVOLUTION_INTENT_TOOL_NAME,
          ),
        ),
        tool,
      );
      assert.ok(
        cli.calls.some(
          (call) =>
            call.method === "turn/start" &&
            call.p.input[0].text.includes(inputId) &&
            call.p.input[0].text.includes("projectFollowUp"),
        ),
        tool,
      );
      async function invoke(quote: string, source = inputId) {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            itemId: id,
            tool: EVOLUTION_INTENT_TOOL_NAME,
            arguments: { kind: "request", inputId: source, quote },
          },
        });
        await until(() => cli.responses.has(id));
        return cli.responses.get(id) as { success: boolean };
      }
      assert.equal((await invoke("fabricated quotation")).success, false, tool);
      assert.equal((await invoke(text, randomUUID())).success, false, tool);
      assert.equal((await invoke(text)).success, true, tool);
      const first = f.store.project(f.projectId).evolutionIntent;
      assert.equal(first?.inputId, inputId, tool);
      assert.equal(first?.conversationId, sent.conversationId, tool);
      assert.equal(f.store.project(f.projectId).evolution, undefined, tool);
      assert.equal((await invoke(text)).success, true);
      assert.deepEqual(f.store.project(f.projectId).evolutionIntent, first);
      await f.runtime.command({
        type: "evolution.dismiss",
        projectId: f.projectId,
        inputId,
      });
      assert.equal((await invoke(text)).success, true);
      assert.equal(f.store.project(f.projectId).evolutionIntent?.handled, true);
      cli.emit("notification", {
        method: "turn/completed",
        params: {
          threadId: run().threadId,
          turn: {
            id: run().turnId,
            status: "completed",
            items: [
              {
                id: randomUUID(),
                type: "agentMessage",
                text: "已核对你的要求。",
              },
            ],
          },
        },
      });
      await until(() => run().status === "completed");
      const { projects, conversations, runs } = f.runtime.snapshot();
      assert.ok(
        availableProjectEvolutions(projects, conversations, runs).has(
          f.projectId,
        ),
      );
      assert.ok(!runs.some((record) => record.evolution), tool);
    }
  } finally {
    await f.close();
  }
});

test("all eight CLI bindings expose the same source-backed opportunity without granting changes", async () => {
  const f = await setup();
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const folder = path.join(f.root, "continuous-" + tool);
      await mkdir(folder);
      const contract = path.join(folder, "handoff.txt");
      const original = "Weekly handoff currently requires a manual summary.";
      await writeFile(contract, original);
      const projectId = (
        await f.runtime.command({ type: "project.add", path: folder })
      ).projectId!;
      const inputId = randomUUID();
      const text = "Every week I copy the same details into the handoff.";
      const sent = await f.runtime.command({
        type: "conversation.start",
        projectId,
        toolId: tool,
        text,
        commandId: inputId,
      });
      await until(() => !!f.store.run(sent.runId!).turnId);
      const source = f.store.run(sent.runId!);
      await cli.finish(source.threadId!, "Project context accepted.");
      await until(() => f.store.run(source.id).status === "completed");
      await f.runtime.command({
        type: "evolution.configure",
        projectId,
        conversationId: source.conversationId!,
        mode: "automatic",
        commandId: randomUUID(),
      });
      await until(() => {
        const policy = f.store.project(projectId).evolution;
        assert.notEqual(
          policy?.status,
          "blocked",
          tool + ": " + policy?.reason,
        );
        const id = policy?.runId;
        if (!id) return false;
        const current = f.store.run(id);
        return !!current.turnId && !!current.experience?.turnId;
      });
      const cycle = f.store.run(f.store.project(projectId).evolution!.runId!);
      const native = cli.turns.get(cycle.threadId!);
      assert.ok(native, tool);
      assert.ok(
        cli.calls.some((call) =>
          call.p.dynamicTools?.some(
            (item: { name: string }) =>
              item.name === "selfme_experience_report",
          ),
        ),
        tool,
      );
      const invoke = async (name: string, args: unknown) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: cycle.threadId,
            turnId: cycle.turnId,
            itemId: id,
            tool: name,
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        return cli.responses.get(id) as {
          success: boolean;
          contentItems: Array<{ text: string }>;
        };
      };
      const itemId = randomUUID();
      cli.emit("notification", {
        method: "item/completed",
        params: {
          threadId: cycle.threadId,
          turnId: cycle.turnId,
          item: {
            id: itemId,
            type: "commandExecution",
            status: "completed",
            command: "cat handoff.txt",
            exitCode: 0,
            commandActions: [{ type: "read", path: "handoff.txt" }],
            aggregatedOutput: await readFile(contract, "utf8"),
          },
        },
      });
      const response = await invoke("selfme_experience_state", {});
      assert.ok(response.success, tool);
      const state = JSON.parse(response.contentItems[0].text);
      assert.ok(
        state.followUp.requests.some(
          (request: { inputId: string }) => request.inputId === inputId,
        ),
        tool,
      );
      const reported = await invoke("selfme_experience_report", {
        basisRevision: state.experience.revision,
        phase: "discover",
        token: state.experience.token,
        experienced: false,
        summary: "The handoff depends on manual copying.",
        checks: [],
        changes: [],
        findings: [
          {
            key: "handoff-summary",
            kind: "inferred",
            title: "Prepare the handoff summary",
            description: "Deduplicate the details collected each week.",
            steps: [],
            expected: "Produce a brief linked summary.",
            actual: original,
            evidence: [
              {
                runId: cycle.id,
                itemId,
                turnId: cycle.turnId,
                label: "Actual handoff contract",
                quote: original,
                kind: "inspection",
              },
            ],
            opportunity: {
              kind: "capability",
              goal: "Send the same weekly handoff consistently.",
              existingApproach: "Copy the details manually.",
              benefit: "Remove repeated copying.",
              validation:
                "Produce a handoff from the same records and compare the content.",
              requests: [{ runId: source.id, inputId, quote: text }],
            },
          },
        ],
      });
      assert.ok(reported.success, tool + ": " + reported.contentItems[0]?.text);
      cli.emit("notification", {
        method: "turn/completed",
        params: {
          threadId: cycle.threadId,
          turn: { id: cycle.turnId, status: "completed", items: [] },
        },
      });
      await until(
        () => f.store.project(projectId).evolution?.status === "waiting",
      );
      const result = f.store.run(cycle.id).experience!;
      assert.ok(result.recommendedOpportunityId, tool);
      assert.deepEqual(result.selectedFindingIds, [], tool);
      assert.equal(await readFile(contract, "utf8"), original, tool);
    }
  } finally {
    await f.close();
  }
});

test("all eight CLIs recognize a request for ongoing improvement before dispatching ordinary work", async () => {
  const f = await setup(undefined, { projectFollowUpIntake: true });
  try {
    const examples = [
      "后边这个项目需要持续演化，自动迭代",
      "以后 在迭代过程中 都可以自动检查下 还可以补充和完善哪些",
      "Could you keep checking this whenever we ship an update?",
    ];
    for (const [index, tool] of AGENT_TOOL_IDS.entries()) {
      const cli = f.fixtures[tool];
      const text = examples[index % examples.length];
      cli.interpretFollowUp = ({ message }) => ({
        mode: "setup",
        quote: message,
      });
      const commandId = randomUUID();
      const sent = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId: tool,
        commandId,
        text,
      });
      await until(() => f.store.run(sent.runId!).status === "completed");
      const run = f.store.run(sent.runId!);
      assert.equal(run.followUpSetupOnly, true, tool);
      assert.equal(run.turnId, null, tool);
      assert.equal(conversationOutcome(run), undefined, tool);
      assert.equal(f.store.input(commandId)?.delivery, "delivered", tool);
      assert.equal(cli.followUpIntakes.length, 1, tool);
      assert.equal(
        cli.calls.some((call) => call.method === "turn/start"),
        false,
        tool,
      );
      const project = f.store.project(f.projectId);
      assert.equal(project.evolutionIntent?.inputId, commandId, tool);
      assert.equal(
        project.evolutionIntent?.conversationId,
        sent.conversationId,
        tool,
      );
      assert.equal(project.evolution, undefined, tool);
      if (index < AGENT_TOOL_IDS.length - 1) {
        await f.runtime.command({
          type: "evolution.dismiss",
          projectId: f.projectId,
          inputId: commandId,
        });
        assert.equal(
          f.store.project(f.projectId).evolutionIntent?.handled,
          true,
          tool,
        );
      }
    }
    const request = f.store.project(f.projectId).evolutionIntent!;
    await f.runtime.command({
      type: "evolution.configure",
      projectId: f.projectId,
      conversationId: request.conversationId,
      requestInputId: request.inputId,
      mode: "confirm",
      commandId: randomUUID(),
    });
    await until(
      () =>
        f.store.project(f.projectId).evolution?.status === "awaiting-product",
    );
    assert.equal(f.store.project(f.projectId).evolution?.cycles, 0);
  } finally {
    await f.close();
  }
});

test("follow-up recognition keeps independent requests and attachments and discards invalid citations", async () => {
  const f = await setup(undefined, { projectFollowUpIntake: true });
  const cli = f.fixtures.dsh;
  try {
    const request = "改版的时候都帮我看看还能改善哪。";
    const attachment =
      LOCAL_ATTACHMENTS_HEADER + '- "/private/fixture-only.txt"';
    const cases = [
      {
        message: "今天先核对一次。",
        plan: { mode: "conversation" },
        offered: false,
      },
      {
        message: "这里的持续改进是什么意思？",
        plan: { mode: "setup", quote: request },
        offered: false,
      },
      {
        message: "先帮我整理这次的笔记。 " + request,
        plan: { mode: "mixed", quote: request },
        offered: true,
      },
      {
        message: "今天的结果也发给我。 " + request,
        plan: { mode: "setup", quote: request },
        offered: true,
      },
      {
        message: request,
        plan: { mode: "setup", quote: request },
        offered: true,
        attachment,
      },
    ];
    let priorOffer: string | undefined;
    for (const row of cases) {
      cli.interpretFollowUp = () => row.plan;
      const commandId = randomUUID();
      const sent = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId: "dsh",
        commandId,
        text: row.message + (row.attachment ?? ""),
      });
      const run = () => f.store.run(sent.runId!);
      await until(() => !!run().turnId);
      const intake = cli.followUpIntakes.at(-1);
      assert.equal(intake?.message, row.message);
      assert.equal(intake?.hasAttachments, !!row.attachment);
      assert.equal(
        f.store.input(commandId)?.text,
        row.message + (row.attachment ?? ""),
      );
      assert.equal(run().followUpSetupOnly, undefined);
      if (row.offered) priorOffer = commandId;
      assert.equal(
        f.store.project(f.projectId).evolutionIntent?.inputId,
        priorOffer,
      );
      assert.equal(f.store.project(f.projectId).evolution, undefined);
      assert.match(
        cli.calls.findLast((call) => call.method === "turn/start")!.p.input[0]
          .text,
        new RegExp('"setupOffered": ?' + row.offered),
      );
      cli.emit("notification", {
        method: "turn/completed",
        params: {
          threadId: run().threadId,
          turn: {
            id: run().turnId,
            status: "completed",
            items: [
              {
                id: randomUUID(),
                type: "agentMessage",
                text: "已核对你的要求。",
              },
            ],
          },
        },
      });
      await until(() => run().status === "completed");
    }
  } finally {
    await f.close();
  }
});

test("pausing and ending a task cancels pending follow-up recognition", async () => {
  const f = await setup(undefined, { projectFollowUpIntake: true });
  const cli = f.fixtures.dsh;
  try {
    cli.interpretFollowUp = () => undefined;
    const text = "改版的时候都帮我看看还能改善哪。";
    const { runId } = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      toolId: "dsh",
      commandId: randomUUID(),
      text,
    });
    await until(() => cli.followUpIntakes.length === 1);
    await f.runtime.command({
      type: "run.pause",
      runId: runId!,
      commandId: randomUUID(),
    });
    await until(() => f.store.run(runId!).status === "paused");
    await f.runtime.command({
      type: "run.end",
      runId: runId!,
      commandId: randomUUID(),
    });
    assert.equal(f.store.run(runId!).status, "ended");
    assert.equal(f.store.project(f.projectId).evolutionIntent, undefined);
    assert.equal(
      cli.calls.some((call) => call.method === "turn/start"),
      false,
    );
  } finally {
    await f.close();
  }
});

test("all eight CLIs expose the same structured discussion operations and a separate intake while work continues", async () => {
  const f = await setup();
  try {
    for (const tool of AGENT_TOOL_IDS) {
      const cli = f.fixtures[tool];
      const first = {
        type: "conversation.start",
        toolId: tool,
        projectId: f.projectId,
        text: "那件接口的事给我留着改天再掰扯哈。",
        commandId: randomUUID(),
      } as const;
      const sent = await f.runtime.command(first);
      const get = () => f.store.run(sent.runId!);
      await until(() => !!get().turnId);
      const { threadId, turnId } = get();
      const description = cli.calls.find(
        (call) =>
          call.method === "thread/start" && Array.isArray(call.p.dynamicTools),
      )?.p;
      assert.ok(
        description?.dynamicTools.some(
          (item: { name: string }) => item.name === "selfme_discussions",
        ),
      );
      const replyId = randomUUID();
      cli.emit("notification", {
        method: "item/started",
        params: {
          threadId,
          turnId,
          item: {
            id: "native-discussion-" + tool,
            type: "mcpToolCall",
            tool: "mcp__selfme__selfme_discussions",
            status: "inProgress",
          },
        },
      });
      cli.emit("request", {
        id: replyId,
        method: "item/tool/call",
        params: {
          threadId,
          turnId,
          tool: "selfme_discussions",
          itemId: replyId,
          arguments: {
            operation: "apply",
            inputId: first.commandId,
            plan: {
              mode: "discussion",
              quote: first.text,
              language: "zh-CN",
              actions: [{ action: "save", title: "接口的事" }],
            },
          },
        },
      });
      await until(() => cli.responses.has(replyId));
      assert.equal(
        (cli.responses.get(replyId) as { success: boolean }).success,
        true,
      );
      assert.equal(
        f.store
          .discussionNotes()
          .find((item) => item.source.inputId === first.commandId)?.source.text,
        first.text,
      );
      cli.emit("notification", {
        method: "item/completed",
        params: {
          threadId,
          turnId,
          item: {
            id: "redundant-" + tool,
            type: "agentMessage",
            text: "重复的模型回执",
            status: "completed",
          },
        },
      });
      cli.emit("notification", {
        method: "turn/completed",
        params: {
          threadId,
          turn: { id: turnId, status: "completed", items: [] },
        },
      });
      await until(() => get().status === "completed");
      assert.equal(get().discussionOnly, true);
      assert.equal(
        f.store
          .items(get().id)
          .filter((item) => item.type === "discussionReply").length,
        1,
      );
      assert.equal(
        f.store.items(get().id).some((item) => item.text === "重复的模型回执"),
        false,
      );
      assert.equal(
        f.store
          .items(get().id, true)
          .some((item) => item.id === "native-discussion-" + tool),
        false,
      );

      const work = await f.runtime.command({
        type: "conversation.message",
        conversationId: sent.conversationId,
        text: "保留眼前这段工作",
        commandId: randomUUID(),
      });
      const current = () => f.store.run(work.runId!);
      await until(() => !!current().turnId);
      const runningTurn = current().turnId;
      cli.interpretDiscussion = ({ message }) => ({
        mode: "discussion",
        quote: message,
        language: "zh-CN",
        actions: [{ action: "save", title: "验收文案" }],
      });
      const queued = {
        type: "conversation.message.queue",
        conversationId: sent.conversationId,
        afterRunId: current().id,
        text: "对了，验收文案我过两天和你细聊，你先帮我留个话头。",
        commandId: randomUUID(),
        draft: { text: "对了，验收文案我过两天和你细聊，你先帮我留个话头。" },
      } as const;
      const [saved, replayed] = await Promise.all([
        f.runtime.command(queued),
        f.runtime.command(queued),
      ]);
      assert.equal(saved.runId, replayed.runId);
      assert.equal(cli.discussionIntakes.length, 1);
      assert.equal(
        f.store
          .discussionNotes()
          .filter((item) => item.source.inputId === queued.commandId).length,
        1,
      );
      assert.equal(current().turnId, runningTurn);
      assert.equal(current().status, "running");
      assert.equal(f.store.pendingRunningMessages(current().id).length, 0);
      assert.equal(
        cli.calls.some((call) => call.method === "turn/interrupt"),
        false,
      );

      const followUp = "这件事已经记下了吗，翻一下清单。";
      cli.interpretDiscussion = ({ message }) => ({
        mode: "discussion",
        quote: message,
        language: "zh-CN",
        actions: [{ action: "list" }],
      });
      const listed = await f.runtime.command({
        ...queued,
        commandId: randomUUID(),
        text: followUp,
        draft: { text: followUp },
      });
      assert.match(f.store.run(listed.runId!).summary, /验收文案/);
      assert.equal(current().turnId, runningTurn);

      const note = f.store
        .discussionNotes()
        .find(({ source }) => source.inputId === queued.commandId)!;
      const target = { by: "id", id: note.id };
      cli.interpretDiscussion = ({ message }) => ({
        mode: "discussion",
        quote: message,
        language: "zh-CN",
        actions: [{ action: "settle", target, needsImplementation: false }],
      });
      const closeText = "验收文案以后也不讨论了。";
      const closed = await f.runtime.command({
        ...queued,
        commandId: randomUUID(),
        text: closeText,
        draft: { text: closeText },
      });
      assert.equal(
        f.store.run(closed.runId!).summary,
        "「验收文案」已结束讨论。",
      );
      cli.interpretDiscussion = ({ message, discussion }) => {
        assert.deepEqual(discussion.recentReceipt.noteIds, [note.id]);
        assert.equal(
          discussion.notes.find(({ id }: { id: string }) => id === note.id)
            .status,
          "discussed",
        );
        return {
          mode: "discussion",
          quote: message,
          language: "zh-CN",
          actions: [{ action: "explain", target }],
        };
      };
      const explanation = await f.runtime.command({
        ...queued,
        commandId: randomUUID(),
        text: "那句话啥意思？",
        draft: { text: "那句话啥意思？" },
      });
      assert.equal(
        f.store.run(explanation.runId!).summary,
        "「验收文案」已从待讨论移出，可在「讨论记录」中查看。",
      );
      assert.equal(current().turnId, runningTurn);
      assert.equal(f.store.pendingRunningMessages(current().id).length, 0);
      assert.equal(
        f.store.discussionNotes().filter(({ id }) => id === note.id).length,
        1,
      );

      const nextWork = "原任务结束后另外处理导出。";
      cli.interpretDiscussion = () => ({ mode: "conversation" });
      const next = {
        ...queued,
        commandId: randomUUID(),
        text: nextWork,
        draft: { text: nextWork },
      };
      await f.runtime.command(next);
      assert.equal(
        f.store.pendingRunningMessage(next.commandId)?.afterRunId,
        current().id,
      );
      await cli.finish(current().threadId!, "原工作继续完成");
      await until(() => current().status === "completed");
      await until(() => !!f.store.input(next.commandId));
      const nextRun = f.store.input(next.commandId)!.runId;
      assert.notEqual(nextRun, current().id);
      await until(() => !!f.store.run(nextRun).turnId);
      await cli.finish(f.store.run(nextRun).threadId!, "后续任务独立完成");
      await until(() => f.store.run(nextRun).status === "completed");
    }
  } finally {
    await f.close();
  }
});

test("explicit capabilities are resolved from the actual turn catalog without invoking or granting them", async () => {
  const f = await setup();
  const sources = [
    { kind: "skill" as const, id: "requirements-clarify", label: "需求澄清" },
    { kind: "plugin" as const, id: "product-methods", label: "产品方法" },
    { kind: "connector" as const, id: "github", label: "GitHub" },
    { kind: "skill" as const, id: "no-longer-installed", label: "旧技能" },
  ];
  const text = sources.map(({ label }) => "〔" + label + "〕").join(" ");
  const references = sources.map((source) => {
    const start = text.indexOf("〔" + source.label + "〕");
    return { start, end: start + source.label.length + 2, source };
  });
  try {
    const task = await f.runtime.command({
      type: "conversation.start",
      text,
      references,
      projectId: f.projectId,
      toolId: "codex",
      commandId: randomUUID(),
    });
    await until(() => !!f.store.run(task.runId!).turnId);
    const prompt: string = f.fixtures.codex.calls.find(
      (call) => call.method === "turn/start",
    )!.p.input[0].text;
    const data = JSON.parse(prompt.slice(prompt.indexOf("{")));
    const [skill, plugin, connector, missing] = data.referencedCapabilities;
    assert.deepEqual(skill.readWith, {
      tool: "selfme_capability_read",
      id: "requirements-clarify",
    });
    assert.ok(plugin.methods.includes("requirements-clarify"));
    assert.equal(connector.available, false);
    assert.equal(missing.available, false);
    assert.equal(f.store.run(task.runId!).capabilityUses?.length ?? 0, 0);
    assert.deepEqual(data.userInputs[0].references, sources);
    assert.deepEqual(
      data.userInputs[0].referenceSpans.map(
        (r: { sourceIndex: number }) => r.sourceIndex,
      ),
      [0, 1, 2, 3],
    );
  } finally {
    await f.close();
  }
});

for (const toolId of AGENT_TOOL_IDS) {
  test(`a linked plugin skill reaches the ${toolId} runtime and reads the shipped resources`, async () => {
    const f = await setup();
    try {
      const cli = f.fixtures[toolId];
      const skill = {
        kind: "skill" as const,
        id: "bid-response-review",
        label: "招标条款响应核对",
      };
      const editor = (
        await f.runtime.command({
          type: "capabilities.editor.open",
          kind: "plugin",
          mode: "new",
        })
      ).capabilityEditor!;
      assert.equal(editor.content.kind, "plugin");
      const id = (
        await f.runtime.command({
          type: "capabilities.editor.save",
          id: editor.id,
          content: {
            ...editor.content,
            name: "投标资料检查",
            summary: "使用已有的招标条款响应核对技能",
            skillIds: [skill.id],
          },
        })
      ).capabilityEntryId!;
      const plugin = { kind: "plugin" as const, id, label: "投标资料检查" };
      const mention = `〔${skill.label}〕 `;
      const pluginMention = `〔${plugin.label}〕`;
      const task = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        commandId: randomUUID(),
        text: `${mention}${pluginMention} 核对报价和附件。`,
        references: [
          { start: 0, end: mention.length - 1, source: skill },
          {
            start: mention.length,
            end: mention.length + pluginMention.length,
            source: plugin,
          },
        ],
      });
      const run = () => f.store.run(task.runId!);
      await until(() => !!run().turnId);
      const turn = cli.calls.find(({ method }) => method === "turn/start")!;
      const prompt: string = turn.p.input[0].text;
      const payload = JSON.parse(prompt.slice(prompt.indexOf("{")));
      assert.deepEqual(payload.userInputs[0].references, [skill, plugin]);
      const [binding, pack] = payload.referencedCapabilities;
      assert.equal(binding.available, true);
      assert.deepEqual(binding.readWith, {
        tool: "selfme_capability_read",
        id: skill.id,
      });
      assert.equal(pack.available, true);
      assert.deepEqual(pack.methods, [skill.id]);
      assert.ok(
        cli.calls.some(({ p }) =>
          p.dynamicTools?.some(
            (t: { name: string }) => t.name === binding.readWith.tool,
          ),
        ),
      );
      assert.equal(run().capabilityUses?.length ?? 0, 0);

      for (const resource of [
        undefined,
        "bid-response-matrix.csv",
        ...bidReviewSampleMaterials.map((m) => m.label),
      ]) {
        const requestId = randomUUID();
        cli.emit("request", {
          id: requestId,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: requestId,
            tool: binding.readWith.tool,
            arguments: { id: skill.id, ...(resource ? { resource } : {}) },
          },
        });
        await until(() => cli.responses.has(requestId));
        const response = cli.responses.get(requestId) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        assert.equal(response.success, true);
        const result = JSON.parse(response.contentItems[0].text);
        assert.equal(result.id, skill.id);
        assert.equal(path.basename(result.source), resource ?? "SKILL.md");
        assert.ok(result.content.length > 0);
        if (bidReviewSampleMaterials.some((m) => m.label === resource)) {
          assert.equal(result.localFile, result.source);
          assert.match(result.mime, /pdf|wordprocessingml/);
        }
        assert.ok(
          run().capabilityUses?.some(
            (use) =>
              use.id === skill.id &&
              use.sha256 === result.sha256 &&
              use.turnId === run().turnId,
          ),
        );
      }
    } finally {
      await f.close();
    }
  });
}

for (const toolId of AGENT_TOOL_IDS) {
  test(
    "ordinary conversations deliver the same public source receipt on " +
      toolId,
    async () => {
      const f = await setup();
      try {
        f.fixtures[toolId].networkAccess = true;
        const start = await f.runtime.command({
          type: "conversation.start",
          projectId: f.projectId,
          toolId,
          commandId: randomUUID(),
          text: "核对公开说明原文。",
        });
        const run = () => f.store.run(start.runId!),
          cli = f.fixtures[toolId];
        await until(() => !!run().turnId);
        assert.ok(
          cli.calls.some(({ p }) =>
            p.dynamicTools?.some(
              (t: { name: string }) => t.name === "selfme_web",
            ),
          ),
        );
        const url = "https://publisher.example.org/notice";
        f.runtime.publicResearch.call = async (_scope, active, input) => {
          assert.ok(active());
          assert.deepEqual(input, { operation: "read", url });
          return {
            sourceKind: "page",
            status: "read",
            transport: "http",
            url,
            httpStatus: 200,
            snapshot: "Available on Monday.",
          };
        };
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_web",
            arguments: { operation: "read", url },
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        assert.equal(reply.success, true, JSON.stringify(reply));
        const value = JSON.parse(reply.contentItems[0].text);
        assert.equal(value.snapshot, "Available on Monday.");
        const record = f.store.item(run().id, value.evidenceSource.id);
        assert.equal(record.status, "completed");
        assert.equal(JSON.parse(record.details).source, "selfme.web");
      } finally {
        await f.close();
      }
    },
  );
  test(`release analysis reaches the same in-chat installation decision on ${toolId}`, async () => {
    const f = await setup(undefined, {
      releaseTools: {
        environment: async () => ({
          ...process.env,
          PATH: "",
          SELFME_REA_ENTRY: undefined,
        }),
        needsJdk: async () => false,
        install: async () => assert.fail("Declining must not install a tool"),
      },
    });
    try {
      await writeFile(
        path.join(f.store.project(f.projectId).path, "ticket"),
        "sample",
      );
      const start = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        workbenchId: "rea",
        toolId,
        commandId: randomUUID(),
        text: "核对计价规则。",
      });
      const run = () => f.store.run(start.runId!),
        cli = f.fixtures[toolId];
      await until(() => !!run().turnId);
      assert.ok(
        cli.calls.some(({ p }) =>
          p.dynamicTools?.some(
            (tool: { name: string }) => tool.name === "selfme_release_analysis",
          ),
        ),
      );
      const requestId = randomUUID();
      cli.emit("request", {
        id: requestId,
        method: "item/tool/call",
        params: {
          threadId: run().threadId,
          turnId: run().turnId,
          callId: requestId,
          tool: "selfme_release_analysis",
          arguments: {
            action: "decompile",
            artifact: "ticket",
            select: "total",
          },
        },
      });
      await until(() => run().prompts.some((p) => p.releaseSetup === "rea"));
      const prompt = run().prompts.find((p) => p.releaseSetup)!;
      await f.runtime.command({
        type: "prompt.answer",
        runId: run().id,
        promptId: prompt.id,
        decision: "decline",
        commandId: randomUUID(),
      });
      await until(() => cli.responses.has(requestId));
      assert.equal(
        (cli.responses.get(requestId) as { success: boolean }).success,
        false,
      );
      assert.equal(run().prompts.length, 0);
    } finally {
      await f.close();
    }
  });
}

for (const toolId of AGENT_TOOL_IDS) {
  test(`study planning shares source readback and an evidence gate on ${toolId}`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        workbenchId: "study-planning",
        toolId,
        text: "备考四周\n每晚最多 40 分钟。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("study_read"),
      );
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("study_format"),
      );
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const response = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!response.success) throw Error(response.contentItems[0].text);
        return JSON.parse(response.contentItems[0].text);
      };
      const format = await call({ action: "study_format" });
      assert.ok(
        format.plan.properties.schedule && format.retest.properties.attempts,
      );
      const read = await call({
        action: "study_read",
        message: 1,
        from: 2,
        limit: 1,
      });
      assert.deepEqual(read.lines, [{ at: 2, text: "每晚最多 40 分钟。" }]);
      const job = await call({
        action: "start",
        title: "安排复习",
        steps: ["plan"],
      });
      await assert.rejects(
        call({
          action: "record",
          assignmentId: job.id,
          revision: job.revision,
          stepId: "plan",
          state: "done",
          source: "用户的时间要求",
          note: "已安排",
        }),
        /复习计划或复测清单/,
      );
      assert.equal(
        f.runtime.snapshot().workbenchAssignments![0].records.plan.state,
        "needs-fix",
      );
    } finally {
      await f.close();
    }
  });

  test(`job application verifies user sources and requires a delivery manifest on ${toolId}`, async () => {
    const f = await setup();
    try {
      const message = "客户成功专员\n我为两个门店做了产品培训。";
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        workbenchId: "job-application",
        toolId,
        text: message,
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(schema.inputSchema.properties.action.enum.includes("job_read"));
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("job_format"),
      );
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const response = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!response.success) throw Error(response.contentItems[0].text);
        return JSON.parse(response.contentItems[0].text);
      };
      assert.ok(
        (await call({ action: "job_format" })).schema.properties.experience,
      );
      const material = await call({
        action: "job_read",
        reference: { kind: "message", message: 1 },
        from: 2,
        limit: 1,
      });
      assert.deepEqual(material.lines, [
        { at: 2, text: "我为两个门店做了产品培训。" },
      ]);
      const job = await call({
        action: "start",
        title: "整理求职经历",
        steps: ["delivery"],
      });
      await assert.rejects(
        call({
          action: "record",
          assignmentId: job.id,
          revision: job.revision,
          stepId: "delivery",
          state: "done",
          source: "材料",
          note: "已整理",
        }),
        /求职材料清单/,
      );
      assert.equal(
        f.runtime.snapshot().workbenchAssignments![0].records.delivery.state,
        "needs-fix",
      );
    } finally {
      await f.close();
    }
  });

  test(`API integration exposes a shared HTTP observation gate on ${toolId}`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        workbenchId: "api-integration",
        toolId,
        text: "请给订单页面接入物流查询。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("api_format"),
      );
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("prepare_app"),
      );
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const format = await call({ action: "api_format" });
      assert.ok(
        format.format.properties.contract &&
          format.fixtureFormat.properties.cases,
      );
      const job = await call({
        action: "start",
        title: "接手接口核验",
        steps: ["verify"],
      });
      await assert.rejects(
        call({
          action: "record",
          assignmentId: job.id,
          revision: job.revision,
          stepId: "verify",
          state: "done",
          source: "助手总结",
          note: "已联调",
        }),
        /实际请求/,
      );
      assert.equal(
        f.runtime.snapshot().workbenchAssignments![0].records.verify,
        undefined,
      );
    } finally {
      await f.close();
    }
  });

  test(`the app workbench exposes the same source and browser check on ${toolId}`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        workbenchId: "app-development",
        toolId,
        text: "做一个手机也能用的书籍借还应用。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("prepare_app"),
      );
      assert.deepEqual(
        run().workbench?.composition.skills.map((skill) => skill.id),
        ["local-delivery"],
      );
      assert.deepEqual(
        run().workbench?.composition.experts.map((expert) => expert.id),
        ["implementation", "verification"],
      );
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      assert.ok(
        (await call({ action: "app_format" })).format.properties.afterRestart,
      );
      const job = await call({
        action: "start",
        title: "接手验收",
        steps: ["acceptance"],
      });
      await assert.rejects(
        call({
          action: "record",
          assignmentId: job.id,
          revision: job.revision,
          stepId: "acceptance",
          state: "done",
          source: "助手总结",
          note: "已通过",
        }),
        /实际操作/,
      );
      assert.equal(
        f.runtime.snapshot().workbenchAssignments![0].records.acceptance,
        undefined,
      );
    } finally {
      await f.close();
    }
  });

  test(`the agent workbench exposes the same observed-run contract, selected materials and optional experts on ${toolId}`, async () => {
    const f = await setup();
    try {
      const materials =
        resolveWorkbenchBinding("agent-development")!.sampleMaterials;
      const result = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        workbenchId: "agent-development",
        toolId,
        commandId: randomUUID(),
        text: "请实测当前原型，核对一条工具调用。",
        sampleMaterials: materials,
      });
      await until(() => !!f.store.run(result.runId!).turnId);
      const run = f.store.run(result.runId!),
        cli = f.fixtures[toolId];
      const prompt = cli.calls.findLast((c) => c.method === "turn/start")!.p
        .input[0].text;
      const frame = JSON.parse(prompt.slice(prompt.indexOf("{")));
      assert.deepEqual(
        frame.workbench.skills.map((s: { id: string }) => s.id),
        ["agent-runtime-design", "agent-behavior-evaluation", "test-design"],
      );
      assert.deepEqual(
        frame.workbench.experts.map((r: { id: string }) => r.id),
        ["architecture", "implementation", "verification"],
      );
      assert.equal(run.expertTeam, undefined);
      assert.deepEqual(
        frame.workbench.workflow
          .filter((s: { check: string }) => s.check === "run")
          .map((s: { runPolicy: string }) => s.runPolicy),
        ["observed", "passed"],
      );
      assert.deepEqual(
        frame.workbenchSampleMaterials.map((m: { label: string }) => m.label),
        materials.map((m) => m.label),
      );
      assert.ok(
        frame.workbenchSampleMaterials.every(
          (m: { available: boolean }) => m.available,
        ),
      );
      const tool = cli.calls
        .flatMap((c) => c.p.dynamicTools ?? [])
        .find((t: { name: string }) => t.name === "selfme_workflow");
      assert.ok(
        tool.inputSchema.properties.action.enum.includes("prepare_run"),
      );
      assert.equal(f.runtime.snapshot().workbenchAssignments?.length, 0);
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run.threadId,
            turnId: run.turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        assert.ok(reply.success, reply.contentItems[0]?.text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const dir = f.store.project(f.projectId).path;
      await writeFile(
        path.join(dir, "suite.json"),
        JSON.stringify({
          cases: [
            {
              id: "check",
              input: "check",
              expected: ["ready"],
              tools: [{ name: "status", args: {}, result: { ok: true } }],
            },
          ],
        }),
      );
      await writeFile(
        path.join(dir, "entry.mjs"),
        "export async function respond(input, tools){const s=await tools.call('status',{});return {outcome:s.ok?'ready':'unknown',reply:'Checked status.'}}",
      );
      const job = await call({
        action: "start",
        title: "验证工具动作",
        steps: ["evaluate"],
      });
      const step = {
        assignmentId: job.id,
        revision: job.revision,
        stepId: "evaluate",
      };
      const launch = await call({
        action: "prepare_run",
        ...step,
        suite: "suite.json",
        targetFiles: ["entry.mjs"],
      });
      await promisify(execFile)(process.execPath, launch.argv.slice(1), {
        cwd: dir,
        timeout: 15_000,
      });
      const receipt = await call({
        action: "record",
        ...step,
        state: "done",
        note: "已查状态",
        source: "suite.json",
        evaluationId: launch.evaluationId,
      });
      assert.equal(receipt.record.evaluation.passed, 1);
      assert.equal(
        f.runtime.snapshot().workbenchAssignments![0].records.evaluate
          .evaluation?.cases[0].observation?.tools[0],
        "status",
      );
    } finally {
      await f.close();
    }
  });
  test(`the competitive workbench verifies a launch decision and originals through the ${toolId} bridge`, async () => {
    const f = await setup();
    try {
      const cli = f.fixtures[toolId];
      cli.networkAccess = true;
      const start = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        workbenchId: "competitive-research",
        text: "这两款产品怎么导出？",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(start.runId!);
      await until(() => !!run().turnId);
      const advertised = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t: { name: string }) => t.name === "selfme_workflow");
      assert.ok(
        advertised?.inputSchema.properties.comparison?.properties
          .projectDecision,
      );
      const call = async (tool: string, args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool,
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const result = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        return result;
      };
      const url = "https://publisher.example.org/export",
        quote = "Project owners can export a CSV.";
      f.runtime.publicResearch.call = async () => ({
        sourceKind: "page",
        status: "read",
        httpStatus: 200,
        url,
        snapshot: quote,
      });
      assert.equal(
        (await call("selfme_web", { operation: "read", url })).success,
        true,
      );
      assert.equal(
        (await call("selfme_workflow", { action: "comparison_format" }))
          .success,
        true,
      );
      const job = JSON.parse(
        (
          await call("selfme_workflow", {
            action: "start",
            title: "导出对照",
            steps: ["compare"],
          })
        ).contentItems[0].text,
      );
      const receipt = await call("selfme_workflow", {
        action: "record",
        assignmentId: job.id,
        revision: job.revision,
        stepId: "compare",
        state: "done",
        source: "两款方案的项目导出说明",
        note: "A 可导出，B 待查。",
        comparison: {
          question: "能否导出这个项目？",
          options: ["A", "B"],
          criteria: ["导出"],
          conclusion: "先用 A。",
          reconsiderWhen: "B 提供导出说明时重查。",
          sources: [{ id: "a", title: "A Help", url, quote }],
          projectDecision: {
            recommendation: "先试用现成方案",
            nextStep: "先用一份测试项目检查导出。",
            options: [
              { name: "A", kind: "competitor" },
              { name: "B", kind: "alternative" },
            ],
            basis: ["a"],
            checks: [
              {
                assumption: "导出能满足迁移。",
                method: "对比打开导出表后的字段与已知订单。",
              },
            ],
          },
          findings: [
            {
              option: "A",
              criterion: "导出",
              kind: "documented",
              detail: "项目所有者可导出 CSV。",
              sources: ["a"],
            },
            {
              option: "B",
              criterion: "导出",
              kind: "unknown",
              detail: "迁移前需确认导出范围。",
              sources: [],
            },
          ],
        },
      });
      assert.ok(receipt.success, receipt.contentItems[0]?.text);
      const r = f.runtime
        .snapshot()
        .workbenchAssignments!.find((a) => a.id === job.id)!.records.compare;
      assert.equal(r.comparison?.sources[0].origin, "web");
      assert.equal(r.outstanding?.length, 1);
      assert.equal(
        r.comparison?.projectDecision?.options[1].kind,
        "alternative",
      );
      assert.deepEqual(r.comparison?.projectDecision?.basis, ["a"]);
    } finally {
      await f.close();
    }
  });
  test(`the prototype workbench records versioned interaction results through the ${toolId} bridge`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        workbenchId: "product-interaction-design",
        text: "走查这份资料提交原型。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const tool = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        tool.inputSchema.properties.action.enum.includes("test_prototype"),
      );
      assert.ok(
        tool.inputSchema.properties.prototypeCases.items.properties.steps,
      );
      assert.deepEqual(
        run().workbench?.composition.skills.map((skill) => skill.id),
        ["interaction-design", "product-experience", "interface-review"],
      );
      const call = async (tool: string, args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool,
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const workflow = (args: object) => call("selfme_workflow", args);
      const entry = "submit.html";
      const cwd = f.store.project(f.projectId).path;
      await writeFile(
        path.join(cwd, entry),
        "<!doctype html><title>Initial version</title>",
      );
      const job = await workflow({
        action: "start",
        title: "资料提交",
        steps: ["walkthrough"],
      });
      const receipt = {
        assignmentId: job.id,
        revision: job.revision,
        stepId: "walkthrough",
        source: "用户的原型",
        note: "走查资料提交",
      };
      await assert.rejects(
        workflow({ action: "record", ...receipt, state: "done" }),
        /实际操作/,
      );
      await call("selfme_present", {
        items: [{ title: "资料提交", kind: "preview", path: entry, url: null }],
      });
      const { workflowFingerprint } =
        await import("../packages/engine/src/workflow-evidence.ts");
      f.runtime.browser.testPrototype = async (opts) => ({
        files: [(await workflowFingerprint(opts.cwd, opts.entry)).evidence],
        cases: [
          {
            title: opts.cases[0].title,
            viewport: { width: 1280, height: 800 },
            result: "passed",
            steps: [],
          },
        ],
        browser: "fixture",
        changed: undefined,
      });
      const observed = await workflow({
        action: "test_prototype",
        ...receipt,
        artifact: entry,
        prototypeCases: [
          {
            title: "Submit an attachment",
            steps: [
              { action: "click", target: { role: "button", name: "Submit" } },
              { action: "expect_text", text: "Submitted" },
            ],
          },
        ],
      });
      assert.equal(observed.record.state, "done");
      assert.equal(
        observed.record.prototype.artifactId,
        run().artifacts?.[0].id,
      );
      assert.equal(observed.record.files[0].path, entry);
      await writeFile(
        path.join(cwd, entry),
        "<!doctype html><title>Second version</title>",
      );
      const [updated] = await workflow({ action: "list" });
      assert.equal(updated.records.walkthrough.state, "stale");
      assert.equal(
        updated.records.walkthrough.prototype.cases[0].result,
        "passed",
      );
    } finally {
      await f.close();
    }
  });
  test(`the brand workbench checks an independent commission through the ${toolId} bridge`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        workbenchId: "brand-identity",
        text: "核对社区修理站现有标志用于门牌的效果。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const tool = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        tool.inputSchema.properties.action.enum.includes("brand_format"),
      );
      assert.deepEqual(
        run().workbench?.composition.skills.map((skill) => skill.id),
        ["brand-mark-design", "visual-design"],
      );
      assert.deepEqual(
        run().workbench?.composition.experts.map((expert) => expert.id),
        ["visual-design"],
      );
      const call = async (tool: string, args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool,
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const workflow = (args: object) => call("selfme_workflow", args);
      assert.ok(
        (await workflow({ action: "brand_format" })).schema.properties
          .directions,
      );
      const cwd = f.store.project(f.projectId).path;
      await writeFile(path.join(cwd, "brand.json"), "{}");
      const job = await workflow({
        action: "start",
        title: "门牌核对",
        steps: ["handoff"],
      });
      const { workflowFingerprint } =
        await import("../packages/engine/src/workflow-evidence.ts");
      const artifactId = randomUUID();
      f.runtime.browser.testBrand = async (input) => ({
        state: "done",
        files: [
          (await workflowFingerprint(input.cwd, input.manifest)).evidence,
        ],
        brand: {
          artifactId,
          material: "铝制门牌",
          smallPx: 32,
          guide: "guide.md",
          directions: [
            {
              id: "tool",
              name: "工具印记",
              source: "logo.svg",
              mono: "black.svg",
              small: "black.svg",
              ink: "#171717",
            },
          ],
        },
      });
      const proof = await workflow({
        action: "record",
        assignmentId: job.id,
        revision: job.revision,
        stepId: "handoff",
        state: "done",
        source: "门牌尺寸与项目源稿",
        note: "保留一个方向",
        files: ["brand.json"],
      });
      assert.equal(proof.record.brand.artifactId, artifactId);
      await writeFile(path.join(cwd, "brand.json"), '{"version":2}');
      const [stale] = await workflow({ action: "list" });
      assert.equal(stale.records.handoff.state, "stale");
      assert.equal(stale.records.handoff.brand.directions[0].name, "工具印记");
    } finally {
      await f.close();
    }
  });
  test(`presentation review uses the same proof gate through the ${toolId} bridge`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        workbenchId: "presentation-design",
        text: "核对一下读书会的年度汇报。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        schema.inputSchema.properties.action.enum.includes(
          "presentation_format",
        ),
      );
      assert.deepEqual(
        run().workbench?.composition.skills.map((skill) => skill.id),
        ["presentation-design", "data-validation"],
      );
      assert.deepEqual(
        run().workbench?.composition.experts.map((expert) => expert.id),
        ["documentation", "visual-design"],
      );
      const goal = cli.calls.findLast(({ method }) => method === "turn/start")!
        .p.input[0].text;
      assert.doesNotMatch(goal, /园区接驳车试点报告\.docx|扩展预算\.csv/);
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const format = await call({ action: "presentation_format" });
      assert.ok(format.schema.properties.textEdit.properties.after);
      const job = await call({
        action: "start",
        title: "汇报核对",
        steps: ["handoff"],
      });
      await writeFile(
        path.join(f.store.project(f.projectId).path, "deck.json"),
        "{}",
      );
      await assert.rejects(
        call({
          action: "record",
          assignmentId: job.id,
          revision: job.revision,
          stepId: "handoff",
          state: "done",
          source: "已有读书会文稿",
          note: "核对实际文稿",
          files: ["deck.json"],
        }),
        /演示文稿交付格式/,
      );
      const [latest] = await call({ action: "list" });
      assert.equal(latest.records.handoff.state, "needs-fix");
      assert.equal(latest.records.handoff.presentation, undefined);
    } finally {
      await f.close();
    }
  });
  test(`business analysis reconciles real source tables through the ${toolId} bridge`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        workbenchId: "business-performance",
        text: "核对两个月的门店毛利。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("business_read"),
      );
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("business_format"),
      );
      assert.deepEqual(
        run().workbench?.composition.skills.map((skill) => skill.id),
        ["spreadsheet-analysis", "data-validation"],
      );
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const format = await call({ action: "business_format" });
      const cwd = f.store.project(f.projectId).path;
      const sales =
        "Month,Store,SKU,Units,Net sales\n2026-08,Store A,001,2,20\n2026-09,Store A,001,3,24\n";
      const costs =
        "Month,Store,SKU,Unit cost\n2026-08,Store A,001,4\n2026-09,Store A,001,5\n";
      await writeFile(path.join(cwd, "sales.csv"), sales);
      await writeFile(path.join(cwd, "costs.csv"), costs);
      assert.deepEqual(
        (
          await call({
            action: "business_read",
            file: "sales.csv",
            from: 2,
            limit: 1,
          })
        ).rows,
        [{ row: 2, values: ["2026-08", "Store A", "001", "2", "20"] }],
      );
      await writeFile(
        path.join(cwd, "basis.json"),
        JSON.stringify({
          ...format.example,
          language: "zh-CN",
          tables: [
            {
              ...format.example.tables[0],
              file: "sales.csv",
              sheet: undefined,
              headerRow: 1,
              columns: {
                month: "Month",
                store: "Store",
                sku: "SKU",
                quantity: "Units",
                amount: "Net sales",
              },
            },
            format.example.tables[2],
          ],
        }),
      );
      const job = await call({
        action: "start",
        title: "门店毛利",
        steps: ["report"],
      });
      const submission = {
        action: "record",
        assignmentId: job.id,
        stepId: "report",
        state: "done",
        note: "复算门店毛利",
        source: "sales.csv / costs.csv",
        files: ["basis.json"],
      };
      const result = await call({ ...submission, revision: job.revision });
      assert.deepEqual(result.record.business.factors, {
        volume: 600,
        price: -600,
        cost: -300,
        singlePeriod: 0,
        remainder: 0,
        change: -300,
      });
      const repeated = await call({ ...submission, revision: result.revision });
      assert.equal(repeated.revision, result.revision);
      await writeFile(
        path.join(cwd, "costs.csv"),
        costs.replace("001,5", "001,6"),
      );
      const [updated] = await call({ action: "list" });
      assert.equal(updated.records.report.state, "stale");
      assert.equal(updated.records.report.recheck.file, "costs.csv");
    } finally {
      await f.close();
    }
  });
  test(`interview analysis verifies the same attributed passages through the ${toolId} bridge`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        workbenchId: "customer-research",
        text: "核对我的访谈记录，分析大家为什么停在付款页。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("interview_format"),
      );
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("interview_read"),
      );
      assert.deepEqual(
        run().workbench?.composition.skills.map((skill) => skill.id),
        ["source-research", "data-validation"],
      );
      assert.deepEqual(
        run().workbench?.composition.experts.map((expert) => expert.id),
        ["materials", "research"],
      );
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      assert.deepEqual(
        (await call({ action: "interview_format" })).materials,
        [],
      );
      const cwd = f.store.project(f.projectId).path;
      await writeFile(
        path.join(cwd, "record.txt"),
        "访谈员：你当时在看什么？\nP01：我停下来找了取消规则。\nP01：我又回去找能退多少钱。\n",
      );
      const page = await call({
        action: "interview_read",
        file: "record.txt",
        from: 2,
        limit: 1,
      });
      assert.deepEqual(page.lines, [
        { at: 2, text: "P01：我停下来找了取消规则。" },
      ]);
      assert.equal(page.next, 3);
      const job = await call({
        action: "start",
        title: "付款访谈",
        steps: ["report"],
      });
      const manifest = {
        title: "付款访谈",
        question: "为什么停下？",
        conclusion: "取消规则难找。",
        report: "report.html",
        sources: [{ id: "one", file: "record.txt", participant: "P01" }],
        themes: [
          {
            id: "refund",
            title: "取消规则",
            finding: "用户回看取消规则。",
            scope: "付款前。",
            quotes: [
              {
                source: "one",
                quote: "我找到了退款规则。",
                line: 2,
                stance: "support",
              },
              {
                source: "one",
                quote: "我又回去找能退多少钱。",
                line: 3,
                stance: "support",
              },
            ],
          },
        ],
        followups: [],
        limitations: ["一次试用。"],
      };
      const file = "analysis.json";
      await writeFile(path.join(cwd, file), JSON.stringify(manifest));
      const record = (revision: number) =>
        call({
          action: "record",
          assignmentId: job.id,
          revision,
          stepId: "report",
          state: "done",
          source: "record.txt",
          note: "核对引文",
          files: [file],
        });
      await assert.rejects(record(job.revision), /没有这段受访者原话/);
      manifest.themes[0].quotes[0].quote = "我停下来找了取消规则。";
      await writeFile(path.join(cwd, file), JSON.stringify(manifest));
      const [saved] = await call({ action: "list" });
      const checked = await record(saved.revision);
      assert.equal(checked.record.state, "done");
      assert.equal(checked.record.interview.themes[0].supporting, 1);
      assert.equal(checked.record.interview.themes[0].passages.length, 2);
      await writeFile(path.join(cwd, "record.txt"), "原记录发生变化。");
      const [updated] = await call({ action: "list" });
      assert.equal(updated.records.report.state, "stale");
    } finally {
      await f.close();
    }
  });
  test(`campaign drafts use the same verified delivery through the ${toolId} bridge`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        workbenchId: "campaign-content",
        text: "陶艺体验课在周六下午两点。写一封提醒邮件。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("campaign_format"),
      );
      assert.deepEqual(
        run().workbench?.composition.skills.map((skill) => skill.id),
        ["product-writing", "office-documents"],
      );
      assert.deepEqual(
        run().workbench?.composition.experts.map((expert) => expert.id),
        ["creative-planning"],
      );
      assert.doesNotMatch(
        cli.calls.findLast(({ method }) => method === "turn/start")!.p.input[0]
          .text,
        /周末陶艺课活动简报\.docx/,
      );
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      assert.equal(
        (await call({ action: "campaign_format" })).example.drafts[0].id,
        "reminder",
      );
      const job = await call({
        action: "start",
        title: "提醒邮件",
        steps: ["handoff"],
      });
      const file = path.join(
        f.store.project(f.projectId).path,
        "campaign.json",
      );
      const manifest = {
        title: "陶艺体验课",
        folder: "活动稿件",
        facts: [
          {
            id: "time",
            label: "开课时间",
            value: "周五下午两点",
            source: { quote: "陶艺体验课在周五下午两点。" },
          },
        ],
        drafts: [
          {
            id: "email",
            channel: "提醒邮件",
            headline: "开课提醒",
            body: "我们{{time}}见。",
          },
        ],
      };
      await writeFile(file, JSON.stringify(manifest));
      const record = (revision: number) =>
        call({
          action: "record",
          assignmentId: job.id,
          revision,
          stepId: "handoff",
          state: "done",
          source: "用户消息",
          note: "核对邮件正文",
          files: ["campaign.json"],
        });
      await assert.rejects(record(job.revision), /未在用户消息中找到引用原文/);
      manifest.facts[0] = {
        ...manifest.facts[0],
        value: "周六下午两点",
        source: { quote: "陶艺体验课在周六下午两点。" },
      };
      await writeFile(file, JSON.stringify(manifest));
      const [recovered] = await call({ action: "list" });
      const complete = await record(recovered.revision);
      assert.equal(complete.record.state, "done");
      assert.equal(complete.record.campaign.document, "活动稿件/活动文案.docx");
      assert.equal(complete.record.campaign.schedule, undefined);
      await writeFile(
        path.join(path.dirname(file), complete.record.campaign.document),
        "Changed after delivery",
      );
      const [changed] = await call({ action: "list" });
      assert.equal(changed.records.handoff.state, "stale");
    } finally {
      await f.close();
    }
  });
  test(`product guides require browser evidence through the ${toolId} bridge`, async () => {
    const f = await setup();
    try {
      const { runId } = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId,
        workbenchId: "product-documentation",
        text: "给新成员写资料提交的指南。页面是 [操作入口](https://reader.example.org/guide)。",
        commandId: randomUUID(),
      });
      const run = () => f.store.run(runId!);
      await until(() => !!run().turnId);
      const cli = f.fixtures[toolId];
      const schema = cli.calls
        .flatMap(({ p }) => p.dynamicTools ?? [])
        .find((t) => t.name === "selfme_workflow");
      assert.ok(
        schema.inputSchema.properties.action.enum.includes("manual_format"),
      );
      assert.deepEqual(
        run().workbench?.composition.skills.map((skill) => skill.id),
        ["technical-writing"],
      );
      assert.deepEqual(
        run().workbench?.composition.experts.map((expert) => expert.id),
        ["documentation", "verification"],
      );
      assert.doesNotMatch(
        cli.calls.findLast(({ method }) => method === "turn/start")!.p.input[0]
          .text,
        /开票申请-v[12]\.html/,
      );
      const call = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: run().threadId,
            turnId: run().turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        if (!reply.success) throw Error(reply.contentItems[0].text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const format = await call({ action: "manual_format" });
      assert.ok(format.schema.properties.steps.items.properties.picture);
      const job = await call({
        action: "start",
        title: "提交指南",
        steps: ["walkthrough"],
      });
      const cwd = f.store.project(f.projectId).path;
      const writeGuide = (entry: string) =>
        writeFile(
          path.join(cwd, "guide.json"),
          JSON.stringify({
            title: "提交指南",
            audience: "新成员",
            entry,
            guide: "guide.html",
            steps: [
              {
                id: "submit",
                title: "提交",
                instruction: "点击「提交」。",
                actions: [
                  { action: "click", target: { role: "button", name: "提交" } },
                  { action: "expect_text", text: "已提交" },
                ],
                picture: {
                  moment: "after",
                  target: { text: "已提交" },
                  alt: "提交成功的提示",
                },
              },
            ],
          }),
        );
      await writeGuide("https://reader.example.org/another-page");
      let exercised = false;
      f.runtime.browser.testPublicProduct = async (input) => {
        exercised = true;
        assert.equal(input.url, "https://reader.example.org/guide");
        assert.ok(input.observe);
        return {
          address: undefined,
          browser: undefined,
          cases: [
            {
              title: input.cases[0].title,
              viewport: { width: 1280, height: 800 },
              result: "unrun",
              steps: [],
              reason: "Browser unavailable in fixture",
            },
          ],
        };
      };
      const recordGuide = (revision: number) =>
        call({
          action: "record",
          assignmentId: job.id,
          revision,
          stepId: "walkthrough",
          state: "done",
          source: "操作页",
          note: "实测步骤",
          files: ["guide.json"],
        });
      await assert.rejects(recordGuide(job.revision), /对话里发来的产品地址/);
      assert.equal(exercised, false);
      await writeGuide("https://reader.example.org/guide");
      const [updated] = await call({ action: "list" });
      await assert.rejects(
        recordGuide(updated.revision),
        /Browser unavailable in fixture/,
      );
      assert.ok(exercised);
      const [latest] = await call({ action: "list" });
      assert.equal(latest.records.walkthrough.state, "needs-fix");
      assert.equal(latest.records.walkthrough.manual, undefined);
      await assert.rejects(stat(path.join(cwd, "guide.html")), {
        code: "ENOENT",
      });
    } finally {
      await f.close();
    }
  });
  test(`the bid workbench seeds an ordinary task and scoped capabilities on ${toolId}`, async () => {
    const f = await setup();
    try {
      const text = "澄清后的指定交付日是哪天？";
      const task = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        workbenchId: "bid-preparation",
        expertIds: [],
        text,
        commandId: randomUUID(),
        toolId,
      });
      await until(() => !!f.store.run(task.runId!).turnId);
      const run = f.store.run(task.runId!);
      const conversation = f.store.conversation(task.conversationId!);
      assert.equal(conversation.workbench?.presetId, "bid-preparation");
      assert.deepEqual(conversation.expertIds, ["materials", "verification"]);
      assert.equal(run.role?.id, "assistant");
      assert.equal(run.expertTeam, undefined);
      const prompt = f.fixtures[toolId].calls.findLast(
        ({ method }) => method === "turn/start",
      )!.p.input[0].text;
      const frame = JSON.parse(prompt.slice(prompt.indexOf("{")));
      assert.equal(frame.goal, text);
      assert.equal(frame.workbenchSampleMaterials, undefined);
      assert.equal(prompt.includes(bidReviewSampleMaterial.path), false);
      assert.equal(frame.userInputs.at(-1).references, undefined);
      assert.equal(
        frame.workbench.instructions,
        conversation.workbench!.composition.instructions["zh-CN"],
      );
      assert.deepEqual(
        frame.workbench.experts,
        conversation.expertIds!.map((id) => ({ id })),
      );
      assert.deepEqual(frame.workbench.skills, [
        { id: "bid-response-review" },
        { id: "office-documents" },
      ]);
      assert.deepEqual(
        frame.delegation.experts.map((e: { id: string }) => e.id).sort(),
        ["materials", "verification"],
      );
      assert.deepEqual(
        frame.referencedCapabilities.map((s: { id: string }) => s.id),
        ["bid-response-review", "office-documents"],
      );
      assert.ok(
        frame.referencedCapabilities.every(
          (s: { available: boolean; readWith?: { tool: string } }) =>
            s.available && s.readWith?.tool === "selfme_capability_read",
        ),
      );
      assert.equal(run.capabilityUses?.length ?? 0, 0);

      assert.deepEqual(
        frame.workbench.workflow.map((s: { id: string }) => s.id),
        ["requirements", "evidence", "draft", "pricing", "assembly", "review"],
      );
      assert.equal(
        f.runtime.snapshot().workbenchAssignments?.length,
        0,
        "A single question must not create a commission",
      );
      assert.ok(
        f.fixtures[toolId].calls.some(({ p }) =>
          p.dynamicTools?.some(
            (t: { name: string }) => t.name === "selfme_workflow",
          ),
        ),
      );
      await f.fixtures[toolId].finish(run.threadId!, "已核对。");
      await until(() => f.store.run(run.id).status === "completed");
      await assert.rejects(
        f.runtime.command({
          type: "conversation.expert",
          conversationId: conversation.id,
          roleId: "verification",
          action: "remove",
        }),
        /工作台的固定成员/,
      );
      const sample = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        workbenchId: "bid-preparation",
        commandId: randomUUID(),
        toolId,
        text: "只核对日期。",
        sampleMaterials: [bidReviewSampleMaterial],
      });
      await until(() => !!f.store.run(sample.runId!).turnId);
      const samplePrompt = f.fixtures[toolId].calls.findLast(
        ({ method }) => method === "turn/start",
      )!.p.input[0].text;
      const sampleFrame = JSON.parse(
        samplePrompt.slice(samplePrompt.indexOf("{")),
      );
      assert.equal(sampleFrame.goal, "只核对日期。");
      assert.equal(
        sampleFrame.workbenchSampleMaterials[0].mime,
        "application/pdf",
      );
      assert.equal(
        path.basename(sampleFrame.workbenchSampleMaterials[0].localFile),
        bidReviewSampleMaterial.label,
      );
      assert.deepEqual(f.store.inputs(sample.runId!)[0].sampleMaterials, [
        bidReviewSampleMaterial,
      ]);

      // An existing conversation can change its workbench while an already-submitted task is running.
      const c = f.store.conversation(sample.conversationId!);
      const cli = f.fixtures[toolId],
        sampleRun = f.store.run(sample.runId!);
      const workflowCall = async (args: object) => {
        const id = randomUUID();
        cli.emit("request", {
          id,
          method: "item/tool/call",
          params: {
            threadId: sampleRun.threadId,
            turnId: sampleRun.turnId,
            callId: id,
            tool: "selfme_workflow",
            arguments: args,
          },
        });
        await until(() => cli.responses.has(id));
        const reply = cli.responses.get(id) as {
          success: boolean;
          contentItems: { text: string }[];
        };
        assert.ok(reply.success, reply.contentItems[0]?.text);
        return JSON.parse(reply.contentItems[0].text);
      };
      const assignment = await workflowCall({
        action: "start",
        title: "核对样例",
        steps: ["review"],
      });
      const receipt = await workflowCall({
        action: "record",
        assignmentId: assignment.id,
        revision: 1,
        stepId: "review",
        state: "done",
        note: "已核对时间。",
        source: "采购文件 BG-01 第 1 条",
      });
      assert.equal(receipt.record.state, "done");
      assert.equal(
        (await workflowCall({ action: "list" }))[0].id,
        assignment.id,
      );
      const change = (workbenchId: string | null) =>
        f.runtime.command({
          type: "conversation.workbench",
          conversationId: c.id,
          workbenchId,
          locale: "en",
        });
      await change(null);
      assert.equal(f.store.conversation(c.id).workbench, undefined);
      assert.equal(f.store.run(sample.runId!).workbench?.id, "bid-preparation");
      const queued = randomUUID();
      await f.runtime.command({
        type: "conversation.message.queue",
        conversationId: c.id,
        afterRunId: sample.runId!,
        commandId: queued,
        text: "下一项再聊时间安排。",
        draft: { text: "下一项再聊时间安排。" },
      });
      assert.equal(
        f.store.pendingRunningMessage(queued)?.routing?.workbench,
        null,
      );
      await assert.rejects(
        f.runtime.command({
          type: "conversation.message.route",
          action: "join",
          runId: sample.runId!,
          inputId: queued,
          commandId: randomUUID(),
        }),
        /不同的工作台/,
      );
      await change("bid-preparation");
      assert.equal(f.store.conversation(c.id).workbench?.locale, "en");
      assert.equal(f.store.conversation(c.id).projectId, c.projectId);
      assert.equal(f.store.conversation(c.id).cwd, c.cwd);
      await f.fixtures[toolId].finish(
        f.store.run(sample.runId!).threadId!,
        "材料已核对。",
      );
      await until(
        () =>
          !!f.store.input(queued)?.runId &&
          !!f.store.run(f.store.input(queued)!.runId).turnId,
      );
      const next = f.store.run(f.store.input(queued)!.runId);
      assert.equal(next.workbench, null);
      const nextPrompt = f.fixtures[toolId].calls.findLast(
        ({ method }) => method === "turn/start",
      )!.p.input[0].text;
      const queuedFrame = JSON.parse(nextPrompt.slice(nextPrompt.indexOf("{")));
      assert.equal(queuedFrame.workbench, null);
      assert.equal(queuedFrame.workbenchSampleMaterials, undefined);
      assert.deepEqual(f.store.inputs(sample.runId!)[0].sampleMaterials, [
        bidReviewSampleMaterial,
      ]);
    } finally {
      await f.close();
    }
  });
}

test("switching between saved workbenches preserves chat ownership, manual experts and permissions, and freezes old records", async () => {
  const f = await setup();
  try {
    const task = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      text: "先记一下。",
      expertIds: ["research"],
      commandId: randomUUID(),
    });
    const c = f.store.conversation(task.conversationId!);
    const change = (workbenchId: string | null) =>
      f.runtime.command({
        type: "conversation.workbench",
        conversationId: c.id,
        workbenchId,
        locale: "zh-CN",
      });
    await until(() => !!f.store.run(task.runId!).turnId);
    f.store.db
      .prepare(
        "UPDATE runs SET data=json_remove(data,'$.workbench') WHERE id=?",
      )
      .run(task.runId!);
    const before = f.store.conversations().length;
    await change("bid-preparation");
    assert.equal(f.store.run(task.runId!).workbench, null);
    assert.deepEqual(
      f.runtime.collaboration
        .delegationContext(task.runId!)
        .experts.map((role) => role.id),
      ["research"],
    );
    assert.deepEqual(f.store.conversation(c.id).expertIds, [
      "research",
      "materials",
      "verification",
    ]);
    await assert.rejects(
      f.runtime.command({
        type: "conversation.expert",
        conversationId: c.id,
        roleId: "materials",
        action: "remove",
      }),
      /工作台的固定成员/,
    );
    await f.runtime.command({
      type: "conversation.experts.add",
      conversationId: c.id,
      roleIds: ["materials"],
      expertToolOverrides: { materials: "codex" },
    });
    assert.deepEqual(
      f.runtime.collaboration
        .delegationContext(task.runId!)
        .experts.map((role) => role.id),
      ["research"],
    );
    const customId = randomUUID();
    await f.runtime.command({
      type: "workbench.create",
      expectedRevision: 0,
      workbench: {
        id: customId,
        category: null,
        title: "我的复核",
        description: "只查总价",
        materials: "",
        deliverables: "",
        exampleTask: "",
      },
    });
    await change(customId);
    assert.deepEqual(
      f.store.conversation(c.id).workbench?.composition.experts,
      [],
    );
    await assert.rejects(
      change("nonexistent-workbench"),
      /工作台已无法用于对话/,
    );
    assert.equal(f.store.conversation(c.id).workbench?.id, customId);
    await change("study-planning");
    assert.equal(f.store.conversation(c.id).workbench?.id, "study-planning");
    await change(null);
    const after = f.store.conversation(c.id);
    assert.equal(f.store.conversations().length, before);
    assert.equal(after.cwd, c.cwd);
    assert.equal(after.projectId, c.projectId);
    assert.deepEqual(after.approvalPolicy, c.approvalPolicy);
    assert.deepEqual(after.expertIds, [
      "research",
      "materials",
      "verification",
    ]);
    assert.equal(after.workbench, undefined);
    await f.runtime.command({
      type: "conversation.expert",
      conversationId: c.id,
      roleId: "materials",
      action: "remove",
    });
    assert.deepEqual(f.store.conversation(c.id).expertIds, [
      "research",
      "verification",
    ]);
    await f.codex.finish(f.store.run(task.runId!).threadId!, "已记录。");
    await until(() => f.store.run(task.runId!).status === "completed");
    const independent = {
      type: "conversation.start" as const,
      commandId: randomUUID(),
      text: "只看我选过的这份材料。",
      sampleWorkbenchId: "bid-preparation",
      sampleMaterials: [bidReviewSampleMaterial],
    };
    await assert.rejects(
      f.runtime.command({
        ...independent,
        sampleMaterials: [
          {
            kind: "file",
            path: path.join(f.root, "not-selected.txt"),
            label: "not-selected.txt",
          },
        ],
      }),
      /样例材料已变化/,
    );
    const result = await f.runtime.command(independent);
    await until(() => !!f.store.run(result.runId!).turnId);
    const prompt = f.codex.calls.findLast(
      ({ method }) => method === "turn/start",
    )!.p.input[0].text;
    const frame = JSON.parse(prompt.slice(prompt.indexOf("{")));
    assert.equal(frame.workbench, null);
    assert.equal(
      frame.workbenchSampleMaterials[0].label,
      bidReviewSampleMaterial.label,
    );
    assert.equal(frame.referencedCapabilities, undefined);
  } finally {
    await f.close();
  }
});

test("a custom workbench sends only the explicitly selected sample materials, without introducing their skill or altering later turns", async () => {
  const f = await setup();
  try {
    const id = randomUUID();
    const file = path.join(await realpath(f.root), "review-notes.txt");
    await writeFile(file, "Sample scenario");
    const picked = { kind: "file" as const, path: file, label: "Review notes" };
    const composition = {
      instructions: { "zh-CN": "直接核对", en: "Check directly" },
      skills: [],
      experts: [],
    };
    const example = {
      id,
      title: "采购样例",
      description: "核对材料",
      category: null,
      materials: "采购资料",
      deliverables: "摘要",
      exampleTask: "核对材料",
      composition,
      sampleMaterials: [bidReviewSampleMaterial, picked],
    };
    const create = {
      type: "workbench.create" as const,
      workbench: example,
      expectedRevision: 0,
    };
    await assert.rejects(f.runtime.command(create), /选择器/);
    await f.runtime.command({
      type: "workbench.grantSampleFiles",
      paths: [file],
    });
    await f.runtime.command(create);
    const supplement = path.join(await realpath(f.root), "updated-prices.txt");
    await writeFile(supplement, "Additional price information");
    const text =
      "请结合我补充的报价核对保留的样例。" +
      LOCAL_ATTACHMENTS_HEADER +
      "- " +
      JSON.stringify(supplement);
    const start = {
      type: "conversation.start" as const,
      text,
      projectId: f.projectId,
      commandId: randomUUID(),
      workbenchId: id,
      workbenchLocale: "en" as const,
    };
    await assert.rejects(
      f.runtime.command({
        ...start,
        sampleMaterials: [{ ...picked, path: path.join(f.root, "unselected") }],
      }),
      /材料已变化/,
    );
    await assert.rejects(
      f.runtime.command({
        ...start,
        workbenchId: undefined,
        sampleMaterials: [picked],
      }),
      /所属的工作台/,
    );
    await assert.rejects(
      f.runtime.command({
        ...start,
        sampleMaterials: [
          {
            ...bidReviewSampleMaterial,
            path: "resources/capabilities/../private.md",
          },
        ],
      }),
    );
    assert.deepEqual(f.store.conversations(), []);
    const task = await f.runtime.command({
      ...start,
      sampleMaterials: [bidReviewSampleMaterial],
    });
    await until(() => !!f.store.run(task.runId!).turnId);
    const prompt = () =>
      f.codex.calls.findLast(({ method }) => method === "turn/start")!.p
        .input[0].text as string;
    const frame = JSON.parse(prompt().slice(prompt().indexOf("{")));
    assert.equal(frame.goal, start.text);
    assert.equal(frame.referencedCapabilities, undefined);
    assert.equal(prompt().includes(file), false);
    assert.equal(frame.workbench.instructions, "Check directly");
    assert.equal(
      f.store.conversation(task.conversationId!).workbench?.locale,
      "en",
    );
    assert.equal(frame.workbenchSampleMaterials.length, 1);
    assert.equal(frame.workbenchSampleMaterials[0].available, true);
    assert.equal(
      path.basename(frame.workbenchSampleMaterials[0].localFile),
      bidReviewSampleMaterial.label,
    );
    assert.deepEqual(f.store.input(start.commandId)?.sampleMaterials, [
      bidReviewSampleMaterial,
    ]);
    assert.equal(f.store.input(start.commandId)?.text, text);
    const run = f.store.run(task.runId!);
    await f.codex.finish(run.threadId!, "样例已核对。");
    await until(() => f.store.run(run.id).status === "completed");
    await f.runtime.command({
      type: "workbench.update",
      expectedRevision: 1,
      workbench: {
        ...example,
        composition: { ...composition, instructions: { "zh-CN": "", en: "" } },
      },
    });
    const next = await f.runtime.command({
      type: "conversation.message",
      conversationId: task.conversationId!,
      commandId: randomUUID(),
      text: "起草新的合同。",
    });
    await until(() => !!f.store.run(next.runId!).turnId);
    const nextFrame = JSON.parse(prompt().slice(prompt().indexOf("{")));
    assert.equal(nextFrame.workbenchSampleMaterials, undefined);
    assert.equal(nextFrame.workbench.instructions, "Check directly");
    assert.equal(prompt().includes(file), false);

    await rm(file);
    const sendMissing = () =>
      f.runtime.command({
        ...start,
        commandId: randomUUID(),
        sampleMaterials: [picked],
      });
    await assert.rejects(sendMissing(), /重新选择/);
    if (process.platform !== "win32") {
      const replacement = path.join(
        await realpath(f.root),
        "different-file.txt",
      );
      await writeFile(replacement, "Never read as a sample");
      await symlink(replacement, file);
      await assert.rejects(sendMissing(), /重新选择/);
    }
  } finally {
    await f.close();
  }
});

test("a selected workbench exhibit remains readable as an attachment when its skill is disabled", async () => {
  const f = await setup();
  try {
    await f.runtime.command({
      type: "capabilities.change",
      id: "documents",
      action: "disable",
      expectedRevision: f.runtime.capabilities.snapshot().revision,
    });
    const task = await f.runtime.command({
      type: "conversation.start",
      workbenchId: "bid-preparation",
      text: "从这份材料中找出总价。",
      projectId: f.projectId,
      commandId: randomUUID(),
      sampleMaterials: [bidReviewSampleMaterial],
    });
    await until(() => !!f.store.run(task.runId!).turnId);
    const prompt = f.codex.calls.findLast(
      ({ method }) => method === "turn/start",
    )!.p.input[0].text;
    const frame = JSON.parse(prompt.slice(prompt.indexOf("{")));
    const [selected] = frame.workbenchSampleMaterials;
    assert.equal(selected.available, true);
    assert.equal(selected.readWith, undefined);
    assert.equal(
      path.basename(selected.localFile),
      bidReviewSampleMaterial.label,
    );
    assert.equal(selected.mime, "application/pdf");
    assert.equal(selected.content, undefined);
    assert.ok(
      frame.referencedCapabilities.every(
        (entry: { available: boolean; readWith?: unknown }) =>
          !entry.available && !entry.readWith,
      ),
    );
    assert.deepEqual(
      frame.workbenchSampleMaterials.map(
        (entry: { path: string }) => entry.path,
      ),
      [bidReviewSampleMaterial.path],
    );
    assert.throws(
      () =>
        f.runtime.capabilities.load(
          "bid-response-review",
          bidReviewSampleMaterial.label,
        ),
      /未启用/,
    );
    assert.equal(f.store.run(task.runId!).capabilityUses?.length ?? 0, 0);
  } finally {
    await f.close();
  }
});

test("a custom expert can be deleted once its workbench template and bound conversations release it", async () => {
  const f = await setup();
  try {
    const role = {
      id: "team-editor",
      name: "审稿人",
      summary: "复核文稿",
      instructions: "核对原文",
      tool: "inherit" as const,
    };
    await f.runtime.command({
      type: "role.save",
      role,
      expectedRevision: f.store.agentRoles().revision,
    });
    const id = randomUUID(),
      template = {
        id,
        title: "编辑部",
        description: "复核文稿",
        category: null,
        materials: "",
        deliverables: "",
        exampleTask: "",
        composition: {
          instructions: { "zh-CN": "", en: "" },
          experts: [{ id: role.id }],
          skills: [],
        },
      };
    await f.runtime.command({
      type: "workbench.create",
      workbench: template,
      expectedRevision: 0,
    });
    const task = await f.runtime.command({
      type: "conversation.start",
      text: "请核对",
      projectId: f.projectId,
      commandId: randomUUID(),
      workbenchId: id,
    });
    const remove = () =>
      f.runtime.command({
        type: "role.remove",
        roleId: role.id,
        expectedRevision: f.store.agentRoles().revision,
      });
    await assert.rejects(remove(), /编辑部/);
    await f.runtime.command({
      type: "workbench.update",
      expectedRevision: 1,
      workbench: {
        ...template,
        composition: { ...template.composition, experts: [] },
      },
    });
    await assert.rejects(remove(), /在该对话中/);
    await f.runtime.command({
      type: "conversation.workbench",
      conversationId: task.conversationId!,
      locale: "zh-CN",
      workbenchId: null,
    });
    await remove();
    assert.ok(
      !f.store.agentRoles().experts.some((expert) => expert.id === role.id),
    );
  } finally {
    await f.close();
  }
});

test("a deleted bid copy keeps its fixed experts in the bound conversation across restart, while manual members can leave", async () => {
  const f = await setup();
  let reopened: Runtime | undefined;
  try {
    const copyId = randomUUID();
    const copy = {
      id: copyId,
      title: "采购组投标",
      sourceId: "bid-preparation",
      category: null,
      description: "核对公共采购项目材料",
      materials: "公告和报价",
      deliverables: "差异清单",
      exampleTask: "",
    };
    await f.runtime.command({
      type: "workbench.create",
      workbench: copy,
      expectedRevision: 0,
    });
    const command = {
      type: "conversation.start" as const,
      workbenchId: copyId,
      projectId: f.projectId,
      expertIds: ["research", "verification"],
      text: "先核对附件",
      commandId: randomUUID(),
    };
    const task = await f.runtime.command(command);
    await until(() => !!f.store.run(task.runId!).turnId);
    const ownerId = task.conversationId!;
    const run = f.store.run(task.runId!);
    await f.codex.finish(run.threadId!, "已核对附件。");
    await until(() => f.store.run(run.id).status === "completed");
    assert.deepEqual(f.store.conversation(ownerId).expertIds, [
      "research",
      "verification",
      "materials",
    ]);
    assert.equal(
      f.store.conversation(ownerId).workbench?.title["zh-CN"],
      copy.title,
    );
    await assert.rejects(
      f.runtime.command({
        type: "conversation.expert",
        conversationId: ownerId,
        roleId: "verification",
        action: "remove",
      }),
      /固定成员/,
    );
    await f.runtime.command({
      type: "conversation.expert",
      conversationId: ownerId,
      roleId: "research",
      action: "remove",
    });
    await f.runtime.command({
      type: "workbench.remove",
      id: copyId,
      expectedRevision: 1,
    });
    assert.equal(
      (await f.runtime.command(command)).conversationId,
      ownerId,
      "Idempotent replay must survive catalog removal",
    );
    for (const unavailable of [copyId, "nonexistent-workbench"]) {
      await assert.rejects(
        f.runtime.command({
          ...command,
          commandId: randomUUID(),
          workbenchId: unavailable,
        }),
        /工作台已无法用于对话/,
      );
    }
    await f.runtime.command({
      type: "capabilities.change",
      id: "documents",
      action: "disable",
      expectedRevision: f.runtime.capabilities.snapshot().revision,
    });
    await f.runtime.close();
    const store = new Store(path.join(f.root, "data", "selfme.sqlite"));
    reopened = new Runtime(store, f.options);
    await reopened.connect("codex");
    const again = await reopened.command({
      type: "conversation.message",
      conversationId: ownerId,
      text: "继续核对报价",
      commandId: randomUUID(),
    });
    await until(() => !!store.run(again.runId!).turnId);
    const payload = f.codex.calls.findLast(
      ({ method }) => method === "turn/start",
    )!.p.input[0].text;
    const frame = JSON.parse(payload.slice(payload.indexOf("{")));
    assert.equal(frame.workbench.id, copyId);
    assert.equal(frame.workbench.title, copy.title);
    assert.deepEqual(
      frame.workbench.experts.map((role: { id: string }) => role.id).sort(),
      ["materials", "verification"],
    );
    assert.deepEqual(
      frame.delegation.experts.map((role: { id: string }) => role.id).sort(),
      ["materials", "verification"],
    );
    assert.equal(frame.referencedCapabilities.length, 2);
    assert.ok(
      frame.referencedCapabilities.every(
        (s: { available: boolean; readWith?: unknown }) =>
          !s.available && !s.readWith,
      ),
    );
    assert.equal(store.run(again.runId!).capabilityUses?.length ?? 0, 0);
  } finally {
    if (reopened) {
      await reopened.close();
      await rm(f.root, { recursive: true, force: true });
    } else await f.close();
  }
});

test("ordinary resume carries confirmed clicks and browser preference across all eight CLIs", async () => {
  for (const tool of AGENT_TOOL_IDS) {
    const counter = counterWindow();
    const f = await setup(counter.driver);
    try {
      await f.runtime.browser.prefer("chrome", 0);
      const job = await beginCounter(f, tool, counter.window.id);
      assert.equal(
        f.runtime.computerUse?.view().session?.activity?.phase,
        "waiting",
      );
      const action = job.repeat(["control-1", "control-2"], 8);
      void action.catch(() => {});
      await until(
        () =>
          !!f.runtime.computerUse?.view().session?.activity?.clicks?.completed,
      );
      assert.equal(
        f.runtime.computerUse?.view().session?.activity?.clicks?.completed,
        counter.clicks.length,
      );
      await f.runtime.command({
        type: "run.pause",
        runId: job.runId,
        commandId: randomUUID(),
      });
      await until(() => job.run().status === "paused");
      await action.catch(() => {});
      const done = counter.clicks.length;
      assert.ok(done >= 1 && done < 8);
      await f.runtime.command({
        type: "run.resume",
        runId: job.runId,
        commandId: randomUUID(),
      });
      await until(() => !!job.run().turnId && job.run().turnId !== job.turn);
      const prompt = job.cli.calls
        .filter((c) => c.method === "turn/start")
        .at(-1)!.p.input[0].text;
      assert.match(prompt, /browserPreference"\s*:\s*"Google Chrome"/);
      assert.match(prompt, /computerAdjustment/);
      assert.match(prompt, new RegExp('"remaining"\\s*:\\s*' + (8 - done)));
      assert.equal(counter.clicks.length, done);
    } finally {
      await f.close();
    }
  }
});

test("native round limit followed by a stalled check pauses without replay, and carries uncertainty on resume", async () => {
  const f = await setup(undefined, { computerRecoveryTimeoutMs: 70 });
  try {
    const task = await f.runtime.command({
      type: "conversation.start",
      projectId: f.projectId,
      toolId: "codex",
      text: "Operate an app",
      commandId: randomUUID(),
    });
    const runId = task.runId!,
      read = () => f.store.run(runId);
    await until(() => !!read().turnId);
    const { threadId, turnId } = read();
    function notify(id: string, failed = false) {
      f.codex.emit("notification", {
        method: failed ? "item/completed" : "item/started",
        params: {
          threadId,
          turnId,
          item: {
            type: "mcpToolCall",
            id,
            server: "cua_repl",
            tool: "js",
            status: failed ? "failed" : "inProgress",
            ...(failed
              ? {
                  error: {
                    message:
                      "input_required did not complete within 10 MRTR rounds",
                  },
                }
              : {}),
          },
        },
      });
    }
    notify("initial");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(read().status, "running");
    notify("initial", true);
    notify("verify");
    assert.equal(f.store.activeItem(runId, "mcpToolCall")?.id, "verify");
    await until(() => read().status === "paused");
    assert.ok(read().nativeComputerUncertain);
    assert.equal(f.store.item(runId, "verify").status, "interrupted");
    assert.equal(
      f.codex.calls.filter((c) => c.method === "turn/interrupt").length,
      1,
    );
    await f.runtime.command({
      type: "run.resume",
      runId,
      commandId: randomUUID(),
    });
    await until(() => !!read().turnId && read().turnId !== turnId);
    assert.match(
      f.codex.calls.filter((c) => c.method === "turn/start").at(-1)!.p.input[0]
        .text,
      /nativeComputerRecovery/,
    );
  } finally {
    await f.close();
  }
});
test("missing desktop and web operations cannot silently finish a task", async () => {
  for (const tool of ["selfme_computer", "selfme_browser"]) {
    const f = await setup(counterWindow().driver);
    try {
      const task = await f.runtime.command({
        type: "conversation.start",
        projectId: f.projectId,
        toolId: "antigravity",
        text: "Check the window",
        commandId: randomUUID(),
      });
      const cli = f.fixtures.antigravity;
      const runId = task.runId!;
      await until(() => !!f.store.run(runId).turnId);
      const { threadId, turnId } = f.store.run(runId);
      const id = randomUUID();
      cli.emit("request", {
        id,
        method: "item/tool/call",
        params: {
          threadId,
          turnId,
          tool,
          callId: id,
          arguments: tool === "selfme_computer" ? { command: "observe" } : {},
        },
      });
      await until(() => cli.responses.has(id));
      const reply = cli.responses.get(id) as {
        success: boolean;
        contentItems: { text: string }[];
      };
      assert.equal(reply.success, false);
      assert.match(reply.contentItems[0].text, /operation/);
      assert.doesNotMatch(reply.contentItems[0].text, /Invalid option/);
      await cli.finish(threadId!, "All done.");
      await until(() => f.store.run(runId).status === "paused");
      assert.match(f.store.run(runId).summary, /参数有误/);
    } finally {
      await f.close();
    }
  }
});

test("all CLIs share current personal preferences across projects, with no memory tools or preference data when off", async () => {
  const f = await setup();
  try {
    const view = () => f.runtime.snapshot().personalMemory!;
    assert.deepEqual(view(), { mode: "off", revision: 0, entries: [] });
    const configure = async (mode: "explicit" | "off" | "auto") => {
      const command = {
        type: "memory.personal.change",
        change: { action: "configure", mode },
        commandId: randomUUID(),
        expectedRevision: view().revision,
      };
      await f.runtime.command(command);
      await f.runtime.command(command);
      assert.equal(view().revision, command.expectedRevision + 1);
    };
    const tool = "selfme_personal_memory";
    const start = async (
      toolId: AgentToolId,
      text: string,
      inProject: boolean,
    ) => {
      const cli = f.fixtures[toolId];
      const commandId = randomUUID();
      const sent = await f.runtime.command({
        type: "conversation.start",
        toolId,
        ...(inProject ? { projectId: f.projectId } : {}),
        text,
        commandId,
      });
      const current = () => f.store.run(sent.runId!);
      await until(() => !!current().turnId);
      const frame = cli.calls.findLast(({ method }) => method === "turn/start")!
        .p.input[0].text;
      const request = cli.calls.findLast(
        ({ method }) => method === "thread/start",
      )!.p;
      const data = JSON.parse(frame.slice(frame.indexOf("\n") + 1));
      const finish = async () => {
        const run = current();
        await cli.finish(run.threadId!, "收到。", run.revision);
        await until(() => current().status === "completed");
      };
      return {
        finish,
        data,
        frame,
        request,
        id: commandId,
        provided: request.dynamicTools.some(
          (t: { name: string }) => t.name === tool,
        ),
        call: (args: object) =>
          callNativeTool(cli, current(), tool, {
            inputId: commandId,
            action: "remember",
            area: "comparison",
            ...args,
          }),
      };
    };
    await configure("explicit");
    for (const [index, toolId] of AGENT_TOOL_IDS.entries()) {
      const text =
        "比较方案时请先说明" +
        [
          "维护成本",
          "发布时间",
          "已知风险",
          "人员需求",
          "可行性",
          "迁移成本",
          "对既有功能的影响",
          "验证方式",
        ][index];
      const chat = await start(toolId, "请记住，以后" + text, index % 2 === 0);
      assert.equal(chat.provided, true, toolId);
      assert.deepEqual(chat.data.personalMemory.inputIds, [chat.id]);
      assert.match(
        chat.request.developerInstructions,
        /selfme_personal_memory/,
      );
      if (index)
        assert.ok(
          chat.data.personalMemory.entries.some(
            (e: { text: string }) => e.text === view().entries[0].text,
          ),
        );
      assert.equal((await chat.call({ action: "learn", text })).success, false);
      assert.equal(
        (await chat.call({ text: "model invention" })).success,
        false,
      );
      const reply = await chat.call({ text });
      assert.equal(reply.success, true, JSON.stringify(reply));
      assert.equal(view().entries[0].text, text);
      await chat.finish();
    }
    const unrelated = await start("qwen", "解释这个错误。", true);
    assert.deepEqual(unrelated.data.personalMemory.entries, []);
    await configure("off");
    assert.equal(
      (await unrelated.call({ text: "解释这个错误。" })).success,
      false,
    );
    await unrelated.finish();
    assert.equal(view().entries.length, AGENT_TOOL_IDS.length);
    const closed = await start("kimi", "比较方案", false);
    assert.equal(closed.provided, false);
    assert.equal(closed.data.personalMemory, undefined);
    assert.doesNotMatch(closed.frame, /维护成本|发布时间/);
    await closed.finish();
    await configure("auto");
    const auto = await start("dsh", "我习惯在翻译时保留产品原名。", false);
    assert.equal(
      (
        await auto.call({
          action: "learn",
          text: "翻译时保留产品原名",
          area: "translation",
        })
      ).success,
      true,
    );
    assert.equal(view().entries[0].source, "learned");
    await auto.finish();
    await f.runtime.command({
      type: "memory.personal.change",
      change: { action: "clear" },
      expectedRevision: view().revision,
      commandId: randomUUID(),
    });
    assert.deepEqual(view().entries, []);
  } finally {
    await f.close();
  }
});

for (const tool of AGENT_TOOL_IDS) {
  test(`${tool}: failed session setup releases the project, a lost execution holds it until reconciled`, async () => {
    const f = await setup();
    let setupStarted = false;
    const releaseSetup = Promise.withResolvers<void>();
    const releaseFirstTurn = Promise.withResolvers<void>();
    let firstTurn = true;
    const client = f.fixtures[tool];
    const other = tool === "codex" ? "claude" : "codex";
    const request = client.request.bind(client);
    client.request = async <T>(method: string, params: unknown) => {
      if (
        method === "thread/start" &&
        !(params as { ephemeral?: boolean }).ephemeral
      ) {
        setupStarted = true;
        await releaseSetup.promise;
      }
      const result = await request<T>(method, params);
      if (method === "turn/start" && firstTurn) {
        firstTurn = false;
        await releaseFirstTurn.promise;
      }
      return result;
    };
    const start = async (toolId: AgentToolId, text: string) =>
      (
        await f.runtime.command({
          type: "conversation.start",
          projectId: f.projectId,
          text,
          toolId,
          commandId: randomUUID(),
        })
      ).runId!;
    const pause = (runId: string) =>
      f.runtime.command({ type: "run.pause", runId, commandId: randomUUID() });
    const dispatches = () =>
      client.calls.filter((c) => c.method === "turn/start").length;
    try {
      const setupOnly = await start(tool, "Check the supply list.");
      await until(() => setupStarted);
      const next = await start(other, "Check the stock room.");
      await until(() => f.store.run(next).waitingForRunId === setupOnly);
      client.emit(
        "disconnected",
        Error("Disconnected before thread acceptance"),
      );
      await until(() => !!f.store.run(next).turnId);
      assert.equal(f.store.run(setupOnly).status, "failed");
      releaseSetup.resolve();
      await pause(next);
      await until(() => f.store.run(next).status === "paused");
      assert.equal(f.store.run(setupOnly).threadId, null);
      assert.equal(dispatches(), 0);

      const owner = await start(tool, "Revise the shared stock list.");
      await until(() => !!f.store.run(owner).turnId);
      const first = await start(other, "Recount the same items.");
      const second = await start(tool, "Publish the counts.");
      await until(() =>
        [first, second].every(
          (id) => f.store.run(id).waitingForRunId === owner,
        ),
      );
      const { threadId, turnId } = f.store.run(owner);
      client.emit("notification", {
        method: "item/started",
        params: {
          threadId,
          turnId,
          item: {
            id: randomUUID(),
            type: "commandExecution",
            command: "node update-stock.mjs",
            status: "inProgress",
          },
        },
      });
      client.emit("disconnected", Error("Disconnected during execution"));
      assert.equal(f.store.run(owner).status, "recoverable");
      assert.equal(f.store.run(second).status, "starting");
      await assert.rejects(start(other, "Review new stock."), /核对上一项任务/);
      // Pausing a different waiter schedules all runs sharing the project.
      await pause(second);
      await until(() => f.store.run(second).status === "paused");
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(f.store.run(first).waitingForRunId, owner);
      assert.equal(f.store.run(first).turnId, null);
      // An older paused conversation already has an accepted turn. Its
      // explicit continuation must pass the same gate as a first dispatch.
      const original = f.store.run(next).turnId;
      await f.runtime.command({
        type: "run.resume",
        runId: next,
        commandId: randomUUID(),
      });
      await until(() => f.store.run(next).waitingForRunId === owner);
      assert.equal(f.store.run(next).turnId, original);
      await pause(next);
      await until(() => f.store.run(next).status === "paused");
      assert.equal(dispatches(), 1);
      client.turns.get(threadId!)!.status = "interrupted";
      await f.runtime.command({
        type: "run.resume",
        runId: owner,
        commandId: randomUUID(),
      });
      await until(() => dispatches() === 2);
      assert.equal(f.store.run(first).turnId, null);
      const recoveredTurn = f.store.run(owner).turnId;
      assert.notEqual(recoveredTurn, turnId);
      releaseFirstTurn.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(f.store.run(owner).turnId, recoveredTurn);
      await client.finish(threadId!, "Checked the existing counts.");
      await until(() => !!f.store.run(first).turnId);
      assert.equal(f.store.run(first).waitingForRunId, null);
      assert.equal(f.store.run(second).status, "paused");
      assert.equal(dispatches(), 2);
    } finally {
      releaseSetup.resolve();
      releaseFirstTurn.resolve();
      await f.close();
    }
  });
}
