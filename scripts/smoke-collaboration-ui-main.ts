import assert from "node:assert/strict";
import { chooseRoleSetting, type RoleSetting } from "./ui-role-settings.ts";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sourceAnchor } from "../apps/studio/src/source-navigation.ts";
import {
  copyDuty,
  copyName,
  copySummary,
  copySource,
  customExpert,
  verifyExpertForms,
} from "./smoke-expert-forms.ts";
import { app, BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import type {
  RendererCommand,
  Snapshot,
  CommandResult,
  HarnessAgent,
} from "../packages/contracts/src/contracts.ts";

const scratch = process.env.SELFME_COLLAB_QA_DIR!,
  root = process.env.SELFME_COLLAB_QA_ROOT!;
const f = JSON.parse(readFileSync(path.join(scratch, "fixture.json"), "utf8"));
const checks: string[] = [],
  errors: string[] = [];
let window: BrowserWindow, reference: BrowserWindow | undefined;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const evaluate = async <T>(code: string): Promise<T> => {
  try {
    return await window.webContents.executeJavaScript(code);
  } catch (error) {
    throw Error(
      `UI expression failed: ${code.slice(0, 500)}; ${String(error)}`,
    );
  }
};
async function wait(code: string) {
  const until = Date.now() + 20000;
  while (!(await evaluate<boolean>(code))) {
    assert.ok(Date.now() < until, "Timed out: " + code);
    await delay(25);
  }
}
async function command(c: RendererCommand): Promise<CommandResult> {
  const r = await evaluate<{
    ok: boolean;
    value: CommandResult;
    error?: string;
  }>(`window.selfme.send(${JSON.stringify(c)})`);
  assert.ok(r.ok, r.error ?? "IPC command failed");
  return r.value;
}
const snapshot = async (): Promise<Snapshot> =>
  (await command({ type: "snapshot" })).snapshot;
const click = async (selector: string) => {
  await wait(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&e.disabled!==true})()`,
  );
  return evaluate(
    `document.querySelector(${JSON.stringify(selector)}).click()`,
  );
};
const checked = (label: string) => {
  checks.push(label);
  console.log(JSON.stringify({ check: label }));
};
async function writeComposer(text: string, target = window) {
  await target.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('.composer textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input, ${JSON.stringify(text)});
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
}
async function attachmentPickerUI() {
  const original = dialog.showOpenDialog;
  const file = path.join(f.project, "search.mjs");
  const observed: string[] = [];
  let cancel = true;
  // Keep both the preload and the native IPC handler intact. Stub only the OS picker.
  dialog.showOpenDialog = async (
    parentOrOptions: BrowserWindow | OpenDialogOptions,
    options?: OpenDialogOptions,
  ) => {
    const settings = options ?? (parentOrOptions as OpenDialogOptions);
    const kind = settings.properties?.includes("openDirectory")
      ? "folder"
      : "file";
    observed.push(kind);
    return {
      canceled: cancel,
      filePaths: cancel ? [] : [kind === "folder" ? f.project : file],
    };
  };
  try {
    await writeComposer("请 @文件");
    await click('[data-item="action:files"]');
    await wait(
      `!document.querySelector('.composer-add-popup') && document.querySelector('.composer textarea') === document.activeElement`,
    );
    assert.equal(
      await evaluate(`document.querySelector('.composer textarea').value`),
      "请 @文件",
    );
    cancel = false;
    await writeComposer("请 ");
    await writeComposer("请 @文件");
    await click('[data-item="action:files"]');
    await wait(
      `document.querySelector('.composer .attachment-tray')?.textContent.includes('search.mjs') && document.querySelector('.composer textarea').value === '请 '`,
    );
    await click(".composer-add-trigger");
    await click('[data-item="action:folder"]');
    await wait(
      `!!document.querySelector('.composer .attachment-tray [data-kind="folder"]')`,
    );
    assert.deepEqual(observed, ["file", "file", "folder"]);
    await click(
      '.composer .attachment-card:has([data-kind="folder"]) button[aria-label^="移除附件 "]',
    );
    await wait(
      `!document.querySelector('.composer .attachment-tray [data-kind="folder"]')`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('.composer .attachment-tray .attachment-open')?.getAttribute('aria-label')`,
      ),
      "search.mjs",
    );
    assert.equal(
      await evaluate(`document.querySelector('.composer textarea').value`),
      "请 ",
    );
    await click('.composer button[aria-label="移除附件 search.mjs"]');
    await wait(`!document.querySelector('.composer .attachment-tray')`);
    assert.equal(
      await evaluate(`document.querySelector('.composer textarea').value`),
      "请 ",
    );
    checked(
      "native attachment picking preserves cancelled text and removes files and folders individually without changing the draft",
    );
  } finally {
    dialog.showOpenDialog = original;
  }
}

const sidebarSections = {
  project: ".app-project-sidebar-conversations",
  pinned: ".app-project-sidebar-pinned",
  standalone: ".app-project-sidebar-standalone",
};

async function expectConversationIcon(
  conversationId: string,
  section: keyof typeof sidebarSections,
  icon: "single" | "multiple",
) {
  const row = `${sidebarSections[section]} [data-conversation-id="${conversationId}"][aria-current="page"]`;
  const symbol = icon === "multiple" ? "#i-messages" : "#i-message";
  const glyph = `${row} [data-conversation-icon="${icon}"] use[href="${symbol}"]`;
  await wait(
    `!!document.querySelector(${JSON.stringify(glyph)}) && !!document.querySelector('.conversation-experts-trigger') === ${icon === "multiple"}`,
  );
}

async function directExpertUI(projectId: string) {
  const baseline = await command({
    type: "conversation.start",
    projectId,
    text: "direct-expert-fixture baseline",
    commandId: randomUUID(),
  });
  await selectConversation(
    projectId,
    baseline.conversationId!,
    "!!document.querySelector('[data-role-author=\"assistant\"]')",
  );
  await attachmentPickerUI();
  const roster = ".conversation-experts-trigger";
  const picker = ".composer-add-popup";
  const chooseRole = (id: string) => click(`${picker} [data-role-id="${id}"]`);
  await expectConversationIcon(baseline.conversationId!, "project", "single");
  await click(".composer-add-trigger");
  await click('[data-item="nav:experts"]');
  await chooseRole("verification");
  await chooseRole("implementation");
  assert.deepEqual(
    (await snapshot()).conversations.find(
      (c) => c.id === baseline.conversationId,
    )?.expertIds ?? [],
    [],
  );
  await expectConversationIcon(baseline.conversationId!, "project", "single");
  await click(`${picker} [data-action="add-experts"]`);
  await expectConversationIcon(baseline.conversationId!, "project", "multiple");
  await click(roster);
  await wait(
    `!!document.querySelector('[data-member-id="verification"][data-joined="true"]')`,
  );
  await click(
    '[data-member-id="implementation"] [data-action="remove-expert"]',
  );
  await click(
    '[data-member-id="implementation"] [data-action="confirm-remove-expert"]',
  );
  await wait(`!document.querySelector('[data-member-id="implementation"]')`);
  await expectConversationIcon(baseline.conversationId!, "project", "multiple");
  assert.ok(
    await evaluate(`(() => {
    const trigger = document.querySelector('.conversation-experts-trigger');
    const bounds = trigger.getBoundingClientRect();
    return Array.from(trigger.children).every(child => {
      const box = child.getBoundingClientRect();
      return box.left >= bounds.left + 1 && box.right <= bounds.right - 1;
    });
  })()`),
  );
  await capture("expert-roster");
  await click(roster);
  await writeComposer("请 ");
  await click(roster);
  await click('[data-member-id="verification"] [data-action="mention-expert"]');
  await wait(
    `document.querySelector('.composer textarea')?.value === '请 @验收专家 ' && !!document.querySelector('.composer-editor [data-role-mention="verification"]')`,
  );
  assert.ok(
    await evaluate(
      `!!document.querySelector('.composer-add-trigger') && !document.querySelector('.expert-recipient-trigger')`,
    ),
  );
  await click(".composer-tool");
  await wait(
    `document.querySelector(".role-config-panel")?.getAttribute("aria-label")===${JSON.stringify("验收专家")} && document.querySelector(".role-config-head small")?.textContent==="仅此对话" && !!document.querySelector(".role-config-panel [data-field=model]")`,
  );
  await click(".composer-tool");
  await writeComposer("请 @验收专家 direct-expert-fixture approval");
  await capture("expert-recipient");
  await click(".composer .send-button");
  await wait(
    `document.querySelector('[data-approval-attribution]')?.textContent === '验收专家 · Codex'`,
  );
  await capture("expert-approval");
  assert.ok(
    await evaluate(
      `document.querySelector('.user-message [data-role-mention="verification"]')?.textContent === '@验收专家'`,
    ),
  );
  await click(".activity-approval .ui-button--primary");
  await wait("!!document.querySelector('[data-role-author=\"verification\"]')");
  const lead =
    "inline-expert-fixture separate-only share-finding 请  说说案例，";
  await writeComposer("请 @调研专家 先了解一下");
  await click(".composer .send-button");
  await wait(
    `document.querySelector('dialog[open] .ui-confirm-subject')?.textContent === '调研专家'`,
  );
  await click("dialog[open] [data-dialog-initial-focus]");
  assert.equal(
    await evaluate(`document.querySelector('.composer textarea').value`),
    "请 @调研专家 先了解一下",
  );
  await writeComposer(lead);
  await evaluate(
    `(() => { const input = document.querySelector('.composer textarea'); const caret = input.value.indexOf('  ')+1; input.setSelectionRange(caret, caret); })()`,
  );
  await window.webContents.insertText("@调研");
  await chooseRole("research");
  const withResearch =
    "inline-expert-fixture separate-only share-finding 请 @调研专家 说说案例，";
  await wait(
    `document.querySelector('.composer textarea')?.value === ${JSON.stringify(withResearch)}`,
  );
  await writeComposer(withResearch + "@文");
  await chooseRole("documentation");
  const teamText = withResearch + "@文档专家 给个写法";
  await writeComposer(teamText);
  await wait(
    `document.querySelectorAll('.composer-editor [data-role-mention]').length === 2`,
  );
  await capture("team-inline-draft");
  assert.deepEqual(
    (await snapshot()).conversations.find(
      (c) => c.id === baseline.conversationId,
    )?.expertIds,
    ["verification"],
  );
  await click(".composer .send-button");
  await wait(`document.querySelectorAll('[data-expert-reply]').length === 2`);
  await wait(
    `window.selfme.send({type:'snapshot'}).then((reply) => reply.value.snapshot.runs.some((run) => run.goal === ${JSON.stringify(teamText)} && run.status === 'completed'))`,
  );
  assert.ok(
    await evaluate(`(() => {
    const replies = [...document.querySelectorAll('.conversation .assistant-message')];
    const intro = replies.find((node) => node.querySelector('[data-role-author="assistant"]') && node.querySelector('[data-role-mention="documentation"]'));
    const update = document.querySelector('[data-expert-update="research"]');
    return intro?.querySelectorAll('.inline-role-mention').length === 2 &&
      update?.textContent.includes('空结果也会改变导出反馈') &&
      update.querySelector('[data-role-author="research"]') && replies.at(-1)?.matches('[data-expert-reply]') &&
      document.querySelectorAll('[data-expert-update]').length === 1 &&
      !document.querySelector('.conversation').textContent.includes('样本三暂留作对照');
  })()`),
  );
  const completedTeam = (await snapshot()).runs.find(
    (run) => run.goal === teamText,
  )!;
  const collaboration = `[data-collaboration-run="${completedTeam.id}"]`;
  const publishedBy = completedTeam.collaboration!.messages.find(
    (message) => !!message.publicAt,
  )!.from;
  await click(`${collaboration} .agent-collaboration-disclosure > summary`);
  const author = `${collaboration} [data-agent-id="${publishedBy}"]`;
  await click(`${author} .review-process > summary`);
  await wait(
    `document.querySelector('${author} .review-message')?.textContent.includes('样本三暂留作对照')`,
  );
  assert.equal(
    await evaluate(
      `document.querySelector('${author} .agent-task-status').textContent`,
    ),
    "已答复",
    "A separate expert reply is not a verified execution",
  );
  assert.equal(
    await evaluate(
      `document.querySelector(${JSON.stringify(collaboration)}).textContent.includes('I should inspect the notes')`,
    ),
    false,
  );
  await click(`${collaboration} .agent-collaboration-disclosure > summary`);
  await capture("team-inline-replies");
  const saved = (await snapshot()).conversations.find(
    (c) => c.id === baseline.conversationId,
  )!;
  assert.deepEqual(saved.expertIds, [
    "verification",
    "research",
    "documentation",
  ]);
  assert.equal(saved.toolId, "codex");
  assert.ok(
    await evaluate(`document.querySelector('.composer textarea').value === ''`),
  );
  assert.ok(
    await evaluate(
      `Array.from(document.querySelectorAll('.user-message')).some((m) => m.textContent === ${JSON.stringify(teamText)} && m.querySelectorAll('mark').length === 2)`,
    ),
  );
  checked(
    "inline mentions use the same highlight, material updates surface with attribution, and separate replies end without a recap",
  );
}

async function expertMemberIdentityUI(projectId: string) {
  const baseline = await command({
    type: "conversation.start",
    projectId,
    expertIds: ["verification"],
    text: "direct-expert-fixture duplicated member baseline",
    commandId: randomUUID(),
  });
  await selectConversation(
    projectId,
    baseline.conversationId!,
    "!!document.querySelector('[data-role-author=\"assistant\"]')",
  );
  await click(".composer-add-trigger");
  await click('[data-item="nav:experts"]');
  await click('[data-item="another:verification"]');
  await wait(
    `document.querySelector('.composer-add-popup')?.textContent.includes('验收专家 2')`,
  );
  const chat = (await snapshot()).conversations.find(
    (entry) => entry.id === baseline.conversationId,
  )!;
  const second = chat.expertIds!.find((id) => id !== "verification")!;
  assert.ok(second.startsWith("member-"));
  await click(".composer-add-trigger");
  const roster = ".conversation-experts-trigger";
  const member = (id: string) => `[data-member-id="${id}"]`;
  const rename = async (id: string, name: string) => {
    await click(`${member(id)} [data-action="rename-expert-member"]`);
    await evaluate(`(() => {
      const field = document.querySelector('dialog[open] input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field, ${JSON.stringify(name)});
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await click('dialog[open] button[type="submit"]');
    await wait(
      `!document.querySelector('dialog[open]') && document.querySelector(${JSON.stringify(member(id))})?.textContent.includes(${JSON.stringify(name)})`,
    );
  };
  await click(roster);
  await rename("verification", "报价验收");
  await rename(second, "签署验收");
  await click(roster);
  const text =
    "inline-expert-fixture separate-only @报价验收 核对价格，@签署验收 检查签章";
  await writeComposer(text);
  await wait(
    "document.querySelectorAll('.composer-editor [data-role-mention]').length === 2",
  );
  await click(".composer .send-button");
  await wait(`document.querySelector('[data-expert-reply="verification"]')?.textContent.includes('报价验收的独立意见') &&
    document.querySelector('[data-expert-reply="${second}"]')?.textContent.includes('签署验收的独立意见')`);
  await wait(
    `window.selfme.send({type:'snapshot'}).then(({value}) => value.snapshot.runs.some((run) => run.goal === ${JSON.stringify(text)} && run.status === 'completed'))`,
  );
  await click(roster);
  await rename(second, "签章复核");
  await click(`${member(second)} [data-action="remove-expert"]`);
  await click(`${member(second)} [data-action="confirm-remove-expert"]`);
  await wait(
    `!document.querySelector('${member(second)}') && document.querySelector('[data-expert-reply="${second}"] .message-author strong')?.textContent === '签署验收'`,
  );
  assert.deepEqual(
    (await snapshot()).conversations.find(
      (chat) => chat.id === baseline.conversationId,
    )?.expertIds,
    ["verification"],
  );
  checked(
    "same-source experts can be added and named independently; native collaboration and historical reply attribution retain each member",
  );
}
async function capture(name: string, target = window) {
  await delay(120);
  await writeFile(
    path.join(process.env.SELFME_REVIEW_DIR || scratch, name + ".png"),
    (await target.webContents.capturePage()).toPNG(),
  );
}
async function selectConversation(
  projectId: string,
  conversationId: string,
  ready = "document.querySelectorAll('.native-task').length===3",
) {
  await wait(`!!document.querySelector('[data-project-id="${projectId}"]')`);
  if (
    await evaluate(
      `document.querySelector('[data-project-id="${projectId}"]').getAttribute('aria-expanded')!=='true'`,
    )
  )
    await click(`[data-project-id="${projectId}"]`);
  await wait(
    `!!document.querySelector('[data-conversation-id="${conversationId}"]')`,
  );
  await click(`[data-conversation-id="${conversationId}"]`);
  await wait(ready);
}

const scopedApproval = "@验收专家 direct-expert-fixture scoped approval";
const scopedQueued = "@验收专家 核对上次变更的范围";

const roleTrigger = (scope: string) => `[data-role-config="${scope}"]`;
const configurationChoice = (field: RoleSetting, value: string) =>
  chooseRoleSetting(field, value, click, wait);
async function closeConfig(scope: string) {
  await click(roleTrigger(scope));
  await wait("!document.querySelector('.role-config-panel')");
}
async function roleModelSettingsUI() {
  const submit = 'dialog[open] [data-custom-expert] button[type="submit"]';
  const shown = (scope: string, label: string) =>
    wait(
      `document.querySelector('${roleTrigger(scope)}:not(:disabled)')?.getAttribute('aria-label').includes('${label}')`,
    );
  const tools = async () => {
    await click('.activity-rail .rail-item[aria-label="设置"]');
    await click('[data-settings-section="tools"]');
  };
  await tools();
  await click(roleTrigger("assistant"));
  await wait(
    `document.querySelector('.role-config-panel [data-field=model]')?.disabled && document.querySelector('.role-config-notice')?.textContent.includes("刷新")`,
  );
  await configurationChoice("tool", "qwen");
  await shown("assistant", "Qwen Code");
  await configurationChoice("model", "qwen-fixture-flash");
  await shown("experts", "Qwen Fixture Flash");
  await shown("experts", "使用 SelfMe 的设置");
  assert.equal(
    (await snapshot()).agentRoles!.assistant.model,
    "qwen-fixture-flash",
  );
  await closeConfig("assistant");
  await click(roleTrigger("experts"));
  await configurationChoice("model", "qwen-fixture-pro");
  await shown("experts", "Qwen Fixture Pro");
  await capture("model-role-defaults");
  await closeConfig("experts");
  const defaults = (await snapshot()).agentRoles;
  await click('.activity-rail .rail-item[aria-label="SelfMe"]');
  await click('button[aria-label="在Field Notes中新建对话"]');
  await click(roleTrigger("chat"));
  await click(".role-config-panel [data-field=model]");
  await wait(
    `!!document.querySelector('.role-config-options [data-option-value="qwen-fixture-flash"][aria-checked=true]')`,
  );
  await capture("model-composer-inherited");
  await click('.role-config-options [data-option-value="qwen-fixture-pro"]');
  await shown("chat", "Qwen Fixture Pro");
  await click(".role-config-panel [data-field=model]");
  await wait(
    `!!document.querySelector('.role-config-options [data-option-value="qwen-fixture-pro"][aria-checked=true]')`,
  );
  await click(".role-config-panel [data-field=model]");
  await click(".role-config-head button");
  await shown("chat", "Qwen Fixture Flash");
  await shown("chat", "使用 SelfMe 的设置");
  await closeConfig("chat");
  assert.deepEqual((await snapshot()).agentRoles, defaults);
  checked(
    "draft overrides restore SelfMe’s model without changing global defaults",
  );
  await tools();
  await click(roleTrigger("assistant"));
  await configurationChoice("tool", "codex");
  await shown("assistant", "Codex");
  await closeConfig("assistant");
  const settings = (await snapshot()).agentRoles!;
  assert.equal(settings.assistant.model, undefined);
  assert.equal(settings.expertDefaultTool, "qwen");
  assert.equal(settings.expertDefaultModel, "qwen-fixture-pro");
  await click('.activity-rail .rail-item[aria-label="专家"]');
  await click('[data-expert-role="diagnosis"]');
  await shown("profile", "使用专家的统一设置");
  await shown("profile", "Qwen Fixture Pro");
  await click(roleTrigger("profile"));
  await click(".role-config-panel [data-field=model]");
  await wait("!!document.querySelector('.role-config-options')");
  await capture("model-expert-profile");
  await click('.role-config-options [data-option-value="qwen-fixture-flash"]');
  await shown("profile", "Qwen Fixture Flash");
  await closeConfig("profile");
  await click('dialog[open] [data-action="clone-expert"]');
  await shown("profile", "Qwen Fixture Flash");
  await capture("model-expert-copy");
  await click(submit);
  await wait("!document.querySelector('dialog[open]')");
  const copy = (await snapshot()).agentRoles!.experts.find(
    (role) => role.sourceRoleId === "diagnosis",
  );
  assert.equal(copy?.model, "qwen-fixture-flash");
  assert.equal(copy.tool, "qwen");
  await click(`[data-expert-role="${copy.id}"]`);
  await click(roleTrigger("profile"));
  await configurationChoice("tool", "codex");
  await shown("profile", "Codex");
  await configurationChoice("tool", "qwen");
  await configurationChoice("model", "qwen-fixture-pro");
  await closeConfig("profile");
  await click(submit);
  await wait("!document.querySelector('dialog[open]')");
  await click(`[data-expert-role="${copy.id}"]`);
  await shown("profile", "Qwen Fixture Pro");
  await click(roleTrigger("profile"));
  await click(".role-config-head button");
  await shown("profile", "使用专家的统一设置");
  await closeConfig("profile");
  await click('dialog[open] [aria-label="关闭窗口"]');
  await click("dialog[open][role=alertdialog] .ui-button--danger");
  await wait("!document.querySelector('dialog[open]')");
  await tools();
  await click(roleTrigger("experts"));
  await click(".role-config-head button");
  await shown("experts", "使用 SelfMe 的设置");
  await shown("experts", "Codex");
  await closeConfig("experts");
  assert.equal((await snapshot()).agentRoles!.expertDefaultModel, undefined);
  checked(
    "unavailable models, inherited and fixed role models, tool resets and saved or discarded expert copies",
  );
}
async function conversationRoleToolUI() {
  const initial = await snapshot();
  const menu = (role: string) => `[data-role-tool-menu="${role}"]`;
  const roster = ".conversation-experts-trigger";
  const fromMembers = async (role: string) => {
    if (!(await evaluate("!!document.querySelector('.expert-roster')")))
      await click(roster);
    await click(`[data-member-id="${role}"] [data-action="role-tool"]`);
  };
  const choose = async (role: string, value: string) => {
    if (value !== "inherit") await click(`${menu(role)} [data-field="tool"]`);
    const selector =
      value === "inherit"
        ? `${menu(role)} .role-config-head button`
        : `${menu(role)} [data-option-value="${value}"]`;
    await wait(`(() => {
      const option = document.querySelector(${JSON.stringify(selector)});
      if (!option || option.disabled) return false;
      const box = option.getBoundingClientRect();
      return option.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })()`);
    await click(selector);
    await wait(
      `!!document.querySelector('${menu(role)} .role-config-panel:not([aria-busy=true])')&&!document.querySelector('.role-config-options')`,
    );
    await click("[data-role-config][aria-expanded=true]");
    await wait(`!document.querySelector('${menu(role)}')`);
  };
  const closeMembers = async () => {
    if (await evaluate("!!document.querySelector('.expert-roster')"))
      await click(roster);
  };
  await click('button[aria-label="在Field Notes中新建对话"]');
  await click(".composer-footer .composer-tool");
  await choose("assistant", "qwen");
  await click(".composer-add-trigger");
  await click('[data-item="nav:experts"]');
  await click('.composer-add-popup [data-role-id="verification"]');
  await click('.composer-add-popup [data-role-id="research"]');
  await click('.composer-add-popup [data-action="add-experts"]');
  await fromMembers("verification");
  await capture("scoped-member-cli");
  await choose("verification", "qwen");
  await fromMembers("verification");
  await choose("verification", "codex");
  await closeMembers();
  assert.equal(
    (await snapshot()).conversations.length,
    initial.conversations.length,
  );
  await writeComposer("@验收专家 @调研专家 分别核对");
  await wait(
    "document.querySelector('.composer-footer .composer-tool')?.textContent.includes('协调')",
  );
  await writeComposer(scopedApproval);
  await wait(
    "document.querySelector('.composer-footer .composer-tool')?.textContent.includes('Codex')",
  );
  await click(".composer .send-button");
  await wait(
    "document.querySelector('[data-approval-attribution]')?.textContent === '验收专家 · Codex'",
  );
  const afterSend = await snapshot();
  const first = afterSend.runs.find((run) => run.goal === scopedApproval)!;
  const conversation = afterSend.conversations.find(
    (c) => c.id === first.conversationId,
  )!;
  assert.equal(conversation.toolOverride, "qwen");
  assert.equal(conversation.expertToolOverrides?.verification, "codex");
  await fromMembers("verification");
  await capture("scoped-cli-while-running");
  await choose("verification", "qwen");
  await closeMembers();
  await writeComposer(scopedQueued);
  await wait(
    "document.querySelector('.composer-footer .composer-tool')?.textContent.includes('Qwen Code')",
  );
  await click(".composer .send-button");
  await wait(`window.selfme.send({type:'snapshot'}).then(({value}) => value.snapshot.runs.some(run =>
    run.id === ${JSON.stringify(first.id)} && run.inputs.some(input => input.text === ${JSON.stringify(scopedQueued)} && input.runningMessageState === 'queued')))`);
  await fromMembers("verification");
  await choose("verification", "inherit");
  await closeMembers();
  await click(".activity-approval .ui-button--primary");
  await wait(`window.selfme.send({type:'snapshot'}).then(({value}) => value.snapshot.runs.some(run =>
    run.goal === ${JSON.stringify(scopedQueued)} && run.status === 'completed'))`);
  const afterQueue = await snapshot();
  assert.equal(
    afterQueue.runs.find((run) => run.id === first.id)?.role?.toolId,
    "codex",
  );
  assert.equal(
    afterQueue.runs.find((run) => run.goal === scopedQueued)?.role?.toolId,
    "qwen",
  );
  assert.equal(
    afterQueue.conversations.find((c) => c.id === conversation.id)
      ?.expertToolOverrides?.verification,
    undefined,
  );
  assert.equal(afterQueue.selectedTool, initial.selectedTool);
  assert.deepEqual(afterQueue.agentRoles, initial.agentRoles);
  await click('button[aria-label="在Field Notes中新建对话"]');
  await wait(
    "document.querySelector('.composer-footer .composer-tool')?.textContent.includes('Codex')",
  );
  checked(
    "draft and member picks apply per conversation; the queued expert uses its send-time CLI after restoring follow, and the next conversation uses its own default",
  );
}

async function nativeWebApprovals(projectId: string) {
  const created = await command({
    type: "conversation.start",
    projectId,
    text: "[WEB_BATCH]",
    toolId: "qwen",
    commandId: randomUUID(),
  });
  await selectConversation(
    projectId,
    created.conversationId!,
    "!!document.querySelector('.activity-approval-batch')",
  );
  const first = (await snapshot()).runs.find((r) => r.id === created.runId)!;
  assert.equal(first.prompts.length, 3);
  assert.ok(
    first.prompts.every(
      (p) => p.source === "Qwen Code" && p.operation?.kind === "web-read",
    ),
  );
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.activity-approval-batch .activity-approval-targets li').length",
    ),
    3,
  );
  await capture("native-approval-batch");
  await click(".activity-approval-batch .ui-button--primary");
  await wait(
    "!document.querySelector('.activity-approval-batch')&&document.querySelectorAll('.activity-approval').length===1",
  );
  const remaining = (await snapshot()).runs.find(
    (r) => r.id === created.runId,
  )!;
  assert.equal(remaining.prompts.length, 1);
  assert.equal(
    remaining.prompts[0].operation?.targets[0],
    "https://approval-4.example.org/docs",
  );
  const receipts = JSON.parse(
    readFileSync(path.join(f.qwenStore, "web-batch-first.json"), "utf8"),
  );
  assert.deepEqual(
    receipts.map((r: any) => r.outcome.optionId),
    ["proceed_once", "proceed_once", "proceed_once"],
  );
  await evaluate(
    "(()=>{const input=[...document.querySelectorAll('.activity-approval-scope')].find(e=>e.textContent.includes('以后允许此域名')).querySelector('input');input.click()})()",
  );
  assert.match(
    await evaluate<string>(
      "document.querySelector('.activity-approval-rule').textContent",
    ),
    /approval-4\.example\.org/,
  );
  assert.equal(
    (await snapshot()).runs.find((r) => r.id === created.runId)!.prompts.length,
    1,
    "scope selection must not submit",
  );
  await evaluate(
    "(()=>{const input=[...document.querySelectorAll('.activity-approval-scope')].find(e=>e.querySelector('strong')?.textContent==='仅本次').querySelector('input');input.click()})()",
  );
  await click(".activity-approval .ui-button--primary");
  const deadline = Date.now() + 15000;
  while (
    (await snapshot()).runs.find((r) => r.id === created.runId)!.status !==
    "completed"
  ) {
    assert.ok(Date.now() < deadline, "native approval fixture did not finish");
    await delay(25);
  }
  const last = JSON.parse(
    readFileSync(path.join(f.qwenStore, "web-batch-later.json"), "utf8"),
  );
  assert.equal(last.outcome.optionId, "proceed_once");
  assert.equal(
    await evaluate("document.querySelectorAll('.activity-approval').length"),
    0,
  );
  checked(
    "packaged native ACP approvals batch only the reviewed once requests; a later request stays pending and native scope selection never submits",
  );
}
async function checkTaskEvidence(task: HarnessAgent) {
  const row = `[data-agent-id="${task.id}"]`;
  const evidence = task.result?.evidence[0];
  assert.ok(evidence && evidence.type === "item");
  assert.equal(evidence.runId, task.executionRunId);
  await click(`${row} .review-process > summary`);
  await wait(`!!document.querySelector('${row} button.review-source')`);
  assert.ok(
    await evaluate(
      `document.querySelector('${row} .review-note')?.textContent.includes('仅覆盖当前工作区的样例文件')`,
    ),
    "Verification scope must be visible alongside the evidence",
  );
  await click(`${row} button.review-source`);
  await wait(
    `document.getElementById(${JSON.stringify(sourceAnchor(evidence))})?.matches('${row} .agent-task-execution .conversation-activity .source-message-hit')`,
  );
}

async function checkHandoff(projectId: string) {
  const { runId, conversationId } = await command({
    type: "conversation.start",
    projectId,
    text: "collab nested handoff",
    toolId: "codex",
    commandId: randomUUID(),
  });
  const card = `[data-collaboration-run="${runId}"]`;
  await selectConversation(
    projectId,
    conversationId!,
    `!!document.querySelector('${card}')`,
  );
  await wait(
    `window.selfme.send({type:'snapshot'}).then(({value}) => value.snapshot.runs.some(run => run.id===${JSON.stringify(runId)} && run.status==='completed'))`,
  );
  const team = (await snapshot()).runs.find(
    (r) => r.id === runId,
  )!.collaboration!;
  const successor = team.agents.find((a) => a.relation === "handoff")!;
  const former = team.agents.find((a) => a.id === successor.parentId)!;
  assert.equal(former.result?.agentId, successor.id);
  await click(`${card} .agent-collaboration-disclosure > summary`);
  await wait(`document.querySelectorAll('${card} .agent-task').length===5`);
  assert.match(
    await evaluate<string>(
      `document.querySelector('${card} .agent-collaboration-disclosure > summary').textContent`,
    ),
    /4 项工作已完成/,
    "A handoff must not inflate the top-level workload",
  );
  const owner = `[data-agent-id="${former.id}"]`;
  assert.equal(
    await evaluate(
      `document.querySelector('${owner} .agent-task-status').textContent`,
    ),
    "已交接",
  );
  assert.ok(
    await evaluate(
      `document.querySelector('${owner}').textContent.includes(${JSON.stringify(successor.title)})`,
    ),
  );
  assert.ok(
    await evaluate(
      `!!document.querySelector('[data-agent-id="${successor.id}"][data-subtask]')`,
    ),
  );
  assert.ok(
    await evaluate(
      `document.querySelector('${owner}').nextElementSibling?.dataset.agentId===${JSON.stringify(successor.id)}`,
    ),
    "Late handoffs should stay next to the task they took over",
  );
  await checkTaskEvidence(successor);
  await capture("collaboration-handoff");
  checked(
    "a handoff counts once, identifies the successor and opens evidence from the actual delivery",
  );
}

async function nativeActivity(
  projectId: string,
  mode: "complete" | "partial" | "qwen",
) {
  const isQwen = mode === "qwen";
  const r = await command({
    type: "conversation.start",
    projectId,
    text: isQwen ? "[NATIVE_COLLAB]" : "native-observer " + mode,
    toolId: isQwen ? "qwen" : "codex",
    commandId: randomUUID(),
  });
  await selectConversation(projectId, r.conversationId!);
  await click(".native-collaboration-disclosure > summary");
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.native-task[data-status=inProgress]').length",
    ),
    3,
  );
  assert.equal(
    await evaluate("!!document.querySelector('.agent-collaboration')"),
    false,
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.native-collaboration .activity-origin').textContent",
    ),
    isQwen ? "Qwen Code" : "Codex",
  );
  assert.equal(
    await evaluate("!!document.querySelector('.activity-working')"),
    false,
  );
  await capture("native-" + mode + "-running");
  await writeFile(
    path.join(
      isQwen ? f.qwenStore : scratch,
      isQwen ? "native-qwen-continue" : `native-${mode}-continue`,
    ),
    "continue",
  );
  await wait(
    `window.selfme.send({type:'snapshot'}).then(r=>r.value.snapshot.runs.find(v=>v.id===${JSON.stringify(r.runId)})?.status==='completed')`,
  );
  await wait(
    "!document.querySelector('.native-collaboration .activity-summary-spinner')",
  );
  const states = await evaluate<string[]>(
    "[...document.querySelectorAll('.native-task')].map(e=>e.dataset.status)",
  );
  assert.deepEqual(
    states,
    mode === "partial"
      ? ["completed", "failed", "unconfirmed"]
      : ["completed", "completed", "completed"],
  );
  assert.match(
    await evaluate<string>(
      "document.querySelector('.native-collaboration-disclosure > summary').textContent",
    ),
    mode === "partial"
      ? /子智能体 · 1 项已完成 · 1 项失败 · 1 项状态待确认/
      : /子智能体 · 3 项已完成/,
    "Coordination receipts and missing end events must not increase completions",
  );
  assert.equal(
    await evaluate("document.querySelectorAll('.native-collaboration').length"),
    1,
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.native-collaboration-disclosure').open",
    ),
    true,
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.native-collaboration').textContent.includes('0 毫秒')",
    ),
    false,
  );
  await click(".native-task-disclosure > summary");
  await wait("!!document.querySelector('.native-task-body')");
  if (isQwen) {
    assert.equal(
      await evaluate("!!document.querySelector('.native-task-path')"),
      false,
    );
    await wait(
      "document.querySelector('.native-task-result')?.textContent.includes('已完成原生检查 1')",
    );
    await click(".conversation-activity > summary");
    assert.deepEqual(
      await evaluate(
        "[...document.querySelectorAll('.activity-action-label')].map(e=>e.textContent)",
      ),
      ["读取 search.mjs", "读取页面", "核对扩展提供的索引"],
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.conversation-activity').textContent.includes('MCP Server')",
      ),
      false,
    );
  } else {
    assert.equal(
      await evaluate(
        "document.querySelector('.native-task-path')?.textContent",
      ),
      "/root/jokes_cold",
    );
    await click(".native-task-body .activity-raw-details > summary");
    await wait(
      "document.querySelectorAll('.native-task-receipts pre').length===2",
    );
    assert.ok(
      await evaluate(
        "document.querySelector('.native-task-receipts').textContent.includes('native-child-0')",
      ),
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.native-task-empty').textContent",
      ),
      "原生记录未附结果正文。",
    );
    await click(".native-coordination > summary");
    if (mode === "complete") {
      for (let i = 0; i < 3; i++)
        for (const type of ["start", "end", "wait"])
          assert.ok(
            await evaluate(
              `!!document.getElementById('message-${r.runId}-item-native-observer-${type}-${i}')`,
            ),
          );
    }
  }
  await capture("native-" + mode + "-results");
  checked(
    `${mode}: production CLI bridge, stored receipts and shared renderer preserve actual tasks, source IDs and result state`,
  );
}

async function checkReopenedSidebarMembership(
  projectId: string,
  conversationId: string,
) {
  const reply = `!!document.querySelector('[data-role-author="verification"]')`;
  await selectConversation(projectId, conversationId, reply);
  await expectConversationIcon(conversationId, "project", "multiple");
  await command({
    type: "conversation.pin",
    conversationId,
    pinned: true,
    commandId: randomUUID(),
  });
  await expectConversationIcon(conversationId, "pinned", "multiple");
  await command({
    type: "conversation.assign",
    conversationId,
    projectId: null,
    expectedProjectId: projectId,
    confirmed: true,
    commandId: randomUUID(),
  });
  await command({
    type: "conversation.pin",
    conversationId,
    pinned: false,
    commandId: randomUUID(),
  });
  await expectConversationIcon(conversationId, "standalone", "multiple");

  await click(".conversation-experts-trigger");
  for (const role of ["research", "verification"]) {
    const member = `[data-member-id="${role}"]`;
    await click(`${member} [data-action="remove-expert"]`);
    await click(`${member} [data-action="confirm-remove-expert"]`);
    await wait(`!document.querySelector(${JSON.stringify(member)})`);
    await expectConversationIcon(
      conversationId,
      "standalone",
      role === "verification" ? "single" : "multiple",
    );
  }
  assert.ok(
    await evaluate(reply),
    "The historical expert reply should remain visible after removing the last member.",
  );
  checked(
    "project, pinned and standalone icons follow the member roster, including a cross-CLI conversation with replies from a removed expert",
  );
}

async function reopened() {
  const state = await snapshot();
  assert.equal(
    state.agentRoles!.experts.find((role) => role.builtin === "diagnosis")
      ?.model,
    "qwen-fixture-flash",
  );
  assert.equal(
    state.agentRoles!.experts.find((role) => role.sourceRoleId === "diagnosis")
      ?.model,
    "qwen-fixture-pro",
  );
  const scoped = state.runs.find((run) => run.goal === scopedApproval)!;
  const scopedConversation = state.conversations.find(
    (c) => c.id === scoped.conversationId,
  )!;
  assert.equal(scopedConversation.toolOverride, "qwen");
  assert.equal(scopedConversation.expertToolOverrides?.verification, undefined);
  assert.equal(
    state.runs.find((run) => run.goal === scopedQueued)?.role?.toolId,
    "qwen",
  );
  await checkReopenedSidebarMembership(scoped.projectId, scopedConversation.id);
  const copied = state.agentRoles!.experts.find(
    (role) => role.name === copyName,
  )!;
  assert.ok(copied && copied.sourceRoleId === copySource);
  assert.equal(copied.summary, copySummary);
  assert.equal(copied.instructions, copyDuty);
  assert.equal(
    state.agentRoles!.experts.find((role) => role.builtin === copySource)?.tool,
    "codex",
  );
  const copyRun = state.runs.find((run) =>
    run.goal.includes("independent copy"),
  );
  assert.equal(copyRun?.role?.id, copied.id);
  assert.equal(copyRun?.role?.instructions, copyDuty);
  assert.equal(copyRun?.role?.workMethod, undefined);
  const custom = state.agentRoles!.experts.find(
    (role) => role.name === customExpert.name,
  )!;
  assert.ok(custom && !custom.sourceRoleId);
  const customRun = state.runs.find((run) =>
    run.goal.includes("ordinary expert"),
  );
  assert.equal(customRun?.role?.id, custom.id);
  assert.equal(customRun?.role?.instructions, customExpert.instructions);
  assert.equal(customRun?.role?.workMethod, undefined);
  assert.deepEqual(
    state.conversations.find(
      (conversation) => conversation.id === copyRun?.conversationId,
    )?.expertIds,
    [copied.id, custom.id],
  );
  await selectConversation(
    copyRun!.projectId,
    copyRun!.conversationId!,
    `!!document.querySelector('[data-role-author="${copied.id}"]')`,
  );
  await expectConversationIcon(copyRun!.conversationId!, "project", "multiple");
  assert.ok(
    await evaluate(
      `!!document.querySelector('.app-project-sidebar-standalone [data-conversation-id="${scopedConversation.id}"] use[href="#i-message"]')`,
    ),
    "A conversation with no members keeps its own icon while another conversation is selected.",
  );
  await click(".conversation-experts-trigger");
  await wait(
    `!!document.querySelector('[data-member-id="${copied.id}"]') && !document.querySelector('[data-member-id="${copySource}"]')`,
  );
  await click(".conversation-experts-trigger");
  checked(
    "the reopened app restores the independent expert's membership, attribution and captured instructions",
  );
  const completed = state.runs.find(
    (r) => r.goal === "native-observer complete",
  )!;
  assert.ok(completed);
  await selectConversation(completed.projectId, completed.conversationId!);
  await expectConversationIcon(completed.conversationId!, "project", "single");
  await click(".native-collaboration-disclosure > summary");
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.native-task[data-status=completed]').length",
    ),
    3,
  );
  assert.match(
    await evaluate<string>(
      "document.querySelector('.native-collaboration-disclosure > summary').textContent",
    ),
    /子智能体 · 3 项已完成/,
  );
  const qwen = state.runs.find((r) => r.goal === "[NATIVE_COLLAB]")!;
  assert.ok(qwen);
  await selectConversation(qwen.projectId, qwen.conversationId!);
  await click(".native-collaboration-disclosure > summary");
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.native-task[data-status=completed]').length",
    ),
    3,
  );
  await click(".native-task-disclosure > summary");
  assert.equal(
    await evaluate("document.querySelector('.native-task-result').textContent"),
    "已完成原生检查 1",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.native-collaboration').textContent.includes('0 毫秒')",
    ),
    false,
  );
  await capture("native-reopened");
  const expertRun = state.runs.find((run) =>
    run.goal.includes("inline-expert-fixture separate-only share-finding"),
  );
  assert.ok(expertRun?.conversationId);
  await command({
    type: "conversation.experts.add",
    conversationId: expertRun.conversationId,
    roleIds: ["requirements"],
  });
  await selectConversation(
    expertRun.projectId,
    expertRun.conversationId,
    "!!document.querySelector('[data-expert-reply]')",
  );
  await writeComposer("继续请 @");
  await wait("!!document.querySelector('[data-item=\"nav:members\"]')");
  const recent = await evaluate<string[]>(
    "Array.from(document.querySelectorAll('.composer-add-popup [data-role-id]'), row => row.dataset.roleId)",
  );
  assert.deepEqual(recent.slice(0, 2).sort(), ["documentation", "research"]);
  assert.deepEqual(recent.slice(2), ["verification"]);
  await writeComposer("");
  checked(
    "reopening restores recent expert mentions from delivered conversation messages",
  );
  assert.equal(state.selectedTool, "codex");
  assert.equal(state.agentRoles!.expertDefaultTool, "codex");
  await click(".rail-settings");
  await click('[data-settings-section="tools"]');
  await wait(
    `document.querySelector('${roleTrigger("experts")}')?.textContent.includes("Codex")`,
  );
  await click(roleTrigger("assistant"));
  await configurationChoice("tool", "qwen");
  await wait(
    "window.selfme.send({type:'snapshot'}).then(({value}) => value.snapshot.selectedTool === 'qwen')",
  );
  assert.equal((await snapshot()).agentRoles!.expertDefaultTool, "codex");
  await closeConfig("assistant");
  await click(roleTrigger("experts"));
  await click(".role-config-head button");
  await wait(
    `document.querySelector('${roleTrigger("experts")}[data-inherited=true]')?.textContent.includes("Qwen Code") && document.querySelector('${roleTrigger("experts")}')?.getAttribute("aria-label").includes("使用 SelfMe 的设置")`,
  );
  await closeConfig("experts");
  assert.equal((await snapshot()).agentRoles!.expertDefaultTool, "inherit");
  assert.deepEqual(
    (await snapshot()).agentRoles!.experts,
    state.agentRoles!.experts,
  );
  await capture("cli-role-defaults-follow");
  await click('.activity-rail .rail-item[aria-label="专家"]');
  await click('[data-expert-role="requirements"]');
  await wait(
    `document.querySelector('dialog[open] [data-role-config=profile][data-inherited=true]')?.textContent.includes("Qwen Code") && document.querySelector('dialog[open] [data-role-config=profile]')?.getAttribute("aria-label").includes("使用专家的统一设置")`,
  );
  await click('dialog[open] [aria-label="关闭窗口"]');
  await click('[data-expert-role="research"]');
  await wait(
    `document.querySelector('dialog[open] [data-role-config=profile]')?.textContent.includes("Codex")`,
  );
  checked(
    "expert group pin survives restart and changing SelfMe; restoring follow updates inherited expert profiles and preserves individual pins",
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      collaborationReopen: true,
      isolatedData: true,
      modelTasks: 0,
    }),
  );
}
async function run() {
  await wait("!!window.selfme&&!!document.querySelector('main.workspace')");
  if (process.env.SELFME_COLLAB_QA_PHASE === "reopen") return reopened();
  const p = await command({
    type: "project.create",
    name: "Field Notes",
    directories: [f.project],
    commandId: randomUUID(),
  });
  await click('.activity-rail .rail-item[aria-label="专家"]');
  await wait('document.querySelectorAll("[data-expert-role]").length === 15');
  await capture("expert-directory");
  const original = (await snapshot()).agentRoles!.experts.find(
    (role) => role.builtin === copySource,
  )!;
  const qwenReady = await evaluate<{ ok: boolean; error?: string }>(
    `window.selfme.toolSettings.detect('qwen',${JSON.stringify(f.qwen)})`,
  );
  assert.ok(
    qwenReady.ok,
    qwenReady.error || "Qwen fixture configuration failed",
  );
  const { copyId, customId } = await verifyExpertForms(window);
  const catalog = (await snapshot()).agentRoles!.experts;
  assert.deepEqual(
    catalog.find((role) => role.id === original.id),
    { ...original, tool: "codex" },
  );
  const copy = catalog.find((role) => role.id === copyId);
  assert.ok(copy && copyId !== original.id);
  assert.equal(copy.sourceRoleId, copySource);
  assert.equal(copy.summary, copySummary);
  assert.equal(copy.tool, "codex");
  assert.equal(copy.instructions, copyDuty);
  const ordinary = catalog.find((role) => role.id === customId)!;
  assert.ok(ordinary && !ordinary.sourceRoleId && !ordinary.builtin);
  assert.equal(ordinary.summary, customExpert.summary);
  assert.equal(ordinary.instructions, customExpert.instructions);
  await click('.activity-rail .rail-item[aria-label="SelfMe"]');
  checked(
    "catalog sections, responsibility search and personal experts support finding the right card; the editor distinguishes creating, copying, updating, discarding and continuing",
  );
  checked(
    "all fifteen originals show their executable instructions; design, creative planning and workflow copies preserve their sources and support CLI selection and cancellation; the independent research copy owns its saved content and binding",
  );
  const r = await command({
    type: "conversation.start",
    projectId: p.projectId,
    text: "collab ui-watch approval named-experts",
    expertIds: ["research", "implementation", "verification"],
    commandId: randomUUID(),
  });
  await wait(`!!document.querySelector('[data-project-id="${p.projectId}"]')`);
  await click(`[data-project-id="${p.projectId}"]`);
  await wait(
    `!!document.querySelector('[data-conversation-id="${r.conversationId}"]')`,
  );
  await click(`[data-conversation-id="${r.conversationId}"]`);
  await wait("!!document.querySelector('.agent-collaboration')");
  assert.equal(
    await evaluate(
      "document.querySelector('.agent-collaboration-disclosure').open",
    ),
    false,
  );
  await click(".agent-collaboration-disclosure > summary");
  await wait("document.querySelectorAll('.agent-task').length===4");
  const rootRun = (await snapshot()).runs.find((run) => run.id === r.runId)!;
  const target = rootRun.collaboration!.agents.find(
    (a) => a.key === "inspect-ui",
  )!;
  const row = `[data-agent-id="${target.id}"]`;
  // The task must have actually crossed the CLI dispatch boundary. Supplementing
  // a merely allocated task correctly invalidates its old, unsent basis.
  await wait(`(async()=>{
    const reply=await window.selfme.send({type:'snapshot'});
    const child=reply.value.snapshot.agentRuns?.find(run=>run.id===${JSON.stringify(target.executionRunId)});
    return child?.items.some(item=>item.text.includes('持有并行调查，等待干预。'));
  })()`);
  await expectConversationIcon(r.conversationId!, "project", "multiple");
  await wait(
    `!!document.querySelector('[data-conversation-id="${r.conversationId}"] .ui-spinner')`,
  );
  await click(`${row} [aria-label="补充这项工作"]`);
  await evaluate(
    `(()=>{const e=document.querySelector(${JSON.stringify(row + " textarea")});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'保留中文输入，只改进搜索');e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await click(`${row} [aria-label="发送补充"]`);
  await wait(
    `document.querySelector(${JSON.stringify(row)})?.textContent.includes('补充已')`,
  );
  await click(`${row} [aria-label="暂停这项工作"]`);
  await wait(
    `document.querySelector(${JSON.stringify(row)})?.textContent.includes('已暂停')&&document.querySelector(${JSON.stringify(row + ' [aria-label="接续这项工作"]')})?.disabled===false`,
  );
  await capture("collaboration-task-paused");
  await click(`${row} [aria-label="接续这项工作"]`);
  await wait(
    `document.querySelector(${JSON.stringify(row)})?.textContent.includes('先核对已有现场')`,
  );
  checked(
    "a real independent task accepts a scoped supplement and pauses/resumes through native IPC",
  );
  await wait(
    "!!document.querySelector('.agent-task-request .activity-approval')",
  );
  await click(".agent-collaboration-disclosure > summary");
  assert.equal(
    (await snapshot()).runs.find((owner) => owner.id === r.runId)?.collaboration
      ?.progress?.state,
    "input",
  );
  assert.equal(
    await evaluate(
      `document.querySelector('[data-conversation-id="${r.conversationId}"] .ui-spinner')===null`,
    ),
    true,
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.activity-live-label').textContent",
    ),
    "等待你处理协作请求",
  );
  assert.ok(
    await evaluate(
      "(()=>{const e=document.querySelector('.agent-task-request .activity-approval');return !!e.getClientRects().length&&!e.closest('details')})()",
    ),
  );
  await capture("collaboration-visible-approval");
  checked(
    "delegated native permissions remain visible with the whole collaboration collapsed",
  );
  const permission = (await snapshot()).agentRuns!.flatMap((run) =>
    run.prompts.map((prompt) => ({ run, prompt })),
  )[0];
  await command({
    type: "prompt.answer",
    runId: permission.run.id,
    promptId: permission.prompt.id,
    decision: "accept",
    commandId: randomUUID(),
  });
  const deadline = Date.now() + 20000;
  while (
    (await snapshot()).runs.find((run) => run.id === r.runId)?.status !==
    "completed"
  ) {
    assert.ok(Date.now() < deadline);
    await delay(40);
  }
  await click(".agent-collaboration-disclosure > summary");
  await wait(
    "document.querySelectorAll('.agent-task[data-state=completed]').length===4",
  );
  assert.ok(
    await evaluate(`[...document.querySelectorAll('.agent-task-role')]
    .some(role => role.textContent.includes('验收专家') && role.dataset.roleTool === 'codex')`),
  );
  const verified = (await snapshot()).runs
    .find((item) => item.id === r.runId)!
    .collaboration!.agents.find((a) => a.key === "verify")!;
  assert.equal(
    await evaluate(
      "document.querySelector('.agent-collaboration-disclosure > summary .activity-origin').textContent",
    ),
    "3 位专家",
  );
  assert.match(
    await evaluate<string>(
      "document.querySelector('.agent-collaboration-disclosure > summary').textContent",
    ),
    /4 项工作已完成/,
  );
  const verifyRow = `[data-agent-id="${verified.id}"]`;
  assert.equal(
    await evaluate(
      `document.querySelector('${verifyRow} .agent-task-status').textContent`,
    ),
    "已核验",
  );
  await checkTaskEvidence(verified);
  assert.ok(
    await evaluate(
      `document.querySelector('${verifyRow} .review-detail-line')?.textContent.includes('实现搜索改进')`,
    ),
  );
  await capture("collaboration-results-dark");
  assert.equal((await snapshot()).runs.length, 1);
  assert.equal((await snapshot()).conversations.length, 1);
  checked(
    "actual dependency results, verification and expandable native evidence leave one user conversation",
  );
  for (const theme of ["dark", "light"])
    for (const width of [1360, 960]) {
      window.setSize(width, 900);
      await evaluate(
        `document.documentElement.dataset.theme=${JSON.stringify(theme)}`,
      );
      await delay(90);
      assert.ok(
        await evaluate(
          "(()=>{const e=document.querySelector('.agent-collaboration');return e.scrollWidth<=e.clientWidth+1})()",
        ),
        `${theme}/${width} overflow`,
      );
    }
  await capture("collaboration-results-light");
  checked(
    "shared collaboration controls and results fit dark/light and wide/narrow windows",
  );
  await directExpertUI(p.projectId!);
  await expertMemberIdentityUI(p.projectId!);
  const separate = await command({
    type: "conversation.start",
    projectId: p.projectId,
    text: "direct-expert-fixture separate expert baseline",
    commandId: randomUUID(),
  });
  await selectConversation(
    p.projectId!,
    separate.conversationId!,
    "!!document.querySelector('[data-role-author=assistant]')",
  );
  for (const [id, name, instructions, marker] of [
    [copyId, copyName, copyDuty, "independent copy"],
    [customId, customExpert.name, customExpert.instructions, "ordinary expert"],
  ]) {
    await click(".composer-add-trigger");
    await click('[data-item="nav:experts"]');
    await click(`.composer-add-popup [data-role-id="${id}"]`);
    await click('.composer-add-popup [data-action="add-experts"]');
    await click(".conversation-experts-trigger");
    await click(`[data-member-id="${id}"] [data-action="mention-expert"]`);
    await wait(
      `document.querySelector('.composer textarea')?.value.includes(${JSON.stringify("@" + name)})`,
    );
    await click(".composer-tool");
    await wait(
      `document.querySelector(".role-config-panel")?.getAttribute("aria-label")===${JSON.stringify(name)} && document.querySelector(".role-config-head small")?.textContent==="仅此对话" && !!document.querySelector(".role-config-panel [data-field=model]")`,
    );
    await click(".composer-tool");
    await writeComposer("@" + name + " direct-expert-fixture " + marker);
    await click(".composer .send-button");
    await wait(`!!document.querySelector('[data-role-author="${id}"]')`);
    await wait(
      `window.selfme.send({type:'snapshot'}).then(({value}) => value.snapshot.runs.some((run) => run.goal.includes(${JSON.stringify(marker)}) && run.status === 'completed'))`,
    );
    const delivered = (await snapshot()).runs.find((run) =>
      run.goal.includes(marker),
    )!;
    assert.equal(delivered.role?.id, id);
    assert.equal(delivered.role?.instructions, instructions);
    assert.equal(delivered.role?.workMethod, undefined);
    assert.equal(delivered.role?.toolId, "codex");
  }
  checked(
    "mentioning each personal expert executes its own saved instructions",
  );
  if (process.env.SELFME_DESIGN_URL) {
    reference = new BrowserWindow({
      width: 1360,
      height: 900,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    await reference.loadURL(
      process.env.SELFME_DESIGN_URL + "?scenario=collaboration&play=0",
    );
    const end = Date.now() + 15000;
    while (
      !(await reference.webContents.executeJavaScript(
        "!!document.querySelector('.agent-collaboration')",
      ))
    ) {
      assert.ok(Date.now() < end);
      await delay(30);
    }
    await reference.webContents.executeJavaScript(
      "document.querySelector('.agent-collaboration-disclosure > summary').click()",
    );
    await capture("collaboration-workbench-dark", reference);
    assert.equal(
      await reference.webContents.executeJavaScript(
        "document.querySelectorAll('.agent-task').length",
      ),
      4,
    );
    await reference.loadURL(
      process.env.SELFME_DESIGN_URL + "?scenario=collaboration-experts&play=0",
    );
    const expertDeadline = Date.now() + 15000;
    while (
      !(await reference.webContents.executeJavaScript(
        "!!document.querySelector('.agent-collaboration')",
      ))
    ) {
      assert.ok(Date.now() < expertDeadline);
      await delay(30);
    }
    const named = await reference.webContents.executeJavaScript(`(() => {
      document.querySelector('.agent-collaboration-disclosure > summary').click();
      return new Promise(resolve => setTimeout(() => resolve(
        [...document.querySelectorAll('.agent-task-role')].some(role =>
          role.textContent.includes('验收专家') && role.dataset.roleTool === 'claude')
      ), 100));
    })()`);
    assert.equal(named, true);
    assert.equal(
      await reference.webContents.executeJavaScript(`(async () => {
      const nativeFetch = window.fetch;
      const sample = {value: [{kind:'markdown',path:'/sample/notes.md',title:'notes.md',content:'Meeting notes',truncated:false,baseUrl:''}]};
      window.fetch = (input, init) => {
        const pathname = new URL(input.url ?? input, location.href).pathname;
        if (pathname === '/__selfme/choose-attachment-files') return Promise.resolve(Response.json(sample));
        if (pathname.startsWith('/__selfme/choose-')) throw Error('Unexpected native picker: ' + pathname);
        return nativeFetch(input, init);
      };
      try {
        document.querySelector('.composer-add-trigger').click();
        await new Promise(resolve => requestAnimationFrame(resolve));
        document.querySelector('[data-item="action:files"]').click();
        document.querySelector('.conversation-experts-trigger').click();
        const end = Date.now() + 2000;
        while (!document.querySelector('.composer-attachment') && Date.now() < end)
          await new Promise(resolve => setTimeout(resolve, 25));
        return !!document.querySelector('.composer-attachment') &&
          !!document.querySelector('[data-member-id="verification"][data-joined="true"]') &&
          !document.querySelector('.composer-add-popup');
      } finally { window.fetch = nativeFetch; }
    })()`),
      true,
      "workbench attachment and conversation membership should be independent",
    );
    await reference.webContents.executeJavaScript(
      `document.querySelector('.conversation-experts-trigger').click()`,
    );
    await reference.webContents.executeJavaScript(
      `document.querySelector('.composer-attachment button[aria-label^="移除附件"]').click()`,
    );
    checked(
      "workbench shows the cross-CLI expert example with the same source and role controls",
    );
    assert.equal(
      await reference.webContents.executeJavaScript(
        "document.querySelector('.activity-live-label').textContent",
      ),
      "正在推进协作任务",
    );
    checked(
      "the workbench loads the same task component with an independent deterministic host",
    );
    await verifyExpertForms(reference);
    checked(
      "workbench verifies grouped browsing, responsibility search, expert authoring and confirmation only for unsaved edits",
    );
    for (const scene of ["collaboration-approval", "collaboration-question"]) {
      await reference.loadURL(
        process.env.SELFME_DESIGN_URL + "?scenario=" + scene + "&play=0",
      );
      const deadline = Date.now() + 15000;
      while (
        !(await reference.webContents.executeJavaScript(
          "!!document.querySelector('.agent-task-request')",
        ))
      ) {
        assert.ok(Date.now() < deadline);
        await delay(25);
      }
      assert.ok(
        await reference.webContents.executeJavaScript(
          "(()=>{const e=document.querySelector('.agent-task-request');return !!e.getClientRects().length&&!e.closest('details')})()",
        ),
      );
      if (scene === "collaboration-approval") {
        const visibleCard =
          "[...document.querySelectorAll('.agent-task-request .activity-approval')].find(e => e.getClientRects().length)";
        assert.match(
          String(
            await reference.webContents.executeJavaScript(
              `${visibleCard}.textContent`,
            ),
          ),
          /SelfMe/,
        );
        await reference.webContents.executeJavaScript(
          "document.querySelector('[aria-label=\"下一项审批\"]').click()",
        );
        assert.match(
          String(
            await reference.webContents.executeJavaScript(
              `${visibleCard}.textContent`,
            ),
          ),
          /实现专家 · Claude Code/,
        );
        await reference.webContents.executeJavaScript(
          `${visibleCard}.querySelector('.ui-button--primary').click()`,
        );
        while (
          !(await reference.webContents.executeJavaScript(
            `/SelfMe/.test(${visibleCard}?.textContent ?? '') && !document.querySelector('.approval-pagination')`,
          ))
        ) {
          assert.ok(
            Date.now() < deadline,
            "answering the expert must leave only the coordinator's request",
          );
          await delay(25);
        }
      }
    }
    checked(
      "workbench delegated approvals and necessary choices remain visible without expanding collaboration",
    );
    await reference.loadURL(
      process.env.SELFME_DESIGN_URL + "?scenario=collaboration-experts",
    );
    const workbenchDeadline = Date.now() + 20000;
    while (
      !(await reference.webContents.executeJavaScript(
        "!!document.querySelector('.composer-editor textarea')",
      ))
    ) {
      assert.ok(
        Date.now() < workbenchDeadline,
        "workbench composer did not load",
      );
      await delay(30);
    }
    while (
      !(await reference.webContents.executeJavaScript(
        "!!document.querySelector('[data-expert-update=research]')",
      ))
    ) {
      assert.ok(
        Date.now() < workbenchDeadline,
        "workbench key finding did not surface in the shared delivery example",
      );
      await delay(30);
    }
    await writeComposer(
      "请@调研专家和@验收专家分别说说怎么核对课程说明，最后请@SelfMe总结。",
      reference,
    );
    await reference.webContents.executeJavaScript(
      "document.querySelector('.composer .send-button').click()",
    );
    const replyDeadline = Date.now() + 30000;
    while (
      !(await reference.webContents.executeJavaScript(`(() => {
      const messages = [...document.querySelectorAll('.conversation .user-message, .conversation .assistant-message')];
      const prompt = messages.findIndex(node => node.matches('.user-message') &&
        node.textContent.includes('课程说明') && node.querySelectorAll('.inline-role-mention').length === 3);
      if (prompt < 0) return false;
      const replies = new Set();
      return messages.slice(prompt + 1).some(node => {
        if (node.dataset.expertReply) replies.add(node.dataset.expertReply);
        return replies.has('research') && replies.has('verification') && node.querySelector('[data-role-author="assistant"]');
      });
    })()`))
    ) {
      if (Date.now() >= replyDeadline) {
        const state = await reference.webContents.executeJavaScript(`({
          messages: [...document.querySelectorAll('.conversation .user-message, .conversation .assistant-message')].map(node => ({
            author: node.querySelector('[data-role-author]')?.dataset.roleAuthor,
            reply: node.dataset.expertReply, mentions: node.querySelectorAll('.inline-role-mention').length, text: node.textContent.slice(0, 75),
          })),
          notice: [...document.querySelectorAll('dialog[open], [role=alert]')].map(node => node.textContent),
        })`);
        assert.fail(
          "workbench did not show the two inline replies before the summary: " +
            JSON.stringify(state),
        );
      }
      await delay(30);
    }
    await capture("team-inline-workbench", reference);
    checked(
      "workbench and app both render separately authored replies before the coordinator's summary",
    );
  }
  await checkHandoff(p.projectId!);
  await nativeActivity(p.projectId!, "complete");
  await nativeActivity(p.projectId!, "partial");
  await nativeActivity(p.projectId!, "qwen");
  await nativeWebApprovals(p.projectId!);
  await conversationRoleToolUI();
  await roleModelSettingsUI();
  const beforeOverride = await snapshot();
  assert.equal(beforeOverride.selectedTool, "codex");
  assert.equal(beforeOverride.agentRoles!.expertDefaultTool, "inherit");
  await click(roleTrigger("experts"));
  await wait(
    `!!document.querySelector('${roleTrigger("experts")}[data-inherited=true]') && !document.querySelector('.role-config-head button')`,
  );
  assert.equal(
    (await snapshot()).agentRoles!.revision,
    beforeOverride.agentRoles!.revision,
  );
  await configurationChoice("tool", "codex");
  assert.deepEqual(
    (await snapshot()).agentRoles,
    beforeOverride.agentRoles,
    "A click on the selected tool must not pin a group that inherits SelfMe",
  );
  await configurationChoice("tool", "qwen");
  await configurationChoice("tool", "codex");
  await closeConfig("experts");
  await wait(
    "window.selfme.send({type:'snapshot'}).then(({value}) => value.snapshot.agentRoles.expertDefaultTool === 'codex')",
  );
  assert.deepEqual(
    (await snapshot()).agentRoles!.experts,
    beforeOverride.agentRoles!.experts,
  );
  await capture("cli-role-defaults-fixed");
  checked(
    "choosing the current tool preserves inheritance, and switching tools pins the expert group independently",
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      collaborationUI: true,
      checks,
      isolatedData: true,
      modelTasks: 0,
    }),
  );
}
app.once("browser-window-created", (_event, target) => {
  window = target;
  target.webContents.setBackgroundThrottling(false);
  target.webContents.on("console-message", (details) => {
    if (details.level === "error") {
      errors.push(details.message);
      console.error("renderer:", details.message);
    }
  });
  target.webContents.once(
    "did-finish-load",
    () =>
      void run()
        .catch(async (error) => {
          console.error(error);
          try {
            const state = await snapshot();
            const debug = {
              runs: [...state.runs, ...(state.agentRuns ?? [])].map((r) => ({
                id: r.id,
                agent: r.agent,
                status: r.status,
                error: r.error,
                revision: r.revision,
                threadId: r.threadId,
                turnId: r.turnId,
                collaboration: r.collaboration,
              })),
              dom: await evaluate("document.body.innerText"),
              buttons: await evaluate(
                "[...document.querySelectorAll('.agent-task button')].map(e=>({label:e.getAttribute('aria-label'),disabled:e.disabled}))",
              ),
            };
            await writeFile(
              path.join(
                process.env.SELFME_REVIEW_DIR || scratch,
                "failed-state.json",
              ),
              JSON.stringify(debug, null, 2),
            );
            await capture("failed-state");
          } catch {}
          process.exitCode = 1;
        })
        .finally(() => {
          reference?.destroy();
          app.quit();
        }),
  );
});
BrowserWindow.prototype.show = function () {};
app.whenReady().then(() => app.dock?.hide());
createRequire(path.join(root, "package.json"))(
  path.join(root, "dist/desktop/main.cjs"),
);
