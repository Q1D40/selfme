import test from "node:test";
import assert from "node:assert/strict";
import type {
  Conversation,
  NativePermissionPolicy,
} from "../packages/contracts/src/contracts.ts";
import {
  describePermission,
  nativePermissionPolicy,
  permissionCandidate,
  permissionOptions,
  permissionView,
  permissionState,
  permissionThreadParameters,
  permissionTurnParameters,
  phasePermission,
  verifyPermission,
} from "../packages/engine/src/codex/permissions.ts";

import {
  conversationApprovalPolicy,
  sharedConversationPermissionView,
} from "../packages/contracts/src/permission-modes.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";

test("old native permissions cannot grant every role elevated permissions after migration or a workspace change", () => {
  const saved: Conversation = {
    id: "older-chat",
    title: "Existing conversation",
    projectId: null,
    threadId: null,
    createdAt: "",
    updatedAt: "",
    executionEpoch: 2,
    permissions: {
      schema: 1,
      executionEpoch: 2,
      selection: "full-access",
      pending: "auto-edit",
      effective: {
        sandbox: { type: "dangerFullAccess" },
        approvalsReviewer: "user",
        approvalPolicy: "never",
      },
    },
  };
  assert.deepEqual(conversationApprovalPolicy(saved), {
    executionEpoch: 2,
    selection: "on-request",
    pending: "on-request",
  });
  assert.equal(
    conversationApprovalPolicy({ ...saved, executionEpoch: 3 }).selection,
    "inherited",
  );
  assert.equal(
    conversationApprovalPolicy({
      ...saved,
      permissions: {
        ...saved.permissions!,
        selection: "inherited",
        effective: {
          ...saved.permissions!.effective,
          sandbox: { type: "readOnly" },
        },
      },
    }).selection,
    "plan",
  );
  const selected = {
    ...saved,
    approvalPolicy: {
      executionEpoch: 2,
      selection: "plan" as const,
      pending: null,
    },
  };
  assert.equal(conversationApprovalPolicy(selected).selection, "plan");
  const selections = sharedConversationPermissionView({
    toolId: "codex",
  }).options.map((option) => option.id);
  assert.deepEqual(
    sharedConversationPermissionView({ toolId: "kimi" }).options.map(
      (option) => option.id,
    ),
    selections,
  );
});

const workspace = (
  sandbox: Record<string, unknown> = {},
  approvalPolicy: unknown = "on-request",
): NativePermissionPolicy => ({
  sandbox: {
    type: "workspaceWrite",
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true,
    ...sandbox,
  },
  approvalPolicy,
  approvalsReviewer: "user",
});
test("Qwen discovery and verification request the restricted profile without inventing plan mode or upgrading a read-only repair", () => {
  const original = nativePermissionPolicy({
    toolId: "qwen",
    nativeMode: "yolo",
    readOnly: false,
    sandbox: { type: "externalSandbox" },
    approvalPolicy: "never",
    approvalsReviewer: "user",
  });
  for (const phase of ["discover", "verify"] as const) {
    const restricted = phasePermission(original, phase);
    assert.deepEqual(permissionThreadParameters(restricted), {
      nativePermissionMode: "default",
      readOnly: true,
    });
    assert.throws(() => phasePermission(restricted, "repair"), /不能进入修复/);
  }
  assert.equal(original.nativeMode, "yolo");
  assert.equal(original.readOnly, false);
});
test("never仅表示不询问，受限工作区不能误显示为完全访问", () => {
  assert.equal(describePermission(workspace({}, "never")).id, "custom");
  assert.equal(
    describePermission({
      ...workspace(),
      sandbox: { type: "dangerFullAccess" },
      approvalPolicy: "never",
    }).id,
    "full-access",
  );
  assert.throws(
    () => verifyPermission("full-access", workspace({}, "never")),
    /没有接受/,
  );
});
test("读取原生策略保留网络、根与命名profile来源并独立复制", () => {
  const raw = {
    sandbox: {
      type: "workspaceWrite",
      writableRoots: ["/project"],
      networkAccess: false,
    },
    approvalPolicy: {
      granular: {
        sandbox_approval: true,
        rules: true,
        mcp_elicitations: false,
      },
    },
    approvalsReviewer: "user",
    activePermissionProfile: { id: "team", extends: ":workspace" },
  };
  const actual = nativePermissionPolicy(raw);
  raw.sandbox.writableRoots.push("/other");
  assert.deepEqual(actual.sandbox.writableRoots, ["/project"]);
  assert.equal(actual.sandbox.networkAccess, false);
  assert.deepEqual(actual.activePermissionProfile, {
    id: "team",
    extends: ":workspace",
  });
  assert.deepEqual(permissionTurnParameters(actual), {
    approvalPolicy: actual.approvalPolicy,
    approvalsReviewer: "user",
    permissions: "team",
  });
  assert.equal(
    Object.hasOwn(permissionTurnParameters(actual), "sandboxPolicy"),
    false,
  );
});
test("发现与复验只能收紧权限，不能打开原来关闭的网络或提示类别", () => {
  const policy = workspace(
    {},
    {
      granular: {
        sandbox_approval: true,
        request_permissions: true,
        rules: true,
        mcp_elicitations: false,
        skill_approval: false,
      },
    },
  );
  const before = structuredClone(policy);
  for (const phase of ["discover", "verify"] as const) {
    const actual = phasePermission(policy, phase, ["/project"], "/project");
    assert.deepEqual(actual.sandbox, {
      type: "readOnly",
      networkAccess: false,
    });
    assert.deepEqual(actual.approvalPolicy, {
      granular: {
        sandbox_approval: false,
        request_permissions: false,
        rules: false,
        mcp_elicitations: false,
        skill_approval: false,
      },
    });
  }
  assert.deepEqual(policy, before);
  assert.equal(
    phasePermission(
      workspace({}, "never"),
      "discover",
      ["/project"],
      "/project",
    ).approvalPolicy,
    "never",
  );
});
test("修复保留隐含cwd和明确根交集，不把项目上层整体授权", () => {
  const policy = workspace({
    writableRoots: ["/workspace/shared", "/outside/allowed"],
  });
  const before = structuredClone(policy);
  const actual = phasePermission(
    policy,
    "repair",
    ["/workspace", "/outside"],
    "/workspace/app",
  );
  assert.deepEqual(
    new Set(actual.sandbox.writableRoots as string[]),
    new Set(["/workspace/app", "/workspace/shared", "/outside/allowed"]),
  );
  assert.equal(actual.sandbox.networkAccess, false);
  assert.equal(actual.sandbox.excludeSlashTmp, true);
  assert.equal(actual.sandbox.excludeTmpdirEnvVar, true);
  assert.deepEqual(policy, before);
  const implied = phasePermission(
    workspace(),
    "repair",
    ["/project"],
    "/project",
  );
  assert.deepEqual(implied.sandbox.writableRoots, ["/project"]);
  assert.throws(
    () => phasePermission(workspace(), "repair", ["/unrelated"], "/project"),
    /没有允许/,
  );
});
test("只读不能修复，命名profile和未知访问限制不能不安全地降维", () => {
  const readOnly: NativePermissionPolicy = {
    sandbox: { type: "readOnly", networkAccess: false },
    approvalPolicy: "never",
    approvalsReviewer: "user",
  };
  assert.throws(
    () => phasePermission(readOnly, "repair", ["/project"], "/project"),
    /不能进入修复/,
  );
  for (const phase of ["discover", "repair", "verify"] as const) {
    assert.throws(
      () =>
        phasePermission(
          { ...workspace(), activePermissionProfile: { id: "team" } },
          phase,
          ["/project"],
          "/project",
        ),
      /命名权限/,
    );
    assert.throws(
      () =>
        phasePermission(
          workspace({ readOnlyAccess: { restricted: true } }),
          phase,
          ["/project"],
          "/project",
        ),
      /无法安全合并/,
    );
  }
});
test("完全访问在体验修复阶段也只给本次项目可写范围", () => {
  const policy: NativePermissionPolicy = {
    sandbox: { type: "dangerFullAccess" },
    approvalPolicy: "never",
    approvalsReviewer: "user",
  };
  const actual = phasePermission(
    policy,
    "repair",
    ["/project", "/shared"],
    "/project",
  );
  assert.equal(actual.sandbox.type, "workspaceWrite");
  assert.deepEqual(actual.sandbox.writableRoots, ["/project", "/shared"]);
  assert.equal(policy.sandbox.type, "dangerFullAccess");
});
test("组织限制、未知自动审核资格与归档都有明确不可用原因", () => {
  const policy = workspace();
  const defaults = permissionOptions(null, policy);
  assert.equal(
    defaults.find((option) => option.id === "auto-review")?.available,
    false,
  );
  assert.match(
    defaults.find((option) => option.id === "auto-review")!.reason,
    /未能确认/,
  );
  assert.equal(
    defaults.find((option) => option.id === "on-request")?.available,
    true,
  );
  for (const requirements of [
    { allowedApprovalPolicies: ["on-request"] },
    { allowedApprovalsReviewers: ["auto_review"] },
    { allowedSandboxModes: ["read-only"] },
    { allowedPermissionProfiles: { team: true } },
  ]) {
    assert.equal(
      permissionOptions(requirements, policy).find(
        (option) => option.id === "full-access",
      )?.available,
      false,
    );
  }
  assert.ok(
    permissionOptions(null, policy, false).every(
      (option) => !option.available && option.reason.includes("归档"),
    ),
  );
});
test("native auto mode cannot override archive, organization restrictions, or missing eligibility across CLIs", () => {
  const declared = {
    allowedNativeModes: [
      "default",
      "workspace-write",
      "auto",
      "danger-full-access",
      "yolo",
    ],
  };
  for (const toolId of AGENT_TOOL_IDS) {
    const policy = { ...workspace(), toolId };
    const opts = (requirements: unknown, editable = true) =>
      permissionView(null, policy, requirements, editable).options;
    const auto = (requirements: unknown) =>
      opts(requirements).find((v) => v.id === "auto-review")!.available;
    assert.equal(auto(null), false, toolId);
    assert.equal(auto({ allowedNativeModes: ["default"] }), false, toolId);
    assert.equal(
      auto(declared),
      ["qwen", "kimi", "antigravity", "minimax", "dsh"].includes(toolId),
      toolId,
    );
    assert.ok(
      opts(declared, false).every((v) => !v.available),
      toolId,
    );
    assert.equal(
      auto({ ...declared, allowedApprovalsReviewers: ["user"] }),
      false,
      toolId,
    );
    const locked = opts({ ...declared, allowedSandboxModes: ["read-only"] });
    assert.ok(
      locked.filter((v) => v.id !== "inherited").every((v) => !v.available),
      toolId,
    );
  }
});
test("DeepSeek auto review respects the reported sandbox and cannot silently switch to full access", () => {
  const policy = {
    ...workspace(),
    toolId: "dsh" as const,
    nativeMode: "auto",
    approvalsReviewer: "auto_review",
  };
  assert.equal(describePermission(policy).id, "auto-review");
  assert.doesNotThrow(() => verifyPermission("auto-review", policy));
  const unsafe = { ...policy, sandbox: { type: "dangerFullAccess" } };
  assert.throws(
    () => verifyPermission("auto-review", unsafe),
    /原权限保持不变/,
  );
  assert.throws(
    () => verifyPermission("auto-review", { ...policy, readOnly: true }),
    /原权限保持不变/,
  );
});
test("继承保留命名profile，原生回合参数保留完整沙箱", () => {
  assert.deepEqual(
    permissionCandidate("inherited", {
      default_permissions: "team",
      approval_policy: "never",
    }),
    {},
  );
  const policy = workspace({
    writableRoots: ["/project"],
    networkAccess: false,
  });
  assert.deepEqual(permissionTurnParameters(policy), {
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandboxPolicy: policy.sandbox,
  });
  const threaded = permissionThreadParameters(policy) as {
    config: Record<string, unknown>;
  };
  assert.equal(
    threaded.config["sandbox_workspace_write.network_access"],
    false,
  );
  assert.deepEqual(threaded.config["sandbox_workspace_write.writable_roots"], [
    "/project",
  ]);
});
test("旧epoch或损坏的权限状态不重新成为当前有效策略", () => {
  const conversation = {
    executionEpoch: 2,
    permissions: {
      schema: 1,
      executionEpoch: 1,
      selection: "full-access",
      pending: null,
      effective: workspace(),
    },
  } as Conversation;
  assert.equal(permissionState(conversation), null);
  conversation.permissions!.executionEpoch = 2;
  assert.equal(permissionState(conversation)?.selection, "full-access");
  conversation.permissions!.effective.sandbox = { type: "unknown" };
  assert.equal(permissionState(conversation), null);
});

test("the full-access menu requires the same ACP mode used at dispatch", () => {
  for (const toolId of ["qwen", "kimi", "antigravity", "minimax"] as const) {
    const supported = (modes: string[]) =>
      permissionView(
        null,
        { ...workspace(), toolId },
        { allowedNativeModes: modes },
      ).options.find((o) => o.id === "full-access")?.available;
    assert.equal(supported(["default", "auto"]), false, toolId);
    assert.equal(
      supported([
        "default",
        toolId === "minimax" ? "bypassPermissions" : "yolo",
      ]),
      true,
      toolId,
    );
  }
});
