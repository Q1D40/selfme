import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { APP_AI_TOOLS } from "../apps/studio/src/tool-catalog.ts";
import { capabilityCategories } from "../apps/studio/src/capability-sections.ts";
import type {
  CommandResult,
  CoreCommand,
  Snapshot,
  RunView,
} from "../packages/contracts/src/contracts.ts";

/** Exercises the installed renderer and production IPC; no replacement bridge. */
export async function verifyOrganizationUI({
  evaluate,
  current,
  command,
  until,
  projectDirectory,
  capture,
}: {
  evaluate: <T>(expression: string) => Promise<T>;
  current: () => Promise<Snapshot>;
  command: (value: CoreCommand) => Promise<CommandResult>;
  until: (id: string, predicate: (run: RunView) => boolean) => Promise<RunView>;
  projectDirectory: string;
  capture?: (name: string) => Promise<void>;
}) {
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const check = async (expression: string, message: string) => {
    assert.equal(await evaluate<boolean>(expression), true, message);
  };
  const waitFor = async (
    expression: string,
    message: string,
    timeout = 15000,
  ) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate<boolean>(expression)) return;
      await sleep(50);
    }
    await check(expression, message);
  };
  const paint = () =>
    evaluate(
      "new Promise(resolve=>{const timer=setTimeout(()=>resolve(true),100);requestAnimationFrame(()=>{clearTimeout(timer);resolve(true)})})",
    );
  const click = async (selector: string) => {
    await waitFor(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&!!e.getClientRects().length})()`,
      `入口不可用 ${selector}`,
    );
    await evaluate(
      `document.querySelector(${JSON.stringify(selector)}).click()`,
    );
    await paint();
  };
  const textClick = async (text: string) => {
    const label = JSON.stringify(text);
    const candidates =
      "Array.from(document.querySelectorAll('button')).filter(b=>!b.disabled&&b.getClientRects().length)";
    await waitFor(
      `${candidates}.some(b=>b.textContent.trim()===${label})`,
      `缺少按钮 ${text}`,
    );
    await evaluate(
      `${candidates}.find(b=>b.textContent.trim()===${label}).click()`,
    );
    await paint();
  };
  const input = async (selector: string, value: string) => {
    await waitFor(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled})()`,
      `输入入口不可用 ${selector}`,
    );
    await evaluate(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await paint();
  };

  assert.equal((await current()).projects.length, 0);
  assert.equal((await current()).conversations.length, 0);
  await check(
    `!!document.querySelector('.composer textarea') && document.querySelector('.project-empty h2')?.textContent==='从一句话开始'`,
    "首次打开必须直接允许独立对话。",
  );
  await check(
    `!!document.querySelector('[aria-label="项目列表"]') && !!document.querySelector('[aria-label="对话列表"]')`,
    "空状态应保留项目和对话分组。",
  );
  await check(
    `(()=>{const button=document.querySelector('.activity-rail [aria-label=\"SelfMe\"]'),icon=button?.querySelector('.rail-brand-icon');if(button?.getAttribute('aria-current')!=='page'||!icon||icon.querySelector('use')?.getAttribute('href')!=='#i-selfme')return false;const probe=document.createElement('span');probe.style.color='var(--color-accent)';document.body.append(probe);const expected=getComputedStyle(probe).color;probe.remove();return getComputedStyle(icon).color===expected})()`,
    "选中的一级导航品牌图标应使用品牌绿，保留 SelfMe 原始形状。",
  );
  await check(
    `(()=>{const icon=document.querySelector('.project-empty > .collaboration-brand-mark');if(!icon||icon.querySelector('use')?.getAttribute('href')!=='#i-selfme')return false;const probe=document.createElement('span');probe.style.color='var(--color-accent)';document.body.append(probe);const expected=getComputedStyle(probe).color;probe.remove();return getComputedStyle(icon).color===expected})()`,
    "欢迎空态应使用工作台同款强调色 SelfMe 品牌图形。",
  );
  await check(
    `Array.from(document.querySelectorAll('.titlebar button')).every(button=>!button.querySelector('use[href="#i-terminal"]')&&!/终端|监控|执行记录/.test(button.getAttribute('aria-label')||''))`,
    "执行记录入口应属于具体工作，不常驻顶栏。",
  );
  await capture?.("empty-startup");
  await click('[aria-label="展开指南针"]');
  await waitFor(
    `document.querySelector('#principle-toggle')?.getAttribute('aria-expanded')==='true'&&!!document.querySelector('#principle-content')?.textContent.trim()&&!document.querySelector('#principle-content').hidden&&Number(getComputedStyle(document.querySelector('#principle-content')).opacity)>.9`,
    "指南针未完成展开。",
  );
  const firstQuote = await evaluate<string>(
    `document.querySelector('#principle-content').textContent`,
  );
  await click(".rail-settings");
  await waitFor(
    `!!document.querySelector('.app-settings-page')`,
    "设置界面未打开。",
  );
  await check(
    `document.querySelector('#principle-content').textContent===${JSON.stringify(firstQuote)}&&document.querySelector('#principle-toggle').getAttribute('aria-expanded')==='true'`,
    "切换模块不应换指南针内容或重置展开状态。",
  );
  await click('[aria-label="SelfMe"]');
  await click('[aria-label="收起指南针"]');
  await waitFor(
    `document.querySelector('#principle-toggle')?.getAttribute('aria-expanded')==='false'&&document.querySelector('#principle-content')?.hidden`,
    "指南针未完成收起。",
  );
  await click('[aria-label="展开指南针"]');
  await waitFor(
    `document.querySelector('#principle-toggle')?.getAttribute('aria-expanded')==='true'&&!document.querySelector('#principle-content')?.hidden&&!!document.querySelector('#principle-content').textContent.trim()&&document.querySelector('#principle-content').textContent!==${JSON.stringify(firstQuote)}&&Number(getComputedStyle(document.querySelector('#principle-content')).opacity)>.9&&document.querySelector('.app-compass').getAnimations({subtree:true}).length===0`,
    "重新展开指南针应取得另一句内容。",
  );
  await capture?.("compass-open");
  await click('[aria-label="收起指南针"]');
  await waitFor(
    `document.querySelector('#principle-content')?.hidden`,
    "指南针应恢复收起状态。",
  );
  await click('[aria-label="搜索"]');
  await check(
    `!document.querySelector('.global-search-action[aria-label="新对话"]').disabled`,
    "无项目时新对话不应被禁用。",
  );
  await click('[aria-label="关闭搜索"]');

  // Opening and changing a draft does not create a durable conversation.
  await click(".app-project-sidebar-new");
  await click(".app-project-sidebar-new");
  assert.equal((await current()).conversations.length, 0);
  await input(
    ".composer textarea",
    "请只用一句中文问候回答，不调用工具、不修改文件、不联网。结束这轮工作。",
  );
  await click(".send-button");
  let standalone: RunView | undefined;
  for (let attempts = 0; attempts < 100; attempts++) {
    standalone = (await current()).runs[0];
    if (standalone) break;
    await sleep(100);
  }
  assert.ok(standalone, "独立对话第一条消息未持久化。");
  await until(standalone.id, (run) => run.status === "completed");
  const standaloneSnapshot = await current();
  assert.equal(
    standaloneSnapshot.projects.length,
    0,
    "私有执行目录不可作为可见项目泄漏。",
  );
  const conversation = standaloneSnapshot.conversations[0];
  assert.equal(conversation.projectId, null);
  assert.ok(conversation.cwd && conversation.scopeId);

  await click(".rail-settings");
  await waitFor(
    `!!document.querySelector('.app-settings-page')`,
    "设置未显示。",
  );
  await check(
    `Array.from(document.querySelectorAll('.app-settings-page .ui-setting-title')).some(e=>e.textContent==='语言')`,
    "语言设置缺失。",
  );
  await textClick("AI 工具");
  await check(
    `document.querySelectorAll('.developer-tool-entry').length===8`,
    "本机工具目录应完整保留八项。",
  );
  await capture?.("tools-directory");
  await waitFor(
    `Array.from(document.querySelectorAll('.developer-tool-entry img')).every(img=>img.complete&&img.naturalWidth>0)`,
    "工具目录存在未加载的图标。",
  );
  for (const { id, name } of APP_AI_TOOLS) {
    await click(`.developer-tool-entry[aria-label^="${name}，"]`);
    await check(
      `document.querySelector('.developer-tool-detail h2')?.textContent===${JSON.stringify(name)}`,
      `${name} 详情没有沿用所选工具。`,
    );
    await check(
      `!!document.querySelector('.developer-tool-mode')&&!!document.querySelector('.developer-tool-form')&&!document.querySelector('.tool-model-settings .ui-select')`,
      `${name} 配置结构不完整。`,
    );
    await waitFor(
      `!!document.querySelector('.tool-model-catalog .tool-model-disclosure') === (window.selfme.toolSettings.read('${id}').status === 'ready')`,
      `${name} 的模型列表显示与连接状态不一致。`,
    );
    await click(".developer-tool-back");
  }
  await textClick("软件更新");
  await waitFor(
    `(() => {
      const {currentVersion, manual} = window.selfme.updates.read();
      return !!currentVersion &&
        document.querySelector('.update-app code')?.textContent.trim() === currentVersion &&
        !!document.getElementById('app-update-auto-label') === !manual;
    })()`,
    "更新设置应显示当前真实版本。",
  );
  // Startup can already have checked the feed. Never click a download or
  // restart action when the purpose of this check is to inspect the result.
  await waitFor(
    `!!document.querySelector('.update-card .update-action:not(:disabled)')`,
    "更新页面未完成初始化。",
    45000,
  );
  await evaluate(`(() => {
    const action = document.querySelector('.update-card .update-action');
    if (action?.textContent.trim() === '检查更新') action.click();
  })()`);
  await waitFor(
    `(() => {
      const card = document.querySelector('.update-card');
      const {status, manual} = window.selfme.updates.read();
      const expected = {
        unpublished: ['暂无可用更新', '检查更新'],
        current: [manual ? '暂无可用更新' : '已是最新版本', '检查更新'],
        available: ['发现新版本', manual ? '在浏览器下载' : '下载更新'],
        ready: manual ? null : ['更新已准备就绪', '重启更新'],
        'check-error': ['未能检查更新', '重试']
      }[status];
      return !!expected && card?.dataset.state === status &&
        card.querySelector('.update-status h3')?.textContent === expected[0] &&
        card.querySelector('.update-action:not(:disabled)')?.textContent.trim() === expected[1] &&
        !!card.querySelector('.update-status .ui-hint')?.textContent.trim();
    })()`,
    "更新结果、说明和可执行的操作应与实际检查状态一致。",
    45000,
  );
  for (const [label, id, icon] of [
    ["技能", "skills", "skills-solid"],
    ["插件", "plugins", "extension-solid"],
    ["连接器", "connectors", "connector-solid"],
  ]) {
    const selector = `.activity-rail [data-extension-section="${id}"]`;
    await click(selector);
    await check(
      `(()=>{const rail=document.querySelector(${JSON.stringify(selector)}),sidebar=document.querySelector('#secondary-sidebar'),page=document.querySelector('#capabilities-page');return rail?.getAttribute('aria-current')==='page'&&rail.querySelector('use')?.getAttribute('href')===${JSON.stringify("#i-" + icon)}&&document.querySelectorAll('.activity-rail [aria-current="page"]').length===1&&sidebar?.querySelector('h1')?.textContent===${JSON.stringify(label)}&&sidebar.querySelectorAll('[data-capability-filter]').length===${capabilityCategories(id).length}&&!!page&&page.querySelectorAll('.capability-card').length>0&&!!page.querySelector('header input[type=search]')})()`,
      `${label} 应显示独立入口、定稿图标、分类筛选和真实能力列表。`,
    );
  }
  await check(
    `!document.querySelector('.titlebar .preview-toggle')`,
    "其他模块不应常驻预览入口。",
  );
  await click('[aria-label="SelfMe"]');

  const project = await command({
    type: "project.create",
    name: "Packaged Smoke",
    directories: [projectDirectory],
    commandId: randomUUID(),
  });
  assert.ok(project.projectId);
  const planned = await command({
    type: "conversation.assign",
    conversationId: conversation.id,
    projectId: project.projectId,
    expectedProjectId: null,
    commandId: randomUUID(),
  });
  assert.equal(
    planned.assignment?.requiresConfirmation,
    true,
    "已有原生会话改变归属应先确认接续影响。",
  );
  assert.equal((await current()).conversations[0].projectId, null);
  await command({
    type: "conversation.assign",
    conversationId: conversation.id,
    projectId: project.projectId,
    expectedProjectId: null,
    confirmed: true,
    commandId: randomUUID(),
  });
  assert.equal(
    (await current()).conversations[0].cwd,
    conversation.cwd,
    "改变归属不能偷偷改变文件位置。",
  );
  assert.equal(
    (await current()).conversations.find(
      (entry) => entry.id === conversation.id,
    )!.threadId,
    null,
    "移动后的新作用域不能直接复用旧原生线程。",
  );
  const archiveMarker = `ArchiveRead_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const readme = path.join(projectDirectory, "README.md");
  const prepared = await command({
    type: "conversation.message",
    conversationId: conversation.id,
    commandId: randomUUID(),
    text: `归档阅读验证 ${archiveMarker}。请只读取这个已经存在的项目说明文件 ${JSON.stringify(readme)}，用一句中文说明内容，并调用 selfme_present 将它登记为文件成果（kind=file，path 为该绝对路径，url=null）。项目关联目录与当前 cwd 不同，请使用给出的绝对路径。不要修改文件、执行项目测试、联网、发布或调用电脑。登记完成即结束本轮。`,
  });
  const preparedRun = await until(
    prepared.runId!,
    (run) => run.status === "completed",
  );
  assert.ok(
    preparedRun.artifacts?.some(
      (artifact) => artifact.kind === "file" && artifact.path === readme,
    ),
    "真实 CLI 未登记现有 README 成果，不能伪造归档阅读场景。",
  );
  assert.notEqual(
    preparedRun.threadId,
    standalone.threadId,
    "新归属的执行应使用新原生线程。",
  );
  await waitFor(
    `!!document.querySelector('.conversation-activity > summary')`,
    "实际工具工作没有随回复保留执行记录。",
  );
  await click(".conversation-activity > summary");
  await waitFor(
    `!!document.querySelector('.conversation-activity[open] .activity-row')`,
    "执行记录未展开真实运行过程。",
  );
  await capture?.("execution-context-records");
  await click(".conversation-activity > summary");
  await waitFor(
    `!document.querySelector('.conversation-activity[open]')`,
    "执行记录未收起。",
  );
  const runsBeforeReading = (await current()).runs.length;
  await command({
    type: "conversation.pin",
    conversationId: conversation.id,
    pinned: true,
    commandId: randomUUID(),
  });
  await command({
    type: "project.pin",
    projectId: project.projectId,
    pinned: true,
    commandId: randomUUID(),
  });
  await command({
    type: "organization.reorder",
    scope: "pinned",
    entries: [
      `project:${project.projectId}`,
      `conversation:${conversation.id}`,
    ],
    commandId: randomUUID(),
  });
  await command({
    type: "project.archive",
    projectId: project.projectId,
    archived: true,
    commandId: randomUUID(),
  });
  await click(".app-project-sidebar-archive");
  await waitFor(
    `document.querySelector('.archive-manager-list')?.textContent.includes('Packaged Smoke')`,
    "归档管理未显示项目。",
  );
  const archivedProject = `[data-archive-project="${project.projectId}"]`;
  await click(archivedProject);
  await waitFor(
    `document.querySelector(${JSON.stringify(archivedProject)})?.getAttribute('aria-expanded')==='true'&&!!document.querySelector('.archive-project-children:not([hidden]) .archive-record-open')`,
    "归档项目没有展开其真实已发送对话。",
  );
  await capture?.("archive-expanded");
  await click(".archive-project-children:not([hidden]) .archive-record-open");
  const readonlyExpression = `!!document.querySelector('.composer-readonly')&&document.querySelector('.composer textarea')?.disabled===true&&document.querySelector('.send-button')?.disabled===true&&document.querySelector('.composer-add')?.disabled===true`;
  await waitFor(
    readonlyExpression,
    "归档对话必须可阅读且禁止输入、发送与添加附件。",
  );
  await check(
    `document.querySelector('.conversation')?.textContent.includes(${JSON.stringify(archiveMarker)})`,
    "归档对话历史没有显示。",
  );
  await waitFor(
    `Array.from(document.querySelectorAll('.activity-delivery button')).some(button=>button.title===${JSON.stringify(readme)}&&!button.disabled)`,
    "归档对话的真实成果不可读取。",
  );
  await evaluate(
    `Array.from(document.querySelectorAll('.activity-delivery button')).find(button=>button.title===${JSON.stringify(readme)}).click()`,
  );
  await waitFor(
    `document.querySelector('.preview-panel .docs-content')?.textContent.includes('本地求和检查')`,
    "归档状态下未能读取实际 README 内容。",
  );
  await capture?.("archive-readonly");
  await click('.preview-panel [aria-label="收起预览"]');
  await click('[aria-label="搜索"]');
  await textClick("内容");
  await input(".global-search-input", archiveMarker);
  await waitFor(
    `Array.from(document.querySelectorAll('.global-search-result')).some(button=>button.textContent.includes(${JSON.stringify(archiveMarker)})&&button.textContent.includes('已归档')&&button.querySelector('.global-search-result-meta')?.textContent.endsWith(' · 你'))`,
    "综合内容搜索未命中真实归档用户消息。",
  );
  await evaluate(
    `Array.from(document.querySelectorAll('.global-search-result')).find(button=>button.textContent.includes(${JSON.stringify(archiveMarker)})&&button.querySelector('.global-search-result-meta')?.textContent.endsWith(' · 你')).click()`,
  );
  await waitFor(
    `!document.querySelector('.selfme-search-dialog[open]')&&Array.from(document.querySelectorAll('.source-message-hit')).some(element=>element.textContent.includes(${JSON.stringify(archiveMarker)}))`,
    "归档消息搜索结果没有定位到确切原文。",
  );
  await check(readonlyExpression, "搜索定位不得让归档对话恢复写入。");
  await capture?.("archive-content-source");
  assert.equal(
    (await current()).runs.length,
    runsBeforeReading,
    "归档阅读、成果预览和内容定位不得产生新执行。",
  );
  await click(".app-project-sidebar-archive");
  await waitFor(
    `!!document.querySelector(${JSON.stringify(archivedProject)})`,
    "恢复时没有找到归档项目。",
  );
  await click('.archive-manager-dialog [aria-label="恢复项目 Packaged Smoke"]');
  await waitFor(
    `!document.querySelector('.composer-readonly')&&document.querySelector('.composer textarea')?.disabled===false&&document.querySelector('.composer-add')?.disabled===false`,
    "恢复项目后应重新允许输入与添加附件。",
  );
  await click('[aria-label="关闭归档管理"]');
  await input(".composer textarea", "只测试恢复后的输入状态，不发送。");
  await waitFor(
    `document.querySelector('.send-button')?.disabled===false`,
    "恢复归档后应允许手动发送。",
  );
  await input(".composer textarea", "");
  assert.equal(
    (await current()).runs.length,
    runsBeforeReading,
    "恢复归档不能自动启动新的工作。",
  );
  const restored = (await current()).conversations.find(
    (entry) => entry.id === conversation.id,
  )!;
  assert.equal(
    restored.threadId,
    preparedRun.threadId,
    "归档恢复应保留新作用域自己的原生线程。",
  );
  assert.ok(
    (await current()).runs.some((run) => run.id === standalone!.id),
    "移动和归档不能删除历史执行记录。",
  );
  console.log(
    JSON.stringify({
      phase: "organization-ui-verified",
      emptyStartup: true,
      standaloneRealCLI: true,
      unsentDraftNotListed: true,
      settingsCatalog: 8,
      archiveRestored: true,
      archiveReadOnly: true,
      archiveArtifactsReadable: true,
      archivedContentSearchSource: true,
      compassStatePreserved: true,
      noPermanentTerminalEntry: true,
      assignmentPreservesCwd: true,
    }),
  );
  return project.projectId;
}
