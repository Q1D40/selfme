import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

type Reader = {
  file(options: {
    path: string;
    content: string;
    translate?: (source: string) => string;
    operation?: string;
    fullPath?: string;
    displayPath?: string;
    sourceVersion?: string;
    description?: string;
    excerpt?: boolean;
    range?: { startLine: number; endLine: number };
  }): Element;
  diff(options: { path: string; diff: string }): Element;
};
class Element {
  children: Element[] = [];
  parentElement: Element | null = null;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  className = "";
  title = "";
  private value = "";
  constructor(readonly tagName: string) {}
  set textContent(value: string) {
    this.value = String(value);
    this.children = [];
  }
  get textContent(): string {
    return this.value + this.children.map((node) => node.textContent).join("");
  }
  set innerHTML(_value: string) {
    throw new Error("Code source must not enter an HTML sink");
  }
  append(...nodes: Element[]) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = String(value);
  }
  closest(selector: string): Element | null {
    return selector === "[data-code-preview-copy]" &&
      Object.hasOwn(this.dataset, "codePreviewCopy")
      ? this
      : (this.parentElement?.closest(selector) ?? null);
  }
  cloneNode(): Element {
    const copy = new Element(this.tagName);
    copy.value = this.value;
    copy.dataset = { ...this.dataset };
    copy.className = this.className;
    copy.attributes = { ...this.attributes };
    copy.append(...this.children.map((node) => node.cloneNode()));
    return copy;
  }
}
function nodes(root: Element): Element[] {
  return [root, ...root.children.flatMap(nodes)];
}
function byClass(root: Element, name: string) {
  return nodes(root).filter((node) =>
    node.className.split(/\s+/).includes(name),
  );
}
const readerScript = build({
  entryPoints: [
    fileURLToPath(
      new URL("../apps/studio/src/design-code-preview.js", import.meta.url),
    ),
  ],
  bundle: true,
  platform: "node",
  format: "iife",
  write: false,
}).then(({ outputFiles }) => outputFiles[0].text);

async function reader() {
  const [highlight, source, paths] = await Promise.all([
    readFile(
      new URL("../apps/studio/src/design-highlight.js", import.meta.url),
      "utf8",
    ),
    readerScript,
    readFile(
      new URL("../apps/studio/src/design-path-display.js", import.meta.url),
      "utf8",
    ),
  ]);
  const copied: string[] = [],
    callbacks: ((event: { target: Element }) => void)[] = [];
  const window = {
    SelfMeUI: { toast() {} },
    SelfMeCodePreview: undefined as Reader | undefined,
  };
  const document = {
    createElement: (name: string) => new Element(name),
    addEventListener: (
      type: string,
      callback: (event: { target: Element }) => void,
    ) => {
      if (type === "click") callbacks.push(callback);
    },
  };
  const context = vm.createContext({
    window,
    document,
    navigator: {
      clipboard: {
        writeText(value: string) {
          copied.push(value);
          return Promise.resolve();
        },
      },
    },
  });
  vm.runInContext(highlight, context);
  vm.runInContext(paths, context);
  vm.runInContext(source, context);
  assert.ok(window.SelfMeCodePreview);
  return {
    api: window.SelfMeCodePreview,
    copied,
    click: (target: Element) =>
      callbacks.forEach((callback) => callback({ target })),
    source,
  };
}

test("the standalone app source reader highlights without the private workbench and preserves exact clipboard text", async () => {
  const h = await reader(),
    content =
      'export function view(text = "<img onerror=alert(1)>") {\r\n  return text;\r\n}\r\n';
  const root = h.api.file({
    path: "src/view.ts",
    content,
    operation: "create",
  });
  assert.equal(byClass(root, "code-preview-operation")[0].textContent, "新建");
  assert.ok(byClass(root, "hljs-keyword").length > 1);
  assert.equal(
    byClass(root, "code-preview-code")
      .map((node) => node.textContent)
      .join("\n"),
    content.replaceAll("\r\n", "\n"),
  );
  assert.equal(
    nodes(root).some((node) =>
      ["img", "script", "input", "textarea"].includes(node.tagName),
    ),
    false,
  );
  h.click(byClass(root.cloneNode(), "code-preview-copy")[0]);
  assert.equal(h.copied[0], content);
  vm.runInNewContext(h.source, {});
});

test("the app diff reader keeps old/new line numbers and copies the real diff instead of decorated code", async () => {
  const h = await reader(),
    diff = [
      "--- a/value.ts",
      "+++ b/value.ts",
      "@@ -5,2 +5,3 @@",
      " export const value = {",
      "-  old: true };",
      "+  next: true,",
      "+};",
      "",
    ].join("\n");
  const root = h.api.diff({ path: "value.ts", diff }),
    rows = byClass(root, "code-preview-line");
  assert.deepEqual(
    rows
      .filter((row) => row.dataset.kind === "addition")
      .map((row) => row.dataset.newLine),
    ["6", "7"],
  );
  assert.deepEqual(
    rows
      .filter((row) => row.dataset.kind === "deletion")
      .map((row) => row.dataset.oldLine),
    ["6"],
  );
  assert.ok(byClass(root, "hljs-keyword").length);
  assert.ok(
    byClass(root, "code-preview-sign").some(
      (node) => node.attributes["aria-label"] === "新增",
    ),
  );
  h.click(byClass(root, "code-preview-copy")[0]);
  assert.equal(h.copied[0], diff);
});

test("new Markdown files and edited hunks distinguish identifiers, tables and fenced source", async () => {
  const h = await reader();
  const lines = [
    "# ticket_total 计价规则",
    "",
    "| 输入数量 `n` | 结果 |",
    "| --- | --- |",
    "| 正数 | `7 × n + 3` |",
    "",
    "## 函数出处",
    "",
    "```c",
    "if (param_1 < 1) return 0;",
    "return param_1 * 7 + 3;",
    "```",
    "",
    "核对 ticket_total。*注意* 和 _复核_。",
  ];
  const content = lines.join("\r\n");
  const file = h.api.file({
    path: "ticket_total.md",
    operation: "create",
    content,
  });
  const patch = [
    `@@ -1,${lines.length} +1,${lines.length} @@`,
    ...lines.flatMap((line) =>
      line.startsWith("return ")
        ? ["-return param_1 * 5;", `+${line}`]
        : [` ${line}`],
    ),
  ].join("\n");
  const diff = h.api.diff({ path: "ticket_total.md", diff: patch });
  for (const view of [file, diff]) {
    const texts = (name: string) =>
      byClass(view, name).map((el) => el.textContent);
    assert.ok(texts("hljs-keyword").includes("if"));
    assert.ok(texts("hljs-number").includes("7"));
    assert.deepEqual(texts("hljs-emphasis"), ["*注意*", "_复核_"]);
    assert.ok(
      texts("hljs-section").some((text) => text.includes("ticket_total")),
    );
    assert.ok(texts("hljs-code").includes("`7 × n + 3`"));
  }
  const removed = byClass(diff, "code-preview-line").find(
    (row) => row.dataset.kind === "deletion",
  )!;
  assert.deepEqual(
    byClass(removed, "hljs-number").map((el) => el.textContent),
    ["5"],
  );
  assert.deepEqual(
    byClass(file, "code-preview-code").map((row) => row.textContent),
    lines,
  );
  for (const view of [file, diff])
    h.click(byClass(view, "code-preview-copy")[0]);
  assert.deepEqual(h.copied, [content, patch]);
});

test("Markdown fences preserve quoted lines, blank lines and unknown-language source", async () => {
  const h = await reader();
  const lines = [
    "> ~~~~js example",
    "> /* start",
    ">",
    "> end */",
    "> const n = 4;",
    "> ~~~~",
    "",
    "````unregistered",
    "```c",
    "return 6;",
    "```",
    "````",
    "",
    "```",
    "return 5;",
    "```",
    "",
    "~~~ts",
    "const end = 9;",
  ];
  const root = h.api.file({ path: "test.markdown", content: lines.join("\n") });
  const rows = byClass(root, "code-preview-code");
  assert.deepEqual(
    rows.map((row) => row.textContent),
    lines,
  );
  assert.ok(
    byClass(rows[3], "hljs-comment").some((el) => el.textContent === "end */"),
  );
  assert.deepEqual(
    byClass(root, "hljs-keyword").map((el) => el.textContent),
    ["const", "const"],
  );
  assert.deepEqual(
    byClass(root, "hljs-number").map((el) => el.textContent),
    ["4", "9"],
  );
});

test("source metadata preserves full-path copying, source identity and real evidence line numbers", async () => {
  const h = await reader(),
    content = "// 前言\r\nexport const value = 42;\r\n";
  const root = h.api.file({
    path: "/repo/long/nested/value.ts",
    displayPath: "long/nested/value.ts",
    fullPath: "/repo/long/nested/value.ts",
    content,
    sourceVersion: "v1",
    description: "默认值实现",
    range: { startLine: 2, endLine: 2 },
  });
  assert.equal(
    byClass(root, "code-preview-filename")[0].textContent,
    "value.ts",
  );
  assert.equal(
    byClass(root, "code-preview-path")[0].title,
    "/repo/long/nested/value.ts",
  );
  assert.equal(
    byClass(root, "code-preview-description")[0].textContent,
    "默认值实现",
  );
  assert.equal(
    byClass(root, "code-preview-line").find(
      (line) => line.dataset.evidence === "true",
    )!.dataset.line,
    "2",
  );
  h.click(byClass(root, "code-preview-copy-path")[0]);
  assert.equal(h.copied[0], "/repo/long/nested/value.ts");
  h.click(byClass(root, "code-preview-copy")[0]);
  assert.equal(h.copied[1], content);
  const excerpt = h.api.file({
    path: "value.ts",
    content: "export const value = 42;",
    sourceVersion: "v0",
    excerpt: true,
  });
  assert.equal(excerpt.dataset.codePreviewLineNumbers, "unknown");
  assert.ok(
    byClass(excerpt, "code-preview-line").every((line) => !line.dataset.line),
  );
  assert.equal(
    byClass(excerpt, "code-preview-excerpt-note")[0].textContent,
    "原文件行号不可用",
  );
});

test("localized source controls leave file names, source tokens and clipboard content untouched", async () => {
  const h = await reader();
  const content = 'const 设置 = "软件更新";';
  const root = h.api.file({
    path: "设置.ts",
    content,
    operation: "create",
    translate: (source) =>
      (
        ({
          新建: "New",
          复制代码: "Copy code",
          复制路径: "Copy path",
        }) as Record<string, string>
      )[source] ?? source,
  });
  assert.equal(byClass(root, "code-preview-operation")[0].textContent, "New");
  assert.equal(
    byClass(root, "code-preview-code")
      .map((node) => node.textContent)
      .join("\n"),
    content,
  );
  assert.match(root.textContent, /设置.ts/);
  h.click(byClass(root, "code-preview-copy")[0]);
  assert.equal(h.copied[0], content);
});
