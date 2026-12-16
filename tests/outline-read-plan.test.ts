import { test } from "node:test";
import assert from "node:assert/strict";
import {
  outlineReadPlan,
  type OutlineReadSelection,
} from "../apps/studio/src/outline-read-plan.ts";
import type { ProjectOutlineSummary } from "../packages/contracts/src/product-outline.ts";

const summary = (
  values: Partial<ProjectOutlineSummary> = {},
): ProjectOutlineSummary => ({
  projectId: "notes",
  revision: 1,
  status: "ready",
  currentVersion: "v1",
  snapshotVersion: "v1",
  groupCount: 2,
  featureCount: 5,
  updatedAt: "2026-11-06T02:00:00Z",
  error: "",
  ...values,
});
const selection = (
  values: Partial<OutlineReadSelection> = {},
): OutlineReadSelection => ({
  projectId: "notes",
  contextProjectId: null,
  summaries: [summary()],
  ...values,
});

test("opening or reopening an outline checks actual external files once", () => {
  const open = selection();
  assert.deepEqual(outlineReadPlan(null, open), [
    { projectId: "notes", checkVersion: true },
  ]);
  const closed = selection({ projectId: null });
  assert.deepEqual(outlineReadPlan(open, closed), []);
  assert.deepEqual(outlineReadPlan(closed, open), [
    { projectId: "notes", checkVersion: true },
  ]);
});

test("real job progress uses the cached view without repeatedly capturing the project", () => {
  const before = selection({
    summaries: [
      summary({
        status: "updating",
        job: { id: "job", startedAt: "2026-11-06T02:00:00Z", phase: "reading" },
      }),
    ],
  });
  const after = selection({
    summaries: [
      summary({
        status: "updating",
        updatedAt: "2026-11-06T02:00:03Z",
        job: {
          id: "job",
          startedAt: "2026-11-06T02:00:00Z",
          phase: "organizing",
        },
      }),
    ],
  });
  assert.deepEqual(outlineReadPlan(before, after), [
    { projectId: "notes", checkVersion: false },
  ]);
});

test("completion and failure immediately request the durable result without another file scan", () => {
  const before = selection({
    summaries: [
      summary({
        status: "updating",
        job: { id: "job", startedAt: "2026-11-06T02:00:00Z", phase: "reading" },
      }),
    ],
  });
  assert.deepEqual(
    outlineReadPlan(
      before,
      selection({ summaries: [summary({ revision: 2 })] }),
    ),
    [{ projectId: "notes", checkVersion: false }],
  );
  assert.deepEqual(
    outlineReadPlan(
      before,
      selection({
        summaries: [summary({ status: "failed", error: "整理超时" })],
      }),
    ),
    [{ projectId: "notes", checkVersion: false }],
  );
});

test("preloading a draft feature context is read-only and does not inspect the directory again", () => {
  const draft = selection({ projectId: null, contextProjectId: "notes" });
  assert.deepEqual(outlineReadPlan(null, draft), [
    { projectId: "notes", checkVersion: false },
  ]);
  assert.deepEqual(
    outlineReadPlan(draft, selection({ contextProjectId: "notes" })),
    [{ projectId: "notes", checkVersion: true }],
  );
});

test("unchanged and unrelated summaries do not cause repeated reads", () => {
  const before = selection();
  assert.deepEqual(outlineReadPlan(before, structuredClone(before)), []);
  assert.deepEqual(
    outlineReadPlan(
      before,
      selection({
        summaries: [summary(), summary({ projectId: "other", revision: 8 })],
      }),
    ),
    [],
  );
});

test("opening another project checks that project while the original draft stays cached", () => {
  const before = selection({ contextProjectId: "notes" });
  const after = selection({
    projectId: "other",
    contextProjectId: "notes",
    summaries: [summary(), summary({ projectId: "other" })],
  });
  assert.deepEqual(outlineReadPlan(before, after), [
    { projectId: "other", checkVersion: true },
  ]);
  const withNewDraft = selection({
    contextProjectId: "other",
    summaries: after.summaries,
  });
  assert.deepEqual(
    outlineReadPlan(selection({ summaries: after.summaries }), withNewDraft),
    [{ projectId: "other", checkVersion: false }],
  );
});
