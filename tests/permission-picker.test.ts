import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  CommandResult,
  ConversationPermissionView,
  DesktopAPI,
  RendererCommand,
  Snapshot,
} from "../packages/contracts/src/contracts.ts";
import {
  PermissionMenuContents,
  PermissionPicker,
  permissionTooltip,
} from "../apps/studio/src/PermissionPicker.tsx";
import {
  readPermissions,
  selectPermissions,
  PermissionSelectionError,
  permissionNeedsConfirmation,
} from "../apps/studio/src/permission-client.ts";

const snapshot = {
  sequence: 1,
  projects: [],
  conversations: [],
  projectContexts: [],
  runs: [],
  tool: {
    status: "ready",
    name: "Codex",
    path: "/codex",
    version: "test",
    error: null,
  },
} satisfies Snapshot;
function view(
  conversationId: string | null = null,
): ConversationPermissionView {
  const active = {
    id: "on-request",
    label: "按需审批",
    description: "在项目权限内工作。",
    icon: "lock",
    readOnly: false,
  };
  return {
    conversationId,
    executionEpoch: 3,
    toolId: "codex",
    toolName: "Codex",
    active: {
      ...active,
      id: "inherited",
      label: "沿用本机配置",
      icon: "settings",
    },
    pending: null,
    selection: "inherited",
    pendingSelection: null,
    inherited: true,
    pendingInherited: false,
    supported: true,
    editable: true,
    error: "",
    options: [
      { ...active, available: true, reason: "", requiresConfirmation: false },
      {
        id: "auto-review",
        label: "自动审核",
        description: "保留现有边界。",
        icon: "sparkles",
        readOnly: false,
        available: false,
        reason: "未能确认审核能力。",
        requiresConfirmation: false,
      },
      {
        id: "full-access",
        label: "完全访问",
        description: "允许访问本机文件与网络。",
        icon: "alert-circle",
        readOnly: false,
        available: true,
        reason: "",
        requiresConfirmation: true,
      },
      {
        id: "inherited",
        label: "沿用本机配置",
        description: "每位成员沿用所选工具的本机配置。",
        icon: "settings",
        readOnly: false,
        available: true,
        reason: "",
        requiresConfirmation: false,
      },
    ],
  };
}
const accepted = (permissions: ConversationPermissionView) => ({
  ok: true as const,
  value: { snapshot, permissions } satisfies CommandResult,
});
const renderMenu = (
  permissions: ConversationPermissionView | null,
  error = "",
) =>
  renderToStaticMarkup(
    createElement(PermissionMenuContents, {
      view: permissions,
      error,
      loading: false,
      changing: false,
      running: false,
      onChoose() {},
      onRetry() {},
    }),
  );

test("permission menu uses canonical structure, real option availability and source selection", () => {
  const markup = renderMenu(view());
  assert.match(markup, /class="permission-menu-header"/);
  assert.match(markup, /class="ui-popup-item permission-menu-item"/);
  assert.match(markup, /data-permission-mode="auto-review"[^>]*disabled=""/);
  assert.match(markup, /未能确认审核能力/);
  assert.match(
    markup,
    /data-permission-mode="inherited"[^>]*aria-checked="true"/,
  );
  assert.match(markup, /沿用本机配置/);
  assert.match(markup, /对话权限/);
  assert.doesNotMatch(markup, /Codex|Claude Code/);
  assert.match(markup, /适用于 SelfMe 和本对话的所有专家/);
});
test("pending choice never replaces the effective mode in the menu", () => {
  const current = view();
  current.pending = current.options[2];
  current.pendingSelection = "full-access";
  const markup = renderMenu(current);
  assert.match(markup, /当前：沿用本机配置/);
  assert.match(markup, /下一次开始工作时使用“完全访问”/);
  assert.match(markup, /当前工作与待确认操作保持原权限/);
  assert.match(
    markup,
    /data-permission-mode="full-access"[^>]*aria-checked="true"/,
  );
});
test("read failure retains a known mode and provides an explicit retry, without inventing options", () => {
  const current = view(),
    markup = renderMenu(current, "原生配置读取失败");
  assert.match(markup, /当前：沿用本机配置/);
  assert.match(markup, /原生配置读取失败/);
  assert.match(markup, /重新读取权限/);
  const unknown = renderMenu(null, "暂时无法读取权限");
  assert.doesNotMatch(unknown, /data-permission-mode|当前：沿用本机配置/);
  assert.match(unknown, /重新读取权限/);
});
test("an uninitialized picker does not label a guessed default as effective", () => {
  const markup = renderToStaticMarkup(
    createElement(PermissionPicker, {
      scopeKey: "draft:a",
      refreshKey: "a",
      send: async () => accepted(view()),
      confirm: async () => false,
      onDraftChange() {},
      onSnapshot() {},
      onChanging() {},
    }),
  );
  assert.match(markup, /读取权限…/);
  assert.match(markup, /disabled=""/);
  assert.doesNotMatch(markup, /按需审批/);
});

test("reading and validating a hidden draft never starts or saves an empty conversation", async () => {
  const calls: RendererCommand[] = [],
    base: ConversationPermissionView[] = [];
  const chosen = view();
  chosen.selection = "full-access";
  chosen.inherited = false;
  chosen.active = chosen.options[2];
  const send: DesktopAPI["send"] = async (command) => {
    calls.push(command);
    return accepted(command.type === "permissions.select" ? chosen : view());
  };
  const value = await readPermissions(
    send,
    { projectId: "project-a" },
    {
      isCurrent: () => true,
      draftMode: "full-access",
      draftConfirmed: true,
      onBase: (v) => base.push(v),
    },
  );
  assert.deepEqual(
    calls.map((command) => command.type),
    ["permissions.read", "permissions.select"],
  );
  assert.deepEqual(calls[0], {
    type: "permissions.read",
    projectId: "project-a",
  });
  assert.equal(calls[1].type, "permissions.select");
  if (calls[1].type === "permissions.select") {
    assert.equal(calls[1].confirmed, true);
    assert.equal(calls[1].conversationId, undefined);
  }
  assert.equal(base[0].active.id, "inherited");
  assert.equal(value?.permissions.active.id, "full-access");
});
test("existing conversation reads ignore unrelated local draft preferences", async () => {
  const calls: RendererCommand[] = [];
  const value = await readPermissions(
    async (command) => {
      calls.push(command);
      return accepted(view("saved"));
    },
    { conversationId: "saved" },
    { isCurrent: () => true, draftMode: "full-access", draftConfirmed: true },
  );
  assert.equal(calls.length, 1);
  assert.equal(value?.permissions.active.id, "inherited");
});
test("a late read from a former scope cannot expose its mode or validate the new draft", async () => {
  let finish!: (value: ReturnType<typeof accepted>) => void,
    current = true,
    count = 0,
    base = 0;
  const send: DesktopAPI["send"] = async () => {
    count++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const pending = readPermissions(
    send,
    { projectId: "former" },
    {
      isCurrent: () => current,
      draftMode: "full-access",
      onBase: () => {
        base++;
      },
    },
  );
  current = false;
  finish(accepted(view()));
  assert.equal(await pending, null);
  assert.equal(count, 1);
  assert.equal(base, 0);
});
test("a draft preflight failure preserves the native base and the caller's stored choice", async () => {
  const saved = { draftMode: "full-access" as const, draftConfirmed: true },
    bases: ConversationPermissionView[] = [];
  await assert.rejects(
    readPermissions(
      async (command) =>
        command.type === "permissions.read"
          ? accepted(view())
          : { ok: false, error: "当前组织策略禁止此模式。" },
      {},
      { ...saved, isCurrent: () => true, onBase: (base) => bases.push(base) },
    ),
    /组织策略/,
  );
  assert.equal(bases[0].active.id, "inherited");
  assert.equal(saved.draftMode, "full-access");
});
test("selection displays the returned effective policy, including a queued native change", async () => {
  const actual = view("saved");
  actual.pending = actual.options[2];
  actual.pendingSelection = "full-access";
  let sent: RendererCommand | undefined;
  const value = await selectPermissions(
    async (command) => {
      sent = command;
      return accepted(actual);
    },
    { conversationId: "saved" },
    "full-access",
    true,
    3,
    () => true,
  );
  assert.equal(value?.permissions.active.id, "inherited");
  assert.equal(value?.permissions.pending?.id, "full-access");
  assert.equal(sent?.type, "permissions.select");
  if (sent?.type === "permissions.select") {
    assert.equal(sent.expectedEpoch, 3);
    assert.equal(sent.confirmed, true);
  }
});
test("failed or late selections cannot replace the previously known effective mode", async () => {
  const previous = view("saved"),
    before = structuredClone(previous);
  await assert.rejects(
    selectPermissions(
      async () => ({ ok: false, error: "权限切换失败。" }),
      { conversationId: "saved" },
      "full-access",
      true,
      3,
      () => true,
    ),
    /权限切换失败/,
  );
  const late = await selectPermissions(
    async () => accepted(view("former")),
    { conversationId: "saved" },
    "full-access",
    true,
    3,
    () => false,
  );
  assert.equal(late, null);
  assert.deepEqual(previous, before);
});
test("a mismatched native owner cannot become the current permission view", async () => {
  await assert.rejects(
    readPermissions(
      async () => accepted(view("other")),
      { conversationId: "saved" },
      { isCurrent: () => true },
    ),
    /对话已变化/,
  );
});

test("a native preflight error in an accepted RPC is rejected, preserving the returned original mode", async () => {
  const native = view("saved");
  native.error = "原生权限预检失败，原权限保持不变。";
  let acceptedMode = "unchanged",
    failure: unknown;
  try {
    const value = await selectPermissions(
      async () => accepted(native),
      { conversationId: "saved" },
      "full-access",
      true,
      3,
      () => true,
    );
    if (value) acceptedMode = "full-access";
  } catch (cause) {
    failure = cause;
  }
  assert.equal(acceptedMode, "unchanged");
  assert.ok(failure instanceof PermissionSelectionError);
  assert.equal(failure.result.permissions.active.id, "inherited");
  assert.match(failure.message, /预检失败/);
  assert.match(renderMenu(failure.result.permissions), /原生权限预检失败/);
  assert.match(
    permissionTooltip(failure.result.permissions, "沿用本机配置", ""),
    /原生权限预检失败/,
  );
});

test("a saved draft preflight failure inside a successful transport cannot become a successful draft selection", async () => {
  let base: ConversationPermissionView | undefined;
  const native = view();
  native.error = "本次权限未能生效。";
  await assert.rejects(
    readPermissions(
      async (command) =>
        accepted(command.type === "permissions.read" ? view() : native),
      {},
      {
        isCurrent: () => true,
        draftMode: "full-access",
        draftConfirmed: true,
        onBase: (value) => {
          base = value;
        },
      },
    ),
    PermissionSelectionError,
  );
  assert.equal(base?.active.id, "inherited");
});

test("a previously confirmed pending full-access choice does not ask for elevation again", () => {
  const current = view(),
    full = current.options[2];
  assert.equal(permissionNeedsConfirmation(current, full), true);
  current.pending = full;
  current.pendingSelection = "full-access";
  assert.equal(permissionNeedsConfirmation(current, full), false);
  current.pending = null;
  current.pendingSelection = null;
  current.selection = "full-access";
  current.active = full;
  assert.equal(permissionNeedsConfirmation(current, full), false);
  current.pending = current.options[0];
  current.pendingSelection = "on-request";
  assert.equal(permissionNeedsConfirmation(current, full), true);
});

test("a latest availability gate blocks dispatch after the confirmation has been accepted", async () => {
  let resolve!: (yes: boolean) => void,
    calls = 0;
  const confirmation = new Promise<boolean>((done) => {
    resolve = done;
  });
  const latest = { disabled: false, unavailable: false };
  const current = () => !latest.disabled && !latest.unavailable;
  const afterConfirmation = confirmation.then((yes) =>
    yes
      ? selectPermissions(
          async () => {
            calls++;
            return accepted(view("saved"));
          },
          { conversationId: "saved" },
          "full-access",
          true,
          3,
          current,
        )
      : null,
  );
  latest.unavailable = true;
  resolve(true);
  assert.equal(await afterConfirmation, null);
  assert.equal(calls, 0);
});

test("a latest disabled gate also discards an in-flight selection reply", async () => {
  let resolve!: (reply: ReturnType<typeof accepted>) => void;
  const latest = { disabled: false, unavailable: false };
  const pending = selectPermissions(
    async () =>
      new Promise((done) => {
        resolve = done;
      }),
    { conversationId: "saved" },
    "full-access",
    true,
    3,
    () => !latest.disabled && !latest.unavailable,
  );
  latest.disabled = true;
  resolve(accepted(view("saved")));
  assert.equal(await pending, null);
});

test("a draft never re-submits full access to a new tool that disallows it", async () => {
  const base = view();
  base.toolId = "antigravity";
  base.options.find((item) => item.id === "full-access")!.available = false;
  const result = await readPermissions(
    async (cmd) => {
      assert.equal(cmd.type, "permissions.read");
      return accepted(base);
    },
    { toolId: "antigravity" },
    { isCurrent: () => true, draftMode: "full-access", draftConfirmed: true },
  );
  assert.equal(result?.permissions.selection, "inherited");
  await assert.rejects(
    readPermissions(
      async () => accepted(view()),
      { toolId: "antigravity" },
      { isCurrent: () => true },
    ),
    /对话已变化/,
  );
});
