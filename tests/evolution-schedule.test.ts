import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { Store } from "../packages/engine/src/store.ts";
import { ProjectEvolutionService } from "../packages/engine/src/project-evolution.ts";
test("weekly due periods coalesce once without replaying missed intervals or overriding pause", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "selfme-weekly-test-")),
    root = path.join(dir, "project");
  await mkdir(root);
  const store = new Store(path.join(dir, "state.sqlite"));
  let clock = Date.now(),
    starts = 0;
  try {
    const id = randomUUID(),
      createdAt = new Date(clock).toISOString();
    store.putProject({
      id,
      name: "Reading",
      path: root,
      directories: [root],
      createdAt,
    });
    const service = new ProjectEvolutionService(
      store,
      {
        start: async () => {
          starts++;
          return "not-started";
        },
        pause: async () => {},
        resume: async () => {},
        wake: () => {},
        publish: () => {},
        busy: () => false,
      },
      () => clock,
    );
    await service.command(
      {
        type: "evolution.configure",
        projectId: id,
        mode: "confirm",
        periodic: true,
        commandId: randomUUID(),
      },
      "initial",
    );
    let p = store.project(id);
    assert.equal(p.evolution!.schedule!.enabled, true);
    p.evolution!.status = "waiting";
    delete p.evolution!.nextTrigger;
    p.evolution!.runSignal = p.evolution!.signalRevision;
    store.putProject(p);
    const initial = p.evolution!.signalRevision;
    clock += 60 * 86400000;
    await service.observe(id);
    p = store.project(id);
    assert.equal(p.evolution!.signalRevision, initial + 1);
    assert.equal(p.evolution!.nextTrigger, "schedule");
    assert.equal(p.evolution!.status, "queued");
    assert.equal(starts, 0);
    assert.ok(Date.parse(p.evolution!.schedule!.nextAt) > clock);
    await service.observe(id);
    assert.equal(store.project(id).evolution!.signalRevision, initial + 1);
    p = store.project(id);
    p.evolution!.status = "paused";
    store.putProject(p);
    clock += 8 * 86400000;
    await service.observe(id);
    assert.equal(store.project(id).evolution!.status, "paused");
    assert.equal(starts, 0);
    const before = store.project(id).evolution!;
    await service.command(
      {
        type: "evolution.configure",
        projectId: id,
        mode: "confirm",
        periodic: false,
        expectedRevision: before.revision,
        commandId: randomUUID(),
      },
      "off",
    );
    const seq = store.project(id).evolution!.signalRevision;
    clock += 100 * 86400000;
    await service.observe(id);
    assert.equal(store.project(id).evolution!.signalRevision, seq);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
