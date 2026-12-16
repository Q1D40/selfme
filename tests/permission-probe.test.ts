import test from "node:test";
import assert from "node:assert/strict";
import {
  probePermission,
  readSavedThreadPermission,
} from "../packages/engine/src/codex/permission-probe.ts";
import type { CodexRPC } from "../packages/engine/src/codex/rpc.ts";

const standard = {
  thread: { id: "owned-probe" },
  sandbox: {
    type: "workspaceWrite",
    networkAccess: true,
    writableRoots: ["/project"],
  },
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
};
function setup(overrides: Record<string, unknown> = {}) {
  const calls: { method: string; params: unknown }[] = [];
  const replies: Record<string, unknown> = {
    "config/read": { config: {} },
    "configRequirements/read": { requirements: null },
    "thread/start": standard,
    "thread/unsubscribe": { status: "unsubscribed" },
    "thread/resume": standard,
    ...overrides,
  };
  const client = {
    async request(method: string, params: unknown) {
      calls.push({ method, params });
      const response = replies[method];
      if (response instanceof Error) throw response;
      return structuredClone(response);
    },
  } as unknown as CodexRPC;
  return { client, calls, replies };
}
test("权限预检使用自有临时线程并卸载，不启动模型或改全局配置", async () => {
  const h = setup();
  const result = await probePermission(
    h.client,
    { cwd: "/project", roots: ["/project", "/shared"] },
    "on-request",
  );
  assert.equal(result.policy.sandbox.type, "workspaceWrite");
  assert.equal(result.policy.sandbox.networkAccess, true);
  assert.deepEqual(
    h.calls.map((call) => call.method),
    [
      "config/read",
      "configRequirements/read",
      "thread/start",
      "thread/unsubscribe",
    ],
  );
  assert.deepEqual(h.calls[2].params, {
    cwd: "/project",
    ephemeral: true,
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    config: {
      "sandbox_workspace_write.writable_roots": ["/project", "/shared"],
    },
  });
  assert.deepEqual(h.calls[3].params, { threadId: "owned-probe" });
});
test("本机继承保留已有可写目录，显式标准模式只采用本次范围", async () => {
  const h = setup({
    "config/read": {
      config: {
        sandbox_workspace_write: {
          writable_roots: ["/existing", "/project"],
          network_access: true,
        },
      },
    },
  });
  await probePermission(h.client, { cwd: "/project", roots: ["/project"] });
  assert.deepEqual((h.calls[2].params as { config: unknown }).config, {
    "sandbox_workspace_write.writable_roots": ["/existing", "/project"],
  });
  await probePermission(
    h.client,
    { cwd: "/project", roots: ["/project"] },
    "on-request",
  );
  assert.deepEqual((h.calls[6].params as { config: unknown }).config, {
    "sandbox_workspace_write.writable_roots": ["/project"],
  });
});
test("命名权限继承不混入旧沙箱或目录覆盖", async () => {
  const h = setup({
    "config/read": {
      config: { default_permissions: "team", approvals_reviewer: "user" },
    },
    "thread/start": {
      ...standard,
      activePermissionProfile: { id: "team", extends: ":workspace" },
    },
  });
  const result = await probePermission(h.client, {
    cwd: "/project",
    roots: ["/project"],
  });
  assert.equal(Object.hasOwn(h.calls[2].params as object, "sandbox"), false);
  assert.equal(Object.hasOwn(h.calls[2].params as object, "config"), false);
  assert.deepEqual(result.policy.activePermissionProfile, {
    id: "team",
    extends: ":workspace",
  });
});
test("完全访问只预检原生回执，不包含任何执行请求", async () => {
  const h = setup({
    "thread/start": {
      ...standard,
      sandbox: { type: "dangerFullAccess" },
      approvalPolicy: "never",
    },
  });
  const result = await probePermission(
    h.client,
    { cwd: "/project", roots: ["/project"] },
    "full-access",
  );
  assert.equal(result.policy.approvalPolicy, "never");
  assert.equal(result.policy.sandbox.type, "dangerFullAccess");
  assert.ok(h.calls.every((call) => call.method !== "turn/start"));
  assert.equal(h.calls.at(-1)?.method, "thread/unsubscribe");
});
test("原生回执未接受所选模式时失败仍卸载自有线程", async () => {
  const h = setup();
  await assert.rejects(
    () =>
      probePermission(h.client, { cwd: "/project", roots: [] }, "full-access"),
    /没有接受/,
  );
  assert.equal(h.calls.at(-1)?.method, "thread/unsubscribe");
});
test("配置或管理策略读取失败不会被当成无限制，也不创建线程", async () => {
  for (const message of [
    "authentication expired",
    "connection lost",
    "Codex 未及时回应 configRequirements/read",
  ]) {
    const h = setup({ "configRequirements/read": new Error(message) });
    await assert.rejects(
      () => probePermission(h.client, { cwd: "/project", roots: [] }),
      new RegExp(message),
    );
    assert.deepEqual(
      h.calls.map((call) => call.method),
      ["config/read", "configRequirements/read"],
    );
  }
});
test("仅旧版本明确缺少策略方法时允许原生线程继续落实约束", async () => {
  for (const message of [
    "Method not found",
    "Invalid request: unknown variant `configRequirements/read`",
  ]) {
    const h = setup({ "configRequirements/read": new Error(message) });
    const result = await probePermission(h.client, {
      cwd: "/project",
      roots: [],
    });
    assert.equal(result.requirements, null);
    assert.equal(h.calls.at(-1)?.method, "thread/unsubscribe");
  }
});
test("读取保存线程不覆写权限、不卸载用户线程", async () => {
  const h = setup();
  const result = await readSavedThreadPermission(
    h.client,
    "user-thread",
    "/project",
  );
  assert.equal(result.approvalsReviewer, "user");
  assert.deepEqual(h.calls, [
    {
      method: "thread/resume",
      params: { threadId: "user-thread", cwd: "/project", excludeTurns: true },
    },
  ]);
});
test("预检卸载失败不能冒充一次完整成功", async () => {
  const h = setup({ "thread/unsubscribe": new Error("cleanup failed") });
  await assert.rejects(
    () => probePermission(h.client, { cwd: "/project", roots: [] }),
    /cleanup failed/,
  );
});
test("宿主上限优先于用户模式，临时标志不能被宿主关闭", async () => {
  const h = setup({
    "thread/start": {
      ...standard,
      sandbox: { type: "readOnly", networkAccess: false },
      approvalPolicy: "never",
    },
  });
  const options = {
    sandbox: "read-only",
    approvalPolicy: "never",
    ephemeral: false,
    config: {
      "sandbox_workspace_write.writable_roots": ["/host-only"],
      "sandbox_workspace_write.network_access": false,
    },
  };
  const inherited = await probePermission(
    h.client,
    { cwd: "/project", roots: ["/project"] },
    "inherited",
    options,
  );
  assert.equal(inherited.policy.sandbox.type, "readOnly");
  const requested = h.calls.find((call) => call.method === "thread/start")!
    .params as Record<string, unknown>;
  assert.equal(requested.ephemeral, true);
  assert.equal(requested.sandbox, "read-only");
  assert.equal(requested.approvalPolicy, "never");
  assert.deepEqual(requested.config, options.config);
  await assert.rejects(
    () =>
      probePermission(
        h.client,
        { cwd: "/project", roots: ["/project"] },
        "on-request",
        options,
      ),
    /没有接受/,
  );
  assert.equal(h.calls.at(-1)?.method, "thread/unsubscribe");
});
