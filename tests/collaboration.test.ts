import { actionEvidence } from "../packages/engine/src/action-loop.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";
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
    for (const [server, tool, args] of [
      ["Grok Build", "selfme_b89c1131c2e459f3__selfme_agents_state", {}],
      [
        "Grok Build",
        "use_tool",
        {
          tool_name: "selfme_b89c1131c2e459f3__selfme_agents_delegate",
          tool_input: {},
        },
      ],
      ["Kimi Code", "mcp__selfme_b89c1131c2e459f3__selfme_agent_message", {}],
    ] as const) {
      const id = randomUUID();
      f.store.putItem(
        f.runId,
        f.run.turnId!,
        {
          id,
          type: "mcpToolCall",
          status: "completed",
          server,
          tool,
          arguments: args,
          result: { content: [{ type: "text", text: "internal receipt" }] },
        },
        true,
      );
      assert.throws(
        () =>
          actionEvidence(f.store, f.runId, {
            runId: f.runId,
            type: "item",
            id,
            quote: "internal receipt",
          }),
        /不是产物检查证据/,
      );
    }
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
    f.service.start(child.id);
    assert.equal(f.service.readyToSend(child.id), true);
    f.service.attach(child.id, child.turnId);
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
      assessments: [assessment(a.id, "check", "检查通过")],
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
      f.service.setStatus(worker.id, "queued");
      assert.ok(f.service.ready(f.runId).some((a) => a.id === worker.id));
      f.service.setStatus(worker.id, "running");
      const second = f.service.start(run.id)!;
      f.service.attach(run.id, run.turnId);
      const repeat = { ...report, attemptId: second.id };
      if (recover) {
        const receipt = f.service.report(
          run.id,
          {
            ...repeat,
            assessments: [assessment(worker.id, "inspect", "检查成功")],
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
      assert.equal(f.service.validDelivery(result), recover);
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

type CollaborationFixture = ReturnType<typeof setup>;
function dispatch(f: CollaborationFixture) {
  const [agent] = f.service.ready(f.runId);
  assert.ok(agent);
  const run = f.service.createRun(agent);
  const turnId = randomUUID();
  run.turnId = turnId;
  run.threadId = randomUUID();
  run.status = "running";
  f.store.putRun(run);
  const [input] = f.store.inputs(run.id);
  f.store.putInput({ ...input, delivery: "delivered" });
  const attempt = f.service.start(run.id)!;
  f.service.attach(run.id, turnId);
  const handoff = (key: string, extra = {}) =>
    f.service.delegate(
      run.id,
      {
        basisRunRevision: run.revision,
        basisProjectRevision: 0,
        tasks: [
          f.task(key, {
            relation: "handoff",
            verification: key,
            sources: [
              { type: "input", id: input.id, runId: run.id, quote: input.text },
            ],
            ...extra,
          }),
        ],
      },
      f.invocation(run),
    );
  const finish = () => {
    f.service.commit(run.id, turnId, true);
    return f.service.finish(run.id, turnId, true);
  };
  const report = (extra = {}) =>
    f.service.report(
      run.id,
      {
        agentId: agent.id,
        attemptId: attempt.id,
        outcome: "succeeded",
        summary: "All rows match",
        evidence: [
          { type: "item", runId: run.id, id: "diff", quote: "20 rows" },
        ],
        ...extra,
      },
      f.invocation(run),
    );
  return { agent, attempt, run, turnId, handoff, finish, report };
}

function assessment(
  agentId: string,
  itemId: string,
  finding = "Both snapshots have the same rows and values",
) {
  return {
    agentId,
    verdict: "met",
    evidenceIds: [itemId],
    finding,
    limitations: "Only the selected inputs were checked",
  };
}

test("an explicit or implicit verified handoff cannot become a textual opinion", () => {
  for (const resultKind of ["verified", undefined]) {
    const f = setup();
    try {
      f.store.putConversation({
        ...f.store.conversation(f.runId),
        expertIds: ["verification"],
      });
      f.delegate([
        f.task("check", { resultKind }),
        f.task("publish", { access: "write", dependsOn: ["check"] }),
      ]);
      f.service.commit(f.runId, "turn-1", true);
      const worker = dispatch(f);
      assert.throws(
        () =>
          worker.handoff("opinion", {
            roleId: "verification",
            resultKind: "discussion",
          }),
        /交接/,
      );
      assert.deepEqual(f.service.children(worker.agent), []);
      assert.deepEqual(f.service.ready(f.runId), []);
    } finally {
      f.store.close();
    }
  }
});

test("a named reviewer can delegate assistance but cannot pass off another agent's receipt as their own", () => {
  const f = setup();
  try {
    f.store.putConversation({
      ...f.store.conversation(f.runId),
      expertIds: ["verification"],
    });
    f.store.putRun({
      ...f.run,
      expertTeam: {
        roles: [
          {
            id: "verification",
            name: "Reviewer",
            instructions: "Check",
            toolId: "codex",
          },
        ],
      },
    });
    f.delegate([
      f.task("check", { resultKind: "verified", roleId: "verification" }),
    ]);
    f.service.commit(f.runId, "turn-1", true);
    const reviewer = dispatch(f);
    assert.throws(() => reviewer.handoff("replacement"), /点名/);
    reviewer.handoff("assistant", { relation: "delegate" });
    assert.equal(reviewer.finish(), "wait");
    assert.equal(f.service.ready(f.runId)[0].relation, "delegate");
  } finally {
    f.store.close();
  }
});

test("an older textual handoff preserved in the store cannot unlock a verified dependency", () => {
  const f = setup();
  try {
    f.delegate([
      f.task("check", { resultKind: "verified" }),
      f.task("publish", { access: "write", dependsOn: ["check"] }),
    ]);
    f.service.commit(f.runId, "turn-1", true);
    const original = dispatch(f);
    original.handoff("inspect");
    assert.equal(original.finish(), "wait");
    const worker = dispatch(f);
    f.store.db
      .prepare(
        "UPDATE harness_agents SET data=json_set(data,'$.resultKind','discussion') WHERE id=?",
      )
      .run(worker.agent.id);
    f.store.putItem(
      worker.run.id,
      worker.turnId,
      {
        id: "opinion",
        type: "agentMessage",
        text: "Looks fine to me.",
      },
      true,
    );
    assert.equal(worker.finish(), "done");
    assert.equal(f.service.resolveHandoff(original.run.id), true);
    assert.equal(f.service.get(original.agent.id).status, "blocked");
    assert.equal(
      f.service.get(worker.agent.id).result?.summary,
      "Looks fine to me.",
    );
    assert.deepEqual(f.service.ready(f.runId), []);
  } finally {
    f.store.close();
  }
});

test("a successful tool call alone cannot prove a business claim, and an inconclusive assessment cannot unlock writes", () => {
  const f = setup();
  try {
    f.delegate([
      f.task("check", {
        resultKind: "verified",
        task: "Review the archived orders",
        verification: "Compare counts and values against the original ledger",
      }),
      f.task("publish", { access: "write", dependsOn: ["check"] }),
    ]);
    f.service.commit(f.runId, "turn-1", true);
    const worker = dispatch(f);
    f.store.putItem(
      worker.run.id,
      worker.turnId,
      {
        id: "version",
        type: "commandExecution",
        command: "python -V",
        exitCode: 0,
        aggregatedOutput: "Python 3.14",
      },
      true,
    );
    const evidence = [
      {
        runId: worker.run.id,
        type: "item",
        id: "version",
        quote: "Python 3.14",
      },
    ];
    assert.throws(() => worker.report({ evidence }), /验收/);
    const assessments = [
      {
        ...assessment(worker.agent.id, "version"),
        verdict: "unknown",
        finding: "Only the interpreter version was observed",
        limitations: "No ledger was available",
      },
    ];
    assert.throws(() => worker.report({ evidence, assessments }), /验收/);
    worker.report({
      outcome: "blocked",
      summary: "No ledger was available",
      evidence,
      assessments,
    });
    assert.equal(worker.finish(), "done");
    assert.deepEqual(f.service.ready(f.runId), []);
    assert.equal(f.service.get(worker.agent.id).status, "blocked");
  } finally {
    f.store.close();
  }
});

test("an open-ended review can cite native tool output, but only against the reviewed revision", () => {
  const f = setup();
  try {
    f.delegate([
      f.task("compare", { verification: "Compare the two tables" }),
      f.task("publish", { access: "write", dependsOn: ["compare"] }),
    ]);
    f.service.commit(f.runId, "turn-1", true);
    const worker = dispatch(f);
    f.store.putItem(
      worker.run.id,
      worker.turnId,
      {
        id: "diff",
        type: "mcpToolCall",
        server: "external",
        tool: "compare",
        result: { content: [{ type: "text", text: "20 rows identical" }] },
      },
      true,
    );
    const assessments = [assessment(worker.agent.id, "diff")];
    worker.report({ assessments });
    assert.equal(worker.report({ assessments }).duplicate, true);
    assert.equal(worker.finish(), "done");
    assert.equal(f.service.ready(f.runId)[0]?.key, "publish");
    f.setBasis({ projectRevision: 1 });
    assert.equal(
      f.service.validDelivery(f.service.get(worker.agent.id)),
      false,
    );
    assert.deepEqual(f.service.ready(f.runId), []);
  } finally {
    f.store.close();
  }
});

test("an executable check accepts a single wrapped command, never an action within a compound command", () => {
  const f = setup();
  try {
    const command = "audit --period May";
    const check = { command, outputIncludes: "20 rows identical" };
    f.delegate([f.task("compare", { verification: "Review May", check })]);
    f.service.commit(f.runId, "turn-1", true);
    const worker = dispatch(f);
    const action = { type: "unknown", command };
    const put = (extra = {}) =>
      f.store.putItem(
        worker.run.id,
        worker.turnId,
        {
          id: "diff",
          type: "commandExecution",
          command: `/bin/zsh -c '${command}'`,
          commandActions: [action],
          exitCode: 0,
          aggregatedOutput: "20 rows identical",
          ...extra,
        },
        true,
      );
    const report = () =>
      worker.report({ assessments: [assessment(worker.agent.id, "diff")] });
    put({ exitCode: 2 });
    assert.throws(report, /检查证据/);
    put({ commandActions: [action, { type: "unknown", command: "other" }] });
    assert.throws(report, /验收/);
    put({
      command,
      commandActions: [action, { type: "unknown", command: "other" }],
    });
    assert.throws(report, /验收/);
    put({ command: `/bin/other -c '${command}'` });
    assert.throws(report, /验收/);
    put({ command: `/bin/sh -lc '${command} || true'` });
    assert.throws(report, /验收/);
    put({ command: `/bin/sh -lc '${command}' | other` });
    assert.throws(report, /验收/);
    put({ commandActions: [{ ...action, command: "other" }] });
    assert.throws(report, /验收/);
    put({ aggregatedOutput: "20 rows differ" });
    assert.throws(report, /验收/);
    put();
    assert.equal(report().accepted, true);
    assert.equal(worker.finish(), "done");
    assert.ok(f.service.validDelivery(f.service.get(worker.agent.id)));
  } finally {
    f.store.close();
  }
});

test("multi-hop handoffs honor the original check, author, attempt and evidence until dispatch", () => {
  const f = setup();
  try {
    const check = {
      command: "audit --period June",
      outputIncludes: "20 rows identical",
    };
    f.delegate([
      f.task("check", { verification: "Compare all rows", check }),
      f.task("publish", { access: "write", dependsOn: ["check"] }),
    ]);
    f.service.commit(f.runId, "turn-1", true);
    const original = dispatch(f);
    original.handoff("inspect");
    assert.equal(original.finish(), "wait");
    const helper = dispatch(f);
    helper.handoff("diff");
    assert.equal(helper.finish(), "wait");
    const worker = dispatch(f);
    const criteria = f.service.context(worker.run.id)!.criteria!;
    assert.deepEqual(
      criteria.map((c) => c.verification),
      ["Compare all rows", "inspect", "diff"],
    );
    assert.deepEqual(criteria[0].check, check);
    const assessments = [original, helper, worker].map(({ agent }) =>
      assessment(agent.id, "diff"),
    );
    const put = (extra = {}) =>
      f.store.putItem(
        worker.run.id,
        worker.turnId,
        {
          id: "diff",
          type: "commandExecution",
          command: check.command,
          exitCode: 0,
          aggregatedOutput: "20 rows identical",
          ...extra,
        },
        true,
      );
    put({ exitCode: 1 });
    assert.throws(() => worker.report({ assessments }), /检查证据/);
    put({ command: "preview" });
    assert.throws(() => worker.report({ assessments }), /验收/);
    put({ aggregatedOutput: "20 rows differ" });
    assert.throws(() => worker.report({ assessments }), /验收/);
    put();
    assert.throws(
      () => worker.report({ assessments: assessments.slice(1) }),
      /验收/,
    );
    assert.throws(
      () =>
        worker.report({
          assessments: [
            assessment(original.agent.id, "unrelated"),
            ...assessments.slice(1),
          ],
        }),
      /验收/,
    );
    worker.report({ assessments });
    assert.equal(worker.finish(), "done");
    assert.equal(f.service.resolveHandoff(helper.run.id), true);
    assert.equal(f.service.resolveHandoff(original.run.id), true);
    const delivered = f.service.get(original.agent.id);
    assert.equal(delivered.result?.agentId, worker.agent.id);
    assert.equal(delivered.result?.attemptId, worker.attempt.id);
    assert.equal(delivered.result?.evidence[0].runId, worker.run.id);
    const [publish] = f.service.ready(f.runId);
    assert.equal(publish.key, "publish");
    const write = f.service.createRun(publish);
    f.service.start(write.id);
    put({ exitCode: 1 });
    assert.equal(f.service.validDelivery(delivered), false);
    assert.equal(f.service.readyToSend(write.id), false);
    assert.equal(f.service.get(publish.id).status, "stale");
  } finally {
    f.store.close();
  }
});

function discussionPair(f: CollaborationFixture) {
  f.store.putConversation({
    ...f.store.conversation(f.runId),
    expertIds: ["research", "verification"],
  });
  f.delegate([
    f.task("proposal", { roleId: "research", resultKind: "discussion" }),
    f.task("critique", { roleId: "verification", resultKind: "discussion" }),
  ]);
  f.service.commit(f.runId, "turn-1", true);
  const proposal = dispatch(f);
  const critique = dispatch(f);
  const conclude = (worker: typeof proposal, text: string) => {
    f.store.putItem(
      worker.run.id,
      worker.turnId,
      {
        id: randomUUID(),
        type: "agentMessage",
        text,
      },
      true,
    );
    assert.equal(worker.finish(), "done");
  };
  return { proposal, critique, conclude, root: f.service.root(f.runId) };
}

test("simultaneous peer feedback survives either close order without manufacturing a response", () => {
  for (const reverse of [false, true]) {
    const f = setup();
    try {
      const { proposal, critique, conclude, root } = discussionPair(f);
      const [early, late] = reverse
        ? [critique, proposal]
        : [proposal, critique];
      const send = (from: typeof early, to: typeof late) =>
        f.service.message(
          from.run.id,
          {
            key: "peer",
            kind: "feedback",
            to: to.agent.id,
            text: "Check the dilution assumption.",
          },
          f.invocation(from.run),
        );
      const first = send(early, late);
      const second = send(late, early);
      conclude(early, "Use a percentage threshold.");
      f.service.deliver(late.run.id, late.turnId, [first.id]);
      conclude(late, "Use a fixed cap.");
      const frame = f.service.context(f.runId)!;
      assert.equal(frame.communications?.length, 2);
      assert.ok(frame.communications?.every((m) => !m.responseTo));
      assert.equal(frame.mailbox.length, 1);
      assert.equal(frame.mailbox[0].id, second.id);
      assert.equal(frame.mailbox[0].intendedRecipientId, early.agent.id);
      assert.equal(frame.mailbox[0].to, root.id);
      assert.equal(frame.mailbox[0].state, "queued");
      assert.equal(frame.mailbox[0].deliveredTurnId, undefined);
      assert.equal(f.service.context(early.run.id)!.mailbox.length, 0);
      f.service.attach(f.runId, "synthesis", [second.id]);
      assert.deepEqual(
        f.service.messages(f.runId).map((m) => m.deliveredTurnId),
        [late.turnId, "synthesis"],
      );
      assert.equal(f.service.get(early.agent.id).attempts.length, 1);
      assert.equal(f.service.get(late.agent.id).attempts.length, 1);
    } finally {
      f.store.close();
    }
  }
});

test("only an actual peer quote links feedback to a message, an earlier result or a coordinator relay", () => {
  const f = setup();
  try {
    const { proposal, critique, conclude, root } = discussionPair(f);
    const note = f.service.message(
      proposal.run.id,
      {
        key: "constraint",
        kind: "feedback",
        to: critique.agent.id,
        text: "Reserve two seats for interpreters.",
      },
      f.invocation(proposal.run),
    );
    conclude(proposal, "Set the total capacity to 24.");
    const response = {
      agentId: proposal.agent.id,
      messageId: note.id,
      quote: "two seats for interpreters",
      decision: "changed",
    };
    const reply = (responseTo: object) =>
      f.service.message(
        critique.run.id,
        {
          key: "revision",
          kind: "feedback",
          to: proposal.agent.id,
          text: "Reducing registrations to 22 leaves space for interpreters.",
          responseTo,
        },
        f.invocation(critique.run),
      );
    assert.throws(() => reply(response), /原文/);
    f.service.deliver(critique.run.id, critique.turnId, [note.id]);
    f.service.acknowledge(
      critique.run.id,
      [note.id],
      f.invocation(critique.run),
    );
    assert.equal(f.service.messages(f.runId)[0].responseTo, undefined);
    assert.throws(() => reply({ ...response, quote: "four seats" }), /原文/);
    assert.throws(
      () => reply({ ...response, agentId: critique.agent.id }),
      /另一位/,
    );
    const revision = reply(response);
    assert.equal(revision.intendedRecipientId, proposal.agent.id);
    assert.equal(revision.to, root.id);
    assert.equal(reply(response).id, revision.id);
    assert.throws(() => reply({ ...response, decision: "unresolved" }), /标识/);
    conclude(critique, "Limit registration to 22.");
    assert.deepEqual(
      f.service.context(f.runId)!.mailbox[0].responseTo,
      response,
    );
    f.service.attach(f.runId, "review", [revision.id]);
    f.delegate([
      f.task("respond", {
        task: "Consider the feedback: " + revision.text,
        roleId: "research",
        resultKind: "discussion",
        dependsOn: ["critique"],
      }),
    ]);
    f.service.commit(f.runId, "turn-1", true);
    const followUp = dispatch(f);
    const confirm = (key: string, quote: string, messageId?: string) =>
      f.service.message(
        followUp.run.id,
        {
          key,
          to: root.id,
          kind: "feedback",
          text: "22 attendees and two interpreters still fit.",
          responseTo: {
            agentId: critique.agent.id,
            quote,
            messageId,
            decision: "maintained",
          },
        },
        f.invocation(followUp.run),
      );
    assert.throws(() => confirm("bad", "Limit registration to 45."), /原文/);
    confirm("result", "Limit registration to 22.");
    confirm("relay", "leaves space for interpreters", revision.id);
    conclude(followUp, "Keep the room for 24.");
    const links = f.service
      .context(f.runId)!
      .communications!.flatMap((m) => m.responseTo ?? []);
    assert.deepEqual(
      links.map((l) => l.decision),
      ["changed", "maintained", "maintained"],
    );
  } finally {
    f.store.close();
  }
});

test("mail left out of a launch frame requires a real inbox read, with no access by a sibling", () => {
  const f = setup();
  try {
    const { proposal, critique, conclude } = discussionPair(f);
    const secret = "📌".repeat(5500);
    for (const text of [secret, "B".repeat(10000)])
      f.service.userMessage(f.runId, randomUUID(), text, proposal.agent.id);
    f.service.userMessage(f.runId, randomUUID(), "Shared timing");
    const frame = f.service.context(proposal.run.id)!;
    assert.equal(frame.olderUndelivered, 1);
    f.service.attach(
      proposal.run.id,
      proposal.turnId,
      frame.mailbox.map((m) => m.id),
    );
    const pending = f.service.messages(f.runId)[0];
    assert.equal(pending.state, "queued");
    assert.throws(
      () =>
        f.service.acknowledge(
          proposal.run.id,
          [pending.id],
          f.invocation(proposal.run),
        ),
      /收到/,
    );
    assert.throws(
      () =>
        f.service.state(
          critique.run.id,
          { messageId: pending.id },
          f.invocation(critique.run),
        ),
      /收件箱/,
    );
    assert.deepEqual(
      f.service.context(critique.run.id)!.userInstructions.map((m) => m.text),
      ["Shared timing"],
    );
    assert.ok(!JSON.stringify(f.service.context(f.runId)).includes(secret));
    const page = f.service.state(
      proposal.run.id,
      { beforeMessageId: frame.mailbox[0].id },
      f.invocation(proposal.run),
    );
    assert.ok("mailbox" in page);
    assert.equal(page.mailbox[0].text, secret);
    assert.equal(f.service.messages(f.runId)[0].state, "delivered");
    const lateFeedback = f.service.message(
      critique.run.id,
      {
        key: "late",
        kind: "feedback",
        to: proposal.agent.id,
        text: "Keep the staggered schedule.",
      },
      f.invocation(critique.run),
    );
    conclude(critique, "I prefer staggered starts.");
    conclude(proposal, "Start at 9.");
    assert.equal(f.service.context(f.runId)!.mailbox[0].id, lateFeedback.id);
  } finally {
    f.store.close();
  }
});

test("a directed supplement cannot become a nested assignment source or follow a reassigned task ID", () => {
  const f = setup();
  try {
    f.store.putConversation({
      ...f.store.conversation(f.runId),
      expertIds: ["research", "verification"],
    });
    const original = f.delegate([f.task("design", { roleId: "research" })])
      .tasks[0];
    const addNote = () => {
      const id = randomUUID();
      f.service.userMessage(f.runId, id, "Local detail", original.agentId);
      return id;
    };
    addNote();
    f.service.commit(f.runId, "turn-1", false);
    f.delegate([
      f.task("design", {
        roleId: "verification",
        replacesAgentId: original.agentId,
      }),
    ]);
    const note = addNote();
    f.service.commit(f.runId, "turn-1", true);
    const worker = dispatch(f);
    assert.equal(worker.agent.role?.id, "verification");
    assert.deepEqual(
      f.service.context(worker.run.id)!.mailbox.map((m) => m.key),
      [note],
    );
    f.store.putInput({
      id: note,
      kind: "supplement",
      runId: worker.run.id,
      text: "Local detail",
      createdAt: new Date().toISOString(),
      revision: 1,
      delivery: "delivered",
    });
    const available = f.service.delegationContext(
      worker.run.id,
    ).availableInputs;
    assert.equal(available.length, 1);
    assert.notEqual(available[0].id, note);
    assert.throws(
      () =>
        f.service.delegate(
          worker.run.id,
          {
            basisRunRevision: 1,
            basisProjectRevision: 0,
            tasks: [
              f.task("subtask", {
                sources: [{ ...available[0], id: note, quote: "Local detail" }],
              }),
            ],
          },
          f.invocation(worker.run),
        ),
      /定向补充/,
    );
  } finally {
    f.store.close();
  }
});

test("the coordinator can inspect older committed feedback without issuing a recipient receipt", () => {
  const f = setup();
  try {
    const { proposal, critique, conclude } = discussionPair(f);
    const messages = Array.from({ length: 17 }, (_, index) =>
      f.service.message(
        proposal.run.id,
        {
          key: "point-" + index,
          kind: "feedback",
          to: critique.agent.id,
          text: "Argument " + index,
        },
        f.invocation(proposal.run),
      ),
    );
    const query = { messageId: messages[0].id };
    assert.throws(
      () => f.service.state(f.runId, query, f.invocation()),
      /收件箱/,
    );
    conclude(proposal, "I have sent my detailed review.");
    assert.equal(f.service.context(f.runId)!.olderFeedback, 1);
    const author = f.service.state(
      f.runId,
      { agentId: proposal.agent.id },
      f.invocation(),
    );
    assert.equal(author.agent?.feedback?.[0].messageId, messages[0].id);
    const earlier = f.service.state(f.runId, query, f.invocation());
    assert.equal(earlier.message?.text, messages[0].text);
    assert.equal(f.service.messages(f.runId)[0].state, "queued");
    assert.equal(f.service.messages(f.runId)[0].deliveredTurnId, undefined);
  } finally {
    f.store.close();
  }
});

test("addressed participation distinguishes unassigned, queued, and never-started roles for every tool", () => {
  for (const toolId of AGENT_TOOL_IDS) {
    const f = setup();
    try {
      const role = {
        id: "verification",
        name: "Reviewer",
        instructions: "Check",
        toolId,
      };
      f.store.putConversation({
        ...f.store.conversation(f.runId),
        expertIds: [role.id],
      });
      f.store.putRun({
        ...f.run,
        expertTeam: { roles: [role], retried: true },
      });
      const view = () => f.service.delegationContext(f.runId);
      assert.equal(view().addressedExperts?.[0].participation, "unassigned");
      assert.deepEqual(view().unassignedExpertIds, [role.id]);
      assert.match(view().nextAction ?? "", /selfme_agents_delegate/);
      f.service.delegate(
        f.runId,
        {
          basisRunRevision: 1,
          basisProjectRevision: 0,
          completeWithReplies: true,
          tasks: [f.task("expert", { roleId: role.id, resultKind: "reply" })],
        },
        f.invocation(),
      );
      f.service.commit(f.runId, "turn-1", true);
      const [task] = f.service.ready(f.runId);
      assert.equal(view().addressedExperts?.[0].participation, "pending");
      assert.equal(view().nextAction, undefined);
      assert.equal(f.service.createRun(task).toolId, toolId);
      f.service.setStatus(task.id, "blocked", "adapter refused");
      assert.equal(view().addressedExperts?.[0].participation, "not-started");
      assert.equal(view().addressedExperts?.[0].toolId, toolId);
      assert.deepEqual(view().unassignedExpertIds, []);
    } finally {
      f.store.close();
    }
  }
});

for (const count of [8, 12, 24]) {
  test(`all ${count} current prerequisites reach their reviewer once, with space for the final delivery`, () => {
    const f = setup();
    try {
      const keys = Array.from({ length: count }, (_, i) => "shard-" + i);
      for (let i = 0; i < count; i += 8)
        f.delegate(
          keys
            .slice(i, i + 8)
            .map((key) => f.task(key, { task: "Review " + key })),
        );
      f.delegate([f.task("final", { dependsOn: keys })]);
      f.service.commit(f.runId, "turn-1", true);
      const complete = (
        worker: ReturnType<typeof dispatch>,
        summary: string,
      ) => {
        f.store.putItem(
          worker.run.id,
          worker.turnId,
          {
            id: "diff",
            type: "commandExecution",
            command: "check",
            exitCode: 0,
            aggregatedOutput: "Found 20 rows exclusively",
          },
          true,
        );
        worker.report({
          summary,
          assessments: [assessment(worker.agent.id, "diff")],
        });
        assert.equal(worker.finish(), "done");
      };
      for (let i = 0; i < count; i++) {
        const worker = dispatch(f);
        complete(worker, worker.agent.key.padEnd(1590, ".") + "conclusion");
      }
      const final = dispatch(f);
      const frame = f.service.context(final.run.id)!;
      assert.equal(frame.dependencyResults.length, count);
      let chars = 0;
      for (const dep of frame.dependencyResults) {
        const b = frame.tasks.find((t) => t.id === dep.agentId)!;
        assert.equal(b.result, null);
        assert.equal(b.resultRef, dep.agentId);
        assert.equal(b.resultState, "current");
        assert.ok(dep.result?.summary.startsWith(b.key));
        const result = dep.result!;
        assert.equal(result.truncated, count > 8);
        assert.equal(result.evidenceCount, 1);
        assert.equal(
          result.evidence?.[0].quote,
          count === 8 ? "20 rows" : undefined,
        );
        assert.ok((result.tail ?? result.summary).endsWith("conclusion"));
        chars += result.summary.length + (result.tail?.length ?? 0);
      }
      assert.equal(chars, Math.min(18000, 1600 * count));
      const id = frame.dependencyResults.at(-1)!.agentId;
      const agent = f.service.get(id);
      const detail = f.service.state(
        final.run.id,
        { agentId: id },
        f.invocation(final.run),
      ).agent!;
      assert.equal(detail.task, undefined);
      assert.equal(detail.attempts, undefined);
      assert.equal(detail.result?.summary.length, 1600);
      assert.equal(
        f.service.state(
          final.run.id,
          { agentId: id, section: "evidence", index: 0 },
          f.invocation(final.run),
        ).original?.text,
        "20 rows",
      );
      assert.deepEqual(
        f.service.publicSources(final.run.id, agent.executionRunId),
        agent.result!.evidence,
      );
      assert.throws(
        () =>
          f.service.state(
            final.run.id,
            { agentId: id, section: "source", index: 0 },
            f.invocation(final.run),
          ),
        /不可用/,
      );
      complete(
        final,
        "Last cross-check: discrepancies remain in the second data set.",
      );
      const lead = f.service.context(f.runId)!;
      assert.equal(
        lead.tasks.at(-1)?.result?.summary,
        "Last cross-check: discrepancies remain in the second data set.",
      );
      assert.ok(lead.tasks.every((t) => !t.parentId || t.resultRef === t.id));
      f.setBasis({ projectRevision: 1 });
      const stale = f.service.context(f.runId)!;
      assert.ok(!JSON.stringify(stale).includes("discrepancies"));
      assert.equal(stale.tasks.at(-1)?.resultState, "stale");
      assert.equal(
        f.service.publicSources(final.run.id, agent.executionRunId).length,
        0,
      );
      assert.throws(
        () =>
          f.service.state(
            f.runId,
            { agentId: id, section: "result" },
            f.invocation(),
          ),
        /不可用/,
      );
    } finally {
      f.store.close();
    }
  });
}

test("long opinions are paged losslessly, checked past 6000 and unavailable to an unrelated peer", () => {
  const f = setup();
  try {
    const { proposal, critique, conclude } = discussionPair(f);
    const text = "A".repeat(5999) + "🪶".repeat(3100) + "Boundary condition";
    conclude(proposal, text);
    const agentId = proposal.agent.id;
    const ask = (offset: number) =>
      f.service.state(
        f.runId,
        { agentId, section: "result", offset },
        f.invocation(),
      ).original!;
    const first = ask(0);
    assert.equal(first.nextOffset, 5999);
    const second = ask(first.nextOffset!);
    const last = ask(second.nextOffset!);
    assert.equal(last.nextOffset, null);
    assert.equal(first.text + second.text + last.text, text);
    assert.throws(() => ask(6000), /nextOffset/);
    for (const query of [{ agentId }, { agentId, section: "result" as const }])
      assert.throws(
        () =>
          f.service.state(critique.run.id, query, f.invocation(critique.run)),
        /范围/,
      );
    assert.ok(
      !JSON.stringify(f.service.context(critique.run.id)).includes("Boundary"),
    );
    assert.ok(
      f.service
        .context(f.runId)!
        .tasks.find((t) => t.id === agentId)!
        .result?.tail?.endsWith("Boundary condition"),
    );
    const id = f.service.get(agentId).replyItemId!;
    f.store.putItem(
      proposal.run.id,
      proposal.turnId,
      { id, type: "agentMessage", text: text + " changed" },
      true,
    );
    assert.equal(f.service.validDelivery(f.service.get(agentId)), false);
    assert.throws(() => ask(0), /不可用/);
  } finally {
    f.store.close();
  }
});

test("an assigned excerpt can be expanded only until the input changes, including in-flight mail", () => {
  const f = setup();
  try {
    const [initial] = f.store.inputs(f.runId);
    const text = "Welcome " + "甲".repeat(8000) + "explicit last decision";
    f.store.putInput({
      ...initial,
      text: "Private start. " + text + " Private end.",
    });
    const source = { ...f.task("source").sources[0], quote: text };
    f.delegate([f.task("writer", { sources: [source] })]);
    f.service.commit(f.runId, "turn-1", true);
    const worker = dispatch(f);
    const runId = worker.run.id,
      agentId = worker.agent.id;
    const query = {
      agentId,
      section: "source" as const,
      index: 0,
      offset: 6000,
    };
    const read = () =>
      f.service.state(runId, query, f.invocation(worker.run)).original?.text;
    assert.equal(read(), text.slice(6000));
    assert.deepEqual(f.service.publicSources(runId, f.runId), [source]);
    assert.equal(f.service.context(runId)!.originalSources[0].truncated, true);
    const note = {
      ...initial,
      id: randomUUID(),
      text: "Unconfirmed change",
      kind: "supplement" as const,
    };
    f.store.putInput(note);
    f.service.userMessage(f.runId, note.id, note.text);
    const [message] = f.service.messages(f.runId);
    assert.ok(f.service.messageAvailable(message));
    f.store.putInput({
      ...note,
      delivery: "queued",
      runningMessageState: "adjustment-unconfirmed",
    });
    assert.equal(f.service.messageAvailable(message), false);
    assert.ok(
      !JSON.stringify(f.service.delegationContext(f.runId, true)).includes(
        note.text,
      ),
    );
    f.service.deliver(runId, worker.turnId, [message.id]);
    assert.equal(f.service.messages(f.runId)[0].state, "queued");
    assert.throws(
      () =>
        f.service.state(
          runId,
          { messageId: message.id },
          f.invocation(worker.run),
        ),
      /收件箱/,
    );
    f.store.putInput({ ...initial, text: "A different request" });
    assert.throws(read, /不可用/);
    assert.deepEqual(f.service.publicSources(runId, f.runId), []);
    assert.deepEqual(f.service.context(runId)!.originalSources, []);
    assert.deepEqual(f.service.context(runId)!.mailbox, []);
  } finally {
    f.store.close();
  }
});

test("a batch cannot silently drop explicit addressees when the native caller omits who owns the work", () => {
  const f = setup();
  try {
    const [goal] = f.store.inputs(f.runId);
    f.store.putConversation({
      ...f.store.conversation(f.runId),
      expertIds: ["research", "verification"],
    });
    f.store.putInput({
      ...goal,
      roleMentions: [
        { roleId: "research", start: 0, end: 2 },
        { roleId: "verification", start: 3, end: 5 },
      ],
    });
    assert.throws(
      () => f.delegate([f.task("a"), f.task("b", { dependsOn: ["a"] })]),
      (e) => {
        assert.ok(e instanceof DelegationError);
        assert.equal(e.result().error.field, "roleId");
        return true;
      },
    );
    assert.deepEqual(f.service.list(f.runId), []);
    f.delegate([
      f.task("a", { roleId: "research", resultKind: "discussion" }),
      f.task("b", {
        roleId: "verification",
        resultKind: "discussion",
        dependsOn: ["a"],
      }),
      f.task("helper", { roleId: null }),
    ]);
    assert.deepEqual(
      f.service
        .list(f.runId)
        .slice(1)
        .map((t) => t.role?.id),
      ["research", "verification", undefined],
    );
  } finally {
    f.store.close();
  }
});

test("passive state gives a pending reference only, a real inbox read also commits the matching local receipt", () => {
  const f = setup();
  try {
    const { proposal } = discussionPair(f);
    const runId = proposal.run.id,
      id = randomUUID(),
      text = "Private addendum from the submitter.";
    const [goal] = f.store.inputs(runId);
    f.store.putInput({
      ...goal,
      id,
      text,
      kind: "supplement",
      delivery: "queued",
    });
    f.service.userMessage(f.runId, id, text, proposal.agent.id);
    const inspect = f.service.context(runId, true, "inspect")!;
    const [note] = f.service.messages(f.runId);
    assert.ok(!JSON.stringify(inspect).includes(text));
    assert.equal(inspect.pendingInstructions[0].messageId, note.id);
    assert.equal(f.store.input(id)?.delivery, "queued");
    const page = f.service.state(
      runId,
      { messageId: note.id },
      f.invocation(proposal.run),
    );
    assert.equal(page.message?.text, text);
    assert.equal(f.store.input(id)?.delivery, "delivered");
    assert.equal(f.service.messages(f.runId)[0].state, "delivered");
    f.store.putInput({
      ...goal,
      id: randomUUID(),
      text: "My answer for you alone",
      kind: "answer",
    });
    assert.deepEqual(
      f.service.delegationContext(runId).availableInputs.map((i) => i.id),
      [goal.id],
    );
  } finally {
    f.store.close();
  }
});

test("a changed assignment source leaves other explicitly shared excerpts individually readable", () => {
  const f = setup();
  try {
    const [initial] = f.store.inputs(f.runId);
    const appendix = {
      ...initial,
      id: randomUUID(),
      text: "Details ".repeat(1100) + "last amendment",
      kind: "supplement" as const,
    };
    f.store.putInput(appendix);
    const source = {
      ...f.task("source").sources[0],
      id: appendix.id,
      quote: appendix.text,
    };
    f.delegate([
      f.task("writer", { sources: [f.task("writer").sources[0], source] }),
    ]);
    f.service.commit(f.runId, "turn-1", true);
    const worker = dispatch(f);
    f.store.putInput({ ...initial, text: "Revised requirements" });
    const runId = worker.run.id,
      agentId = worker.agent.id;
    const state = (index: number) =>
      f.service.state(
        runId,
        { agentId, section: "source", index },
        f.invocation(worker.run),
      );
    assert.throws(() => state(0), /不可用/);
    assert.equal(state(1).original?.nextOffset, 6000);
    assert.deepEqual(
      f.service.context(runId)!.originalSources.map((s) => s.index),
      [1],
    );
    assert.deepEqual(f.service.publicSources(runId, f.runId), [source]);
    assert.deepEqual(
      f.service
        .state(runId, { agentId }, f.invocation(worker.run))
        .agent?.sources?.map((s) => s.index),
      [1],
    );
  } finally {
    f.store.close();
  }
});
