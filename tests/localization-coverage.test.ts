import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { parse, parseExpression } from "@babel/parser";
import path from "node:path";
const root = new URL("../", import.meta.url);

test("interface translation keys are unique, complete, and preserve interpolation placeholders", async () => {
  const source = await readFile(
    new URL("packages/contracts/src/locales/en.json", root),
    "utf8",
  );
  const catalog: Record<string, string> = JSON.parse(source);
  const entries = parseExpression(source);
  assert.equal(entries.type, "ObjectExpression");
  assert.equal(
    entries.properties.length,
    Object.keys(catalog).length,
    "Duplicate language entries",
  );
  const missing: string[] = [];
  async function inspect(directory: string) {
    for (const entry of await readdir(new URL(directory, root), {
      withFileTypes: true,
    })) {
      const file = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) {
        await inspect(file);
        continue;
      }
      if (!/\.[jt]sx?$/.test(entry.name)) continue;
      const source = await readFile(new URL(file, root), "utf8");
      const ast = parse(source, {
        sourceType: "module",
        plugins: ["typescript", "jsx"],
      });
      function visit(value: unknown) {
        if (!value || typeof value !== "object") return;
        const node = value as Record<string, any>;
        if (
          node.type === "CallExpression" &&
          node.callee?.type === "Identifier" &&
          node.callee.name === "tr" &&
          node.arguments[0]?.type === "StringLiteral"
        ) {
          const key: string = node.arguments[0].value;
          if (/[\u3400-\u9fff]/.test(key) && !Object.hasOwn(catalog, key))
            missing.push(`${file}:${node.loc.start.line}: ${key}`);
        }
        if (node.type === "JSXText" && /[\u3400-\u9fff]/.test(node.value))
          missing.push(`${file}:${node.loc.start.line}: untranslated JSX text`);
        for (const [key, child] of Object.entries(node))
          if (!["loc", "start", "end"].includes(key)) {
            if (Array.isArray(child)) child.forEach(visit);
            else if (child && typeof child === "object") visit(child);
          }
      }
      visit(ast);
    }
  }
  await inspect("apps/studio/src/");
  await inspect("apps/desktop/src/");
  assert.deepEqual(missing, []);
  const parameters = (value: string) =>
    [...new Set(value.match(/\{\d+\}/g) ?? [])].sort();
  for (const [key, value] of Object.entries(catalog))
    assert.deepEqual(parameters(value), parameters(key), key);
});
