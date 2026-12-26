import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  realpath,
  mkdir,
  writeFile,
  chmod,
  readFile,
  rm,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { DshClient } from "../packages/engine/src/dsh/client.ts";
import { findDsh } from "../packages/engine/src/dsh/executable.ts";
import { DshPolicyBridge } from "../packages/engine/src/dsh/bridge.ts";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { NativeSessionUnavailable } from "../packages/engine/src/native-session.ts";
import { computerDecisionDeclined } from "../packages/engine/src/computer-consent.ts";
import {
  approvalChoices,
  buildPrompt,
  validatePromptContent,
} from "../packages/engine/src/prompts.ts";
import {
  permissionView,
  phasePermission,
} from "../packages/engine/src/codex/permissions.ts";
import type { Run, RunView } from "../packages/contracts/src/contracts.ts";
type Value = Record<string, any>;
async function fixture() {
  const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-dsh-test-")),
    ),
    cwd = path.join(root, "project"),
    native = path.join(root, "native"),
    wrapper = path.join(root, "dsh");
  await mkdir(cwd);
  await mkdir(native);
  const source = pathToFileURL(
    path.resolve("tests/fixtures/dsh-protocol.mjs"),
  ).href;
  await writeFile(
    wrapper,
    `#!${process.execPath}\nif(process.argv.includes('--version')){console.log('0.2.2-rc.1')}else if(process.argv.includes('--help')){console.log('DeepSeek Harness --profile')}else{process.argv.push('--fixture-store',${JSON.stringify(native)});import(${JSON.stringify(source)})}\n`,
  );
  await chmod(wrapper, 0o700);
  const store = new Store(path.join(root, "selfme.sqlite")),
    client = new DshClient(wrapper, { store }),
    requests: Value[] = [],
    items: Value[] = [],
    finished: Value[] = [];
  client.on("request", (r) => requests.push(r));
  client.on("notification", (n) => {
    if (n.method === "item/completed") items.push(n.params.item);
    if (n.method === "turn/completed") finished.push(n.params.turn);
  });
  return {
    root,
    cwd,
    native,
    wrapper,
    store,
    client,
    requests,
    items,
    finished,
    async close() {
      await client.close();
      store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function wait(fn: () => boolean, label = "condition") {
  const end = Date.now() + 15000;
  while (!fn()) {
    assert.ok(Date.now() < end, "Timed out: " + label);
    await sleep(15);
  }
}
async function start(
  f: Awaited<ReturnType<typeof fixture>>,
  text: string,
  p: Value = {},
) {
  const r = await f.client.request<Value>("thread/start", { cwd: f.cwd, ...p });
  assert.equal(r.modelSource, "configuration");
  await f.client.request("turn/start", {
    threadId: r.thread.id,
    input: [{ type: "text", text }],
    clientUserMessageId: crypto.randomUUID(),
  });
  return r.thread.id as string;
}

test("DeepSeek identity, native model choices and exact per-model efforts are verified without a model prompt", async () => {
  const f = await fixture();
  try {
    assert.equal((await findDsh(f.wrapper)).version, "0.2.2-rc.1");
    await f.client.connect();
    const models = await f.client.request<Value>("model/list", {});
    assert.equal(models.data.length, 2);
    assert.deepEqual(
      models.data.map((m: Value) =>
        m.supportedReasoningEfforts.map((e: Value) => e.reasoningEffort),
      ),
      [
        ["off", "low", "high", "max"],
        ["high", "max"],
      ],
    );
    assert.ok(models.data.every((m: Value) => !m.supportsSpeed));
    const c = await f.client.request<Value>("config/read", { cwd: f.cwd });
    assert.equal(c.config.model, models.data[0].model);
    assert.equal(c.config.model_provider, "fixture-relay");
    await writeFile(
      f.wrapper,
      `#!${process.execPath}\nif(process.argv.includes('--version'))console.log('0.2.2');else console.log('distributed shell');`,
    );
    await assert.rejects(findDsh(f.wrapper), /不是 DeepSeek Harness/);
  } finally {
    await f.close();
  }
});

test("DSH resumes a native session with the role’s new effort before admitting a turn", async () => {
  const f = await fixture();
  try {
    await f.client.connect();
    const { thread, reasoningEffort } = await f.client.request<Value>(
      "thread/start",
      {
        cwd: f.cwd,
        config: { model_reasoning_effort: "max" },
      },
    );
    assert.equal(reasoningEffort, "max");
    const turn = {
      threadId: thread.id,
      effort: "off",
      input: [{ type: "text", text: "hello" }],
    };
    await assert.rejects(f.client.request("turn/start", turn), /推理强度/);
    const resumed = await f.client.request<Value>("thread/resume", {
      cwd: f.cwd,
      threadId: thread.id,
      config: { model_reasoning_effort: "off" },
    });
    assert.equal(resumed.thread.id, thread.id);
    assert.equal(resumed.reasoningEffort, "off");
    await f.client.request("turn/start", turn);
    await wait(() => f.finished.length === 1);
  } finally {
    await f.close();
  }
});

test("DSH compaction brackets require the owned native turn; standalone compaction has no visible turn", async () => {
  const f = await fixture();
  try {
    const events: Value[] = [];
    f.client.on("notification", (event) => {
      if (
        event.params.item?.type === "contextCompaction" ||
        event.method === "agent/contextCompacted"
      )
        events.push(event);
    });
    await f.client.connect();
    const threadId = await start(f, "[COMPACTION]");
    await wait(() => f.finished.length === 1);
    assert.deepEqual(
      events.map((e) => [
        e.params.item?.id ?? e.params.id,
        e.params.item?.status,
      ]),
      [
        ["dsh-compaction:work", "inProgress"],
        ["dsh-compaction:work", "completed"],
        ["dsh-compaction:failed", "failed"],
        ["dsh-compaction:standalone", undefined],
      ],
    );
    assert.ok(events.every((e) => e.params.threadId === threadId));
    assert.equal(events.at(-1)?.params.turnId, undefined);
    assert.ok(!JSON.stringify(events).includes("PRIVATE"));
  } finally {
    await f.close();
  }
});

test("native permission facts, read-only enforcement and unsupported Fast remain truthful", async () => {
  const f = await fixture();
  try {
    await f.client.connect();
    const native = await f.client.request<Value>("permissions/read", {
      cwd: f.cwd,
    });
    assert.equal(native.policy.nativeMode, "workspace-write");
    const view = permissionView(null, native.policy, native.requirements);
    assert.equal(view.toolName, "DeepSeek Harness");
    assert.equal(
      view.options.find((o) => o.id === "auto-review")!.available,
      false,
    );
    const full = await f.client.request<Value>("permissions/read", {
      cwd: f.cwd,
      mode: "full-access",
    });
    assert.equal(full.policy.sandbox.type, "dangerFullAccess");
    const p = phasePermission(native.policy, "discover", [f.cwd]);
    assert.equal(p.nativeMode, "read-only");
    const id = await start(f, "[APPROVE] [DEVELOP]", {
      readOnly: true,
      nativePermissionMode: "read-only",
    });
    await wait(() => f.finished.length === 1);
    assert.equal(f.requests.length, 0);
    assert.equal(
      JSON.parse(await readFile(path.join(f.native, "approval.json"), "utf8"))
        .outcome,
      "rejected",
    );
    assert.equal(
      (await f.client.request<Value>("thread/read", { threadId: id })).readOnly,
      true,
    );
    await assert.rejects(
      f.client.request("thread/start", { cwd: f.cwd, serviceTier: "priority" }),
      /速度/,
    );
  } finally {
    await f.close();
  }
});

test("native desktop onboarding and app grants display localized, complete scopes and send original selections", async () => {
  const f = await fixture();
  try {
    const seen: string[] = [];
    f.client.on("request", (r) => {
      const prompt = buildPrompt(r, { toolId: "dsh", revision: 1 } as Run)!;
      const id = prompt.operation!.name;
      seen.push(id);
      const first = id === "cua-first-use";
      const input = id === "cua-system-input";
      assert.equal(
        prompt.title,
        first
          ? "首次使用电脑操作"
          : input
            ? "允许使用系统鼠标和键盘？"
            : "允许操作「Example」？",
      );
      assert.ok(!prompt.summary?.includes("Once allowed"));
      assert.deepEqual(
        prompt.computerChoices?.map((o) => o.label),
        first
          ? ["知道了"]
          : input
            ? ["仅本次", "不允许"]
            : ["本次会话允许", "不允许", "始终允许", "始终拒绝"],
      );
      assert.deepEqual(Object.keys(prompt.schema!.properties as object), [id]);
      const content = {
        [id]: first ? "Got it" : input ? "Allow once" : "Always deny",
      };
      if (input) {
        assert.match(prompt.summary ?? "", /前台窗口/);
        assert.ok(!computerDecisionDeclined(r, "accept", content));
        assert.ok(computerDecisionDeclined(r, "accept", { [id]: "Deny" }));
      } else if (!first) {
        assert.ok(computerDecisionDeclined(r, "accept", content));
        assert.ok(
          !computerDecisionDeclined(r, "accept", {
            [id]: "Allow for this session",
          }),
        );
        assert.ok(computerDecisionDeclined(r, "decline"));
        assert.match(
          buildPrompt(r, { toolId: "dsh", executionLocale: "en" } as Run)!
            .title,
          /Example/,
        );
      }
      validatePromptContent(prompt.schema!, content);
      f.client.respond(r.id, { action: "accept", content });
    });
    await start(f, "[COMPUTER_CONSENT]");
    await wait(() => f.finished.length === 1);
    assert.deepEqual(seen, [
      "cua-first-use",
      "cua-app-access",
      "cua-system-input",
    ]);
    const answers = JSON.parse(
      await readFile(path.join(f.native, "consent.json"), "utf8"),
    );
    assert.deepEqual(
      answers.map((v: Value) => v.answers[0].selected),
      [["Got it"], ["Always deny"], ["Allow once"]],
    );
  } finally {
    await f.close();
  }
});

test("native SDK questions, approval IDs, MCP handoff and actual file evidence complete through one session", async () => {
  const f = await fixture();
  try {
    await f.client.connect();
    f.client.on("request", (r) => {
      if (r.method === "item/tool/requestUserInput")
        f.client.respond(r.id, { answers: { scope: { answers: ["课程"] } } });
      else if (r.method === "item/tool/requestApproval") {
        const choices = approvalChoices(r);
        assert.deepEqual(
          choices.map((c) => c.kind),
          ["once", "decline", "cancel"],
        );
        f.client.respond(r.id, { decision: choices[0].native });
      } else if (r.method === "item/tool/call")
        f.client.respond(r.id, {
          success: true,
          contentItems: [{ type: "inputText", text: "recorded" }],
        });
    });
    await start(f, "[QUESTION] [APPROVE] [DEVELOP]", {
      dynamicTools: [
        {
          name: "selfme_native_check",
          description: "Record delivery",
          inputSchema: { type: "object" },
        },
      ],
    });
    await wait(() => f.finished.length === 1);
    assert.equal(f.finished[0].status, "completed");
    assert.deepEqual(
      JSON.parse(await readFile(path.join(f.native, "question.json"), "utf8")),
      { answers: [{ id: "scope", selected: ["课程"] }] },
    );
    assert.equal(
      JSON.parse(await readFile(path.join(f.native, "approval.json"), "utf8"))
        .outcome,
      "allowed-once",
    );
    const changes = f.items.filter((i) => i.type === "fileChange");
    assert.deepEqual(
      changes.map((i) => i.changes[0].kind.type),
      ["add", "update"],
    );
    assert.match(changes[0].changes[0].content, /Learning/);
    const command = f.items.find((i) => i.type === "commandExecution");
    assert.equal(command!.exitCode, 0);
    assert.match(command!.aggregatedOutput, /tests passed/);
    assert.ok(!JSON.stringify(f.items).includes("HIDDEN_REASONING"));
    assert.equal(
      await readFile(path.join(f.cwd, "course.js"), "utf8"),
      "export const course = 'Courses';\n",
    );
  } finally {
    await f.close();
  }
});

test("multiple-choice and native plan questions preserve exact arrays, custom text and dismissal", async () => {
  const f = await fixture();
  try {
    await f.client.connect();
    f.client.on("request", (r) => {
      assert.equal(r.method, "mcpServer/elicitation/request");
      f.client.respond(r.id, {
        action: "accept",
        content: {
          features: ["Courses", "Tasks"],
          features__other: "Include review",
          note: "Keep simple",
        },
      });
    });
    await start(f, "[MULTI]");
    await wait(() => f.finished.length === 1);
    assert.deepEqual(
      JSON.parse(await readFile(path.join(f.native, "multi.json"), "utf8")),
      {
        answers: [
          {
            id: "features",
            selected: ["Courses", "Tasks"],
            custom: "Include review",
          },
          { id: "note", selected: [], custom: "Keep simple" },
        ],
      },
    );
    await start(f, "[PLAN]", { readOnly: true });
    await wait(() => f.finished.length === 2);
    assert.deepEqual(
      JSON.parse(await readFile(path.join(f.native, "plan.json"), "utf8")),
      { cancelled: true },
    );
  } finally {
    await f.close();
  }
});

test("foreign events and requests cannot escape their scope; descendants never overwrite root answers", async () => {
  const f = await fixture();
  try {
    await f.client.connect();
    await start(f, "[FOREIGN]");
    await wait(() => f.finished.length === 1);
    assert.equal(f.requests.length, 0);
    assert.ok(!JSON.stringify(f.items).includes("FOREIGN_SECRET"));
    assert.ok(
      !JSON.stringify(
        f.items.filter((i) => i.type === "agentMessage"),
      ).includes("CHILD_TEXT"),
    );
    assert.ok(
      f.items.some(
        (i) => i.type === "subAgentActivity" && i.result === "CHILD_TEXT",
      ),
    );
    assert.ok(f.items.some((i) => i.id === "child:grandchild:child-call"));
  } finally {
    await f.close();
  }
});

test("cancelling one native question leaves another pending question answerable", async () => {
  const f = await fixture();
  try {
    await f.client.connect();
    await start(f, "[CANCEL_ONE]");
    await wait(() => f.requests.length === 2);
    await sleep(150);
    const second = f.requests.find(
      (r) => r.params.questions[0].id === "second",
    )!;
    f.client.respond(second.id, { answers: { second: { answers: ["B"] } } });
    await wait(() => f.finished.length === 1);
    assert.equal(f.finished[0].status, "completed");
  } finally {
    await f.close();
  }
});

test("steering receipts are idempotent and native resume retains the full identity without replay", async () => {
  const f = await fixture();
  let resumed: DshClient | undefined;
  try {
    await f.client.connect();
    const id = await start(f, "[HOLD]");
    await sleep(80);
    const live = await f.client.request<Value>("thread/read", { threadId: id });
    const command = {
      threadId: id,
      expectedTurnId: live.thread.turns.at(-1).id,
      clientUserMessageId: crypto.randomUUID(),
      input: [{ type: "text", text: "Continue once" }],
    };
    await Promise.all([
      f.client.request("turn/steer", command),
      f.client.request("turn/steer", command),
    ]);
    await wait(() => f.finished.length === 1);
    const record = JSON.parse(
      await readFile(path.join(f.native, id.slice(4) + ".json"), "utf8"),
    );
    assert.equal(
      record.prompts.filter((t: string) => t === "Continue once").length,
      1,
    );
    await f.client.close();
    resumed = new DshClient(f.wrapper, { store: f.store });
    await resumed.connect();
    let completions = 0;
    resumed.on("notification", (n) => {
      if (n.method === "turn/completed") completions++;
    });
    const reopened = await resumed.request<Value>("thread/resume", {
      cwd: f.cwd,
      threadId: id,
    });
    assert.equal(reopened.thread.id, id);
    assert.equal(completions, 0);
    await resumed.request("turn/start", {
      threadId: id,
      clientUserMessageId: crypto.randomUUID(),
      input: [{ type: "text", text: "[RESUME]" }],
    });
    await wait(() => completions === 1);
    await resumed.close();
    await rm(path.join(f.native, id.slice(4) + ".json"));
    resumed = new DshClient(f.wrapper, { store: f.store });
    await resumed.connect();
    await assert.rejects(
      resumed.request("thread/resume", { cwd: f.cwd, threadId: id }),
      NativeSessionUnavailable,
    );
  } finally {
    await resumed?.close();
    await f.close();
  }
});

test("native policy callback rejects foreign sessions, missing tokens and invalid enums", async () => {
  const bridge = new DshPolicyBridge("owned");
  await bridge.start();
  try {
    const payload = {
      sessionId: "owned",
      preset: "workspace-write",
      sandbox: "workspace-write",
      approval: "ask",
      roots: [],
      options: [],
    };
    const post = (value: unknown, token = bridge.token) =>
      fetch(bridge.endpoint, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify(value),
      });
    assert.equal((await post(payload, "wrong")).status, 403);
    assert.equal(
      (await post({ ...payload, sessionId: "foreign" })).status,
      400,
    );
    assert.equal((await post({ ...payload, sandbox: "invented" })).status, 400);
    assert.equal(bridge.value, null);
    assert.equal((await post(payload)).status, 204);
    assert.equal(bridge.value!.sandbox, "workspace-write");
  } finally {
    await bridge.close();
  }
});

test("temporary sessions remain executable and unsubscribe without persisting a durable binding", async () => {
  const f = await fixture();
  try {
    await f.client.connect();
    const id = await start(f, "Temporary read-only inspection", {
      ephemeral: true,
      readOnly: true,
    });
    await wait(() => f.finished.length === 1);
    assert.equal(f.finished[0].status, "completed");
    assert.equal(f.store.preference("dsh.session." + id.slice(4)), null);
    await f.client.request("thread/unsubscribe", { threadId: id });
    await assert.rejects(
      f.client.request("turn/start", { threadId: id, input: [] }),
      /尚未就绪/,
    );
  } finally {
    await f.close();
  }
});

test("reusing a native session refreshes SelfMe context and refuses a different working directory", async () => {
  const f = await fixture();
  try {
    await f.client.connect();
    const id = await start(f, "First", { developerInstructions: "CONTEXT_A" });
    await wait(() => f.finished.length === 1);
    await f.client.request("thread/resume", {
      threadId: id,
      cwd: f.cwd,
      developerInstructions: "CONTEXT_B",
    });
    await f.client.request("turn/start", {
      threadId: id,
      input: [{ type: "text", text: "Second" }],
      clientUserMessageId: crypto.randomUUID(),
    });
    await wait(() => f.finished.length === 2);
    const record = JSON.parse(
      await readFile(path.join(f.native, id.slice(4) + ".json"), "utf8"),
    );
    assert.equal(record.prompts.length, 2);
    assert.match(record.prompts[1], /CONTEXT_B/);
    assert.ok(!record.prompts[1].includes("CONTEXT_A"));
    await assert.rejects(
      f.client.request("thread/resume", { threadId: id, cwd: f.root }),
      /工作目录/,
    );
  } finally {
    await f.close();
  }
});

test("Runtime persists DSH settings and can switch between distinct native CLI bindings", async () => {
  const f = await fixture(),
    runtime = new Runtime(f.store, {
      dshClient: f.client,
      dshToolInfo: { path: f.wrapper, version: "0.2.2-rc.1" },
    });
  try {
    await runtime.connect("dsh");
    const settings = runtime.snapshot().toolSettings!.dsh;
    assert.equal(settings.status, "ready");
    assert.ok(settings.models.length);
    const sent = await runtime.command({
      type: "conversation.start",
      toolId: "dsh",
      text: "Start a native conversation",
      commandId: crypto.randomUUID(),
    });
    await wait(
      () =>
        runtime.snapshot().runs.find((r: RunView) => r.id === sent.runId)
          ?.status === "completed",
    );
    assert.match(runtime.snapshot().conversations[0].threadId!, /^dsh:/);
    const developed = await runtime.command({
      type: "conversation.message",
      conversationId: sent.conversationId!,
      text: "[DEVELOP]",
      commandId: crypto.randomUUID(),
    });
    await wait(
      () =>
        runtime.snapshot().runs.find((r) => r.id === developed.runId)
          ?.status === "completed",
    );
    const delivered = runtime
      .snapshot()
      .runs.find((r) => r.id === developed.runId)!;
    assert.equal(
      delivered.artifacts?.length,
      1,
      JSON.stringify(delivered.items),
    );
    assert.equal(
      delivered.items.filter(
        (i) =>
          i.type === "dynamicToolCall" &&
          JSON.stringify(i).includes("selfme_present"),
      ).length,
      1,
    );
    await runtime.command({ type: "tool.select", id: "dsh" });
    await runtime.command({
      type: "role.save",
      expectedRevision: f.store.agentRoles().revision,
      role: {
        ...f.store.agentRoles().assistant,
        tool: "dsh",
        model: settings.models[1].value,
        tuning: { effort: "max" },
      },
    });
    assert.equal(
      runtime.snapshot().agentRoles!.assistant.model,
      settings.models[1].value,
    );
  } finally {
    await runtime.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

for (const entry of ["resume", "message"] as const) {
  test(`DSH repeated internal summaries recover once through ${entry} after reopening the app`, async () => {
    const f = await fixture();
    let runtime = new Runtime(f.store, {
      dshClient: f.client,
      dshToolInfo: { path: f.wrapper, version: "0.2.2-rc.1" },
    });
    try {
      await runtime.connect("dsh");
      const { projectId } = await runtime.command({
        type: "project.add",
        path: f.cwd,
      });
      const task = await runtime.command({
        type: "conversation.start",
        projectId: projectId!,
        toolId: "dsh",
        text: "[REPLY_RECOVERY] 开发个简单记事本程序",
        commandId: crypto.randomUUID(),
      });
      const runId = task.runId!;
      const conversationId = task.conversationId!;
      const current = () => runtime.store.run(runId);
      const resume = () =>
        runtime.command({
          type: "run.resume",
          runId,
          commandId: crypto.randomUUID(),
        });
      await wait(() => current().status === "recoverable");
      const first = current();
      assert.equal(
        runtime.store.hasRepeatedMissingReplies(runId, first.turnId!),
        false,
      );
      await resume();
      await wait(
        () =>
          current().status === "recoverable" &&
          current().turnId !== first.turnId,
      );
      const stuck = current();
      assert.equal(stuck.threadId, first.threadId);
      assert.equal(
        runtime.store.hasRepeatedMissingReplies(runId, stuck.turnId!),
        true,
      );
      const conversation = runtime.store.conversation(conversationId);
      runtime.store.putConversation({
        ...conversation,
        nativeSessions: {
          ...conversation.nativeSessions,
          claude: "claude:preserved-other-cli",
        },
      });
      const oldSource = runtime.store.lastCompletedReply(runId)!;
      const notebook = path.join(f.cwd, "index.html");
      const before = await readFile(notebook, "utf8");
      await runtime.close();
      const store = new Store(path.join(f.root, "selfme.sqlite"));
      runtime = new Runtime(store, {
        dshClient: new DshClient(f.wrapper, { store }),
        dshToolInfo: { path: f.wrapper, version: "0.2.2-rc.1" },
      });
      assert.equal(runtime.store.run(runId).threadId, stuck.threadId);
      assert.equal(
        runtime.store.hasRepeatedMissingReplies(runId, stuck.turnId!),
        true,
      );
      if (entry === "resume") await resume();
      else
        await runtime.command({
          type: "conversation.message",
          conversationId,
          text: "继续核对页面和交付预览",
          commandId: crypto.randomUUID(),
        });
      await wait(() => current().status === "completed");
      const completed = current();
      assert.notEqual(completed.threadId, stuck.threadId);
      assert.equal(completed.conversationId, conversationId);
      assert.equal(
        completed.nativeSessionRecovery?.previousThreadId,
        stuck.threadId,
      );
      assert.equal(
        completed.nativeSessionRecovery?.reason,
        "missing-public-reply",
      );
      assert.equal(
        store.conversation(conversationId).nativeSessions?.dsh,
        completed.threadId,
      );
      assert.equal(
        store.conversation(conversationId).nativeSessions?.claude,
        "claude:preserved-other-cli",
      );
      assert.equal(store.item(runId, oldSource.id).text, oldSource.text);
      assert.equal(
        store.lastCompletedReply(runId)?.text,
        "本机记事本已核对，可打开预览。",
      );
      assert.doesNotMatch(
        JSON.stringify(store.items(runId)),
        /PRIVATE_CONTRAST_DRAFT/,
      );
      assert.equal(await readFile(notebook, "utf8"), before);
      assert.equal(store.inputs(runId).length, entry === "resume" ? 1 : 2);
      const preview = completed.artifacts?.find(
        (item) => item.kind === "preview",
      );
      assert.ok(preview);
      const opened = await runtime.command({
        type: "artifact.open",
        runId,
        artifactId: preview.id,
      });
      assert.equal(opened.resource?.kind, "web");
      assert.match(
        await (await fetch(opened.resource.url)).text(),
        /Local notebook/,
      );
    } finally {
      await runtime.close();
      await rm(f.root, { recursive: true, force: true });
    }
  });
}

test("DSH retains the fresh session and recoverable work if the provider still only returns summaries", async () => {
  const f = await fixture();
  const runtime = new Runtime(f.store, {
    dshClient: f.client,
    dshToolInfo: { path: f.wrapper, version: "0.2.2-rc.1" },
  });
  try {
    await runtime.connect("dsh");
    const { projectId } = await runtime.command({
      type: "project.add",
      path: f.cwd,
    });
    const { runId } = await runtime.command({
      type: "conversation.start",
      projectId: projectId!,
      toolId: "dsh",
      text: "[REPLY_RECOVERY] [SUMMARY_ONLY] 开发个简单记事本程序",
      commandId: crypto.randomUUID(),
    });
    const current = () => runtime.store.run(runId!);
    await wait(() => current().status === "recoverable");
    const oldThread = current().threadId;
    const resume = async () => {
      const turnId = current().turnId;
      await runtime.command({
        type: "run.resume",
        runId: runId!,
        commandId: crypto.randomUUID(),
      });
      await wait(
        () =>
          current().status === "recoverable" &&
          !!current().turnId &&
          current().turnId !== turnId,
      );
    };
    await resume();
    assert.equal(current().threadId, oldThread);
    await resume();
    const freshThread = current().threadId;
    assert.notEqual(freshThread, oldThread);
    assert.match(current().error!, /新的工具会话仍未返回可用答复/);
    await resume();
    assert.equal(current().threadId, freshThread);
    assert.equal(current().nativeSessionRecovery?.previousThreadId, oldThread);
    assert.equal(current().artifacts?.length ?? 0, 0);
  } finally {
    await runtime.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
