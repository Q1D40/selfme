import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  agentRoles,
  conversationExpertRole,
  expertInstructions,
  roleDisplayName,
} from "../packages/contracts/src/agent-roles.ts";
import {
  resolveRoutedExpert,
  routeConversationMessage,
} from "../packages/contracts/src/expert-membership.ts";
import { capabilityCatalog } from "../packages/contracts/src/capability-catalog.ts";
import { builtinDocumentPath } from "../packages/contracts/src/builtin-resources.ts";
import { translateAppText } from "../packages/contracts/src/localization.ts";
import { rewriteSkillLinks } from "../packages/contracts/src/skill-package-links.ts";
import {
  skillFilePurpose,
  splitSkillFile,
} from "../packages/contracts/src/skill-file.ts";
import {
  builtinWorkbenches,
  resolveBundledSample,
  sampleForLocale,
} from "../packages/contracts/src/professional-workbench-catalog.ts";
import {
  acceptsWorkbenchMaterial,
  copyBuiltinWorkbench,
  resolveWorkbenchBinding,
} from "../packages/contracts/src/workbenches.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";
import { agentSuiteSchema } from "../packages/engine/src/agent-scenarios.ts";
import {
  verifyWorkflowEvidence,
  wordBody,
} from "../packages/engine/src/workflow-evidence.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

const han = /\p{Script=Han}/u;
const english = (key: string) => translateAppText(key, "en");
function links(body: string) {
  const paths: string[] = [];
  rewriteSkillLinks(body, (file) => {
    if (!/^[a-z]+:/i.test(file)) paths.push(file);
    return file;
  });
  return paths;
}

test("all built-in documents have a paired English edition and use the same executable files", () => {
  const base = "resources/capabilities";
  const documents = readdirSync(base, {
    recursive: true,
    encoding: "utf8",
  }).map((file) => file.split(path.sep).join("/"));
  const originals = documents.filter((file) =>
    /^(skills|templates|plugins)\/.*\.(md|csv)$/.test(file),
  );
  const translated = documents.filter(
    (file) =>
      file.startsWith("en/") && statSync(path.join(base, file)).isFile(),
  );
  assert.deepEqual(
    translated.sort(),
    originals.map((file) => builtinDocumentPath(file, "en")).sort(),
  );
  for (const file of originals) {
    const full = path.posix.join(base, file);
    const localized = builtinDocumentPath(full, "en");
    assert.equal(builtinDocumentPath(full, "zh-CN"), full);
    assert.equal(builtinDocumentPath(localized, "en"), localized);
    const contents = readFileSync(localized, "utf8");
    assert.doesNotMatch(contents, han, file);
    if (!file.endsWith("/SKILL.md")) continue;
    assert.ok(skillFilePurpose(contents), file);
    assert.equal(
      contents.match(/^name: (.*)$/m)?.[1],
      path.basename(path.dirname(file)),
      file,
    );
    const resolved = (source: string) =>
      links(readFileSync(source, "utf8"))
        .map((target) => {
          const actual = path.posix.normalize(
            path.posix.join(path.posix.dirname(source), target),
          );
          assert.ok(
            actual.startsWith(base + "/") && statSync(actual).isFile(),
            source + " -> " + target,
          );
          return actual.replace(base + "/en/", base + "/");
        })
        .sort();
    assert.deepEqual(resolved(localized), resolved(full), file);
  }
});

test("localized catalogue, skill reading and copies agree without changing user content", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "selfme-editions-"));
  let locale: "en" | "zh-CN" = "en";
  const runtime = new Runtime(new Store(path.join(dir, "db.sqlite")), {
    appLocale: () => locale,
  });
  const c = runtime.capabilities;
  try {
    for (const e of capabilityCatalog) {
      for (const value of [
        e.name,
        e.summary,
        e.purpose,
        e.method,
        ...(e.displayResources ?? []).map((r) =>
          typeof r === "string" ? r : r.title,
        ),
      ])
        if (value) assert.doesNotMatch(english(value), han, e.id + " " + value);
      if (e.section !== "skills" && e.section !== "plugins") continue;
      const kind = e.section === "skills" ? "skill" : "plugin";
      const draft = (
        await runtime.command({
          type: "capabilities.editor.open",
          mode: "copy",
          kind,
          source: { kind: "entry", id: e.id },
        })
      ).capabilityEditor!;
      assert.equal(draft.content.kind, kind, e.id);
      assert.equal(draft.content.name, english(e.name), e.id);
      assert.doesNotMatch(draft.content.summary, han, e.id);
      if (draft.content.kind !== "skill") continue;
      const source = "resources/capabilities/skills/" + e.id + "/SKILL.md";
      const body = c.readResource(e.id, source).content;
      const pkg = c.methodPackage(e.id, true);
      assert.equal(body, readFileSync(pkg.method, "utf8"));
      assert.equal(
        body,
        readFileSync(builtinDocumentPath(source, "en"), "utf8"),
      );
      assert.equal(draft.content.summary, skillFilePurpose(body));
      const withoutPaths = (text: string) =>
        rewriteSkillLinks(text, () => "link");
      assert.equal(
        withoutPaths(draft.content.instructions),
        withoutPaths(splitSkillFile(body).body.trim()),
        e.id,
      );
      for (const link of links(body))
        assert.ok(pkg.declared.includes(pkg.resolve(link)), e.id + " " + link);
      if (c.availability(e.id).available) {
        assert.equal(c.load(e.id, undefined, "en").content, body);
        assert.match(c.load(e.id, undefined, "zh-CN").content, han);
      }
    }
    const id = "product-writing";
    const doc = (
      await runtime.command({
        type: "capabilities.editor.open",
        mode: "copy",
        kind: "skill",
        source: { kind: "entry", id },
      })
    ).capabilityEditor!;
    assert.equal(doc.content.kind, "skill");
    const custom = "保留用户原文 · My copy";
    const copyId = (
      await runtime.command({
        type: "capabilities.editor.save",
        id: doc.id,
        content: { ...doc.content, name: custom },
      })
    ).capabilityEntryId!;
    const before = c.load(copyId).content;
    locale = "zh-CN";
    assert.equal(c.load(copyId).content, before);
    assert.equal(c.load(copyId).name, custom);
    assert.match(
      c.readResource(
        id,
        "resources/capabilities/skills/product-writing/SKILL.md",
      ).content,
      han,
    );
    assert.doesNotMatch(c.load(id, undefined, "en").content, han);
  } finally {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("expert delivery pins language per message across native tools and preserves custom instructions", () => {
  const roles = agentRoles(null);
  for (const expert of roles.experts) {
    const en = expertInstructions(expert, "en");
    assert.doesNotMatch(en, han, expert.id);
    assert.ok(en.length > 300);
    assert.doesNotMatch(roleDisplayName(expert, english), han);
    const roster = {
      id: "chat",
      projectId: null,
      title: "Test",
      threadId: null,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
      expertIds: [expert.id],
    };
    for (const tool of AGENT_TOOL_IDS) {
      const route = routeConversationMessage(
        roles,
        roster,
        tool,
        tool,
        undefined,
        () => {
          throw Error("unexpected draft");
        },
        "en",
      );
      const dispatched = resolveRoutedExpert(
        roles,
        roster,
        tool,
        expert.id,
        route,
      );
      assert.equal(dispatched.instructions, en);
      assert.doesNotMatch(dispatched.summary!, han);
      const later = conversationExpertRole(roles, tool, expert);
      assert.equal(later.instructions, expert.instructions);
      assert.equal(later.toolId, dispatched.toolId);
      assert.equal(dispatched.instructions, en);
    }
  }
  const mine = {
    ...roles.experts[0],
    id: "custom-local",
    builtin: undefined,
    instructions: "原文 · keep me",
    name: "我的助理",
  };
  assert.equal(expertInstructions(mine, "en"), mine.instructions);
});

test("workbenches keep the same evidence rules, materials and stage identities across locales", () => {
  const originals = new Set<string>(),
    variants = new Set<string>();
  for (const preset of builtinWorkbenches) {
    const zh = resolveWorkbenchBinding(preset.id)!;
    const en = resolveWorkbenchBinding(preset.id, undefined, undefined, "en")!;
    assert.equal(zh.id, en.id);
    assert.deepEqual(zh.composition.skills, en.composition.skills);
    assert.deepEqual(zh.composition.experts, en.composition.experts);
    for (const value of [
      en.title,
      en.description,
      en.materials,
      en.deliverables,
      en.exampleTask,
      en.composition.instructions,
    ])
      assert.doesNotMatch(value.en, han, preset.id + " " + value.en);
    const copy = copyBuiltinWorkbench(
      {
        id: preset.id,
        title: en.title.en,
        category: preset.category,
        description: en.description.en,
        exampleTask: en.exampleTask.en,
        materials: en.materials.en,
        deliverables: en.deliverables.en,
        composition: {
          ...en.composition,
          experts: [...en.composition.experts],
          skills: [...en.composition.skills],
        },
        workflow: en.workflow,
        sampleMaterials: en.sampleMaterials,
      },
      "en",
    );
    assert.deepEqual(copy.sampleMaterials, en.sampleMaterials);
    assert.equal(
      copy.composition?.instructions["zh-CN"],
      en.composition.instructions.en,
    );
    for (const [i, step] of (copy.workflow ?? []).entries()) {
      assert.equal(step.check, zh.workflow![i].check);
      assert.equal(step.id, zh.workflow![i].id);
      for (const key of ["title", "inputs", "output", "acceptance"] as const) {
        assert.equal(step[key]["zh-CN"], step[key].en);
        assert.doesNotMatch(step[key].en, han, preset.id + " " + key);
      }
    }
    assert.equal(en.sampleMaterials.length, zh.sampleMaterials.length);
    for (const [i, item] of en.sampleMaterials.entries()) {
      const original = zh.sampleMaterials[i];
      assert.equal(item.kind, "bundled");
      assert.equal(original.kind, "bundled");
      assert.deepEqual(resolveBundledSample(item), item);
      assert.deepEqual(sampleForLocale(item, "zh-CN"), original);
      assert.equal(acceptsWorkbenchMaterial(zh, item), true);
      assert.equal(acceptsWorkbenchMaterial(en, original), true);
      assert.equal(
        acceptsWorkbenchMaterial({ ...en, id: "my-local-copy" }, original),
        item.path === original.path,
      );
      assert.equal(
        acceptsWorkbenchMaterial(zh, { ...item, label: "Unrelated" }),
        false,
      );
      assert.equal(path.extname(item.path), path.extname(original.path));
      assert.doesNotMatch(item.label, han);
      assert.equal(path.basename(item.path), item.label);
      assert.ok(statSync(item.path).size > 0);
      originals.add(original.path);
      if (item.path !== original.path) variants.add(item.path);
    }
  }
  assert.equal(
    variants.size,
    originals.size - 1,
    "Only the unchanged release archive is shared",
  );
});

test("the desktop preview can open both editions of every declared sample without a language-dependent path grant", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "selfme-sample-editions-"));
  const runtime = new Runtime(new Store(path.join(dir, "db.sqlite")), {
    appLocale: () => "en",
  });
  try {
    for (const preset of builtinWorkbenches) {
      const binding = resolveWorkbenchBinding(
        preset.id,
        undefined,
        undefined,
        "en",
      )!;
      for (const material of binding.sampleMaterials) {
        assert.equal(material.kind, "bundled");
        const preview = async (item: typeof material) =>
          (
            await runtime.command({
              type: "workbench.samplePreview",
              material: item,
            })
          ).resource!;
        const en = await preview(material);
        assert.equal(en.title, material.label);
        const original = sampleForLocale(material, "zh-CN");
        assert.equal(original.kind, "bundled");
        const zh = await preview(original);
        assert.equal(zh.kind, en.kind, material.label);
        if (en.kind === "asset" || en.kind === "archive")
          assert.equal(en.previewError, undefined, material.label);
        if (en.kind === "text" || en.kind === "markdown")
          assert.doesNotMatch(en.content, han, material.label);
        if (material.path.endsWith(".xlsx")) assert.equal(en.kind, "text");
      }
    }
  } finally {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("both returns suites enforce the same decisions, tool permissions, and effects", () => {
  const load = (locale: "en" | "zh-CN") => {
    const binding = resolveWorkbenchBinding(
      "agent-development",
      undefined,
      undefined,
      locale,
    )!;
    const data = binding.sampleMaterials.find(
      (m) =>
        m.path.endsWith(".json") &&
        readFileSync(m.path, "utf8").includes('"cases"'),
    )!;
    return agentSuiteSchema
      .parse(JSON.parse(readFileSync(data.path, "utf8")))
      .cases.map((c) => {
        assert.ok("environment" in c);
        return {
          id: c.id,
          initial: c.environment.initial,
          actions: c.environment.tools.map(
            ({ name, args, when, set, limit }) => ({
              name,
              args,
              when,
              set,
              limit,
            }),
          ),
          turns: c.turns.map(({ allow, expected, expectState }) => ({
            allow,
            expected,
            expectState,
          })),
        };
      });
  };
  assert.deepEqual(load("en"), load("zh-CN"));
});

test("English bid materials work with the price checker and a mismatched total still fails", async () => {
  const dir = await realpath(
    await mkdtemp(path.join(tmpdir(), "selfme-bid-edition-")),
  );
  try {
    const binding = resolveWorkbenchBinding(
      "bid-preparation",
      undefined,
      undefined,
      "en",
    )!;
    const rates = await wordBody(
      readFileSync(
        binding.sampleMaterials.find(
          (m) => m.label === "Bidder and confirmed rates.docx",
        )!.path,
      ),
    );
    const prices = [...rates.matchAll(/CNY ([\d,]+\.\d{2})/g)]
      .slice(0, 3)
      .map((m) => Number(m[1].replaceAll(",", "")));
    assert.deepEqual(prices, [4200, 680, 950]);
    const rows = prices.map((rate, i) => {
      const n = i === 2 ? 1 : 3;
      return ["P0" + (i + 1), n, rate, n * rate].join(",");
    });
    await writeFile(
      path.join(dir, "rates.csv"),
      ["item,quantity,unit_price,amount", ...rows].join("\n"),
    );
    const check = async (total: string) => {
      await writeFile(path.join(dir, "bid.txt"), "Bid total: CNY " + total);
      return verifyWorkflowEvidence(
        "quote",
        dir,
        ["rates.csv", "bid.txt"],
        undefined,
        [],
        true,
      );
    };
    assert.equal((await check("15590.00")).quoteTotal, "15590.00");
    await assert.rejects(check("14910.00"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
