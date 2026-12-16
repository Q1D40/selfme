import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { capabilityCategories } from "../apps/studio/src/capability-sections.ts";
import capabilityManifest from "../resources/capabilities/manifest.json" with { type: "json" };
import { app, BrowserWindow, clipboard, dialog, shell } from "electron";
import type {
  Snapshot,
  CommandResult,
  RendererCommand,
} from "../packages/contracts/src/contracts.ts";
const dir = process.env.SELFME_CAPABILITY_QA_DIR!,
  root = process.env.SELFME_CAPABILITY_QA_ROOT!;
assert.ok(dir && root);
const f = JSON.parse(readFileSync(path.join(dir, "fixture.json"), "utf8"));
let window: BrowserWindow;
let selectedPath: string | undefined;
const openedFolders: string[] = [],
  copiedPaths: string[] = [];
shell.openPath = async (location) => {
  openedFolders.push(location);
  return "";
};
clipboard.writeText = async (location) => {
  copiedPaths.push(location);
};
const nativePicker = dialog.showOpenDialog.bind(dialog);
dialog.showOpenDialog = async (
  ...args: Parameters<typeof dialog.showOpenDialog>
) => {
  if (!selectedPath) return nativePicker(...args);
  const file = selectedPath;
  selectedPath = undefined;
  return { canceled: false, filePaths: [file] };
};
const checks: string[] = [],
  errors: string[] = [],
  delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const evaluate = <T>(code: string): Promise<T> =>
  window.webContents.executeJavaScript(code);
async function wait(code: string) {
  const end = Date.now() + 10000;
  while (!(await evaluate<boolean>(code))) {
    assert.ok(Date.now() < end, "Timed out " + code);
    await delay(25);
  }
  await delay(80);
}
const click = (selector: string) =>
  evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
async function byText(selector: string, text: string) {
  const button = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(text)})`;
  await wait(`Boolean(${button})`);
  await evaluate(`${button}.click()`);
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
const checked = (label: string) => {
  checks.push(label);
  console.log(JSON.stringify({ check: label }));
};
const setInput = (selector: string, value: string) =>
  evaluate(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
const setTextarea = (selector: string, value: string) =>
  evaluate(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
async function capture(name: string) {
  await evaluate(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
  );
  await delay(180);
  await writeFile(
    path.join(process.env.SELFME_REVIEW_DIR || dir, name + ".png"),
    (await window.webContents.capturePage()).toPNG(),
  );
}
async function compactDialog(selector = ".capability-dialog--form") {
  const metrics = await evaluate<{
    width: number;
    right: number;
    bottom: number;
    viewportWidth: number;
    viewportHeight: number;
  }>(
    `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {width:r.width,right:r.right,bottom:r.bottom,viewportWidth:innerWidth,viewportHeight:innerHeight};})()`,
  );
  assert.ok(
    metrics.width <= 542 &&
      metrics.right <= metrics.viewportWidth &&
      metrics.bottom <= metrics.viewportHeight,
    JSON.stringify(metrics),
  );
  assert.ok(
    await evaluate(
      `(()=>{const b=document.querySelector(${JSON.stringify(selector + " footer button")}),r=b.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return b===top||b.contains(top)})()`,
    ),
    "a stale notice cannot cover the form's footer controls",
  );
}
async function verifyPluginFilters() {
  const id = "data-analysis";
  const card = `[data-capability-id="${id}"]`;
  const filters = ".capability-filters button";
  const footer = ".capability-dialog footer button";
  const close = '.capability-dialog [aria-label="关闭窗口"]';
  const count = capabilityManifest.plugins.length;
  const change = async (action: "disable" | "remove") =>
    command({
      type: "capabilities.change",
      id,
      action,
      expectedRevision: (await snapshot()).capabilities!.revision,
    });
  const expectCount = (size: number) =>
    wait(
      `document.querySelectorAll('#capabilities-page .capability-card').length === ${size} &&
      parseInt(document.querySelector('.capabilities-count')?.textContent, 10) === ${size}`,
    );
  const expectState = (selector: string, label: string) =>
    wait(
      `document.querySelector(${JSON.stringify(selector + " .capability-state")})?.textContent.trim() === ${JSON.stringify(label)}`,
    );

  await change("disable");
  await byText(filters, "已添加");
  await expectCount(count);
  await expectState(card, "已停用");
  await byText(filters, "未添加");
  await expectCount(0);

  await change("remove");
  assert.ok((await snapshot()).capabilities!.disabled.includes(id));
  await expectCount(1);
  await expectState(card, "未添加");
  await click(card);
  await wait("!!document.querySelector('.capability-dialog[open]')");
  await byText(footer, "添加插件");
  await expectCount(0);
  await expectState(".capability-dialog[open]", "已停用");
  await byText(footer, "启用");
  await expectState(".capability-dialog[open]", "已添加");
  await click(close);

  await byText(filters, "已添加");
  await expectCount(count);
  await click(card);
  await wait("!!document.querySelector('.capability-dialog[open]')");
  await byText(footer, "移除插件");
  await wait(`!!document.querySelector('dialog[open][role="alertdialog"]')`);
  await byText('dialog[open][role="alertdialog"] button', "移除");
  await expectCount(count - 1);
  await expectState(".capability-dialog[open]", "未添加");
  await byText(footer, "添加插件");
  await expectCount(count);
  await expectState(".capability-dialog[open]", "已添加");
  await click(close);
  await byText(filters, "全部状态");
  checked(
    "plugin filters and counts follow installation; a disabled or previously removed plugin has the correct card and detail actions",
  );
}
async function verifyCatalogUsage(
  pluginId: string,
  memberId: string,
  skillId: string,
) {
  const benchId = randomUUID(),
    roleId = randomUUID();
  const before = await snapshot();
  await command({
    type: "role.save",
    expectedRevision: before.agentRoles!.revision,
    role: {
      id: roleId,
      name: "核稿专家",
      summary: "交叉核对",
      instructions: "核对原文与结论。",
      tool: "inherit",
    },
  });
  await command({
    type: "workbench.create",
    expectedRevision: before.workbenches!.revision,
    workbench: {
      id: benchId,
      title: "资料校对",
      category: null,
      description: "检查引用和原件",
      materials: "",
      deliverables: "",
      exampleTask: "",
      composition: {
        skills: [{ id: memberId }, { id: skillId }],
        experts: [{ id: roleId }],
        instructions: { "zh-CN": "先核对来源", en: "Check sources first" },
      },
    },
  });
  const select = (workbenchId: string | null) =>
    command({
      type: "conversation.workbench",
      conversationId: f.conversationId,
      workbenchId,
      locale: "zh-CN",
    });
  await select(benchId);
  const rail = (section: string) =>
    click(`.activity-rail [data-extension-section="${section}"]`);
  const detail = ".capability-dialog[open]";
  const editor = ".creation-editor-dialog[open]";
  const close = () => click(detail + ' [aria-label="关闭窗口"]');
  const open = async (id: string) => {
    const selector = `[data-capability-id="${id}"]`;
    await wait(`!!document.querySelector('${selector}')`);
    await click(selector);
    await wait("!!document.querySelector('.capability-dialog[open]')");
  };
  const expand = async (dialog: string, count: number) => {
    const selector = dialog + " .catalog-usage";
    await wait(`!!document.querySelector('${selector} .workbench-add-link')`);
    await click(selector + " .workbench-add-link");
    await wait(
      `document.querySelectorAll('${selector} [data-catalog-use]').length===${count}`,
    );
    assert.ok(
      await evaluate(
        `(()=>{const d=document.querySelector('${dialog}'),box=d.getBoundingClientRect(),f=d.querySelector('footer').getBoundingClientRect();return box.bottom<=innerHeight+1&&f.bottom<=box.bottom+1&&d.scrollWidth<=d.clientWidth+1})()`,
      ),
    );
  };
  await close();
  await rail("skills");
  await open(skillId);
  await byText(detail + " footer button", "移除");
  await wait(
    "document.querySelectorAll('.catalog-usage[data-blocked] [data-catalog-use]').length===2",
  );
  assert.ok(
    !(await evaluate("!!document.querySelector('[role=alertdialog]')")),
  );
  await byText(detail + " footer button", "停用");
  await wait(
    "document.querySelector('.ui-confirm-description')?.textContent.includes('1 个工作台')",
  );
  await byText(".ui-confirm-footer button", "取消");
  await byText(detail + " footer button", "编辑");
  await expand(editor, 2);
  await capture("usage-skill");
  await click(editor + ' [data-catalog-use="workbench"]');
  await byText(".workbench-profile-actions button", "编辑");
  await expand(".workbench-editor-dialog[open]", 1);
  await capture("usage-workbench");
  await click('.catalog-usage [data-catalog-use="conversation"]');
  await wait("!!document.querySelector('.desktop[data-view=projects]')");
  await click('.activity-rail [aria-label="专家"]');
  await wait(`!!document.querySelector('[data-expert-role="${roleId}"]')`);
  await click(`[data-expert-role="${roleId}"]`);
  await expand(".expert-profile-dialog[open]", 2);
  await capture("usage-expert");
  await byText(".role-editor-actions button", "取消");
  await rail("skills");
  await open(memberId);
  await byText(detail + " footer button", "移除");
  await wait(
    "document.querySelectorAll('.catalog-usage[data-blocked] [data-catalog-use]').length===3",
  );
  await capture("usage-independent-skill-blocked");
  await byText(detail + " footer button", "编辑");
  await expand(editor, 3);
  await setInput(editor + " input[data-dialog-initial-focus]", "changed name");
  const size = window.getContentSize(),
    min = window.getMinimumSize();
  const theme = await evaluate<string>(
    "document.documentElement.dataset.theme",
  );
  window.setMinimumSize(0, 0);
  window.setContentSize(720, 560);
  await evaluate('window.selfme.preferences.setLanguage("en")');
  await wait(
    "innerWidth===720 && document.querySelector('.creation-editor-dialog .catalog-usage')?.textContent.includes('Used by')",
  );
  await evaluate("document.documentElement.dataset.theme='light'");
  assert.ok(
    await evaluate(`(() => {
    const panel = document.querySelector('.creation-editor-dialog[open]');
    const usage = panel.querySelector('.catalog-usage');
    const button = panel.querySelector('[type=submit]');
    return !button.disabled && button.getBoundingClientRect().bottom <= innerHeight + 1 &&
      usage.getBoundingClientRect().top >= 0 && usage.scrollWidth <= usage.clientWidth + 1 &&
      usage.querySelectorAll('[data-catalog-use]').length === 3;
  })()`),
  );
  await capture("usage-independent-skill-en-light");
  window.setContentSize(size[0], size[1]);
  window.setMinimumSize(min[0], min[1]);
  await evaluate(
    `document.documentElement.dataset.theme=${JSON.stringify(theme)}`,
  );
  await evaluate('window.selfme.preferences.setLanguage("zh-CN")');
  await wait("document.documentElement.lang==='zh-CN'");
  await click(editor + ' [data-catalog-use="workbench"]');
  await byText(".ui-confirm-footer button", "继续编辑");
  await setInput(editor + " input[data-dialog-initial-focus]", "review-ui");
  await click(editor + ' [data-catalog-use="plugin"]');
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='UI review package'",
  );
  await byText(detail + " footer button", "编辑");
  await wait("!!document.querySelector('.creation-editor-dialog[open]')");
  await click(editor + ' [aria-label="移除 review-ui"]');
  await wait(
    "!document.querySelector('.creation-editor-dialog [type=submit]').disabled",
  );
  assert.ok(
    !(await evaluate(
      "!!document.querySelector('.creation-editor-dialog .catalog-usage[data-blocked]')",
    )),
  );
  assert.ok(
    (await snapshot())
      .capabilities!.entries.find((item) => item.id === pluginId)
      ?.skillRefs?.includes(memberId),
  );
  await byText(editor + " .creation-removal-notice button", "撤销");
  await wait(
    "!document.querySelector('.creation-editor-dialog [type=submit]').disabled",
  );
  await byText(editor + " footer button", "取消");
  await wait("!document.querySelector('.creation-editor-dialog[open]')");
  await select(null);
  await command({
    type: "workbench.remove",
    id: benchId,
    expectedRevision: (await snapshot()).workbenches!.revision,
  });
  await command({
    type: "role.remove",
    roleId,
    expectedRevision: (await snapshot()).agentRoles!.revision,
  });
  checked(
    "independent skills identify plugins, workbenches and chats, protect unsaved changes and support reversible unlinking",
  );
}
async function run() {
  await wait("!!window.selfme&&!!document.querySelector('main.workspace')");
  const builtinSkillCount = (await snapshot()).capabilities!.entries.filter(
    (e) => e.section === "skills",
  ).length;
  assert.equal(builtinSkillCount, capabilityManifest.skills.length);
  for (const [section, count] of [
    ["skills", builtinSkillCount],
    ["plugins", capabilityManifest.plugins.length],
    ["connectors", 2],
  ] as const) {
    await click(`.activity-rail [data-extension-section="${section}"]`);
    await wait(
      `document.querySelectorAll('#capabilities-page .capability-card').length===${count}`,
    );
    assert.equal(
      await evaluate(
        "document.querySelectorAll('#secondary-sidebar [data-capability-filter]').length",
      ),
      capabilityCategories(section).length,
    );
  }
  checked(
    "three shared capability pages, native counts and purpose categories",
  );
  await click('.activity-rail [data-extension-section="skills"]');
  for (const [id, count] of [
    ["source-research", 0],
    ["requirements-clarify", 1],
    ["desktop-development", 3],
  ] as const) {
    await click(`[data-capability-id="${id}"]`);
    await wait(
      "!!document.querySelector('.capability-dialog[open] [data-skill-document]')",
    );
    const refs = `document.querySelectorAll('.capability-dialog [data-skill-document] a[href^="https://"]')`;
    assert.equal(await evaluate(`${refs}.length`), count);
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.capability-dialog [data-capability-resources=references]').length",
      ),
      0,
    );
    assert.ok(
      await evaluate(
        `[...${refs}].every(link => link.target==='_blank' && link.parentElement.textContent.trim().length > link.textContent.trim().length)`,
      ),
    );
    if (id === "desktop-development") {
      await evaluate(`${refs}[0].scrollIntoView({block:'center'})`);
      await capture("skill-references");
      await evaluate('window.selfme.preferences.setLanguage("en")');
      await wait(
        `document.documentElement.lang==='en' && ${refs}[0]?.textContent.includes('Electron security guide')`,
      );
      assert.ok(
        await evaluate(
          `${refs}[0].parentElement.textContent.includes('isolation')`,
        ),
      );
      await capture("skill-references-en");
      await evaluate('window.selfme.preferences.setLanguage("zh-CN")');
      await wait("document.documentElement.lang==='zh-CN'");
    }
    await click('.capability-dialog [aria-label="关闭窗口"]');
  }
  await click('[data-capability-id="product-writing"]');
  await wait(
    "document.querySelector('.capability-dialog [data-skill-document]')?.textContent.includes('使用示例')",
  );
  assert.ok(
    await evaluate(
      "!document.querySelector('.capability-dialog .capability-skill-folder')",
    ),
  );
  const builtInPurpose = await evaluate<string>(
    "document.querySelector('.capability-skill-purpose p').textContent",
  );
  const builtInBody = await evaluate<string>(
    "document.querySelector('.capability-dialog [data-skill-document]').textContent",
  );
  assert.match(builtInBody, /实施要点/);
  assert.match(builtInBody, /区分打开成果、启动服务和刷新预览的按钮表达/);
  const fileNames = await evaluate<string[]>(
    "Array.from(document.querySelectorAll('[data-capability-resources=local] summary .ui-item-copy > span'), label => label.textContent)",
  );
  assert.deepEqual(fileNames, [
    "task-check.md",
    "production.md",
    "report-outline.md",
    "storyboard.md",
    "render_document.py",
  ]);
  await click('[data-capability-resource-path$="/task-check.md"] summary');
  await wait(
    "!!document.querySelector('[data-capability-resource-path$=\"/task-check.md\"] .capability-resource-content')",
  );
  await byText(".capability-dialog footer button", "创建副本");
  await wait("!!document.querySelector('.creation-editor-dialog[open]')");
  assert.deepEqual(
    await evaluate(
      "Array.from(document.querySelectorAll('.creation-editor-dialog .creation-resource-row .ui-item-copy > span'), label => label.textContent)",
    ),
    fileNames,
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.creation-editor-dialog .creation-purpose-text').value",
    ),
    builtInPurpose,
  );
  await byText(".creation-editor-dialog .ui-segmented button", "预览");
  await wait(
    "!!document.querySelector('.creation-editor-dialog [data-skill-document]')",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.creation-editor-dialog [data-skill-document]').textContent",
    ),
    builtInBody,
  );
  await byText(".creation-editor-dialog footer button", "取消");
  assert.ok(
    await evaluate(
      "!document.querySelector('.capability-dialog [data-capability-related], .capability-skill-blocker')",
    ),
  );
  await command({
    type: "capabilities.change",
    id: "documents",
    action: "disable",
    expectedRevision: (await snapshot()).capabilities!.revision,
  });
  await wait(
    "document.querySelector('.capability-skill-blocker [role=status]')?.textContent==='「文档与演示」已停用。'",
  );
  await byText(".capability-skill-blocker button", "查看插件");
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='文档与演示'",
  );
  const pluginRowLayout = `(() => {
    const row = document.querySelector('[data-capability-related="product-writing"]');
    const [name, description] = row.querySelector('.ui-item-copy').children;
    const title = name.getBoundingClientRect();
    const summary = description.getBoundingClientRect();
    return summary.top >= title.bottom && Math.abs(title.left - summary.left) < 1 &&
      summary.right <= row.getBoundingClientRect().right;
  })()`;
  assert.ok(await evaluate(pluginRowLayout));
  await evaluate('window.selfme.preferences.setLanguage("en")');
  await wait("document.documentElement.lang==='en'");
  const fullSize = window.getContentSize();
  const minSize = window.getMinimumSize();
  window.setMinimumSize(0, 0);
  window.setContentSize(720, 560);
  await wait("innerWidth===720");
  assert.ok(await evaluate(pluginRowLayout));
  window.setContentSize(fullSize[0], fullSize[1]);
  window.setMinimumSize(minSize[0], minSize[1]);
  await evaluate('window.selfme.preferences.setLanguage("zh-CN")');
  await wait("document.documentElement.lang==='zh-CN'");
  await byText(".capability-dialog footer button", "启用");
  await wait(
    "document.querySelector('.capability-dialog .capability-detail-status .capability-state')?.textContent==='已添加'",
  );
  await byText(".capability-dialog .capability-detail-back", "返回上一级");
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='产品内容' && !document.querySelector('.capability-skill-blocker')",
  );
  checked(
    "skills show an actionable plugin blocker only while disabled, with stacked plugin rows in Chinese and narrow English",
  );
  await click('.capability-dialog [aria-label="关闭窗口"]');
  await click('.activity-rail [data-extension-section="connectors"]');
  await wait("!!document.querySelector('[data-capability-id=\"github\"]')");
  await click('[data-capability-id="github"]');
  await wait("!!document.querySelector('.capability-dialog[open]')");
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.capability-dialog a[href=\"https://docs.github.com/en/rest\"]').length",
    ),
    1,
  );
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.capability-detail-aside button.collaboration-link').length",
    ),
    0,
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.capability-detail-hero .capability-state').textContent.trim()",
    ),
    "未连接",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.capability-dialog footer .ui-button--primary')?.textContent.trim()",
    ),
    "连接 GitHub",
  );
  if (process.env.SELFME_SMOKE_GITHUB_DEVICE === "1") {
    await byText(".capability-dialog footer button", "连接 GitHub");
    await wait(
      "document.querySelector('[data-github-status=authorizing] code')?.textContent.match(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)",
    );
    await byText(".capability-dialog footer button", "取消授权");
    await wait("!!document.querySelector('[data-github-status=disconnected]')");
    checked(
      "GitHub issues a real device code, and the desktop can cancel without installing or authorizing the app",
    );
  }
  await capture("connector-reference");
  await click('.capability-dialog [aria-label="关闭窗口"]');
  checked(
    "the full skill detail and supporting-file names and order match the copy editor, and references come from the Markdown",
  );
  const profile = (
    await command({
      type: "capabilities.resource",
      id: "data-analysis",
      resource:
        "resources/capabilities/plugins/data-analysis/scripts/table_profile.mjs",
    })
  ).capabilityResource!;
  const sample = (
    await command({
      type: "capabilities.resource",
      id: "data-analysis",
      resource:
        "resources/capabilities/plugins/data-analysis/assets/orders.csv",
    })
  ).capabilityResource!;
  assert.ok(
    !/\.asar[\\/]/.test(profile.source),
    "external CLI needs a physical resource path",
  );
  const externalReport = JSON.parse(
    execFileSync(
      process.env.SELFME_CAPABILITY_QA_NODE!,
      [profile.source, sample.source],
      { encoding: "utf8" },
    ),
  );
  assert.equal(externalReport.records, 6);
  assert.equal(externalReport.columns[0].numericCandidates, 0);
  checked(
    "declared scripts and example data execute in an external Node process from real packaged resource paths",
  );
  await click('.activity-rail [data-extension-section="skills"]');
  await click('[data-capability-filter="1"]');
  await wait(
    "document.querySelector('[data-capability-filter=\"1\"]').getAttribute('aria-current')==='page'",
  );
  await click('[data-capability-filter="0"]');
  await setInput("#capabilities-page header input[type=search]", "需求澄清");
  await wait(
    "document.querySelectorAll('#capabilities-page .capability-card').length===1",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.capability-card-name').textContent",
    ),
    "需求澄清",
  );
  await setInput("#capabilities-page header input[type=search]", "");
  await click('[data-capability-id="requirements-clarify"]');
  await wait("!!document.querySelector('.capability-dialog[open]')");
  await wait(
    "document.querySelector('[data-skill-document]')?.textContent.includes('必要选择')",
  );
  assert.ok(
    await evaluate(
      "!document.querySelector('.capability-detail-main .ui-error')",
    ),
  );
  checked(
    "real IPC reads the packaged method and its declared resource with no renderer file fetch",
  );
  await byText(".capability-dialog footer button", "停用");
  await wait(
    "!!document.querySelector('.ui-confirm-footer') || document.querySelector('.capability-detail-hero').textContent.includes('已停用')",
  );
  if (await evaluate("!!document.querySelector('.ui-confirm-footer')")) {
    assert.ok(
      await evaluate(
        "document.querySelector('.ui-confirm-description')?.textContent.includes('1 段对话')",
      ),
    );
    await byText(".ui-confirm-footer button", "停用");
  }
  await wait(
    "document.querySelector('.capability-detail-hero').textContent.includes('已停用')",
  );
  await byText(".capability-dialog footer button", "启用");
  await wait(
    "document.querySelector('.capability-detail-hero').textContent.includes('已启用')",
  );
  await click('.capability-dialog [aria-label="关闭窗口"]');
  checked(
    "actual durable enable/disable and Chinese capability search retain input identity",
  );
  await click("#capabilities-page header [data-catalog-add]");
  await click("[data-catalog-manual]");
  const methodForm = ".creation-editor-dialog[open]";
  const methodFooter = methodForm + " footer button";
  await wait("!!document.querySelector('.creation-editor-dialog[open]')");
  await capture("add-skill-empty");
  selectedPath = f.project;
  await byText(".creation-editor-dialog button", "从技能文件夹开始");
  await wait(
    "document.querySelector('.creation-editor-dialog [role=alert]')?.textContent.includes('没有找到 SKILL.md')",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.creation-editor-dialog [type=submit]').disabled",
    ),
    true,
  );
  await capture("add-skill-source-error");
  selectedPath = f.custom;
  await byText(".creation-editor-dialog button", "从技能文件夹开始");
  await wait(
    "document.querySelector('.creation-editor-dialog input[data-dialog-initial-focus]')?.value==='local-method'",
  );
  await setInput(
    methodForm + " input[data-dialog-initial-focus]",
    "专用阅读方法",
  );
  await capture("add-skill-selected");
  await click(methodForm + " .creation-source-details summary");
  await wait(
    "document.querySelector('.creation-editor-dialog[open] .creation-source-details pre')?.textContent.includes('compatibility: Local files')",
  );
  const beforeSave = await evaluate<string>(
    "document.querySelector('.creation-editor-dialog[open] .creation-source-details pre').textContent",
  );
  assert.match(beforeSave, /license: MIT/);
  assert.match(beforeSave, /author: Capability test/);
  await byText(methodFooter, "保存技能");
  await wait(
    `!document.querySelector('.creation-editor-dialog[open]')&&document.querySelectorAll('#capabilities-page .capability-card').length===${builtinSkillCount + 1}`,
  );
  const skill = (await snapshot()).capabilities!.entries.find(
    (e) => e.name === "专用阅读方法",
  )!;
  assert.ok(skill.availability.available);
  assert.equal(
    readFileSync(path.join(skill.source!.location, "SKILL.md"), "utf8"),
    beforeSave,
  );
  const skillFolder = ".capability-dialog[open] .capability-skill-folder";
  const folderButton = skillFolder + " .ui-button";
  const folderMenu =
    '.capability-dialog[open] .selfme-resource-menu [role="menuitem"]';
  await wait(`!!document.querySelector('${skillFolder}')`);
  assert.ok(
    await evaluate(
      `!document.querySelector('.capability-dialog[open]').textContent.includes(${JSON.stringify(skill.source!.location)})`,
    ),
  );
  await evaluate(
    `document.querySelector('${skillFolder}').scrollIntoView({block:'center'})`,
  );
  await byText(folderButton, "打开技能文件夹");
  await wait(`!document.querySelector('${folderButton}').disabled`);
  assert.equal(openedFolders.at(-1), skill.source!.location);
  await click(skillFolder + " .resource-menu-trigger");
  await wait(`!!document.querySelector(${JSON.stringify(folderMenu)})`);
  assert.ok(
    await evaluate(`(() => {
    const item = document.querySelector(${JSON.stringify(folderMenu)});
    const box = item.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const dialog = item.closest('dialog');
    return (top === item || item.contains(top)) &&
      item.closest('[role=menu]').getBoundingClientRect().bottom <= dialog.querySelector('footer').getBoundingClientRect().top;
  })()`),
    "the folder menu must stay interactive above the dialog footer",
  );
  await capture("skill-folder-menu");
  await byText(folderMenu, "查看路径");
  const folderPath = skillFolder + " .capability-skill-folder-path";
  await wait(
    `document.querySelector('${folderPath}')?.textContent.trim()===${JSON.stringify(skill.source!.location)}`,
  );
  await click(skillFolder + " .resource-menu-trigger");
  await byText(folderMenu, "复制路径");
  await wait(
    `document.querySelector('${skillFolder} [role=status]')?.textContent==='已复制路径。'`,
  );
  assert.equal(copiedPaths.at(-1), skill.source!.location);
  await click(skillFolder + " .resource-menu-trigger");
  await byText(folderMenu, "收起路径");
  await wait(`!document.querySelector('${folderPath}')`);
  checked(
    "a custom skill can open, show or copy its active folder without exposing the path by default",
  );
  const readOriginal = async () => {
    await wait("!!document.querySelector('.capability-skill-source')");
    if (
      !(await evaluate(
        "document.querySelector('.capability-skill-source').open",
      ))
    )
      await click(".capability-skill-source summary");
    return evaluate<string>(
      "document.querySelector('.capability-skill-source pre').textContent",
    );
  };
  assert.equal(await readOriginal(), beforeSave);
  const unsupported =
    '.capability-dialog [data-capability-resource-path="preview-example.dat"]';
  await click(unsupported + " > summary");
  const inlineNotice = unsupported + " .resource-preview-notice--inline";
  await wait(
    `document.querySelector(${JSON.stringify(inlineNotice)})?.textContent.trim()==='此文件无法在这里预览。'`,
  );
  assert.ok(
    await evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(unsupported)});
    const notice = row.querySelector(".resource-preview-notice--inline");
    const title = row.querySelector("summary .ui-item-copy > span").getBoundingClientRect();
    const text = notice.querySelector(".error-notice-text").getBoundingClientRect();
    return Math.abs(text.left - title.left) <= 1 && notice.getBoundingClientRect().height < 70 &&
      Number.parseFloat(getComputedStyle(notice).paddingTop) >= 8 && !notice.querySelector(".error-diagnostic");
  })()`),
  );
  await evaluate('window.selfme.preferences.setLanguage("en")');
  await wait(
    `document.querySelector(${JSON.stringify(inlineNotice)})?.textContent.trim()==="This file can’t be previewed here."`,
  );
  assert.equal(
    await evaluate(
      `document.querySelector('${folderButton}').textContent.trim()`,
    ),
    "Open skill folder",
  );
  await evaluate('window.selfme.preferences.setLanguage("zh-CN")');
  await wait("document.documentElement.lang==='zh-CN'");
  checked(
    "unpreviewable supporting files have a compact, aligned and localized status",
  );
  await byText(".capability-dialog footer button", "编辑");
  await wait("!!document.querySelector('.creation-editor-dialog[open]')");
  await setInput(
    methodForm + " input[data-dialog-initial-focus]",
    "调整后的阅读方法",
  );
  await setTextarea(
    methodForm + " .creation-method-text",
    "核对最新读取结果。\n",
  );
  await click(methodForm + " .creation-source-details summary");
  await wait(
    "document.querySelector('.creation-editor-dialog[open] .creation-source-details pre')?.textContent.includes('核对最新读取结果。')",
  );
  const revisedSource = await evaluate<string>(
    "document.querySelector('.creation-editor-dialog[open] .creation-source-details pre').textContent",
  );
  const fileEditor = methodForm + " .creation-resource-edit";
  const filePathInput = fileEditor + " input";
  const fileTextarea = fileEditor + " textarea";
  const fileActions = fileEditor + " .creation-file-actions button";
  const filePreview = JSON.stringify(fileEditor + " .creation-file-source");
  const notePath = path.join(skill.source!.location, "review-note.md");
  const originalNote = readFileSync(notePath, "utf8");
  const expectFilePreview = (value: string) =>
    wait(
      `document.querySelector(${filePreview})?.textContent === ${JSON.stringify(value)}`,
    );
  await byText(
    methodForm + " .creation-resource-row .text-button",
    "review-note.md",
  );
  await expectFilePreview(originalNote);
  await byText(fileEditor + " button", "编辑文件内容");
  await setInput(filePathInput, "temporary.md");
  await setTextarea(fileTextarea, "Discard this draft.");
  await byText(fileActions, "取消");
  await expectFilePreview(originalNote);
  assert.equal(
    await evaluate(
      `document.querySelector(${JSON.stringify(filePathInput)}).value`,
    ),
    "review-note.md",
  );
  await byText(fileEditor + " button", "编辑文件内容");
  await setTextarea(fileTextarea, "Staged in the form.\n");
  await byText(fileActions, "完成");
  await expectFilePreview("Staged in the form.\n");
  assert.equal(readFileSync(notePath, "utf8"), originalNote);
  await byText(fileEditor + " button", "编辑文件内容");
  const savedNote = "Saved directly with the skill.\n";
  await setTextarea(fileTextarea, savedNote);
  await byText(methodFooter, "保存修改");
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='调整后的阅读方法'",
  );
  const updatedSkill = (await snapshot()).capabilities!.entries.find(
    (e) => e.id === skill.id,
  );
  assert.equal(updatedSkill?.name, "调整后的阅读方法");
  assert.ok(updatedSkill?.source);
  assert.notEqual(updatedSkill.source.location, skill.source!.location);
  await byText(folderButton, "打开技能文件夹");
  await wait(`!document.querySelector('${folderButton}').disabled`);
  assert.equal(openedFolders.at(-1), updatedSkill.source.location);
  assert.equal(
    readFileSync(
      path.join(updatedSkill.source.location, "review-note.md"),
      "utf8",
    ),
    savedNote,
  );
  checked(
    "supporting file edits can be cancelled, staged for preview, or saved directly with the rest of the skill",
  );
  assert.equal(await readOriginal(), revisedSource);
  await wait(
    "document.querySelector('.capability-dialog [data-skill-document]')?.textContent.includes('核对最新读取结果。')",
  );
  assert.ok(
    await evaluate(
      "!document.querySelector('.capability-dialog [data-skill-document]').textContent.includes('license: MIT')",
    ),
  );
  checked(
    "full skill previews match the installed file, display retained fields, and refresh after editing",
  );
  await byText(".capability-dialog footer button", "创建副本");
  await wait("!!document.querySelector('.creation-editor-dialog[open]')");
  assert.equal(
    await evaluate(
      "document.querySelector('.creation-editor-dialog input[data-dialog-initial-focus]').value",
    ),
    "调整后的阅读方法副本",
  );
  await byText(methodFooter, "创建副本");
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='调整后的阅读方法副本'",
  );
  await click('.capability-dialog [aria-label="关闭窗口"]');
  checked(
    "native folder selection, editing and copying a saved skill preserve the original ID and make an independent entry",
  );
  await click('.activity-rail [data-extension-section="connectors"]');
  await click('[data-capability-id="tencent-docs"]');
  await wait(
    "document.querySelector('.capability-detail-hero .capability-state')?.textContent.trim()==='未连接'",
  );
  assert.equal(
    (await snapshot()).capabilities!.entries.find(
      (e) => e.id === "tencent-docs",
    )!.availability.available,
    false,
  );
  assert.equal(
    await evaluate("document.querySelector('.tencent-docs-token')?.type"),
    "password",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.tencent-docs-token')?.placeholder",
    ),
    "粘贴个人 Token",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.tencent-docs-credentials button')?.textContent.trim()",
    ),
    "获取 Token",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('dialog[open] [type=submit]')?.disabled",
    ),
    true,
  );
  await compactDialog();
  await click('.capability-dialog [aria-label="关闭窗口"]');
  checked(
    "custom methods are loaded and Tencent Docs requires a personal token before connecting",
  );
  await click('.activity-rail [data-extension-section="plugins"]');
  await wait(
    `document.querySelectorAll('#capabilities-page .capability-card').length===${capabilityManifest.plugins.length}`,
  );
  await verifyPluginFilters();
  await click('[data-capability-id="product-methods"]');
  await click(".capability-resource summary");
  await wait(
    "document.querySelector('.capability-resource-content')?.textContent.includes('product-methods')",
  );
  await click('.capability-dialog [aria-label="关闭窗口"]');
  await click("#capabilities-page header [data-catalog-add]");
  await click("[data-catalog-manual]");
  await wait("!!document.querySelector('.creation-editor-dialog[open]')");
  await setInput(
    methodForm + " input[data-dialog-initial-focus]",
    "UI review package",
  );
  await setTextarea(methodForm + " textarea", "Actual plugin resource check");
  await byText(methodForm + " button", "新建技能");
  await wait(
    "document.querySelectorAll('.creation-editor-dialog[open]').length===2",
  );
  const memberForm = ".creation-editor-dialog[open]:last-of-type";
  await setInput(memberForm + " input[data-dialog-initial-focus]", "review-ui");
  await setTextarea(memberForm + " textarea", "Review the actual UI result");
  await setTextarea(
    memberForm + " .creation-method-text",
    "## 处理步骤\nUse the real UI result.\n\n## 完成前核对\nCompare with the original.",
  );
  await byText(memberForm + " footer button", "应用到插件");
  await wait(
    "document.querySelectorAll('.creation-editor-dialog[open]').length===1",
  );
  await click(methodForm + ' button[aria-label^="选用已有技能"]');
  await wait(
    "!!document.querySelector('[role=option][data-option-value=product-writing]')",
  );
  await click("[role=option][data-option-value=product-writing]");
  await byText(methodForm + " .creation-skill-toggle", "产品内容");
  await byText(methodForm + " .creation-skill-file-toggle", "技能原文SKILL.md");
  await wait(
    "document.querySelector('.creation-skill-file pre')?.textContent.includes('name: product-writing')",
  );
  await byText(methodForm + " .creation-skill-toggle", "产品内容");
  assert.ok(
    await evaluate(
      "!!document.querySelector('.creation-skill-toggle[title=查看原技能]') && !document.querySelector('.creation-skill-source')",
    ),
  );
  selectedPath = path.join(f.localPlugin, "review-materials.zip");
  await byText(methodForm + " button", "添加文件");
  await wait(
    "!!document.querySelector('.creation-editor-dialog')?.textContent.includes('review-materials.zip')",
  );
  await click(".creation-manifest summary");
  await wait(
    "document.querySelector('.creation-manifest pre')?.textContent.includes('UI review package')",
  );
  const projected = JSON.parse(
    await evaluate<string>(
      "document.querySelector('.creation-manifest pre').textContent",
    ),
  );
  assert.deepEqual(projected.skills, []);
  assert.deepEqual(projected.skillRefs.slice(1), ["product-writing"]);
  assert.match(projected.skillRefs[0], /^custom-/);
  assert.ok(
    !(await snapshot()).capabilities!.entries.some(
      (e) => e.id === projected.skillRefs[0],
    ),
  );
  await setInput(
    methodForm + " input[data-dialog-initial-focus]",
    "UI review package revised",
  );
  await wait(
    "document.querySelector('.creation-manifest pre')?.textContent.includes('UI review package revised')",
  );
  await setInput(
    methodForm + " input[data-dialog-initial-focus]",
    "UI review package",
  );
  await wait(
    "document.querySelector('.creation-manifest pre')?.textContent.includes('\"UI review package\"')",
  );
  await click(".creation-manifest summary");
  await click(methodForm + ' [aria-label="移除 review-ui"]');
  await wait("!!document.querySelector('.creation-removal-notice')");
  await byText(methodForm + " .creation-removal-notice button", "撤销");
  await capture("add-plugin-resources");
  await byText(methodFooter, "保存插件");
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='UI review package'",
  );
  const plugin = (await snapshot()).capabilities!.entries.find(
    (e) => e.name === "UI review package",
  )!;
  assert.ok(plugin.availability.available);
  assert.deepEqual(plugin.skillRefs, projected.skillRefs);
  await wait(
    "document.querySelector('[data-capability-related=product-writing] .capability-component-name')?.textContent === '产品内容'",
  );
  assert.ok(
    await evaluate(
      `!document.querySelector('.capability-dialog[open]').textContent.includes(${JSON.stringify(plugin.source!.location)})`,
    ),
  );
  await evaluate(
    `document.querySelector('${skillFolder}').scrollIntoView({block:'center'})`,
  );
  await byText(folderButton, "打开插件文件夹");
  await wait(`!document.querySelector('${folderButton}').disabled`);
  assert.equal(openedFolders.at(-1), plugin.source!.location);
  await click(skillFolder + " .resource-menu-trigger");
  await byText(folderMenu, "查看路径");
  await wait(
    `document.querySelector('${folderPath}')?.textContent.trim()===${JSON.stringify(plugin.source!.location)}`,
  );
  await click(skillFolder + " .resource-menu-trigger");
  await byText(folderMenu, "复制路径");
  await wait(
    `document.querySelector('${skillFolder} [role=status]')?.textContent.includes('已复制路径')`,
  );
  assert.equal(copiedPaths.at(-1), plugin.source!.location);
  await click(skillFolder + " .resource-menu-trigger");
  await byText(folderMenu, "收起路径");
  await wait(`!document.querySelector('${folderPath}')`);
  checked(
    "plugin details open, reveal and copy the registered folder without displaying the path by default",
  );
  await capture("linked-plugin-details");
  const independentSkillId = plugin.components![0];
  await verifyCatalogUsage(plugin.id, independentSkillId, skill.id);
  const customIndex = capabilityCategories("skills").findIndex(
    ({ id }) => id === "custom",
  );
  const customFilter = `#secondary-sidebar [data-capability-filter="${customIndex}"]`;
  await click('.capability-dialog [aria-label="关闭窗口"]');
  await click('.activity-rail [data-extension-section="skills"]');
  await wait(`!!document.querySelector(${JSON.stringify(customFilter)})`);
  await click(customFilter);
  const skillCards = "#capabilities-page [data-capability-id]";
  const customIds = (await snapshot())
    .capabilities!.entries.filter(
      (entry) =>
        entry.section === "skills" &&
        !entry.internal &&
        (entry.source || entry.authoredInPlugin),
    )
    .map(({ id }) => id)
    .sort();
  assert.ok(customIds.includes(independentSkillId));
  assert.ok(!customIds.includes("product-writing"));
  await wait(
    `document.querySelectorAll(${JSON.stringify(skillCards)}).length===${customIds.length}`,
  );
  assert.deepEqual(
    await evaluate(
      `Array.from(document.querySelectorAll(${JSON.stringify(skillCards)}), card => card.dataset.capabilityId).sort()`,
    ),
    customIds,
  );
  assert.equal(
    Number(
      await evaluate(
        `document.querySelector(${JSON.stringify(customFilter)}).querySelector(".capability-nav-count").textContent`,
      ),
    ),
    customIds.length,
  );
  const skillCard = `[data-capability-id="${independentSkillId}"]`;
  await wait(
    `document.querySelector(${JSON.stringify(skillCard + " .capability-card-foot")})?.textContent.trim()==='自定义'`,
  );
  await click(skillCard);
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='review-ui'",
  );
  await wait(
    "document.querySelector('.capability-detail-aside h3')?.textContent==='提供方' && document.querySelector('.capability-detail-aside p')?.textContent==='自定义'",
  );
  assert.ok(
    await evaluate(
      "!document.querySelector('.capability-detail-status')?.textContent.includes('UI review package')",
    ),
  );
  assert.ok(
    await evaluate(
      "!document.querySelector('.capability-dialog footer').textContent.includes('在插件中编辑') && document.querySelector('.capability-dialog footer').textContent.includes('移除')",
    ),
  );
  await capture("independent-skill-detail");
  await byText(".capability-dialog footer button", "编辑");
  await wait(
    `document.querySelector(${JSON.stringify(methodForm + " input[data-dialog-initial-focus]")})?.value==='review-ui'`,
  );
  await setTextarea(methodForm + " textarea", "Review the published UI result");
  await byText(methodFooter, "保存修改");
  await wait("!document.querySelector('.creation-editor-dialog[open]')");
  await click('.capability-dialog [aria-label="关闭窗口"]');
  await click('.activity-rail [data-extension-section="plugins"]');
  await wait(
    `!!document.querySelector(${JSON.stringify(`[data-capability-id="${plugin.id}"]`)})`,
  );
  await click(`[data-capability-id="${plugin.id}"]`);
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='UI review package'",
  );
  checked(
    "a skill created with a plugin has the standard Custom card, direct edit, source and removal",
  );
  await byText(".capability-resource summary", "review-materials.zip");
  await wait(
    "document.querySelector('.capability-resource .resource-archive-list')?.textContent.includes('Leafnote.html')",
  );
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.capability-resource .resource-archive-list li').length",
    ),
    3,
  );
  checked(
    "an actual declared ZIP expands in the shared capability detail and displays its entries",
  );
  await evaluate(
    "[...document.querySelectorAll('.capability-component')].find(e=>e.textContent.includes('review-ui')).click()",
  );
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='review-ui'",
  );
  await wait(
    "document.querySelector('.capability-dialog [data-skill-document]')?.textContent.includes('处理步骤') && document.querySelector('.capability-detail-main')?.textContent.includes('完成前核对')",
  );
  assert.ok(
    await evaluate("!document.querySelector('.capability-skill-blocker')"),
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.capability-detail-aside p')?.textContent",
    ),
    "自定义",
  );
  await wait(
    "document.querySelector('.capability-dialog [data-skill-document]')?.textContent.includes('real UI result')",
  );
  assert.ok(
    await evaluate(
      "document.querySelector('.capability-dialog').textContent.includes('Review the published UI result')",
    ),
  );
  await byText(".capability-dialog button", "返回上一级");
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='UI review package'",
  );
  await byText(".capability-dialog footer button", "编辑");
  await wait(
    "document.querySelectorAll('.creation-editor-dialog .creation-skill-toggle[title=查看原技能]').length===2",
  );
  await click(methodForm + ' [aria-label="移除 产品内容"]');
  await click(methodForm + ' [aria-label="移除 assets/review-materials.zip"]');
  await click(methodForm + ' [aria-label="移除 review-ui"]');
  await byText(methodFooter, "移除插件");
  await wait(
    "document.querySelector('.ui-confirm-body')?.textContent.includes('独立技能')",
  );
  await byText(".ui-confirm-footer button", "继续编辑");
  await wait("!document.querySelector('.ui-confirm-body')");
  await byText(methodFooter, "移除插件");
  await wait("!!document.querySelector('.ui-confirm-footer')");
  await byText(".ui-confirm-footer button", "移除插件");
  await wait("!document.querySelector('.creation-editor-dialog[open]')");
  assert.ok(
    !(await snapshot()).capabilities!.entries.some(
      ({ id }) => id === plugin.id || id.startsWith(plugin.id + ":"),
    ),
  );
  assert.ok(
    (await snapshot()).capabilities!.entries.find(
      ({ id }) => id === "product-writing",
    )?.availability.available,
  );
  assert.ok(
    (await snapshot()).capabilities!.entries.some(
      (e) => e.id === independentSkillId && e.availability.available,
    ),
  );
  checked("deleting an empty plugin retains the independently edited skill");
  checked(
    "the plugin editor previews an existing source, saves both skill references and a ZIP, and leaves the source intact on removal",
  );
  await click('.activity-rail [data-extension-section="connectors"]');
  await click("#capabilities-page header [data-catalog-add]");
  const connectorForm = ".connector-editor-dialog[open]";
  const connectorFooter = connectorForm + " footer button";
  const addressInput = connectorForm + " input[type=url]";
  await wait("!!document.querySelector('.connector-editor-dialog[open]')");
  await setInput(addressInput, f.connectorUrl);
  await setInput(connectorForm + " input[type=text]", "专用连接记录");
  await setTextarea(connectorForm + " textarea", "核对连接与断开");
  await capture("add-connector");
  const previousSize = window.getContentSize();
  window.setMinimumSize(0, 0);
  window.setContentSize(760, 580);
  await delay(100);
  await compactDialog(connectorForm);
  await capture("add-connector-small");
  window.setContentSize(previousSize[0], previousSize[1]);
  const previousTheme = await evaluate<string>(
    "document.documentElement.dataset.theme",
  );
  await evaluate("document.documentElement.dataset.theme='light'");
  await capture("add-connector-light");
  await evaluate(
    `document.documentElement.dataset.theme=${JSON.stringify(previousTheme)}`,
  );
  await byText(connectorFooter, "检测并添加");
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='专用连接记录'",
  );
  assert.ok(
    await evaluate(
      "document.querySelector('.capability-detail-status').textContent.includes('1 项可用工具')",
    ),
  );
  const customEntry = (await snapshot()).capabilities!.entries.find(
    (e) => e.name === "专用连接记录",
  )!;
  const detailText = () =>
    evaluate<string>(
      "document.querySelector('.capability-detail-body').innerText",
    );
  const connectedText = await detailText();
  assert.equal(connectedText.split("核对连接与断开").length, 2);
  assert.ok(
    connectedText.includes("MCP 服务地址") &&
      connectedText.includes(f.connectorUrl),
  );
  assert.doesNotMatch(connectedText, /使用示例|连接方式|版本|当前宿主/);
  await compactDialog(".capability-dialog");
  await capture("connector-custom-detail");
  await byText(".capability-dialog footer button", "编辑");
  await wait("!!document.querySelector('.connector-editor-dialog[open]')");
  await setInput(connectorForm + " input[type=text]", "已更名的连接器");
  await setTextarea(connectorForm + " textarea", "");
  await byText(connectorFooter, "保存修改");
  await wait(
    "document.querySelector('.capability-dialog h2')?.textContent==='已更名的连接器'",
  );
  assert.doesNotMatch(
    await detailText(),
    /核对连接与断开|使用示例|连接方式|版本/,
  );
  assert.ok(
    !(await evaluate(
      "!!document.querySelector('.capability-detail-body p:empty')",
    )),
  );
  await capture("connector-custom-no-purpose");
  assert.equal(
    (await snapshot()).capabilities!.entries.find(
      (e) => e.id === customEntry.id,
    )?.availability.available,
    true,
  );
  await click('.capability-dialog [aria-label="关闭窗口"]');
  await click("#capabilities-page header [data-catalog-add]");
  await wait("!!document.querySelector('.connector-editor-dialog[open]')");
  await setInput(addressInput, f.connectorUrl);
  await byText(connectorFooter, "检测并添加");
  await wait(
    "document.querySelector('.connector-editor-dialog [role=alert]')?.textContent.includes('已经添加')",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.connector-editor-dialog input[type=url]').value",
    ),
    f.connectorUrl,
  );
  await capture("add-connector-error");
  await byText(connectorFooter, "取消");
  await wait("!!document.querySelector('[role=alertdialog]')");
  await byText("[role=alertdialog] footer button", "继续编辑");
  assert.ok(
    await evaluate(
      "!!document.querySelector('.connector-editor-dialog [role=alert]')",
    ),
  );
  await byText(connectorFooter, "取消");
  await wait("!!document.querySelector('[role=alertdialog]')");
  await byText("[role=alertdialog] footer button", "放弃修改");
  await wait("!document.querySelector('.connector-editor-dialog[open]')");
  checked(
    "connector creation checks actual tools, metadata changes preserve the connection, and duplicate endpoints cannot overwrite it",
  );
  await click(`[data-capability-id="${customEntry.id}"]`);
  await byText(".capability-dialog footer button", "断开连接");
  await wait("!!document.querySelector('[role=alertdialog]')");
  await byText("[role=alertdialog] footer button", "断开连接");
  await wait(
    "document.querySelector('.capability-detail-hero .capability-state').textContent.trim()==='未连接'",
  );
  await byText(".capability-dialog footer button", "移除");
  await wait("!!document.querySelector('[role=alertdialog]')");
  await byText("[role=alertdialog] footer button", "移除");
  await wait(
    `!document.querySelector('[data-capability-id="${customEntry.id}"]')&&!document.querySelector('.capability-dialog[open]')`,
  );
  assert.ok(
    !(await snapshot()).capabilities!.entries.some(
      (e) => e.id === customEntry.id,
    ),
  );
  const prior = await snapshot();
  await command({
    type: "capabilities.change",
    id: "quality-delivery",
    action: "disable",
    expectedRevision: prior.capabilities!.revision,
  });
  await click('.activity-rail [data-extension-section="skills"]');
  await click('[data-capability-id="product-experience"]');
  await wait(
    "document.querySelector('.capability-detail-hero').textContent.includes('已停用')",
  );
  await byText(".capability-skill-blocker button", "查看插件");
  await wait(
    "document.querySelector('.capability-dialog h2').textContent==='产品体验与验证'",
  );
  await byText(".capability-dialog footer button", "启用");
  await wait(
    "document.querySelector('.capability-detail-hero').textContent.includes('已添加')",
  );
  await click('.capability-dialog [aria-label="关闭窗口"]');
  checked(
    "real HTTP connector connects, disconnects and removes; disabled skills route to their owning package",
  );

  for (const theme of ["dark", "light"]) {
    for (const width of [1360, 960]) {
      window.setSize(width, 900);
      await evaluate(
        `document.documentElement.dataset.theme=${JSON.stringify(theme)}`,
      );
      await click('.activity-rail [data-extension-section="skills"]');
      await delay(150);
      const overflow = await evaluate<number>(
        "document.querySelector('#capabilities-page').scrollWidth-document.querySelector('#capabilities-page').clientWidth",
      );
      assert.ok(overflow <= 1, `${theme}/${width} overflow ${overflow}`);
      await click('[data-capability-id="desktop-development"]');
      await wait(
        "!!document.querySelector('.capability-dialog [data-skill-document]')",
      );
      const referenceOverflow = await evaluate<number>(
        "document.querySelector('[data-skill-document]').scrollWidth-document.querySelector('[data-skill-document]').clientWidth",
      );
      assert.ok(
        referenceOverflow <= 1,
        `${theme}/${width} reference overflow ${referenceOverflow}`,
      );
      if (
        (theme === "light" && width === 960) ||
        (theme === "dark" && width === 1360)
      ) {
        await evaluate(
          `document.querySelector('[data-skill-document] a[href^="https://"]').scrollIntoView({block:'center'})`,
        );
        await capture(`references-${theme}-${width}`);
      }
      await click('.capability-dialog [aria-label="关闭窗口"]');
    }
  }
  await writeFile(
    path.join(process.env.SELFME_REVIEW_DIR ?? dir, "native-capabilities.png"),
    (await window.webContents.capturePage()).toPNG(),
  );
  checked(
    "dark/light and wide/narrow native capability layouts fit without horizontal overflow",
  );
  await click('.activity-rail [data-sidebar-view="projects"]');
  const project = `[data-project-id="${f.projectId}"]`;
  await click(project);
  await wait(
    `!!document.querySelector('[data-conversation-id="${f.conversationId}"]')`,
  );
  await click(`[data-conversation-id="${f.conversationId}"]`);
  await wait("!!document.querySelector('.discovery-proposal-actions')");
  assert.ok(
    await evaluate(
      "document.querySelector('.discovery-question').textContent.includes('初版')",
    ),
  );
  await byText(".discovery-proposal-actions button", "讨论建议");
  await wait("document.querySelector('.composer textarea').value.length>0");
  assert.equal(
    (await snapshot()).runs.find((r) => r.id === f.runId)!.experience!.status,
    "review",
  );
  await byText(".discovery-proposal-actions button", "采纳建议");
  await wait(
    `document.querySelector('[data-experience-run="${f.runId}"][data-experience-status="completed"]')!==null`,
  );
  const run = (await snapshot()).runs.find((r) => r.id === f.runId)!;
  assert.equal(run.experience!.findings[0].status, "resolved");
  assert.equal(run.access?.sandbox, "read-only");
  checked(
    "native proposal discussion only drafts; adoption implements and independently verifies the same finding",
  );
  await writeFile(
    path.join(process.env.SELFME_REVIEW_DIR ?? dir, "native-discovery.png"),
    (await window.webContents.capturePage()).toPNG(),
  );
  if (process.env.SELFME_DESIGN_URL) {
    const reference = new BrowserWindow({
      width: 1360,
      height: 900,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    try {
      await reference.loadURL(process.env.SELFME_DESIGN_URL);
      const execute = (code: string) =>
        reference.webContents.executeJavaScript(code);
      const until = async (code: string) => {
        const end = Date.now() + 12000;
        while (!(await execute(code))) {
          assert.ok(Date.now() < end, code);
          await delay(30);
        }
        await delay(100);
      };
      await until(
        "!!document.querySelector('.activity-rail [data-extension-section=skills]')",
      );
      await execute(
        "document.querySelector('.activity-rail [data-extension-section=skills]').click()",
      );
      await until(
        "!!document.querySelector('[data-capability-id=desktop-development]')",
      );
      await execute(
        "document.querySelector('[data-capability-id=desktop-development]').click()",
      );
      await until(
        `document.querySelectorAll('.capability-dialog [data-skill-document] a[href^="https://"]').length===3`,
      );
      await execute(
        "document.querySelector('[data-capability-resources=local] .capability-resource summary').click()",
      );
      await until("!!document.querySelector('.capability-resource-content')");
      assert.ok(
        await execute(
          "document.querySelector('[data-skill-document]').textContent.includes('外部参考')",
        ),
      );
      await execute(
        `document.querySelector('[data-skill-document] a[href^="https://"]').scrollIntoView({block:'center'})`,
      );
      await writeFile(
        path.join(
          process.env.SELFME_REVIEW_DIR || dir,
          "workbench-references.png",
        ),
        (await reference.webContents.capturePage()).toPNG(),
      );
      checked(
        "the private workbench renders references from the same current method file",
      );
    } finally {
      reference.destroy();
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      capabilitiesUI: true,
      checks,
      isolatedData: true,
      modelTasks: 0,
    }),
  );
}
app.once("browser-window-created", (_e, w) => {
  window = w;
  window.webContents.setBackgroundThrottling(false);
  window.webContents.on("console-message", (details) => {
    if (details.level === "error") errors.push(details.message);
  });
  window.webContents.once("did-finish-load", () => {
    void run()
      .catch((e) => {
        console.error(e);
        process.exitCode = 1;
      })
      .finally(() => app.quit());
  });
});
createRequire(path.join(root, "package.json"))(
  path.join(root, "dist/desktop/main.cjs"),
);
