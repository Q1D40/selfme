import assert from "node:assert/strict";
import { capabilityCategories } from "../apps/studio/src/capability-sections.ts";

export interface ShellUICheckOptions {
  evaluate: <T>(expression: string) => Promise<T>;
  /** Must move the real browser pointer (CDP Input.dispatchMouseEvent). */
  pointerMove: (x: number, y: number) => Promise<void>;
  pointerClick: (x: number, y: number) => Promise<void>;
  capture?: (name: string) => Promise<void>;
}

/** Checks the installed application shell without replacing IPC or starting a CLI task. */
export async function verifyShellUI({
  evaluate,
  pointerMove,
  pointerClick,
  capture,
}: ShellUICheckOptions) {
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const paint = () =>
    evaluate(
      "new Promise(resolve=>{const timer=setTimeout(()=>resolve(true),100);requestAnimationFrame(()=>{clearTimeout(timer);resolve(true)})})",
    );
  const check = async (expression: string, message: string) =>
    assert.equal(await evaluate<boolean>(expression), true, message);
  const waitFor = async (
    expression: string,
    message: string,
    timeout = 5000,
  ) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate<boolean>(expression)) return;
      await sleep(35);
    }
    await check(expression, message);
  };
  const click = async (selector: string) => {
    await waitFor(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&!!e.getClientRects().length})()`,
      `缺少可用的壳层入口：${selector}`,
    );
    const point = await evaluate<{ x: number; y: number }>(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
    );
    await pointerMove(point.x, point.y);
    await pointerClick(point.x, point.y);
    await paint();
  };
  const moveTo = async (selector: string, edge = false, offsetX = 0) => {
    const bounds = await evaluate<{
      x: number;
      y: number;
      width: number;
      height: number;
    }>(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error('Missing pointer target');const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`,
    );
    assert.ok(
      bounds.width > 0 && bounds.height > 0,
      `鼠标目标不可见：${selector}`,
    );
    await pointerMove(
      bounds.x +
        (edge ? Math.max(1, bounds.width - 24) : bounds.width / 2) +
        offsetX,
      bounds.y + (edge ? Math.max(1, bounds.height - 24) : bounds.height / 2),
    );
  };
  const key = async (
    value: string,
    selector?: string,
    modifiers: { metaKey?: boolean; ctrlKey?: boolean } = {},
  ) => {
    await evaluate(
      `(()=>{const e=${selector ? `document.querySelector(${JSON.stringify(selector)})` : "document.activeElement"};if(!e)throw new Error('Missing keyboard target');${selector ? "e.focus({preventScroll:true});" : ""}e.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(value)},bubbles:true,cancelable:true,...${JSON.stringify(modifiers)}}))})()`,
    );
    await paint();
  };
  const shellState = (open: boolean, view: string, peek: boolean) =>
    `(()=>{const s=document.querySelector('.desktop');return s?.dataset.sidebar===${JSON.stringify(String(open))}&&s.dataset.view===${JSON.stringify(view)}&&s.dataset.sidebarPeek===${JSON.stringify(peek ? "open" : "closed")}})()`;
  const counts = () =>
    evaluate<{ projects: number; conversations: number; runs: number }>(
      `(async()=>{const r=await window.selfme.send({type:'snapshot'});if(!r.ok)throw new Error(r.error);return {projects:r.value.snapshot.projects.length,conversations:r.value.snapshot.conversations.length,runs:r.value.snapshot.runs.length}})()`,
    );
  const sidebarToggle = ".sidebar-toggle";
  const projectsRail = '.activity-rail [data-sidebar-view="projects"]';
  const settingsRail = '.activity-rail [data-sidebar-view="settings"]';
  const capabilityEntries = [
    { id: "skills", title: "技能" },
    { id: "plugins", title: "插件" },
    { id: "connectors", title: "连接器" },
  ] as const;
  const skillsRail = '.activity-rail [data-sidebar-view="skills"]';
  const main = ".workspace";
  const preview = ".selfme-preview-panel";
  const titleProbeId = "shell-compass-title-layout-probe";
  const compassGeometry = async (label: string, settled = true) => {
    await waitFor(
      "!!document.querySelector('.app-compass')&&!!document.querySelector('#principle-toggle')",
      "安装版没有指南针入口。",
    );
    if (settled)
      await waitFor(
        "document.querySelector('.app-compass').getAnimations({subtree:true}).every(a=>a.playState==='finished'||a.playState==='idle')",
        `指南针动画未结束：${label}`,
      );
    const geometry = await evaluate<{
      center: number;
      expectedCenter: number;
      width: number;
      expanded: boolean;
      overlaps: string[];
      insideHeader: boolean;
    }>(`(()=>{
      const guide=document.querySelector('.app-compass'),header=document.querySelector('.titlebar');
      const r=guide.getBoundingClientRect(),h=header.getBoundingClientRect(),style=getComputedStyle(header);
      const visibleRect=e=>{
        if(!e.getClientRects().length)return null;
        const r=e.getBoundingClientRect();let left=r.left,right=r.right,top=r.top,bottom=r.bottom;
        for(let p=e;p&&p!==header.parentElement;p=p.parentElement){
          const s=getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return null;
          if(p!==e){const b=p.getBoundingClientRect();if(['hidden','clip','scroll','auto'].includes(s.overflowX)){left=Math.max(left,b.left);right=Math.min(right,b.right)}if(['hidden','clip','scroll','auto'].includes(s.overflowY)){top=Math.max(top,b.top);bottom=Math.min(bottom,b.bottom)}}
        }
        return right-left>.1&&bottom-top>.1?{left,right,top,bottom}:null;
      };
      const controls=Array.from(header.querySelectorAll('.sidebar-toggle,.preview-toggle,.traffic-space,.windows-decoration,.titlebar-conversation-context,.titlebar-conversation-context > *'));
      const overlaps=controls.flatMap(e=>{const b=visibleRect(e);return b&&Math.min(r.right,b.right)-Math.max(r.left,b.left)>.6&&Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>.6?[e.getAttribute('aria-label')||e.className]:[]});
      return {center:(r.left+r.right)/2,expectedCenter:innerWidth/2,width:r.width,expanded:document.querySelector('#principle-toggle').getAttribute('aria-expanded')==='true',overlaps,insideHeader:r.left>=h.left+parseFloat(style.paddingLeft)-.6&&r.right<=h.right-parseFloat(style.paddingRight)+.6};
    })()`);
    assert.ok(
      Math.abs(geometry.center - geometry.expectedCenter) <= 0.6,
      `指南针未保持窗口中心（${label}）：${JSON.stringify(geometry)}`,
    );
    assert.ok(geometry.width >= 23, `指南针被挤压（${label}）。`);
    assert.equal(
      geometry.insideHeader,
      true,
      `指南针侵入窗口按钮保留区域（${label}）。`,
    );
    assert.deepEqual(
      geometry.overlaps,
      [],
      `指南针与标题或窗口控件重叠（${label}）：${JSON.stringify(geometry)}`,
    );
  };
  const toggleCompass = async (expanded: boolean, label: string) => {
    await click("#principle-toggle");
    await waitFor(
      `document.querySelector('#principle-toggle').getAttribute('aria-expanded')===${JSON.stringify(String(expanded))}`,
      `指南针未${expanded ? "展开" : "收起"}：${label}`,
    );
    // Centering must also hold while the actual width animation is in flight.
    await compassGeometry(`${label} · 动画中`, false);
    await compassGeometry(label);
    if (expanded) {
      await check(
        "!!document.querySelector('#principle-content').textContent.trim()&&!document.querySelector('#principle-content').hidden",
        "展开指南针未展示实际预制句子。",
      );
      await check(
        "!document.querySelector('#principle-toggle').hasAttribute('title')&&!document.querySelector('#principle-content').hasAttribute('title')",
        "展开指南针不应再显示重复的原生悬停提示。",
      );
    }
  };
  let passed = false;

  try {
    await waitFor(
      "!!document.querySelector('.desktop')&&!!document.querySelector('.composer textarea')",
      "安装版壳层没有完成初始化。",
      15000,
    );
    await check(
      "document.querySelector('.desktop').dataset.sidebar==='true'",
      "首次启动应展开二级侧栏。",
    );
    const before = await counts();
    assert.deepEqual(
      before,
      { projects: 0, conversations: 0, runs: 0 },
      "壳层检查应从空数据开始。",
    );
    await moveTo(main, true);
    await click(projectsRail);
    await waitFor(
      shellState(true, "projects", false),
      "SelfMe 入口没有打开项目对话界面。",
    );
    await waitFor(
      "!!document.querySelector('.conversation-context-indicator')",
      "顶部缺少对话的项目归属图标。",
    );
    await check(
      "getComputedStyle(document.querySelector('.conversation-context-indicator')).getPropertyValue('-webkit-app-region')==='no-drag'",
      "项目归属图标仍在窗口拖拽区域内，无法正常接收悬停。",
    );
    const projectTooltip = await evaluate<string>(
      "document.querySelector('.conversation-context-indicator').dataset.tooltip",
    );
    assert.ok(projectTooltip);
    const indicator = ".conversation-context-indicator";
    const tooltipHidden =
      "!document.querySelector('#ui-tooltip:not([hidden])')";
    const loseFocus = () => evaluate("window.dispatchEvent(new Event('blur'))");
    // Simulate activation changes without sending input to another application.
    // Move inside the same target so the second move won't fire pointerover.
    await moveTo(indicator, false, -2);
    await loseFocus();
    await sleep(520);
    await check(tooltipHidden, "失焦后仍然弹出了等待中的项目提示。");
    await evaluate("window.dispatchEvent(new Event('focus'))");
    await moveTo(".conversation-context-indicator");
    await waitFor(
      `(()=>{const e=document.querySelector('#ui-tooltip');return !!e&&!e.hidden&&e.textContent===${JSON.stringify(projectTooltip)}})()`,
      "顶部项目归属图标悬停后未显示实际项目提示。",
    );
    await loseFocus();
    await check(tooltipHidden, "失焦后项目提示未隐藏。");
    await evaluate("window.dispatchEvent(new Event('focus'))");
    await moveTo(main, true);

    // The empty application has no conversation title. This temporary DOM-only
    // layout probe exercises the real title CSS without creating a fake record.
    await evaluate(`(()=>{
      if(document.querySelector('.titlebar-conversation-context'))return;
      const probe=document.createElement('div');probe.id=${JSON.stringify(titleProbeId)};
      probe.className='titlebar-conversation-context';probe.dataset.shellLayoutProbe='true';
      probe.setAttribute('aria-hidden','true');probe.style.pointerEvents='none';
      for(const name of ['conversation-context-divider','conversation-context-indicator','titlebar-conversation-title']){const span=document.createElement('span');span.className=name;if(name==='titlebar-conversation-title')span.textContent='用于验证标题栏避让边界的超长对话标题 · 主程序应通过现有省略与隐藏规则保留指南针和窗口控件空间 '.repeat(12);probe.append(span)}
      document.querySelector('.titlebar').append(probe);
    })()`);
    await compassGeometry("projects · 收起指南针与长标题");
    await toggleCompass(true, "projects · 展开句子与长标题");
    await capture?.("shell-compass-projects");
    await moveTo(sidebarToggle);
    await click(sidebarToggle);
    await waitFor(
      shellState(false, "projects", false),
      "指南针检查时侧栏未收起。",
    );
    await compassGeometry("projects · 收起侧栏后指南针展开");
    await click(".preview-toggle");
    await waitFor(
      "document.querySelector('.preview-slot')?.hidden===false",
      "指南针检查时预览未打开。",
    );
    await compassGeometry("projects · 预览打开且侧栏收起");
    await click(`${preview} [aria-label="收起预览"]`);
    await waitFor(
      "document.querySelector('.preview-slot')?.hidden===true",
      "指南针检查后预览未收起。",
    );
    await moveTo(sidebarToggle);
    await click(sidebarToggle);
    await waitFor(
      shellState(true, "projects", false),
      "指南针检查后侧栏未展开。",
    );
    await compassGeometry("projects · 重新展开侧栏");
    await toggleCompass(false, "projects · 再次收起指南针");
    await evaluate(
      `document.getElementById(${JSON.stringify(titleProbeId)})?.remove()`,
    );
    for (const [view, rail] of [
      ["settings", settingsRail],
      ["capabilities", skillsRail],
    ] as const) {
      await click(rail);
      await waitFor(
        shellState(true, view, false),
        `指南针跨模块检查未进入 ${view}。`,
      );
      await compassGeometry(`${view} · 收起指南针`);
      await toggleCompass(true, `${view} · 展开指南针`);
      await capture?.(`shell-compass-${view}`);
      await toggleCompass(false, `${view} · 再次收起指南针`);
    }
    await click(projectsRail);
    await waitFor(
      shellState(true, "projects", false),
      "指南针检查后未返回项目界面。",
    );
    await compassGeometry("跨模块返回 projects");

    await moveTo(sidebarToggle);
    await click(sidebarToggle);
    await sleep(230);
    await check(
      shellState(false, "projects", false),
      "收起后停留在侧栏按钮上不应立刻重新展开。",
    );
    await check(
      "document.querySelector('#secondary-sidebar').inert===true",
      "隐藏侧栏仍可进入键盘焦点。",
    );
    const expandedWorkspace = await evaluate<number>(
      "document.querySelector('.workspace').getBoundingClientRect().width",
    );
    await moveTo(projectsRail);
    await waitFor(
      shellState(false, "projects", true),
      "鼠标悬停当前一级入口未临时展开侧栏。",
    );
    await loseFocus();
    await waitFor(
      shellState(false, "projects", false),
      "失焦后临时侧栏未收起。",
    );
    await evaluate("window.dispatchEvent(new Event('focus'))");
    await moveTo(projectsRail, false, 2);
    await waitFor(
      shellState(false, "projects", true),
      "切回窗口后在同一入口内移动未恢复临时侧栏。",
    );
    await check(
      "document.querySelector('#secondary-sidebar').getAttribute('aria-hidden')!=='true'&&!document.querySelector('#secondary-sidebar').inert",
      "临时侧栏未恢复可访问性。",
    );
    await moveTo(settingsRail);
    await waitFor(
      "document.querySelector('.desktop').dataset.sidebarPeek==='open'&&document.querySelector('#secondary-sidebar .sidebar-heading h1')?.textContent==='设置'",
      "悬停其他入口未切换临时导航。",
    );
    await check(
      shellState(false, "projects", true),
      "临时导航改变了真实模块或持久侧栏状态。",
    );
    const afterPeek = await evaluate<number>(
      "document.querySelector('.workspace').getBoundingClientRect().width",
    );
    assert.ok(
      Math.abs(afterPeek - expandedWorkspace) < 1,
      "悬浮侧栏不应挤压工作区。",
    );
    await moveTo("#secondary-sidebar");
    await sleep(360);
    await check(
      shellState(false, "projects", true),
      "鼠标进入二级侧栏后不应自动收起。",
    );
    await capture?.("shell-peek-settings");
    await evaluate(
      `(()=>{const b=Array.from(document.querySelectorAll('#secondary-sidebar .sidebar-nav button')).find(e=>e.textContent.trim()==='AI 工具');if(!b)throw new Error('Missing AI tools navigation');b.focus();b.click()})()`,
    );
    await waitFor(
      "document.querySelector('.desktop').dataset.view==='settings'&&document.querySelector('.desktop').dataset.sidebar==='false'&&document.querySelector('.settings-header h1')?.textContent==='AI 工具'",
      "点击悬浮二级导航应打开对应真实页面，且不固定展开侧栏。",
    );
    await evaluate(
      `(()=>{const b=Array.from(document.querySelectorAll('#secondary-sidebar .sidebar-nav button')).find(e=>e.textContent.trim()==='通用');b.focus();b.click()})()`,
    );
    await moveTo(projectsRail);
    await click(projectsRail);
    await waitFor(
      shellState(false, "projects", true),
      "从悬浮导航返回主模块失败。",
    );
    // The explicit focus()/click() above is keyboard activation. Its focus must
    // remain usable until Escape; a fresh pointer hover then tests leave delay.
    await key("Escape");
    await waitFor(
      shellState(false, "projects", false),
      "键盘导航后 Esc 未收起临时侧栏。",
    );
    await moveTo(main, true);
    await moveTo(projectsRail);
    await waitFor(
      shellState(false, "projects", true),
      "鼠标未能重新打开临时侧栏。",
    );
    await moveTo(main, true);
    await waitFor(
      shellState(false, "projects", false),
      "离开临时导航后没有延迟收起。",
    );

    // Popup ownership is tested in the empty project group; no fixture project is needed.
    await moveTo(projectsRail);
    await waitFor(
      "document.querySelector('.desktop').dataset.sidebarPeek==='open'&&!!document.querySelector('.app-project-sidebar')",
      "项目临时侧栏未重新打开。",
    );
    await moveTo('.app-project-sidebar [aria-label="项目排序"]');
    await click('.app-project-sidebar [aria-label="项目排序"]');
    await waitFor(
      '!!document.querySelector(\'[data-sidebar-popup="true"][role="menu"]\')',
      "分组排序菜单未打开。",
    );
    await moveTo(main, true);
    await sleep(370);
    await check(
      shellState(false, "projects", true),
      "侧栏菜单仍打开时，临时侧栏不应误收起。",
    );
    await moveTo(settingsRail);
    await sleep(210);
    await check(
      "!!document.querySelector('.app-project-sidebar')&&!!document.querySelector('[data-sidebar-popup=\"true\"]')",
      "另一入口的悬停覆盖了尚未关闭的侧栏菜单。",
    );
    await key("Escape");
    await waitFor(
      "!document.querySelector('[data-sidebar-popup=\"true\"]')",
      "Esc 没有关闭当前菜单。",
    );
    await check(
      shellState(false, "projects", true),
      "关闭菜单的同一个 Esc 不应同时关闭临时侧栏。",
    );
    await moveTo(main, true);
    await waitFor(
      shellState(false, "projects", false),
      "菜单关闭后，离开侧栏仍无法收起。",
    );

    for (const entry of capabilityEntries) {
      const rail = `.activity-rail [data-sidebar-view="${entry.id}"]`;
      await key("ArrowRight", rail);
      await waitFor(
        `document.querySelector('.desktop').dataset.sidebarPeek==='open'&&document.querySelector('#secondary-sidebar .sidebar-heading h1')?.textContent===${JSON.stringify(entry.title)}&&document.querySelector('#secondary-sidebar')?.contains(document.activeElement)`,
        `${entry.title} 方向键没有展开并聚焦能力分类。`,
      );
      await check(
        shellState(false, "projects", true),
        "键盘查看临时导航改变了主模块。",
      );
      await check(
        `document.querySelectorAll('#secondary-sidebar button[data-capability-filter]').length===${capabilityCategories(entry.id).length}&&document.querySelector('.activity-rail [aria-current="page"]')?.getAttribute('aria-label')==='SelfMe'&&document.querySelectorAll('.activity-rail [aria-expanded="true"]').length===1&&document.querySelector(${JSON.stringify(rail)})?.getAttribute('aria-expanded')==='true'`,
        `${entry.title} 应显示按用途组织的能力分类，但临时侧栏不能改变当前入口。`,
      );
      await key("Escape");
      await waitFor(
        shellState(false, "projects", false),
        "Esc 没有关闭键盘临时导航。",
      );
      await check(
        `document.activeElement===document.querySelector(${JSON.stringify(rail)})`,
        "临时导航收起后没有恢复对应一级入口焦点。",
      );
    }

    await click(settingsRail);
    await waitFor(
      shellState(false, "settings", true),
      "点击一级入口应切换主模块，同时保留收起状态。",
    );
    await moveTo(sidebarToggle);
    await click(sidebarToggle);
    await waitFor(
      shellState(true, "settings", false),
      "侧栏按钮未将临时导航固定展开。",
    );
    await click(projectsRail);
    await waitFor(shellState(true, "projects", false), "切回项目模块失败。");

    // Empty preview remains a real product surface; it is not populated with invented artifacts.
    await moveTo(sidebarToggle);
    await click(sidebarToggle);
    await moveTo(main, true);
    await waitFor(
      shellState(false, "projects", false),
      "预览检查前未恢复收起侧栏。",
    );
    await moveTo(".preview-toggle");
    await click(".preview-toggle");
    await waitFor(
      "document.querySelector('.preview-slot')?.hidden===false&&!!document.querySelector('#preview-panel').getClientRects().length",
      "空预览没有打开。",
    );
    await check(
      "document.querySelector('.desktop').dataset.sidebar==='false'",
      "打开预览意外展开了侧栏。",
    );
    await capture?.("shell-preview-collapsed");
    await click(`${preview} [aria-label="收起预览"]`);
    await waitFor(
      "document.querySelector('.preview-slot')?.hidden===true&&document.activeElement===document.querySelector('.preview-toggle')",
      "预览收起按钮未关闭面板并返回入口焦点。",
    );
    await click(".preview-toggle");
    await key("Escape", `${preview} [aria-label="收起预览"]`);
    await waitFor(
      "document.querySelector('.preview-slot')?.hidden===true&&document.activeElement===document.querySelector('.preview-toggle')",
      "预览 Esc 未关闭面板并返回入口焦点。",
    );
    await click(".preview-toggle");
    await click(`${preview} [aria-label="放大"]`);
    await waitFor(
      "document.querySelector('#preview-panel').dataset.maximized==='true'",
      "预览未放大。",
    );
    await key("Escape", `${preview} [aria-label="收起预览"]`);
    await waitFor(
      "document.querySelector('#preview-panel').dataset.maximized==='false'&&document.querySelector('.preview-slot').hidden===false",
      "放大预览的第一个 Esc 应只恢复大小。",
    );
    await key("Escape", `${preview} [aria-label="收起预览"]`);
    await waitFor(
      "document.querySelector('.preview-slot').hidden===true&&document.activeElement===document.querySelector('.preview-toggle')",
      "恢复大小后无法继续用 Esc 收起预览。",
    );

    await key("k", ".composer textarea", { metaKey: true });
    await waitFor(
      "!!document.querySelector('.selfme-search-dialog[open]')",
      "全局搜索快捷键未打开搜索。",
    );
    await key("Escape");
    await waitFor(
      "!document.querySelector('.selfme-search-dialog[open]')",
      "全局搜索未响应 Esc。",
    );
    assert.deepEqual(
      await counts(),
      before,
      "壳层、预览或搜索操作不应创建项目、对话或执行任务。",
    );
    passed = true;
  } catch (error) {
    const diagnostic = await evaluate(
      `(()=>({focused:document.hasFocus(),visibility:document.visibilityState,shell:{...document.querySelector('.desktop')?.dataset},hoveredRail:document.querySelector('.activity-rail [data-sidebar-view]:hover')?.getAttribute('data-sidebar-view')??null,hoveredToggle:!!document.querySelector('.sidebar-toggle:hover'),openDialogs:document.querySelectorAll('dialog[open],[role="dialog"][aria-modal="true"]').length}))()`,
    ).catch(() => null);
    console.error(JSON.stringify({ phase: "shell-ui-failure", diagnostic }));
    await capture?.("shell-failure").catch(() => undefined);
    throw error;
  } finally {
    // Keep the following organization check independent of shell test navigation and focus.
    const cleanup = async () => {
      await evaluate(
        `(()=>{document.getElementById(${JSON.stringify(titleProbeId)})?.remove();const compass=document.querySelector('#principle-toggle');if(compass?.getAttribute('aria-expanded')==='true')compass.click()})()`,
      );
      await evaluate(
        "(()=>{document.querySelector('.global-search-close')?.click();document.querySelector('.activity-rail [data-sidebar-view=\"projects\"]')?.click()})()",
      );
      await paint();
      await evaluate(
        "(()=>{const root=document.querySelector('.desktop');if(root?.dataset.sidebar==='false')document.querySelector('.sidebar-toggle')?.click();document.querySelector('.selfme-preview-panel [aria-label=\"收起预览\"]')?.click()})()",
      );
      await paint();
      await moveTo(main, true);
      if (passed)
        await waitFor(
          "(()=>{const s=document.querySelector('.desktop');return s?.dataset.view==='projects'&&s.dataset.sidebar==='true'&&s.dataset.sidebarPeek==='closed'&&document.querySelector('.preview-slot')?.hidden===true&&document.querySelector('#principle-toggle')?.getAttribute('aria-expanded')==='false'&&document.querySelector('#principle-content')?.hidden===true&&!document.querySelector('dialog[open]')&&!document.querySelector('[data-sidebar-popup=\"true\"]')})()",
          "壳层检查没有恢复后续测试的初始状态。",
        );
    };
    if (passed) await cleanup();
    else await cleanup().catch(() => undefined);
  }
  return {
    compassCenter: true,
    compassCollision: true,
    hoverPeek: true,
    keyboardPeek: true,
    popupOwnership: true,
    previewFocus: true,
    globalSearch: true,
    noModelTasks: true,
  };
}
