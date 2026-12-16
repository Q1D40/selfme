import { test } from "node:test";
import {
  finishSample,
  pendingSample,
  sampleDocument,
} from "../apps/studio/src/workbench-sample-document.ts";
import { previewReference } from "../apps/studio/src/preview-quote.ts";
import assert from "node:assert/strict";
import {
  outlineSourceIdentity,
  previewTabLabel,
  previewTabScroll,
} from "../apps/studio/src/preview-documents.ts";
import type { OutlineSourcePreview } from "../packages/contracts/src/product-outline.ts";

function file(path: string, sourceVersion = "v1", description = "搜索实现") {
  const source: OutlineSourcePreview = {
    projectId: "project-a",
    sourceVersion,
    description,
    displayPath: path,
    excerpt: false,
  };
  return {
    kind: "text",
    title: description,
    path: outlineSourceIdentity(source.projectId, sourceVersion, path),
    filePath: path,
    source,
  };
}

test("source identity belongs to project/version/file and never to a feature or quote", () => {
  assert.equal(
    file("/app/src/app.ts", "v1", "搜索").path,
    file("/app/src/app.ts", "v1", "保存").path,
  );
  assert.notEqual(
    file("/app/src/app.ts", "v1").path,
    file("/app/src/app.ts", "v2").path,
  );
  assert.notEqual(
    outlineSourceIdentity("one", "v1", "/app.ts"),
    outlineSourceIdentity("two", "v1", "/app.ts"),
  );
  assert.notEqual(
    outlineSourceIdentity("a/b", "c", "/d"),
    outlineSourceIdentity("a", "b/c", "/d"),
  );
});

test("file labels are concise until same names require the shortest distinguishing parent", () => {
  const first = file("/repo/client/src/index.ts"),
    second = file("/repo/server/src/index.ts");
  assert.equal(previewTabLabel(first, [first]).title, "index.ts");
  assert.equal(previewTabLabel(first, [first]).parent, "");
  assert.equal(previewTabLabel(first, [first, second]).parent, "client/src");
  assert.equal(previewTabLabel(second, [first, second]).parent, "server/src");
  assert.match(previewTabLabel(first, [first]).tooltip, /搜索实现/);
  const windows = file("C:\\workspace\\src\\index.ts");
  assert.equal(previewTabLabel(windows, [windows]).title, "index.ts");
});

test("same-path source versions stay visibly distinct even when hash prefixes collide", () => {
  const first = file("/repo/index.ts", "sha256:" + "a".repeat(64));
  const second = file(
    "/repo/index.ts",
    "sha256:" + "a".repeat(8) + "b".repeat(56),
  );
  assert.equal(previewTabLabel(first, [first, second]).version, "a".repeat(9));
  assert.equal(previewTabLabel(second, [first, second]).version, "aaaaaaaab");
  assert.notEqual(
    previewTabLabel(first, [first, second]).accessible,
    previewTabLabel(second, [first, second]).accessible,
  );
  const markdown = { kind: "markdown", title: "使用指南", path: "/guide.md" };
  const web = {
    kind: "web",
    title: "应用",
    path: "web:app",
    url: "http://localhost:3000",
  };
  assert.equal(previewTabLabel(markdown, [markdown]).title, "使用指南");
  assert.match(previewTabLabel(web, [web]).tooltip, /http:\/\/localhost:3000/);
});

test("revealing the active wrapper reserves the trailing close button and clamps to strip bounds", () => {
  assert.equal(previewTabScroll(0, 200, 80, 230, 100, 500), 130);
  assert.equal(previewTabScroll(0, 200, -10, 180, 100, 500), 90);
  assert.equal(previewTabScroll(0, 200, 10, 190, 100, 500), 100);
  assert.equal(previewTabScroll(0, 200, 80, 230, 490, 500), 500);
});

test("sample tabs retain the filename and ignore obsolete reads without granting file access", () => {
  const material = {
    kind: "file" as const,
    path: "/reviews/data.csv",
    label: "报价表",
  };
  const tab = sampleDocument(material, {
    kind: "text",
    path: material.path,
    title: material.label,
    content: "id,value",
    baseUrl: "",
    truncated: false,
  });
  assert.equal(previewTabLabel(tab, [tab]).title, "data.csv");
  assert.equal(previewReference(tab), undefined);
  assert.equal(tab.localSource, undefined);
  const file = sampleDocument(material, {
    kind: "file",
    path: material.path,
    title: material.label,
  });
  assert.equal(file.kind, "notice");
  assert.equal(file.path, tab.path);

  const first = pendingSample(material);
  const second = pendingSample(material);
  assert.equal(finishSample([second], first, tab)[0], second);
  assert.deepEqual(finishSample([], second, tab), []);
  const [resolved] = finishSample(
    [{ ...second, projectId: "project-1" }],
    second,
    tab,
  );
  assert.equal(resolved.projectId, "project-1");
  assert.equal(resolved.kind, "text");
});
