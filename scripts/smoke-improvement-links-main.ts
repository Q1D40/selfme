import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { app, BrowserWindow } from "electron";
import { checkProjectEvolutionUI } from "./check-project-evolution-ui.ts";
import type {
  CommandResult,
  RendererCommand,
  Snapshot,
} from "../packages/contracts/src/contracts.ts";

const directory = process.env.SELFME_LINKAGE_REVIEW_DATA!,
  root = process.env.SELFME_LINKAGE_APP_ROOT!;
assert.ok(directory && root, "This check requires its owned isolated runner.");
const fixture = JSON.parse(
  readFileSync(path.join(directory, "fixture.json"), "utf8"),
) as {
  projectId: string;
  conversationId: string;
  runId: string;
  findingId: string;
  suggestionId: string;
  attachment: string;
};
let window: BrowserWindow;
const checks: string[] = [];
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = async <T>(code: string): Promise<T> => {
  try {
    return await window.webContents.executeJavaScript(code);
  } catch (error) {
    throw new Error(`UI check failed: ${code}`, { cause: error });
  }
};
const checked = (label: string) => {
  checks.push(label);
  console.log(JSON.stringify({ check: label }));
};
async function settle() {
  await evaluate(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
  );
  await delay(35);
}
async function reload() {
  await new Promise<void>((resolve) => {
    window.webContents.once("did-finish-load", () => resolve());
    window.webContents.reload();
  });
}
async function wait(code: string) {
  const deadline = Date.now() + 10000;
  while (!(await evaluate<boolean>(code))) {
    assert.ok(Date.now() < deadline, "Timed out: " + code);
    await delay(20);
  }
  await settle();
}
async function command(command: RendererCommand): Promise<CommandResult> {
  const reply = await evaluate<{
    ok: boolean;
    value: CommandResult;
    error?: string;
  }>(`window.selfme.send(${JSON.stringify(command)})`);
  assert.ok(reply.ok, reply.error ?? "IPC command failed");
  return reply.value;
}
async function snapshot(): Promise<Snapshot> {
  return (await command({ type: "snapshot" })).snapshot;
}
const findingSelector = `[data-experience-run="${fixture.runId}"] [data-finding-id="${fixture.findingId}"]`;
const featureSelector =
  findingSelector + ' [data-experience-feature="search-reset"]';
const suggestionSelector = `[data-experience-run="${fixture.runId}"] [data-finding-id="${fixture.suggestionId}"]`;
const click = (selector: string) =>
  evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const latest = (selector: string) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].at(-1)`;
async function discussion() {
  await evaluate(
    `(()=>{const row=${latest(suggestionSelector)};[...row.querySelectorAll('button')].find(button=>button.textContent.includes('讨论建议')).click()})()`,
  );
  await settle();
}

async function checkNative() {
  await wait("!!window.selfme && !!document.querySelector('main.workspace')");
  await evaluate(
    `(()=>{localStorage.setItem('selfme-app-project',${JSON.stringify(JSON.stringify(fixture.projectId))});localStorage.setItem('selfme-app-conversation',${JSON.stringify(JSON.stringify(fixture.conversationId))});localStorage.setItem('selfme-app-new-conversation','false');localStorage.setItem('selfme-app-theme','"light"');localStorage.setItem('selfme-app-drafts',${JSON.stringify(JSON.stringify({ ["conversation:" + fixture.conversationId]: { text: "保留这段没有发出的想法。", attachments: [fixture.attachment] } }))});})()`,
  );
  await reload();
  await wait(`!!document.querySelector(${JSON.stringify(featureSelector)})`);
  const before = await snapshot();
  assert.equal(
    before.runs.find((run) => run.id === fixture.runId)?.experience?.status,
    "review",
  );
  checked(
    "production renderer, preload and core restore the existing real finding ledger without another task",
  );
  await evaluate(
    `(()=>{const link=${latest(featureSelector)};link.scrollIntoView({block:'center'});link.focus({preventScroll:true});})()`,
  );
  await settle();
  const position = await evaluate<number>(
    `(${latest(findingSelector)}).getBoundingClientRect().top`,
  );
  await evaluate(`(${latest(featureSelector)}).click()`);
  await wait(
    "!!document.getElementById('product-outline-workspace') && !document.getElementById('product-outline-workspace').hidden && !!document.getElementById('product-outline-back')",
  );
  const back = await evaluate<{ width: number; height: number; icon: number }>(
    "(()=>{const b=document.getElementById('product-outline-back');return{width:b.getBoundingClientRect().width,height:b.getBoundingClientRect().height,icon:b.querySelector('svg').getBoundingClientRect().width}})()",
  );
  assert.deepEqual(back, { width: 28, height: 28, icon: 16 });
  assert.equal(
    await evaluate(
      "document.querySelector('[data-feature-outline-id=\"search-reset\"]').open",
    ),
    true,
  );
  assert.match(
    await evaluate<string>(
      "document.querySelector('[data-feature-outline-id=\"search-reset\"]').textContent",
    ),
    /相关发现/,
  );
  // Simulate a late streamed expansion above the reader while the conversation
  // is hidden. This is a geometry probe, never a claim of new model output.
  await evaluate(
    `(()=>{const row=${latest(findingSelector)},block=document.createElement('div');block.id='late-stream-geometry-probe';block.style.height='260px';row.parentElement.prepend(block);})()`,
  );
  await click("#product-outline-back");
  await wait(
    "!document.getElementById('product-outline-workspace') || document.getElementById('product-outline-workspace').hidden",
  );
  const returned = await evaluate<{
    top: number;
    draft: string;
    attachment: boolean;
    focus: boolean;
  }>(
    `({top:(${latest(findingSelector)}).getBoundingClientRect().top,draft:document.querySelector('.composer textarea').value,attachment:!!document.querySelector('.composer-attachment'),focus:document.activeElement===${latest(featureSelector)}})`,
  );
  assert.ok(
    Math.abs(returned.top - position) < 1,
    JSON.stringify({ position, returned }),
  );
  assert.equal(returned.draft, "保留这段没有发出的想法。");
  assert.ok(returned.attachment && returned.focus);
  checked(
    "conversation return uses canonical 28px control and preserves finding position, focus, draft and attachment through background geometry changes",
  );
  await click(`[data-project-outline="${fixture.projectId}"]`);
  await wait(
    "!!document.getElementById('product-outline-workspace') && !document.getElementById('product-outline-workspace').hidden",
  );
  assert.equal(
    await evaluate("!!document.getElementById('product-outline-back')"),
    false,
  );
  const projectDisclosure = '[data-outline-disclosure="findings:$project"]';
  await click(projectDisclosure + " > summary");
  await settle();
  assert.match(
    await evaluate<string>(
      `document.querySelector(${JSON.stringify(projectDisclosure)}).textContent`,
    ),
    /可考虑增加标签筛选/,
  );
  assert.equal(
    await evaluate<number>(
      "document.querySelectorAll('[data-feature-outline-id]').length",
    ),
    2,
  );
  checked(
    "direct project entry has no back button and an unmapped suggestion never becomes an implemented capability",
  );
  const related =
    '[data-feature-outline-id="search-reset"] [data-outline-disclosure="findings:search-reset"]';
  await click(related + " > summary");
  await settle();
  await evaluate(
    `[...document.querySelector(${JSON.stringify(related)}).querySelectorAll('button')].find(button=>button.textContent.includes('查看发现')).click()`,
  );
  await wait(
    "!document.getElementById('product-outline-workspace') || document.getElementById('product-outline-workspace').hidden",
  );
  assert.equal(
    await evaluate(
      `(${latest(findingSelector)}).classList.contains('source-message-hit')`,
    ),
    true,
  );
  checked(
    "outline finding opens and highlights the retained original conversation record",
  );
  await discussion();
  assert.equal(
    await evaluate<string>(
      "document.querySelector('.composer textarea').value",
    ),
    "保留这段没有发出的想法。",
  );
  assert.equal(
    await evaluate("!!document.querySelector('.composer-attachment')"),
    true,
  );
  assert.match(
    await evaluate<string>(
      "document.querySelector('.product-outline-context-label').textContent",
    ),
    /讨论.*标签筛选/,
  );
  const after = await snapshot();
  assert.equal(after.runs.length, before.runs.length);
  assert.deepEqual(
    after.runs.find((run) => run.id === fixture.runId)?.experience,
    before.runs.find((run) => run.id === fixture.runId)?.experience,
  );
  checked(
    "discussing a suggestion retains a populated draft, attaches context and never sends, repairs or consumes the original review",
  );
  await evaluate(
    `localStorage.setItem('selfme-app-drafts',JSON.stringify({['conversation:'+${JSON.stringify(fixture.conversationId)}]:{text:'',attachments:[${JSON.stringify(fixture.attachment)}]}}))`,
  );
  await reload();
  await wait(`!!document.querySelector(${JSON.stringify(featureSelector)})`);
  await discussion();
  assert.match(
    await evaluate<string>(
      "document.querySelector('.composer textarea').value",
    ),
    /讨论.*标签筛选.*暂不修改文件/,
  );
  assert.equal(
    await evaluate("!!document.querySelector('.composer-attachment')"),
    true,
  );
  assert.equal((await snapshot()).runs.length, before.runs.length);
  checked(
    "an empty draft receives an editable discussion prompt without auto-send, while attachment-only content survives",
  );
  for (const theme of ["light", "dark"]) {
    await evaluate(
      `document.documentElement.dataset.theme=${JSON.stringify(theme)}`,
    );
    for (const width of [1360, 960]) {
      window.setSize(width, 900);
      await settle();
      await evaluate(
        `(${latest(featureSelector)}).scrollIntoView({block:'center'})`,
      );
      await settle();
      await evaluate(`(${latest(featureSelector)}).click()`);
      await wait("!!document.getElementById('product-outline-back')");
      const fits = await evaluate<boolean>(
        "(()=>{const panel=document.querySelector('.product-outline-workspace');return panel.scrollWidth<=panel.clientWidth+1 && document.getElementById('product-outline-back').getBoundingClientRect().width===28})()",
      );
      assert.ok(fits, `${theme}/${width}`);
      await click("#product-outline-back");
      await settle();
    }
  }
  checked(
    "shared outline and return control fit light/dark themes and 1360/960px native windows",
  );
  window.setSize(1360, 900);
  await evaluate("document.documentElement.dataset.theme='light'");
  await evaluate(
    `(${latest(featureSelector)}).scrollIntoView({block:'center'})`,
  );
  await settle();
  await checkProjectEvolutionUI({
    window,
    evaluate,
    command,
    snapshot,
    click,
    wait,
    settle,
    checked,
    projectId: fixture.projectId,
    conversationId: fixture.conversationId,
    experienceRunId: fixture.runId,
  });
  const opportunityDirectory = path.join(directory, "opportunity-project");
  await mkdir(opportunityDirectory);
  const projectId = (
    await command({
      type: "project.create",
      name: "Opportunity Review",
      directories: [opportunityDirectory],
      commandId: randomUUID(),
    })
  ).projectId!;
  const created = await command({
    type: "conversation.start",
    projectId,
    text: "experience-ui opportunities 我想分享筛选后的记录，每次都得手工删掉其他笔记。",
    commandId: randomUUID(),
  });
  const nativeRun = (id: string, condition: string) =>
    `(async()=>{const r=await window.selfme.send({type:'snapshot'});const run=r.value.snapshot.runs.find(x=>x.id===${JSON.stringify(id)});return !!(${condition});})()`;
  await wait(nativeRun(created.runId!, "run?.status==='completed'"));
  const conversationId = (await snapshot()).runs.find(
    (run) => run.id === created.runId,
  )!.conversationId!;
  await command({
    type: "evolution.configure",
    projectId,
    conversationId,
    mode: "automatic",
    commandId: randomUUID(),
  });
  await evaluate(
    `localStorage.setItem('selfme-app-project',${JSON.stringify(JSON.stringify(projectId))});localStorage.setItem('selfme-app-conversation',${JSON.stringify(JSON.stringify(conversationId))});`,
  );
  await reload();
  const recommendation = '.experience-finding[data-highlighted="true"]';
  await wait(
    `document.querySelector(${JSON.stringify(recommendation)})?.textContent.includes("单独导出当前筛选结果")`,
  );
  const beforeAdoption = await snapshot();
  const cycle = beforeAdoption.runs.find(
    (run) =>
      run.id ===
      beforeAdoption.projects.find((p) => p.id === projectId)!.evolution!.runId,
  )!;
  assert.equal(
    cycle.experience!.findings.find(
      (f) => f.id === cycle.experience!.recommendedOpportunityId,
    )?.status,
    "candidate",
  );
  assert.doesNotMatch(
    readFileSync(path.join(opportunityDirectory, "export.mjs"), "utf8"),
    /exportFilteredNotes/,
  );
  await click(`${recommendation} summary`);
  await evaluate(
    `[...document.querySelectorAll(${JSON.stringify(recommendation + " button")})].find(b=>b.textContent.trim()==="查看原消息").click()`,
  );
  await wait(
    `document.querySelector(".source-message-hit")?.textContent.includes("手工删掉其他笔记")`,
  );
  await evaluate(
    `[...document.querySelectorAll(${JSON.stringify(recommendation + " button")})].find(b=>b.textContent.trim()==="实施并复验").click()`,
  );
  await wait(
    nativeRun(
      cycle.id,
      'run?.experience?.checks?.some(c=>c.purpose==="regression"&&c.status==="passed")',
    ),
  );
  await wait(
    `[...document.querySelectorAll(".evolution-outcome")].some(row=>row.textContent.includes("已实施并复验 1 项"))`,
  );
  assert.match(
    readFileSync(path.join(opportunityDirectory, "export.mjs"), "utf8"),
    /exportFilteredNotes/,
  );
  checked(
    "native renderer uses a source-backed recommendation, explicit adoption through preload, and separate outcome and regression checks",
  );
  console.log(
    JSON.stringify({
      improvementLinks: true,
      checks,
      isolatedData: true,
      modelTasksStarted: 0,
    }),
  );
  await writeFile(
    path.join(directory, "verified.json"),
    JSON.stringify({ improvementLinks: true, checks }),
  );
  if (process.env.SELFME_LINKAGE_HOLD === "1") {
    console.log(JSON.stringify({ nativeReviewReady: true, directory }));
    while (!existsSync(path.join(directory, "finish"))) await delay(250);
  }
}

app.once("browser-window-created", (_event, value) => {
  window = value;
  window.webContents.setBackgroundThrottling(false);
  window.webContents.once("did-finish-load", () => {
    void checkNative()
      .catch(async (error) => {
        console.error(error);
        const state = await snapshot().catch(() => null);
        if (state)
          console.error(
            JSON.stringify({
              projects: state.projects.map((p) => ({
                id: p.id,
                evolution: p.evolution,
              })),
              runs: state.runs.slice(0, 5).map((r) => ({
                id: r.id,
                status: r.status,
                error: r.error,
                summary: r.summary,
                messages: r.items
                  .filter((i) => i.type === "agentMessage")
                  .slice(-3)
                  .map((i) => i.text),
                experience: r.experience && {
                  status: r.experience.status,
                  phase: r.experience.phase,
                  failure: r.experience.failure,
                },
              })),
            }),
          );
        process.exitCode = 1;
      })
      .finally(() => app.quit());
  });
});
createRequire(path.join(root, "package.json"))(
  path.join(root, "dist/desktop/main.cjs"),
);
