import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  capabilityFileLabels,
  capabilityResourceGroups,
} from "../apps/studio/src/capability-resource-groups.ts";
import { matchesCapabilityCategory } from "../apps/studio/src/capability-sections.ts";
import { capabilityCatalog } from "../packages/contracts/src/capability-catalog.ts";
import type { CapabilityEntry } from "../packages/contracts/src/capabilities.ts";
import { skillFilePurpose } from "../packages/contracts/src/skill-file.ts";

const entry = (overrides: Partial<CapabilityEntry> = {}): CapabilityEntry => ({
  id: "local-method",
  section: "skills",
  name: "Local method",
  summary: "Focused work",
  icon: "file",
  version: "1",
  dependencies: [],
  purpose: "Work",
  method: "Read",
  resources: [],
  ...overrides,
});

test("Custom includes skills authored in a plugin and excludes bundled copies of built-in skills", () => {
  const original = capabilityCatalog.find(
    ({ id }) => id === "product-writing",
  )!;
  const bundled: CapabilityEntry = {
    ...original,
    id: "local-plugin:product-writing",
    packageId: "local-plugin",
    originId: original.id,
    category: "custom",
  };
  const authored = entry({
    id: "local-plugin:note-review",
    packageId: "local-plugin",
    authoredInPlugin: true,
    category: "custom",
  });
  const custom = entry({
    source: { kind: "directory", location: "/selected/skill" },
  });
  const items = [original, bundled, authored, custom];
  assert.deepEqual(
    items.filter((item) => matchesCapabilityCategory(item, "skills", "custom")),
    [authored, custom],
  );
  assert.deepEqual(
    items.filter((item) => matchesCapabilityCategory(item, "skills", "all")),
    items,
  );
  assert.deepEqual(
    items.filter((item) =>
      matchesCapabilityCategory(item, "skills", "content"),
    ),
    [original],
  );
});

test("skill detail and authoring normalize the purpose from the actual frontmatter", () => {
  const raw =
    "---\nname: evidence\ndescription: >-\n  Check sources.\n  Keep findings traceable.\n---\n\n## Details\nActual notes.";
  assert.equal(
    skillFilePurpose(raw),
    "Check sources. Keep findings traceable.",
  );
  assert.equal(skillFilePurpose("## Details\nActual notes."), "");
});

test("supporting file labels use the real filename and distinguish different folders only when needed", () => {
  const labels = capabilityFileLabels([
    "assets/报价表.xlsx",
    "examples/readme.md",
    "templates/README.md",
    "assets/报价表.xlsx",
  ]);
  assert.deepEqual(labels.get("assets/报价表.xlsx"), {
    name: "报价表.xlsx",
    directory: undefined,
  });
  assert.deepEqual(labels.get("examples/readme.md"), {
    name: "readme.md",
    directory: "examples",
  });
  assert.deepEqual(labels.get("templates/README.md"), {
    name: "README.md",
    directory: "templates",
  });
});

test("local readers and external references keep independent order and metadata without changing their declared source", () => {
  const input = entry({
    displayResources: [
      { title: "Method", path: "SKILL.md" },
      {
        title: "Form labels",
        url: "https://www.w3.org/WAI/tutorials/forms/labels/",
        description: "Check label associations",
      },
      { title: "Example", path: "examples/form.html" },
      "A legacy resource description",
    ],
  });
  const original = structuredClone(input),
    groups = capabilityResourceGroups(input);
  assert.deepEqual(groups.local, [
    input.displayResources![0],
    input.displayResources![2],
    input.displayResources![3],
  ]);
  assert.deepEqual(groups.references, [input.displayResources![1]]);
  assert.deepEqual(input, original);
});

test("connector documentation has one destination while specific names, descriptions and meaningful section links survive", () => {
  const input = entry({
    section: "connectors",
    documentation: "https://EXAMPLE.com:443/docs",
    displayResources: [
      {
        title: "Example API",
        url: "https://example.com/docs",
        description: "Read the endpoint contract",
      },
      { title: "Duplicate", url: "https://example.com/docs#" },
      { title: "Authentication", url: "https://example.com/docs#auth" },
    ],
  });
  const groups = capabilityResourceGroups(input);
  assert.equal(groups.local.length, 0);
  assert.equal(groups.references.length, 2);
  assert.equal(groups.references[0].title, "Example API");
  assert.equal(groups.references[0].description, "Read the endpoint contract");
  assert.equal(groups.references[1].url, "https://example.com/docs#auth");
});

test("zero and many references do not need placeholders or a fixed pair; older metadata-only documentation remains reachable", () => {
  assert.deepEqual(capabilityResourceGroups(entry()), {
    local: [],
    references: [],
  });
  const links = Array.from({ length: 8 }, (_, i) => ({
    title: `Document ${i}`,
    url: `https://example.com/docs/${i}`,
  }));
  assert.deepEqual(
    capabilityResourceGroups(entry({ displayResources: links })).references,
    links,
  );
  const old = capabilityResourceGroups(
    entry({
      resources: ["Method details"],
      documentation: "https://example.com/guide",
    }),
  );
  assert.deepEqual(old.local, ["Method details"]);
  assert.equal(old.references[0].url, "https://example.com/guide");
  assert.equal(old.references.length, 1);
  assert.equal(
    capabilityResourceGroups(
      entry({ documentation: "https://example.com/guide" }),
      "Official documentation",
    ).references[0].title,
    "Official documentation",
  );
});

test("built-in skill files own their examples and references, and platform documentation is shown once", async () => {
  for (const item of capabilityCatalog.filter((e) => !e.internal)) {
    const groups = capabilityResourceGroups(item),
      urls = groups.references.map((r) => r.url);
    assert.equal(new Set(urls).size, urls.length, item.id);
    if (item.section === "skills") {
      const content = await readFile(
        path.join("resources/capabilities/skills", item.id, "SKILL.md"),
        "utf8",
      );
      assert.ok(skillFilePurpose(content), item.id);
      assert.match(content, /^## 使用示例\n\n\S/m, item.id);
      assert.equal(item.example, undefined, item.id);
      assert.deepEqual(urls, [], item.id);
      const section = content.split("\n## 外部参考\n")[1] ?? "";
      const delivered = [
        ...section.matchAll(
          /^\s*- \[([^\]]+)\]\((https:\/\/[^\s)]+)\)[：:]\s*(\S.+)$/gm,
        ),
      ];
      const targets = [...section.matchAll(/\]\((https:\/\/[^\s)]+)\)/g)].map(
        (match) => match[1],
      );
      assert.deepEqual(
        delivered.map((match) => match[2]),
        targets,
        item.id,
      );
      assert.equal(new Set(targets).size, targets.length, item.id);
    }
    if (item.section === "connectors") {
      assert.equal(
        groups.references.filter((r) => r.url === item.documentation).length,
        1,
        item.id,
      );
    }
  }
});
