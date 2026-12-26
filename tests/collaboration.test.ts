import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Store } from "../packages/engine/src/store.ts";
import { CollaborationService } from "../packages/engine/src/collaboration.ts";
import type { ActionBasis } from "../packages/contracts/src/action-loop.ts";
import type { CapabilityInvocation } from "../packages/contracts/src/capability-runtime.ts";
import type { Run } from "../packages/contracts/src/contracts.ts";
import { DelegationError } from "../packages/engine/src/delegation-error.ts";
import {
  executionCapabilities,
  type ExecutionCapabilities,
} from "../packages/engine/src/execution-capabilities.ts";
import { nativePermissionPolicy } from "../packages/engine/src/codex/permissions.ts";

function setup(support?: ExecutionCapabilities) {
  const store = new Store(":memory:"),
    runId = randomUUID(),
    projectId = randomUUID(),
    inputId = randomUUID(),
    stamp = new Date().toISOString();
  store.putProject({
    id: projectId,
    name: "Notes",
    path: "/project",
    directories: ["/project"],
    createdAt: stamp,
  });
  const run: Run = {
    id: runId,
    conversationId: runId,
    projectId,
    goal: "检查搜索并改进",
    cwd: "/project",
    revision: 1,
    status: "running",
    toolId: "codex",
    threadId: "coordinator",
    turnId: "turn-1",
    createdAt: stamp,
    updatedAt: stamp,
    summary: "",
    error: null,
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
  };
  store.putRun(run);
  store.putInput({
    id: inputId,
    runId,
    text: run.goal,
    kind: "goal",
    revision: 1,
    delivery: "delivered",
    createdAt: stamp,
  });
  let basis: ActionBasis = {
    runRevision: 1,
    projectRevision: 0,
    projectId,
    conversationId: runId,
    cwd: "/project",
    executionEpoch: 0,
    toolId: "codex",
    configurationHash: "config",
    permissionHash: "permission",
    capabilityRevision: 1,
  };
  const service = new CollaborationService(
    store,
    () => basis,
    {},
    support ? () => support : undefined,
  );
  const invocation = (r = run): CapabilityInvocation => ({
    id: randomUUID(),
    sessionId: "session",
    bindingId: "binding",
    definitionId: "def",
    definitionRevision: "rev",
    kind: "tool",
    origin: "selfme",
    turnId: r.turnId!,
    actorThreadId: r.threadId!,
    callId: randomUUID(),
    configurationRevision: 1,
    status: "running",
    startedAt: stamp,
  });
  const task = (key: string, patch = {}) => ({
    key,
    title: key,
    task: "检查搜索",
    verification: "读取真实实现",
    access: "read",
    dependsOn: [],
    sources: [{ runId, type: "input", id: inputId, quote: run.goal }],
    ...patch,
  });
  const delegate = (tasks = [task("data"), task("ui")]) =>
    service.delegate(
      runId,
      { basisRunRevision: 1, basisProjectRevision: 0, tasks },
      invocation(),
    );
  return {
    store,
    run,
    runId,
    service,
    invocation,
    task,
    delegate,
    setBasis: (patch: Partial<ActionBasis>) => (basis = { ...basis, ...patch }),
  };
}
test("delegation exposes exact current input references and adapter support without manufacturing an empty collaboration", () => {
  const f = setup(executionCapabilities.qwen);
  try {
    const state = f.service.delegationContext(f.runId);
    assert.equal(state.runId, f.runId);
    assert.equal(state.basisRunRevision, 1);
    assert.equal(state.execution?.readOnly.mechanism, "tool-allowlist");
    assert.deepEqual(state.availableInputs[0], f.task("probe").sources[0]);
    assert.equal(f.service.forRun(f.runId), null);
    assert.equal(f.service.view(f.runId), undefined);
  } finally {
    f.store.close();
  }
});
test("a rejected batch identifies the task and exact bad source, remains atomic, and accepts a corrected proposal", () => {
  const f = setup();
  try {
    const invalid = f.task("second", {
      sources: [{ ...f.task("second").sources[0], id: "missing-input" }],
    });
    assert.throws(
      () => f.delegate([f.task("first"), invalid]),
      (error) => {
        assert.ok(error instanceof DelegationError);
        const result = error.result();
        assert.equal(result.error.code, "invalid-source");
        assert.equal(result.error.taskKey, "second");
        assert.equal(result.error.sourceId, "missing-input");
        assert.equal(result.retryable, true);
        assert.equal(result.failedAttempts, 1);
        assert.equal(result.applied, false);
        return true;
      },
    );
    assert.equal(f.service.list(f.runId).length, 0);
    assert.equal(
      f.delegate([f.task("first"), f.task("second")]).tasks.length,
      2,
    );
  } finally {
    f.store.close();
  }
});
test("a named request checks the assignee before accepting a single unlabelled proposal", () => {
  for (const roleId of ["verification", null]) {
    const f = setup();
    try {
      const previous = f.store.inputs(f.runId)[0];
      const conversation = f.store.conversation(f.runId);
      f.store.putConversation({ ...conversation, expertIds: ["verification"] });
      const text = roleId
        ? "请验收专家看看搜索结果。"
        : "请做一次独立检查，验收专家先不用。";
      f.store.putInput({ ...previous, text });
      const task = f.task("check-search", {
        sources: [{ ...f.task("check-search").sources[0], quote: text }],
      });
      assert.throws(
        () => f.delegate([task]),
        (error) => {
          assert.ok(error instanceof DelegationError);
          assert.equal(error.result().error.field, "roleId");
          assert.equal(error.result().retryable, true);
          return true;
        },
      );
      assert.deepEqual(f.service.list(f.runId), []);
      const corrected = { ...task, roleId };
      f.delegate([corrected]);
      const assignee = f.service.list(f.runId).find((agent) => agent.parentId);
      assert.equal(assignee?.role?.id, roleId ?? undefined);
    } finally {
      f.store.close();
    }
  }
});
test("same-CLI delegates keep their model and tuning from dispatch across later edits", () => {
  const f = setup();
  try {
    f.store.putConversation({
      ...f.store.conversation(f.runId),
      expertIds: ["verification"],
      expertToolOverrides: { verification: "codex" },
      expertModelOverrides: { verification: "later" },
      expertTuningOverrides: { verification: { effort: "medium" } },
    });
    f.store.putRun({
      ...f.run,
      expertTools: { verification: "codex" },
      expertModels: { verification: "first" },
      expertTunings: { verification: { effort: "low", speed: "priority" } },
      configuration: {
        tool: "codex",
        path: "",
        version: "",
        requested: {
          model: "coordinator",
          effort: "inherit",
          speed: "inherit",
        },
        effective: { model: "coordinator" },
      },
    });
    f.delegate([f.task("review", { roleId: "verification" })]);
    f.service.commit(f.runId, "turn-1", true);
    const agent = f.service.ready(f.runId)[0];
    const run = f.service.createRun(agent);
    assert.equal(run.role?.model, "first");
    assert.deepEqual(run.role?.tuning, { effort: "low", speed: "priority" });
    assert.equal(run.configuration, undefined);
  } finally {
    f.store.close();
  }
});
test("experts joining during a task keep their own model, without changing earlier bindings", () => {
  const f = setup();
  try {
    f.store.putRun({ ...f.run, expertTools: { research: "codex" } });
    f.store.putConversation({
      ...f.store.conversation(f.runId),
      expertIds: ["research", "verification"],
      expertToolOverrides: { research: "kimi", verification: "kimi" },
      expertModelOverrides: { research: "later", verification: "joined" },
      expertTuningOverrides: {
        research: { effort: "on" },
        verification: { effort: "off" },
      },
    });
    f.delegate([
      f.task("review", { roleId: "verification" }),
      f.task("compare", { roleId: "research" }),
    ]);
    const roles = f.service.list(f.runId).map((a) => a.role);
    const added = roles.find((r) => r?.id === "verification");
    const prior = roles.find((r) => r?.id === "research");
    assert.equal(added?.toolId, "kimi");
    assert.equal(added?.model, "joined");
    assert.deepEqual(added?.tuning, { effort: "off" });
    assert.equal(prior?.toolId, "codex");
    assert.equal(prior?.model, undefined);
    assert.equal(prior?.tuning, undefined);
  } finally {
    f.store.close();
  }
});
test("an unnamed subtask inherits settings but awaits its own model receipt", () => {
  const f = setup();
  try {
    f.store.putRun({
      ...f.run,
      configuration: {
        tool: "codex",
        path: "",
        version: "",
        requested: { model: "inherit", effort: "low", speed: "priority" },
        effective: { model: "coordinator", effort: "low", speed: "priority" },
        reportedModel: "coordinator",
      },
    });
    f.delegate([f.task("compare")]);
    f.service.commit(f.runId, "turn-1", true);
    const child = f.service.createRun(f.service.ready(f.runId)[0]);
    assert.deepEqual(child.configuration?.effective, {
      model: "coordinator",
      effort: "low",
      speed: "priority",
    });
    assert.equal(child.configuration?.reportedModel, undefined);
    assert.equal(
      f.store.run(f.runId).configuration?.reportedModel,
      "coordinator",
    );
  } finally {
    f.store.close();
  }
});
test("an optional workbench trial expert accepts a delegation with its selected tool without joining the chat", () => {
  const f = setup();
  try {
    f.store.putRun({
      ...f.run,
      trialExpertIds: ["verification"],
      expertTools: { verification: "dsh" },
    });
    assert.equal(f.service.list(f.runId).length, 0);
    f.delegate([f.task("review", { roleId: "verification" })]);
    const assigned = f.service.list(f.runId).find((agent) => agent.parentId);
    assert.equal(assigned?.role?.id, "verification");
    assert.equal(assigned?.role?.toolId, "dsh");
    assert.deepEqual(f.store.conversation(f.runId).expertIds ?? [], []);
    assert.throws(
      () => f.delegate([f.task("other", { roleId: "research" })]),
      /添加到当前对话/,
    );
  } finally {
    f.store.close();
  }
});

test("a named expert outside the conversation cannot receive a delegation", () => {
  const f = setup();
  try {
    assert.throws(
      () => f.delegate([f.task("check", { roleId: "verification" })]),
      /添加到当前对话/,
    );
    assert.deepEqual(f.service.list(f.runId), []);
  } finally {
    f.store.close();
  }
});
test("three malformed proposals stop under the same basis even after key changes; a new user revision can propose again", () => {
  const f = setup();
  try {
    for (let i = 0; i < 3; i++)
      assert.throws(
        () =>
          f.delegate([
            f.task(`changed-key-${i}`, {
              sources: [{ ...f.task("x").sources[0], quote: "fabricated" }],
            }),
          ]),
        (error) => {
          assert.ok(error instanceof DelegationError);
          assert.equal(error.result().retryable, i < 2);
          assert.equal(error.result().failedAttempts, i + 1);
          return true;
        },
      );
    assert.throws(
      () => f.delegate([f.task("another-key")]),
      (error) =>
        error instanceof DelegationError &&
        error.code === "retry-limit" &&
        error.result().retryable === false,
    );
    assert.equal(f.service.list(f.runId).length, 0);
    assert.equal(f.service.delegationContext(f.runId).canPropose, false);
    f.run.revision = 2;
    f.store.putRun(f.run);
    f.setBasis({ runRevision: 2 });
    assert.doesNotThrow(() =>
      f.service.delegate(
        f.runId,
        {
          basisRunRevision: 2,
          basisProjectRevision: 0,
          tasks: [f.task("fresh")],
        },
        f.invocation(),
      ),
    );
  } finally {
    f.store.close();
  }
});
test("unverified read-only support fails before staging and cannot be bypassed by requesting write access", () => {
  const f = setup({
    ...executionCapabilities.qwen,
    readOnly: {
      mechanism: "unavailable",
      limitation: "No verified readonly adapter",
    },
  });
  try {
    assert.throws(
      () => f.delegate(),
      (error) =>
        error instanceof DelegationError &&
        error.code === "unsupported-execution" &&
        error.result().retryable === false,
    );
    assert.equal(f.service.list(f.runId).length, 0);
    assert.throws(
      () => f.delegate([f.task("try-write", { access: "write" })]),
      (error) =>
        error instanceof DelegationError && error.code === "retry-limit",
    );
    assert.equal(f.service.list(f.runId).length, 0);
  } finally {
    f.store.close();
  }
});
test("a user read-only permission is not upgraded by a root-level write delegation", () => {
  const f = setup(executionCapabilities.codex);
  try {
    f.run.permissionSnapshot = {
      selection: "inherited",
      policy: nativePermissionPolicy({
        sandbox: { type: "readOnly" },
        approvalPolicy: "never",
        approvalsReviewer: "user",
      }),
    };
    f.store.putRun(f.run);
    assert.throws(
      () => f.delegate([f.task("write", { access: "write" })]),
      /当前用户权限为只读/,
    );
    assert.equal(f.service.list(f.runId).length, 0);
  } finally {
    f.store.close();
  }
});
test("a public MCP result is quoted as decoded visible text while fabricated or rearranged excerpts still fail", () => {
  const f = setup();
  try {
    const text = 'const title = "教学系统";\nconst ready = true;';
    f.store.putItem(
      f.runId,
      f.run.turnId!,
      {
        id: "native-read",
        type: "mcpToolCall",
        status: "completed",
        server: "native",
        tool: "Read",
        arguments: {},
        result: {
          content: [{ type: "content", content: { type: "text", text } }],
        },
      },
      true,
    );
    const source = {
      runId: f.runId,
      type: "item",
      id: "native-read",
      quote: text,
    };
    assert.doesNotThrow(() =>
      f.delegate([
        f.task("read", { sources: [...f.task("read").sources, source] }),
      ]),
    );
    assert.throws(
      () =>
        f.delegate([
          f.task("bad", {
            sources: [
              ...f.task("bad").sources,
              {
                ...source,
                quote: 'const ready = true; const title = "教学系统";',
              },
            ],
          }),
        ]),
      (error) =>
        error instanceof DelegationError && error.code === "invalid-source",
    );
  } finally {
    f.store.close();
  }
});
test("a failed dispatched task cannot be restarted under a fresh key with identical instructions", () => {
  const f = setup();
  try {
    const proposed = f.delegate([f.task("original")]);
    f.service.commit(f.runId, f.run.turnId!, true);
    const agent = f.service.get(proposed.tasks[0].agentId);
    const run = f.service.createRun(agent);
    f.service.start(run.id);
    f.service.setStatus(
      agent.id,
      "failed",
      "Native startup rejected the requested boundary",
    );
    assert.throws(
      () => f.delegate([f.task("retry-with-new-key")]),
      /不能换 key 重发/,
    );
    assert.equal(
      f.service.list(f.runId).filter((a) => a.relation !== "root").length,
      1,
    );
  } finally {
    f.store.close();
  }
});
test("retired input sources are absent from proposal hints and cannot authorize a new delegation", () => {
  const f = setup();
  try {
    const source = { ...f.task("old").sources[0], type: "input" as const },
      stamp = new Date().toISOString();
    const record = {
      id: randomUUID(),
      version: 1,
      revision: 1,
      projectId: f.run.projectId,
      conversationId: null,
      kind: "decision" as const,
      state: "active" as const,
      scope: "project" as const,
      topic: "旧安排",
      body: f.run.goal,
      source,
      supersedes: null,
      createdAt: stamp,
    };
    f.store.putProjectContext({
      projectId: f.run.projectId,
      revision: 2,
      records: [
        record,
        { ...record, version: 2, revision: 2, state: "retired" },
      ],
      decisions: [],
    });
    f.setBasis({ projectRevision: 2 });
    assert.equal(
      f.service.delegationContext(f.runId).availableInputs.length,
      0,
    );
    assert.throws(
      () =>
        f.service.delegate(
          f.runId,
          {
            basisRunRevision: 1,
            basisProjectRevision: 2,
            tasks: [f.task("reuse")],
          },
          f.invocation(),
        ),
      /不能用旧要求重新发起委派/,
    );
  } finally {
    f.store.close();
  }
});
test("managed MCP bookkeeping cannot certify execution; an unrelated external tool with a similar name remains valid", () => {
  const f = setup();
  try {
    f.store.putItem(
      f.runId,
      f.run.turnId!,
      {
        id: "bookkeeping",
        type: "mcpToolCall",
        status: "completed",
        server: "Qwen Code",
        tool: "selfme_context_read (selfme MCP Server)",
        arguments: {},
        result: { content: [{ type: "text", text: "state read" }] },
      },
      true,
    );
    assert.throws(
      () =>
        f.delegate([
          f.task("bad-report", {
            sources: [
              ...f.task("x").sources,
              {
                runId: f.runId,
                type: "item",
                id: "bookkeeping",
                quote: "state read",
              },
            ],
          }),
        ]),
      /不是产物检查证据/,
    );
    f.store.putItem(
      f.runId,
      f.run.turnId!,
      {
        id: "external",
        type: "mcpToolCall",
        status: "completed",
        server: "external",
        tool: "selfme_custom_read",
        arguments: {},
        result: { content: [{ type: "text", text: "actual external result" }] },
      },
      true,
    );
    assert.doesNotThrow(() =>
      f.delegate([
        f.task("valid-external", {
          sources: [
            ...f.task("x").sources,
            {
              runId: f.runId,
              type: "item",
              id: "external",
              quote: "actual external result",
            },
          ],
        }),
      ]),
    );
  } finally {
    f.store.close();
  }
});
test("the dependency graph rejects cycles, missing dependencies and changed duplicate keys atomically", () => {
  const f = setup();
  try {
    assert.throws(
      () =>
        f.delegate([
          f.task("a", { dependsOn: ["b"] }),
          f.task("b", { dependsOn: ["a"] }),
        ]),
      /循环/,
    );
    assert.throws(
      () => f.delegate([f.task("a", { dependsOn: ["missing"] })]),
      /不存在/,
    );
    assert.equal(f.service.list(f.runId).length, 0);
    const a = f.delegate();
    const duplicate = f.delegate();
    assert.deepEqual(a.tasks, duplicate.tasks);
    assert.throws(
      () => f.delegate([f.task("data", { task: "另一个写入任务" })]),
      /标识/,
    );
    assert.equal(f.service.list(f.runId).length, 3);
  } finally {
    f.store.close();
  }
});
test("unsent delegation is stale after scope, model, permission, capability or project changes", () => {
  for (const patch of [
    { runRevision: 2 },
    { projectRevision: 2 },
    { permissionHash: "revoked" },
    { configurationHash: "new-model" },
    { capabilityRevision: 2 },
    { executionEpoch: 1 },
  ]) {
    const f = setup();
    try {
      f.delegate();
      f.setBasis(patch);
      f.service.commit(f.runId, "turn-1", true);
      assert.ok(
        f.service
          .list(f.runId)
          .filter((a) => a.parentId)
          .every((a) => a.status === "stale"),
      );
      assert.equal(f.service.ready(f.runId).length, 0);
    } finally {
      f.store.close();
    }
  }
});
test("an unsent stale task requires explicit fresh review, retaining the prior proposal", () => {
  const f = setup();
  try {
    f.delegate([f.task("data")]);
    f.setBasis({ projectRevision: 1 });
    assert.equal(f.service.commit(f.runId, "turn-1", true), true);
    const original = f.service.list(f.runId).find((a) => a.parentId)!;
    f.service.delegate(
      f.runId,
      {
        basisRunRevision: 1,
        basisProjectRevision: 1,
        tasks: [
          f.task("data", {
            replacesAgentId: original.id,
            task: "按最新项目约定核对搜索",
          }),
        ],
      },
      f.invocation(),
    );
    assert.doesNotThrow(() =>
      f.service.delegate(
        f.runId,
        {
          basisRunRevision: 1,
          basisProjectRevision: 1,
          tasks: [
            f.task("data", {
              replacesAgentId: original.id,
              task: "按最新项目约定核对搜索",
            }),
          ],
        },
        f.invocation(),
      ),
    );
    f.service.commit(f.runId, "turn-1", true);
    const revised = f.service.get(original.id);
    assert.equal(revised.status, "queued");
    assert.equal(revised.previousProposals?.length, 1);
    assert.equal(revised.previousProposals![0].basis.projectRevision, 0);
    assert.equal(revised.basis.projectRevision, 1);
  } finally {
    f.store.close();
  }
});
test("final dispatch check prevents sending a prepared task after its authority changes", () => {
  const f = setup();
  try {
    f.delegate([f.task("data")]);
    f.service.commit(f.runId, "turn-1", true);
    const agent = f.service.ready(f.runId)[0],
      run = f.service.createRun(agent);
    f.service.start(run.id);
    f.setBasis({ permissionHash: "revoked" });
    assert.equal(f.service.readyToSend(run.id), false);
    assert.equal(f.service.get(agent.id).status, "stale");
    assert.equal(f.service.get(agent.id).attempts[0].state, "cancelled");
    assert.equal(f.service.get(agent.id).attempts[0].turnId, null);
  } finally {
    f.store.close();
  }
});
test("agent identity has independent scope and cannot promote read access or impersonate a native subagent", () => {
  const f = setup();
  try {
    f.delegate();
    f.service.commit(f.runId, "turn-1", true);
    const a = f.service.ready(f.runId)[0],
      child = f.service.createRun(a);
    child.status = "running";
    child.threadId = "child-session";
    child.turnId = "child-turn";
    f.store.putRun(child);
    const input = f.store.inputs(child.id)[0];
    f.store.putInput({ ...input, delivery: "delivered" });
    assert.throws(
      () =>
        f.service.delegate(
          child.id,
          {
            basisRunRevision: 1,
            basisProjectRevision: 0,
            tasks: [
              f.task("write", {
                access: "write",
                sources: [
                  {
                    runId: child.id,
                    type: "input",
                    id: input.id,
                    quote: input.text,
                  },
                ],
              }),
            ],
          },
          f.invocation(child),
        ),
      /只读/,
    );
    assert.throws(
      () =>
        f.service.delegate(
          f.runId,
          {
            basisRunRevision: 1,
            basisProjectRevision: 0,
            tasks: [f.task("other")],
          },
          { ...f.invocation(), actorThreadId: "native-child" },
        ),
      /当前 SelfMe/,
    );
    assert.equal(f.store.conversation(f.runId).threadId, "coordinator");
    const bundle = {
      bundleId: randomUUID(),
      projectId: child.projectId,
      conversationId: f.runId,
      runId: child.id,
      revision: 0,
      refs: [],
      snapshots: [],
      state: "delivered" as const,
      turnId: child.turnId,
      truncated: false,
      omittedCount: 0,
      notice: "",
      createdAt: child.createdAt,
    };
    f.store.putContextBundle(bundle);
    assert.equal(
      f.store.contextBundles(f.runId).length,
      0,
      "child delivery is not delivery to the public coordinator",
    );
    assert.equal(f.store.contextBundles(f.runId, child.id).length, 1);
  } finally {
    f.store.close();
  }
});
test("mailboxes retain delivery versus read receipts, reject cross-scope access and cancel messages from failed turns", () => {
  const f = setup();
  try {
    f.delegate();
    const root = f.service.root(f.runId),
      task = f.service.list(f.runId).find((a) => a.parentId)!;
    const payload = {
      key: "direction",
      to: task.id,
      kind: "feedback",
      text: "保留中文输入",
    };
    const m = f.service.message(f.runId, payload, f.invocation());
    assert.equal(f.service.message(f.runId, payload, f.invocation()).id, m.id);
    assert.throws(
      () =>
        f.service.message(
          f.runId,
          { ...payload, text: "覆盖旧消息" },
          f.invocation(),
        ),
      /标识/,
    );
    f.service.commit(f.runId, "turn-1", false);
    assert.equal(f.service.messages(f.runId)[0].state, "cancelled");
    f.delegate([f.task("new-task")]);
    const target = f.service.list(f.runId).find((a) => a.key === "new-task")!;
    const other = f.service.message(
      f.runId,
      { ...payload, key: "new", to: target.id },
      f.invocation(),
    );
    assert.throws(
      () => f.service.acknowledge(f.runId, [other.id], f.invocation()),
      /收到/,
    );
    assert.throws(
      () => f.service.state(f.runId, { messageId: other.id }, f.invocation()),
      /收件箱/,
    );
    f.service.userMessage(f.runId, randomUUID(), "保持简单", root.id);
  } finally {
    f.store.close();
  }
});
test("a fabricated, stale, assistant-only or foreign result cannot complete a task", () => {
  const f = setup();
  try {
    f.delegate();
    f.service.commit(f.runId, "turn-1", true);
    const a = f.service.ready(f.runId)[0],
      run = f.service.createRun(a);
    run.status = "running";
    run.threadId = "worker";
    run.turnId = "worker-turn";
    f.store.putRun(run);
    const attempt = f.service.start(run.id)!;
    f.service.attach(run.id, run.turnId!);
    const input = {
      agentId: a.id,
      attemptId: attempt.id,
      outcome: "succeeded",
      summary: "已完成",
      evidence: [],
    };
    assert.throws(
      () => f.service.report(run.id, input, f.invocation(run)),
      /检查证据/,
    );
    f.store.putItem(
      run.id,
      run.turnId!,
      { id: "self-report", type: "agentMessage", text: "全部正确" },
      true,
    );
    assert.throws(
      () =>
        f.service.report(
          run.id,
          {
            ...input,
            evidence: [
              {
                runId: run.id,
                type: "item",
                id: "self-report",
                quote: "全部正确",
              },
            ],
          },
          f.invocation(run),
        ),
      /实际完成/,
    );
    f.store.putItem(
      run.id,
      run.turnId!,
      {
        id: "check",
        type: "commandExecution",
        command: "node checks.mjs",
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "检查通过",
      },
      true,
    );
    const result = {
      ...input,
      evidence: [
        { runId: run.id, type: "item", id: "check", quote: "检查通过" },
      ],
    };
    f.service.report(run.id, result, f.invocation(run));
    assert.equal(
      f.service.get(a.id).status,
      "running",
      "receipt is not acceptance",
    );
    f.setBasis({ runRevision: 2 });
    assert.equal(f.service.finish(run.id, run.turnId!, true), "continue");
    assert.equal(f.service.get(a.id).status, "uncertain");
    assert.equal(f.service.get(a.id).phase, "reconcile");
    assert.equal(f.service.get(a.id).result, undefined);
  } finally {
    f.store.close();
  }
});

test("a rejected read-only report can reuse existing evidence once, then hands back its draft if verification still fails", () => {
  for (const recover of [true, false]) {
    const f = setup();
    try {
      const request = f.task("check");
      f.delegate([request]);
      f.service.commit(f.runId, "turn-1", true);
      const worker = f.service.ready(f.runId)[0];
      const run = f.service.createRun(worker);
      run.status = "running";
      run.threadId = "worker";
      run.turnId = "checked";
      f.store.putRun(run);
      const first = f.service.start(run.id)!;
      f.service.attach(run.id, run.turnId);
      f.store.putItem(
        run.id,
        run.turnId,
        {
          id: "inspect",
          type: "commandExecution",
          command: "node checks.mjs",
          exitCode: 0,
          status: "completed",
          aggregatedOutput: "检查成功",
        },
        true,
      );
      f.store.putItem(
        run.id,
        run.turnId,
        { id: "draft", type: "agentMessage", text: "已有讨论草案。" },
        true,
      );
      const report = {
        agentId: worker.id,
        attemptId: first.id,
        outcome: "succeeded",
        summary: "检查成功",
        evidence: request.sources,
      };
      assert.throws(
        () => f.service.report(run.id, report, f.invocation(run)),
        /已完成的工具记录/,
      );
      assert.equal(f.service.finish(run.id, run.turnId, true), "continue");
      assert.equal(f.service.get(worker.id).completionRetry, "checked");
      run.turnId = "return-result";
      f.store.putRun(run);
      const second = f.service.start(run.id)!;
      f.service.attach(run.id, run.turnId);
      const repeat = { ...report, attemptId: second.id };
      if (recover) {
        const receipt = f.service.report(
          run.id,
          {
            ...repeat,
            evidence: [
              ...request.sources,
              { runId: run.id, type: "item", id: "inspect", quote: "检查成功" },
            ],
          },
          f.invocation(run),
        );
        assert.equal(receipt.accepted, true);
      } else
        assert.throws(
          () => f.service.report(run.id, repeat, f.invocation(run)),
          /检查证据/,
        );
      assert.equal(f.service.finish(run.id, run.turnId, true), "done");
      const result = f.service.get(worker.id);
      assert.equal(result.status, recover ? "completed" : "blocked");
      assert.equal(result.completionRetry, undefined);
      assert.equal(result.attempts.length, 2);
      assert.equal(result.result?.evidence.length, recover ? 1 : 0);
      if (!recover) assert.equal(result.result?.summary, "已有讨论草案。");
    } finally {
      f.store.close();
    }
  }
});

test("delegated sources and addressed user mail carry the originating input's selected references", () => {
  const f = setup();
  try {
    const original = f.store.inputs(f.runId)[0];
    const source = {
      kind: "message" as const,
      id: "rubric",
      label: "验收约定",
      excerpt: "逐项核对",
    };
    const text = original.text + "〔验收约定〕";
    const references = [
      { start: original.text.length, end: text.length, source },
    ];
    const sampleMaterials = [
      {
        kind: "file" as const,
        path: "/tmp/example-quote.txt",
        label: "样例报价",
      },
    ];
    f.store.putInput({ ...original, text, references, sampleMaterials });
    f.delegate([f.task("checker")]);
    f.service.commit(f.runId, "turn-1", true);
    const worker = f.service.ready(f.runId)[0];
    const run = f.service.createRun(worker);
    const agent = f.service.forRun(run.id)!;
    assert.deepEqual(f.service.context(run.id)!.originalSources[0].references, [
      source,
    ]);
    assert.deepEqual(
      f.service.context(run.id)!.originalSources[0].sampleMaterials,
      sampleMaterials,
    );
    f.service.userMessage(f.runId, original.id, text, agent.id);
    const message = f.service
      .messages(f.runId)
      .find((entry) => entry.from === "user")!;
    assert.deepEqual(f.service.messageReferences(message), references);
    assert.deepEqual(f.service.context(run.id)!.mailbox.at(-1)?.references, [
      source,
    ]);
    assert.equal(
      f.service.messageReferences({ ...message, from: agent.id }),
      undefined,
    );
  } finally {
    f.store.close();
  }
});
