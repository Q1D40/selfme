import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ArtifactDelivery } from "../apps/studio/src/ArtifactDelivery.tsx";
import type { DeliveryArtifact } from "../apps/studio/src/delivery-bindings.ts";
import type { RunView, WorkItem } from "../packages/contracts/src/contracts.ts";

const preview: DeliveryArtifact = {
  id: "preview",
  runId: "work",
  kind: "preview",
  title: "Field Notes",
  path: "/project/index.html",
  url: null,
  createdAt: "2026-11-03T10:00:00.000Z",
};
const markdown: DeliveryArtifact = {
  ...preview,
  id: "changelog",
  kind: "file",
  title: "CHANGELOG.md",
  path: "/project/CHANGELOG.md",
};
const change: WorkItem = {
  id: "observed-file",
  runId: "work",
  turnId: "first-native-turn",
  type: "fileChange",
  status: "completed",
  text: "",
  command: null,
  cwd: null,
  exitCode: null,
  details: JSON.stringify({
    changes: [
      {
        path: "src/export.ts",
        kind: { type: "add" },
        diff: "export const version = 1;\n",
      },
    ],
  }),
  createdAt: "2026-11-03T10:00:00.000Z",
  totalLength: 0,
  truncated: false,
};
function render(
  artifacts: DeliveryArtifact[],
  changes: WorkItem[] = [],
  verification?: RunView["deliveryVerification"],
) {
  return renderToStaticMarkup(
    createElement(ArtifactDelivery, {
      conversationId: "conversation",
      workId: "work",
      artifacts,
      changes,
      verification,
      busy: false,
      readOnly: false,
      onOpen: async () => {},
      onServiceState: async () => {},
      onPreviewFile: () => {},
      onPreviewDiff: () => {},
    }),
  );
}

test("a work with file changes and no registered artifact still exposes its structured file list", () => {
  const html = render([], [change]);
  assert.match(html, /aria-label="本轮变更"/);
  assert.match(html, /本轮变更 · 1 个文件/);
  assert.match(html, /activity-delivery-files/);
  assert.doesNotMatch(
    html,
    /class="activity-delivery"|aria-label="本轮成果"|查看文件/,
  );
});

test("a work with no artifact or change does not leave an empty delivery surface", () => {
  assert.equal(render([], [], { passed: 0, failed: 0 }), "");
});

test("execution ending with changes or a preview is displayed separately from verified scope", () => {
  const unverified = render([preview], [change], { passed: 0, failed: 0 });
  assert.match(unverified, /执行已结束 · 暂无独立核验/);
  assert.match(unverified, /本轮变更 · 1 个文件/);
  assert.doesNotMatch(unverified, /核验通过/);

  const reviewed = render([], [change], { passed: 1, failed: 2 });
  assert.match(reviewed, /执行已结束 · 1 项核验通过 · 2 项核验未通过/);
  assert.match(
    render([], [], { passed: 1, failed: 0 }),
    /执行已结束 · 1 项核验通过/,
  );
});

test("an explanatory Markdown file stays secondary to the preview without replacing structured changes", () => {
  const html = render([preview, markdown], [change]);
  assert.match(html, /<strong>Field Notes<\/strong>/);
  assert.match(html, /打开应用/);
  assert.match(html, /activity-document-links/);
  assert.match(html, /<span>CHANGELOG.md<\/span>/);
  assert.doesNotMatch(html, /<strong>CHANGELOG.md<\/strong>/);
  assert.match(html, /本轮变更 · 1 个文件/);
});

test("a Markdown document delivered on its own remains a primary file result", () => {
  const html = render([markdown]);
  assert.match(html, /<strong>CHANGELOG.md<\/strong>/);
  assert.match(html, /查看文件/);
  assert.doesNotMatch(html, /activity-document-links/);
});
