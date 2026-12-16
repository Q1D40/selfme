import assert from "node:assert/strict";
import test from "node:test";
import { presentSchema } from "../packages/contracts/src/contracts.ts";
import { SELFME_TOOLS } from "../packages/engine/src/codex/tools.ts";

test("all CLI callers may omit the unused artifact location, while storage retains explicit nulls", () => {
  const tool = SELFME_TOOLS.find((t) => t.name === "selfme_present")!;
  const schema = JSON.parse(JSON.stringify(tool.inputSchema));
  assert.deepEqual(schema.properties.items.items.required.sort(), [
    "kind",
    "title",
  ]);
  for (const kind of ["file", "folder", "preview", "web"]) {
    const typed = { title: "Build", kind };
    const path = kind === "web" ? null : "out";
    const url = kind === "web" ? "https://example.test/" : null;
    const item = { ...typed, path, url };
    for (const candidate of [
      item,
      { ...typed, ...(url ? { url } : { path }) },
    ]) {
      assert.deepEqual(presentSchema.parse({ items: [candidate] }), {
        items: [item],
      });
    }
    for (const bad of [
      typed,
      { ...typed, path: null, url: null },
      { ...typed, path: "out", url: "https://example.test/" },
      { ...item, extra: true },
      {
        ...typed,
        ...(url ? { path: "out" } : { url: "https://example.test/" }),
      },
    ])
      assert.equal(presentSchema.safeParse({ items: [bad] }).success, false);
  }
});
