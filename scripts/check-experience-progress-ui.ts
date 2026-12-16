import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { BrowserWindow } from "electron";
import type {
  CommandResult,
  RendererCommand,
  Snapshot,
} from "../packages/contracts/src/contracts.ts";

/** Uses the owned protocol fixture and a real, deliberately slow read-only
 * Node operation. It never starts a model or accesses the user's app data. */
export async function checkExperienceProgressUI({
  window,
  evaluate,
  command,
  snapshot,
  wait,
  settle,
  checked,
  projectId,
  experienceRunId,
}: {
  window: BrowserWindow;
  evaluate: <T>(code: string) => Promise<T>;
  command: (command: RendererCommand) => Promise<CommandResult>;
  snapshot: () => Promise<Snapshot>;
  wait: (code: string) => Promise<void>;
  settle: () => Promise<void>;
  checked: (label: string) => void;
  projectId: string;
  experienceRunId: string;
}) {
  const original = await snapshot(),
    p = original.projects.find((p) => p.id === projectId)!;
  assert.ok(p.evolution);
  await command({
    type: "evolution.control",
    projectId,
    expectedRevision: p.evolution.revision,
    action: "disable",
    commandId: randomUUID(),
  });
  const fixture = path.join(p.path, "experience-fixture.json"),
    configuration = JSON.parse(await readFile(fixture, "utf8"));
  await writeFile(
    fixture,
    JSON.stringify({ ...configuration, scenario: "progress-probe" }),
  );
  const sourceId = original.runs.find((r) => r.id === experienceRunId)!
    .experience!.targetRunId;
  const source = original.runs.find((r) => r.id === sourceId)!;
  const result = await command({
    type: "experience.start",
    runId: source.id,
    artifactId: source.artifacts!.find((a) =>
      ["preview", "web"].includes(a.kind),
    )!.id,
    mode: "confirm",
    commandId: randomUUID(),
  });
  const runId = result.runId!,
    scope = `[data-experience-run="${runId}"]`,
    selector = JSON.stringify;
  await wait(
    `!!document.querySelector(${selector(scope + ' .experience-progress .experience-check[aria-current="step"]')})`,
  );
  assert.equal(
    await evaluate(
      `document.querySelector(${selector(scope + " .experience-progress")}).open`,
    ),
    true,
  );
  await evaluate(
    `document.querySelector(${selector(scope + " .experience-progress > summary")}).click()`,
  );
  await settle();
  assert.equal(
    await evaluate(
      `document.querySelector(${selector(scope + " .experience-progress")}).open`,
    ),
    false,
  );
  await evaluate(
    `document.querySelector(${selector(scope + " .experience-progress > summary")}).click()`,
  );
  await evaluate(
    `[...document.querySelectorAll(${selector(scope + " .experience-actions button")})].find(b=>b.textContent==='暂停').click()`,
  );
  await wait(
    `document.querySelector(${selector(scope)})?.dataset.experienceStatus==='paused'`,
  );
  assert.equal(
    await evaluate(
      `document.querySelectorAll(${selector(scope + " .ui-spinner")}).length`,
    ),
    0,
  );
  assert.match(
    await evaluate<string>(
      `document.querySelector(${selector(scope + " .experience-progress")}).textContent`,
    ),
    /已暂停/,
  );
  checked(
    "actual in-progress events open the inspection process; manual collapse is respected and pause removes every live spinner",
  );
  for (const theme of ["dark", "light"])
    for (const width of [1360, 960]) {
      window.setSize(width, 900);
      await evaluate(
        `document.documentElement.dataset.theme=${JSON.stringify(theme)};document.querySelector(${selector(scope + " .experience-progress")}).scrollIntoView({block:'center'})`,
      );
      await settle();
      const geometry = await evaluate<{ fits: boolean; visible: boolean }>(
        `(()=>{const p=document.querySelector(${selector(scope + " .experience-progress")}),r=p.getBoundingClientRect();return {fits:p.scrollWidth<=p.clientWidth+1&&[...p.querySelectorAll('.experience-check')].every(e=>e.scrollWidth<=e.clientWidth+1),visible:r.left>=0&&r.right<=innerWidth}})()`,
      );
      assert.ok(
        geometry.fits && geometry.visible,
        `${theme}/${width}: ${JSON.stringify(geometry)}`,
      );
      if (process.env.SELFME_REVIEW_DIR) {
        await mkdir(process.env.SELFME_REVIEW_DIR, { recursive: true });
        await writeFile(
          path.join(
            process.env.SELFME_REVIEW_DIR,
            `inspection-${theme}-${width}.png`,
          ),
          (await window.webContents.capturePage()).toPNG(),
        );
      }
    }
  const paused = (await snapshot()).runs.find((r) => r.id === runId)!;
  await command({
    type: "experience.resume",
    runId,
    expectedRevision: paused.experience!.revision,
    commandId: randomUUID(),
  });
  await wait(
    `(async()=>{const s=await window.selfme.send({type:'snapshot'}),r=s.value.snapshot.runs.find(r=>r.id===${JSON.stringify(runId)});return ['review','completed'].includes(r.experience.status)})()`,
  );
  await wait(
    `document.querySelectorAll(${selector(scope + " .ui-spinner")}).length===0&&[...document.querySelectorAll(${selector(scope)})].some(e=>['review','completed'].includes(e.dataset.experienceStatus))`,
  );
  const after = await snapshot(),
    completed = after.runs.find((r) => r.id === runId)!;
  assert.equal(
    after.projects.find((p) => p.id === projectId)!.evolution!.enabled,
    false,
  );
  assert.equal(completed.conversationId, source.conversationId);
  assert.ok(completed.experience!.checks.length);
  assert.equal(
    await evaluate(
      `document.querySelectorAll(${selector(scope + " .ui-spinner")}).length`,
    ),
    0,
  );
  assert.equal(
    await evaluate(
      `[...document.querySelectorAll(${selector(scope + " .experience-details")})].at(-1)?.open`,
    ),
    false,
  );
  checked(
    "continuing reconnects the original experience, keeps a disabled arrangement off, and completed checks collapse without stale animation in both themes and widths",
  );
}
