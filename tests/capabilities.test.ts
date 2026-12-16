import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  symlink,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store } from "../packages/engine/src/store.ts";
import { CapabilityService } from "../packages/engine/src/capabilities.ts";
import capabilityManifest from "../resources/capabilities/manifest.json" with { type: "json" };
async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), "selfme-capability-test-"));
  const store = new Store(path.join(dir, "db.sqlite"));
  const c = new CapabilityService(store);
  return {
    dir,
    store,
    c,
    close: async () => {
      store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test("local source inspection reads validated metadata without installing, changing state, or accepting escaping files", async () => {
  const e = await setup();
  try {
    const skill = path.join(e.dir, "chosen-folder"),
      plugin = path.join(e.dir, "chosen-plugin"),
      empty = path.join(e.dir, "empty");
    await mkdir(skill);
    await mkdir(plugin);
    await mkdir(empty);
    await writeFile(
      path.join(skill, "SKILL.md"),
      "---\nname: actual-skill\ndescription: Actual source description\n---\nRead the project.\n",
    );
    await mkdir(path.join(plugin, "review"));
    await writeFile(
      path.join(plugin, "review/SKILL.md"),
      "---\nname: review\ndescription: Review actual output\n---\nCheck it.\n",
    );
    await writeFile(
      path.join(plugin, "selfme-plugin.json"),
      JSON.stringify({
        schema: 1,
        name: "Actual package",
        version: "2.4.1",
        skills: ["review"],
      }),
    );
    const before = e.c.snapshot();
    const eventCount = () =>
      Number(e.store.db.prepare("SELECT COUNT(*) AS n FROM events").get()!.n);
    const events = eventCount();
    const metadata = e.c.inspect("skills", skill);
    assert.equal(metadata.name, "actual-skill");
    assert.equal(metadata.summary, "Actual source description");
    await writeFile(
      path.join(skill, "SKILL.md"),
      "---\nname: actual-skill\ndescription: >\n  A multiline description\n---\nRead the project.\n",
    );
    assert.equal(
      e.c.inspect("skills", skill).summary,
      "A multiline description",
      "the form shows the content of a YAML block scalar",
    );
    const packaged = e.c.inspect("plugins", plugin);
    assert.equal(packaged.name, "Actual package");
    assert.equal(packaged.version, "2.4.1");
    assert.equal(packaged.skillCount, 1);
    assert.throws(() => e.c.inspect("skills", empty), /没有找到 SKILL.md/);
    assert.throws(
      () => e.c.inspect("plugins", empty),
      /没有找到 selfme-plugin.json/,
    );
    assert.throws(
      () => e.c.inspect("skills", path.join(e.dir, "missing")),
      /实际存在/,
    );
    const outside = path.join(e.dir, "outside.md");
    await writeFile(
      outside,
      "---\nname: outside\ndescription: Not a declared file\n---\nOutside.\n",
    );
    await symlink(outside, path.join(empty, "SKILL.md"));
    assert.throws(() => e.c.inspect("skills", empty), /不在已添加/);
    assert.deepEqual(e.c.snapshot(), before);
    assert.equal(
      eventCount(),
      events,
      "inspection makes no configuration or installation change",
    );
  } finally {
    await e.close();
  }
});

test("default methods are loadable packaged resources, not catalogue promises; native services remain observational", async () => {
  const e = await setup();
  try {
    const s = e.c.snapshot();
    assert.deepEqual(
      s.entries
        .filter((x) => x.section === "skills")
        .map((x) => x.id)
        .sort(),
      capabilityManifest.skills.map((x) => x.id).sort(),
    );
    assert.deepEqual(
      s.entries.filter((x) => x.section === "connectors").map((x) => x.id),
      ["github", "tencent-docs"],
    );
    for (const x of s.entries.filter((x) => x.section === "skills")) {
      const loaded = e.c.load(x.id);
      assert.match(loaded.content, /^---\nname: /);
      assert.equal(loaded.sha256.length, 64);
      assert.ok(loaded.content.length > 250);
    }
    assert.equal(e.c.availability("browser-tools").available, false);
    e.c.observeMcp([{ name: "playwright", tools: { browser_navigate: {} } }]);
    assert.equal(e.c.availability("browser-tools").available, true);
    e.c.observeMcp([
      { name: "selfme_custom_ordinal", tools: { browser_navigate: {} } },
    ]);
    assert.equal(e.c.availability("browser-tools").available, true);

    assert.equal(e.c.availability("product-experience").available, true);
    assert.equal(e.c.availability("github").available, false);
    assert.equal(e.c.availability("tencent-docs").available, false);
    assert.throws(
      () => e.c.change("github", "connect", e.c.snapshot().revision),
      /连接器详情/,
    );
    e.c.change("product-improvement", "disable", e.c.snapshot().revision);
    assert.equal(e.c.availability("product-experience").available, false);
    assert.equal(
      e.c.availability("product-experience").dependency,
      "quality-delivery",
    );
    assert.equal(
      e.c.availability("product-experience").dependency,
      "quality-delivery",
    );
    assert.throws(() => e.c.load("product-experience"), /未启用/);
  } finally {
    await e.close();
  }
});
test("custom skill imports preserve sources, reject escapes and persist independent enable state", async () => {
  const e = await setup();
  try {
    const source = path.join(e.dir, "skill");
    await mkdir(source);
    await writeFile(
      path.join(source, "SKILL.md"),
      "---\nname: custom-method\ndescription: A focused custom method\n---\nUse the supplied project contract.\n",
    );
    const id = e.c.add(
      {
        section: "skills",
        name: "行业方法",
        summary: "明确领域约束",
        source: { kind: "directory", location: source },
      },
      e.c.snapshot().revision,
    );
    assert.match(e.c.load(id).content, /project contract/);
    assert.throws(
      () =>
        e.c.add(
          {
            section: "skills",
            name: "重复",
            summary: "",
            source: { kind: "directory", location: source },
          },
          e.c.snapshot().revision,
        ),
      /已经添加/,
    );
    await writeFile(path.join(e.dir, "private.txt"), "unrelated");
    await symlink(
      path.join(e.dir, "private.txt"),
      path.join(source, "escaped.md"),
    );
    assert.throws(() => e.c.load(id, "escaped.md"), /目录/);
    assert.throws(() => e.c.load(id, "../private.txt"), /目录/);
    e.c.change(id, "disable", e.c.snapshot().revision);
    const reopened = new CapabilityService(e.store);
    assert.equal(reopened.availability(id).label, "已停用");
    e.c.change(id, "remove-custom", e.c.snapshot().revision);
    assert.match(
      await readFile(path.join(source, "SKILL.md"), "utf8"),
      /custom-method/,
    );
  } finally {
    await e.close();
  }
});
test("local plugin manifests load bounded contained skills; MCP declarations never pretend to have connected", async () => {
  const e = await setup();
  try {
    const root = path.join(e.dir, "plugin");
    await mkdir(path.join(root, "skills", "review"), { recursive: true });
    await writeFile(
      path.join(root, "selfme-plugin.json"),
      JSON.stringify({ schema: 1, skills: ["skills/review"] }),
    );
    await writeFile(
      path.join(root, "skills/review/SKILL.md"),
      "---\nname: package-review\ndescription: Package review\n---\nReview actual behavior.",
    );
    const id = e.c.add(
      {
        section: "plugins",
        name: "团队插件",
        summary: "",
        source: { kind: "directory", location: root },
      },
      e.c.snapshot().revision,
    );
    assert.match(e.c.load(id + ":0").content, /actual behavior/);
    e.c.change(id, "remove", e.c.snapshot().revision);
    assert.throws(() => e.c.load(id + ":0"), /插件/);
    const service = e.c.add(
      {
        section: "mcp",
        name: "本地服务",
        summary: "",
        source: { kind: "http", location: "http://127.0.0.1:12345/mcp" },
      },
      e.c.snapshot().revision,
    );
    assert.equal(e.c.availability(service).available, false);
    const config = e.c.mcpConfig();
    assert.ok(
      Object.keys(config).every((k) => k.startsWith("mcp_servers.selfme_")),
    );
    e.c.change(service, "enable", e.c.snapshot().revision);
    e.c.observeMcp([
      { name: "selfme_" + service.replaceAll("-", "_"), tools: { read: {} } },
    ]);
    assert.equal(e.c.availability(service).available, true);
    const reopened = new CapabilityService(e.store);
    assert.equal(reopened.availability(service).available, false);
    assert.throws(
      () =>
        e.c.add(
          {
            section: "connectors",
            name: "bad",
            summary: "",
            source: {
              kind: "http",
              location: "https://user:secret@example.com/api",
            },
          },
          e.c.snapshot().revision,
        ),
      /账号密码/,
    );
  } finally {
    await e.close();
  }
});
