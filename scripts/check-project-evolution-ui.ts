import assert from "node:assert/strict";
import type { BrowserWindow } from "electron";
import { checkExperienceProgressUI } from "./check-experience-progress-ui.ts";
import type {
  CommandResult,
  RendererCommand,
  Snapshot,
} from "../packages/contracts/src/contracts.ts";

/** Runs against the compiled renderer and real preload/core in the owned desktop smoke window. */
export async function checkProjectEvolutionUI({
  window,
  evaluate,
  command,
  snapshot,
  click,
  wait,
  settle,
  checked,
  projectId,
  conversationId,
  experienceRunId,
}: {
  window: BrowserWindow;
  evaluate: <T>(code: string) => Promise<T>;
  command: (command: RendererCommand) => Promise<CommandResult>;
  snapshot: () => Promise<Snapshot>;
  click: (selector: string) => Promise<unknown>;
  wait: (code: string) => Promise<void>;
  settle: () => Promise<void>;
  checked: (label: string) => void;
  projectId: string;
  conversationId: string;
  experienceRunId: string;
}) {
  const selector = (s: string) => JSON.stringify(s),
    button = (scope: string, text: string) =>
      `[...document.querySelectorAll(${selector(scope + " button")})].find(b=>b.textContent.trim()===${JSON.stringify(text)})`;
  const press = (scope: string, text: string) =>
    evaluate(`${button(scope, text)}.click()`);
  const policy = async () =>
    (await snapshot()).projects.find((p) => p.id === projectId)!.evolution!;
  const before = await snapshot(),
    thread = before.conversations.find(
      (c) => c.id === conversationId,
    )!.threadId;
  await click(
    `button[aria-label="${before.projects.find((p) => p.id === projectId)!.name}的项目操作"]`,
  );
  await wait(`${button(".app-sidebar-menu", "持续改进")}!=null`);
  await press(".app-sidebar-menu", "持续改进");
  await wait("!!document.querySelector('#project-evolution-dialog[open]')");
  await press("#project-evolution-dialog", "取消");
  assert.equal(await policy(), undefined);
  await wait("!!document.querySelector('.evolution-offer')");
  await press(".evolution-offer", "设置持续改进");
  await wait("!!document.querySelector('#project-evolution-dialog[open]')");
  assert.equal(await policy(), undefined);
  await press("#project-evolution-dialog", "开启持续改进");
  await wait(
    "!!document.querySelector('#project-evolution-status[data-status=review]')",
  );
  assert.equal((await policy()).runId, experienceRunId);
  assert.ok(!(await evaluate("!!document.querySelector('.evolution-offer')")));
  assert.equal(
    (await snapshot()).runs.find((r) => r.id === experienceRunId)!.experience!
      .mode,
    "confirm",
  );
  checked(
    "the conversation offer and project menu open the same settings; explicit confirmation adopts the existing review",
  );
  await click("#project-evolution-status");
  await wait("!!document.querySelector('#project-evolution-dialog[open]')");
  await click("#project-evolution-dialog input[value=automatic]");
  await press("#project-evolution-dialog", "保存设置");
  await wait("!document.querySelector('#project-evolution-dialog')");
  assert.equal((await policy()).mode, "automatic");
  assert.equal(
    (await snapshot()).runs.find((r) => r.id === experienceRunId)!.experience!
      .authorization,
    undefined,
  );
  const rows = `[data-experience-run="${experienceRunId}"] .experience-finding-select`;
  await evaluate(
    `[...document.querySelectorAll(${selector(rows)})].at(-1).click()`,
  );
  await settle();
  const actions = `[data-experience-run="${experienceRunId}"] .experience-actions`;
  await wait(`${button(actions, "处理所选 1 项并复验")}!=null`);
  await press(actions, "处理所选 1 项并复验");
  await wait(
    "!!document.querySelector('#project-evolution-status[data-status=waiting]')",
  );
  const partial = (await snapshot()).runs.find(
    (r) => r.id === experienceRunId,
  )!.experience!;
  assert.equal(
    partial.findings.filter(
      (f) => f.kind === "reproduced" && f.status === "resolved",
    ).length,
    1,
  );
  assert.equal(
    partial.findings.filter(
      (f) => f.kind === "reproduced" && f.status === "open",
    ).length,
    1,
  );
  checked(
    "changing future mode leaves the current selection intact, repairs only the selected issue and preserves the unselected finding",
  );
  const draft = await evaluate<string>(
    'document.querySelector(".composer textarea").value',
  );
  const defer = `[data-experience-run="${experienceRunId}"] .discovery-proposal-actions`;
  await press(defer, "暂时不做");
  await wait(
    `document.querySelector(${selector(defer)})?.textContent.includes('已决定先不做')`,
  );
  await click("#project-evolution-status");
  await wait("!!document.querySelector('#project-evolution-dialog[open]')");
  await press("#project-evolution-dialog", "暂停");
  await wait(
    "!!document.querySelector('#project-evolution-status[data-status=paused]')",
  );
  const cycles = (await policy()).cycles;
  await click("#project-evolution-status");
  await press("#project-evolution-dialog", "继续");
  await wait(
    "!!document.querySelector('#project-evolution-status[data-status=waiting]')",
  );
  assert.equal((await policy()).cycles, cycles);
  checked(
    "deferring a suggestion keeps its decision, and pausing/resuming a quiet project does not create another task",
  );
  await press(".evolution-receipt", "检查一次");
  await wait(
    `(async()=>{const r=await window.selfme.send({type:'snapshot'}),e=r.value.snapshot.projects.find(p=>p.id===${JSON.stringify(projectId)}).evolution;return e.cycles>${cycles}&&e.status==='waiting';})()`,
  );
  const e = await policy();
  const current = (await snapshot()).runs.find((r) => r.id === e.runId)!;
  assert.equal(current.evolution?.kind, "cycle");
  assert.equal(current.inputs.length, 0);
  const roundText = await evaluate<string>(
    `document.getElementById(${JSON.stringify("evolution-round-" + current.id)})?.textContent ?? ""`,
  );
  assert.match(roundText, /持续改进 · 第 1 轮/);
  assert.match(roundText, /你发起了检查/);
  assert.match(roundText, /自动改进/);
  await wait(
    "!![...document.querySelectorAll('.evolution-outcome')].find(row=>row.textContent.includes('已修复并复验 1 项'))",
  );
  assert.equal(
    current
      .experience!.findings.filter((f) => f.kind === "reproduced")
      .every((f) => f.status === "resolved"),
    true,
  );
  assert.equal(
    (await snapshot()).conversations.find((c) => c.id === conversationId)!
      .threadId,
    thread,
  );
  assert.equal(
    await evaluate('document.querySelector(".composer textarea").value'),
    draft,
  );
  checked(
    "the next automatic cycle uses real IPC and prior authorization without a synthetic user message, preserving the original native session and draft",
  );
  for (const theme of ["light", "dark"]) {
    await evaluate(
      `document.documentElement.dataset.theme=${JSON.stringify(theme)}`,
    );
    for (const width of [1360, 960]) {
      window.setSize(width, 900);
      await click("#project-evolution-status");
      await wait("!!document.querySelector('#project-evolution-dialog[open]')");
      await settle();
      const dimensions = await evaluate<{
        width: number;
        fits: boolean;
        selected: number;
      }>(
        "(()=>{const d=document.querySelector('#project-evolution-dialog');return {width:d.getBoundingClientRect().width,fits:d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().bottom<=innerHeight+1,selected:d.querySelectorAll('input:checked').length}})()",
      );
      assert.equal(dimensions.width, 480);
      assert.ok(dimensions.fits);
      assert.equal(dimensions.selected, 1);
      await click('#project-evolution-dialog button[aria-label="关闭窗口"]');
    }
  }
  checked(
    "canonical 480px management dialog, radio states and footer fit both themes and 1360/960px native windows",
  );
  window.setSize(1360, 900);
  await evaluate("document.documentElement.dataset.theme='dark'");
  await checkExperienceProgressUI({
    window,
    evaluate,
    command,
    snapshot,
    wait,
    settle,
    checked,
    projectId,
    experienceRunId,
  });
  // The progress check leaves only completed records in this owned window.
}
