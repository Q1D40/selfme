import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  CapabilityMethodContent,
  ConnectorCheck,
} from "../packages/contracts/src/capability-editor.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";
import {
  capabilitySkillFile,
  skillFilePurpose,
  splitSkillFile,
} from "../packages/contracts/src/skill-file.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { ownedMcpServerName } from "../packages/engine/src/native-capabilities.ts";
import { listConnectorTools } from "../packages/engine/src/capability-mcp.ts";
import { composerSources } from "../apps/studio/src/composer-sources.ts";

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "selfme-capability-editor-"));
  const database = path.join(dir, "state.sqlite");
  const vault = new Map<string, string>();
  const open = () =>
    new Runtime(new Store(database), {
      customConnectorCredentials: (id) => ({
        async read() {
          return vault.get(id) ?? null;
        },
        async write(value) {
          vault.set(id, value);
        },
        async clear() {
          vault.delete(id);
        },
      }),
    });
  let runtime = open();
  return {
    dir,
    vault,
    get runtime() {
      return runtime;
    },
    async reopen() {
      await runtime.close();
      runtime = open();
    },
    async close() {
      await runtime.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("copying a built-in skill keeps its purpose, full body and supporting-file order", async () => {
  const f = await fixture();
  try {
    const id = "product-writing";
    const c = f.runtime;
    const file = c.capabilities.readResource(
      id,
      "resources/capabilities/skills/product-writing/SKILL.md",
    ).content;
    const document = (
      await c.command({
        type: "capabilities.editor.open",
        kind: "skill",
        mode: "copy",
        source: { kind: "entry", id },
      })
    ).capabilityEditor!;
    assert.equal(document.content.kind, "skill");
    assert.equal(document.content.summary, skillFilePurpose(file));
    const withoutLocalLinkPaths = (text: string) =>
      text.replace(/\]\((?!https?:)[^\n)]+\)/g, "](file)");
    assert.equal(
      withoutLocalLinkPaths(document.content.instructions),
      withoutLocalLinkPaths(splitSkillFile(file).body.trim()),
    );
    const listed = c.capabilities
      .get(id)
      .displayResources!.flatMap((resource) => {
        if (typeof resource === "string" || !resource.path) return [];
        const name = path.posix.basename(resource.path);
        return name === "SKILL.md" ? [] : [name];
      });
    assert.deepEqual(
      document.content.files.map((item) => path.posix.basename(item.path)),
      listed,
    );

    const attachment = {
      path: "assets/我的说明.md",
      text: "# 文件正文里的标题",
    };
    const savedId = (
      await c.command({
        type: "capabilities.editor.save",
        id: document.id,
        content: {
          ...document.content,
          name: "产品内容副本",
          files: [...document.content.files, attachment],
        },
      })
    ).capabilityEntryId!;
    const paths = [
      ...document.content.files.map(({ path }) => path),
      attachment.path,
    ];
    const saved = c.capabilities.get(savedId);
    assert.deepEqual(saved.resources, paths);
    assert.deepEqual(saved.displayResources?.at(-1), {
      path: attachment.path,
      title: "我的说明.md",
    });
    const reopened = (
      await c.command({
        type: "capabilities.editor.open",
        kind: "skill",
        mode: "edit",
        source: { kind: "entry", id: savedId },
      })
    ).capabilityEditor!;
    assert.deepEqual(
      reopened.content.files.map(({ path }) => path),
      paths,
    );
  } finally {
    await f.close();
  }
});

test("reopening a legacy draft keeps borrowed files with their skill and preserves package bytes on metadata edits", async () => {
  const f = await fixture();
  try {
    const c = f.runtime;
    const folder = path.join(
      f.dir,
      "capability-packages",
      "created-legacy",
      "review",
    );
    const method = "methods/1/skills/product-writing";
    const guide = "methods/1/templates/guide.md";
    const shared = "assets/independent.md";
    const common = "assets/shared.md";
    const original =
      "---\nname: product-writing\ndescription: A reusable method\nmetadata:\n  version: 0.9.3\n---\n\n[Guide](../../templates/guide.md) and [Shared](../../../../assets/shared.md)\n";
    const initial = [
      [method + "/SKILL.md", original],
      [guide, "A skill-owned guide."],
      [shared, "A separately added plugin file."],
      [common, "Shared by the plugin."],
      [
        "selfme-plugin.json",
        JSON.stringify({
          schema: 1,
          name: "Legacy pack",
          version: "1.0.0",
          skills: [method],
          resources: [guide, shared, common],
        }),
      ],
    ];
    for (const [file, content] of initial) {
      const target = path.join(folder, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    const id = c.capabilities.add(
      {
        name: "Legacy pack",
        summary: "Before editing",
        section: "plugins",
        source: { kind: "directory", location: folder },
      },
      c.capabilities.snapshot().revision,
    );
    const [member] = c.capabilities.get(id).components!;
    assert.equal(c.capabilities.get(member).name, "产品内容");
    assert.equal(c.capabilities.get(member).authoredInPlugin, undefined);
    assert.equal(c.capabilities.get(member).version, "");
    assert.deepEqual(
      c.capabilities
        .get(id)
        .displayResources?.map(
          (resource) => typeof resource === "object" && resource.path,
        ),
      ["selfme-plugin.json", shared, common],
    );
    assert.equal(
      c.capabilities.readResource(member, "../../templates/guide.md").content,
      "A skill-owned guide.",
    );
    const open = async () =>
      (
        await c.command({
          type: "capabilities.editor.open",
          mode: "edit",
          kind: "plugin",
          source: { kind: "entry", id },
        })
      ).capabilityEditor!;
    const document = await open();
    assert.equal(document.content.kind, "plugin");
    assert.deepEqual(
      document.content.files.map(({ path }) => path),
      [shared, common],
    );
    assert.deepEqual(document.skillExternalFiles?.[method], [
      { path: "../../templates/guide.md", packagePath: guide },
      { path: "../../../../assets/shared.md", packagePath: common },
    ]);
    assert.equal(
      c.capabilities.readResource(member, "../../../../assets/shared.md")
        .content,
      initial[3][1],
    );
    const content = {
      ...document.content,
      summary: "After editing",
      version: "2.0.0",
    };
    const preview = (
      await c.command({
        type: "capabilities.editor.preview",
        id: document.id,
        content,
      })
    ).capabilityEditorFile!;
    await c.command({
      type: "capabilities.editor.save",
      id: document.id,
      content,
    });
    const updated = c.capabilities.get(id).source!.location;
    assert.equal(
      await readFile(path.join(updated, "selfme-plugin.json"), "utf8"),
      preview.text,
    );
    for (const [file, text] of initial.slice(0, -1))
      assert.equal(await readFile(path.join(updated, file), "utf8"), text);
    assert.equal(
      (await readdir(updated, { recursive: true, withFileTypes: true })).filter(
        (file) => file.isFile(),
      ).length,
      initial.length,
    );
    assert.equal(c.capabilities.get(member).version, "");
    const copy = (
      await c.command({
        type: "capabilities.editor.open",
        mode: "copy",
        kind: "skill",
        source: { kind: "entry", id: member },
      })
    ).capabilityEditor!;
    assert.ok(
      copy.content.files.some(({ path }) => path.endsWith("/guide.md")),
    );
    assert.ok(
      !copy.content.files.some(({ path }) => path.endsWith("independent.md")),
    );
    const remove = await open();
    assert.equal(remove.content.kind, "plugin");
    await c.command({
      type: "capabilities.editor.save",
      id: remove.id,
      content: { ...remove.content, bundledSkills: [] },
    });
    const next = c.capabilities.get(id);
    assert.deepEqual(next.components, []);
    assert.deepEqual(await readdir(next.source!.location), [
      "assets",
      "selfme-plugin.json",
    ]);
    assert.equal(
      await readFile(path.join(next.source!.location, shared), "utf8"),
      initial[2][1],
    );
    assert.equal(
      await readFile(path.join(next.source!.location, common), "utf8"),
      initial[3][1],
    );
  } finally {
    await f.close();
  }
});

test("manual plugin references use the original skill and save no second copy", async () => {
  const f = await fixture();
  try {
    const c = f.runtime;
    const open = async (kind: "plugin" | "skill", id?: string) =>
      (
        await c.command({
          type: "capabilities.editor.open",
          kind,
          mode: id ? "edit" : "new",
          ...(id ? { source: { kind: "entry", id } } : {}),
        })
      ).capabilityEditor!;
    const original = await open("skill");
    assert.equal(original.content.kind, "skill");
    const skill = (
      await c.command({
        type: "capabilities.editor.save",
        id: original.id,
        content: {
          ...original.content,
          slug: "source-check",
          name: "源文件核对",
          summary: "核对资料",
          instructions: "按来源核对。",
          files: [{ path: "assets/checklist.md", text: "Source checklist" }],
        },
      })
    ).capabilityEntryId!;
    const create = await open("plugin");
    assert.equal(create.content.kind, "plugin");
    const resource = {
      type: "capabilities.editor.skill",
      id: create.id,
      skillId: skill,
    } as const;
    const preview = (await c.command(resource)).creationSkill!;
    const skillFile = (
      await c.command({
        ...resource,
        file: { path: "SKILL.md", digest: preview.digest },
      })
    ).creationFile!;
    assert.deepEqual(preview.files, ["SKILL.md", "assets/checklist.md"]);
    const pluginContent = {
      ...create.content,
      name: "核对插件",
      summary: "组合方法",
      skillIds: [skill],
    };
    const manifest = (
      await c.command({
        type: "capabilities.editor.preview",
        id: create.id,
        content: pluginContent,
      })
    ).capabilityEditorFile!.text!;
    const plugin = (
      await c.command({
        type: "capabilities.editor.save",
        id: create.id,
        content: pluginContent,
      })
    ).capabilityEntryId!;
    const entry = c.capabilities.get(plugin);
    assert.deepEqual(entry.components, [skill]);
    assert.deepEqual(entry.skillRefs, [skill]);
    assert.deepEqual(await readdir(entry.source!.location), [
      "selfme-plugin.json",
    ]);
    assert.equal(
      await readFile(
        path.join(entry.source!.location, "selfme-plugin.json"),
        "utf8",
      ),
      manifest,
    );
    assert.equal(
      c.capabilities.readResource(skill, "SKILL.md").content,
      skillFile.text,
    );
    const edit = await open("skill", skill);
    await c.command({
      type: "capabilities.editor.save",
      id: edit.id,
      content: { ...edit.content, summary: "独立更新的用途" },
    });
    assert.equal(c.capabilities.get(skill).summary, "独立更新的用途");
    assert.equal(
      c.capabilities.load(entry.components![0], "assets/checklist.md").content,
      "Source checklist",
    );
    assert.match(
      c.capabilities.load(entry.components![0]).content,
      /独立更新的用途/,
    );
    const pluginEdit = await open("plugin", plugin);
    assert.equal(pluginEdit.content.kind, "plugin");
    assert.deepEqual(pluginEdit.content.skillIds, [skill]);
    assert.deepEqual(pluginEdit.content.bundledSkills, []);
    await assert.rejects(
      c.command({
        type: "capabilities.editor.save",
        id: pluginEdit.id,
        content: {
          ...pluginEdit.content,
          bundledSkills: [
            {
              directory: "skills/source-check",
              definition: {
                ...edit.content,
                kind: "skill",
                slug: "source-check",
                name: "源文件核对",
                files: [],
              },
            },
          ],
        },
      }),
      /已经包含同一项技能/,
    );
    const copy = (
      await c.command({
        type: "capabilities.editor.open",
        kind: "plugin",
        mode: "copy",
        source: { kind: "entry", id: plugin },
      })
    ).capabilityEditor!;
    const copied = (
      await c.command({
        type: "capabilities.editor.save",
        id: copy.id,
        content: { ...copy.content, name: "核对插件副本" },
      })
    ).capabilityEntryId!;
    assert.deepEqual(c.capabilities.get(copied).components, [skill]);
    const change = (id: string, action: "disable" | "remove-custom") =>
      c.command({
        type: "capabilities.change",
        id,
        action,
        expectedRevision: c.capabilities.snapshot().revision,
      });
    await change(copied, "disable");
    assert.ok(c.capabilities.availability(skill).available);
    await change(copied, "remove-custom");
    assert.ok(c.capabilities.get(skill));
    await assert.rejects(change(skill, "remove-custom"), /核对插件/);
    await change(skill, "disable");
    assert.equal(c.capabilities.availability(plugin).dependency, skill);
    assert.equal(c.capabilities.availability(plugin).available, false);
    c.capabilities.change(skill, "enable", c.capabilities.snapshot().revision);
    assert.ok(c.capabilities.availability(plugin).available);
    assert.equal(
      (
        await c.command({
          type: "capabilities.editor.save",
          id: pluginEdit.id,
          content: { ...pluginEdit.content, skillIds: ["product-writing"] },
        })
      ).capabilityEntryId,
      plugin,
    );
    assert.deepEqual(c.capabilities.get(plugin).skillRefs, ["product-writing"]);
    assert.equal(c.capabilities.get(skill).name, "源文件核对");
    await change(skill, "remove-custom");
    assert.throws(() => c.capabilities.get(skill), /已不存在/);
  } finally {
    await f.close();
  }
});

test("folder intake and edits produce readable skill files with stable IDs and independent copies", async () => {
  const f = await fixture();
  try {
    const dir = path.join(f.dir, "source");
    await mkdir(path.join(dir, "references"), { recursive: true });
    const source =
      "---\nname: test-method\ndescription: >-\n  A description with\n  folded lines.\nlicense: MIT\ncompatibility: Local files\nmetadata:\n  owner: Review team\n---\nSee [guide](references/Guide.md).";
    await writeFile(path.join(dir, "SKILL.md"), source);
    await writeFile(
      path.join(dir, "references", "Guide.md"),
      "Read this evidence.",
    );
    const c = f.runtime;
    const open = {
      type: "capabilities.editor.open",
      kind: "skill",
      mode: "new",
      source: { kind: "folder", path: dir },
    } as const;
    await assert.rejects(c.command(open), /选择/);
    await c.command({ type: "attachment.grant", paths: [dir] });
    const document = (await c.command(open)).capabilityEditor!;
    assert.equal(document.content.kind, "skill");
    assert.equal(document.content.summary, "A description with folded lines.");
    const resource = await c.command({
      type: "capabilities.editor.file",
      id: document.id,
      path: "references/Guide.md",
    });
    assert.equal(resource.capabilityEditorFile?.text, "Read this evidence.");
    const method = { ...document.content, name: "Evidence method" };
    const preview = capabilitySkillFile(method, document.skillHeaders[""]);
    assert.match(
      preview,
      /license: MIT\ncompatibility: Local files\nmetadata:\n  owner: Review team/,
    );
    const saved = await c.command({
      type: "capabilities.editor.save",
      id: document.id,
      content: method,
    });
    const id = saved.capabilityEntryId!;
    const skillFolder = () =>
      c.command({
        type: "resource.file",
        source: { kind: "skill-folder", skillId: id },
      });
    const firstFolder = (await skillFolder()).localFile!;
    assert.equal(
      firstFolder.path,
      await realpath(c.capabilities.get(id).source!.location),
    );
    assert.notEqual(firstFolder.path, await realpath(dir));
    assert.equal(firstFolder.kind, "folder");
    assert.equal(firstFolder.canOpen, true);
    await assert.rejects(
      c.command({
        type: "resource.file",
        source: { kind: "skill-folder", skillId: "product-writing" },
      }),
      /没有本地文件夹入口/,
    );
    assert.equal(c.capabilities.readResource(id, "SKILL.md").content, preview);
    assert.equal(
      await readFile(
        path.join(c.capabilities.get(id).source!.location, "SKILL.md"),
        "utf8",
      ),
      preview,
    );
    assert.equal(
      c.capabilities.load(id, "references/Guide.md").content,
      "Read this evidence.",
    );

    const edit = (
      await c.command({
        type: "capabilities.editor.open",
        kind: "skill",
        mode: "edit",
        source: { kind: "entry", id },
      })
    ).capabilityEditor!;
    assert.equal(edit.content.kind, "skill");
    const revised = {
      ...edit.content,
      name: "  Revised method  ",
      instructions: "\n# New workflow\n[Read](references/Guide.md)\n\n",
    } satisfies CapabilityMethodContent;
    const invalid = { ...revised, files: [] };
    await assert.rejects(
      c.command({
        type: "capabilities.editor.save",
        id: edit.id,
        content: invalid,
      }),
      /缺少包内资源/,
    );
    assert.equal(c.capabilities.get(id).name, "Evidence method");
    assert.equal(
      (
        await c.command({
          type: "capabilities.editor.save",
          id: edit.id,
          content: revised,
        })
      ).capabilityEntryId,
      id,
    );
    assert.equal(
      c.capabilities.load(id).content,
      capabilitySkillFile(revised, edit.skillHeaders[""]),
    );
    const editedFolder = (await skillFolder()).localFile!;
    assert.equal(
      editedFolder.path,
      await realpath(c.capabilities.get(id).source!.location),
    );
    assert.notEqual(editedFolder.path, firstFolder.path);

    const copy = (
      await c.command({
        type: "capabilities.editor.open",
        kind: "skill",
        mode: "copy",
        source: { kind: "entry", id },
      })
    ).capabilityEditor!;
    const copiedId = (
      await c.command({
        type: "capabilities.editor.save",
        id: copy.id,
        content: { ...copy.content, name: "Other method" },
      })
    ).capabilityEntryId!;
    assert.notEqual(copiedId, id);
    assert.equal(await readFile(path.join(dir, "SKILL.md"), "utf8"), source);
    await rm(dir, { recursive: true });
    await f.reopen();
    assert.equal(
      f.runtime.capabilities.load(copiedId, "references/Guide.md").content,
      "Read this evidence.",
    );
    assert.equal(f.runtime.capabilities.get(id).name, "Revised method");
  } finally {
    await f.close();
  }
});

test(
  "skills preserve owner execution for folder intake, picked files, edits and copies",
  { skip: process.platform === "win32" },
  async () => {
    const f = await fixture();
    try {
      const c = f.runtime;
      const origin = path.join(f.dir, "executable-skill");
      await mkdir(origin);
      const originalScript = path.join(origin, "check.sh");
      const pickedScript = path.join(f.dir, "verify.sh");
      const script = (output: string) =>
        `#!/bin/sh\nprintf '%s\\n' '${output}'\n`;
      await writeFile(
        path.join(origin, "SKILL.md"),
        "---\nname: executable-skill\ndescription: Verify the result\n---\nRun the check script.\n",
      );
      await writeFile(originalScript, script("imported"));
      await chmod(originalScript, 0o755);
      await writeFile(pickedScript, script("selected"));
      await chmod(pickedScript, 0o750);
      await c.command({
        type: "attachment.grant",
        paths: [origin, pickedScript],
      });
      const imported = (
        await c.command({
          type: "capabilities.editor.open",
          kind: "skill",
          mode: "new",
          source: { kind: "folder", path: origin },
        })
      ).capabilityEditor!;
      const save = async (id: string, content: CapabilityMethodContent) =>
        (await c.command({ type: "capabilities.editor.save", id, content }))
          .capabilityEntryId!;
      const id = await save(imported.id, {
        ...imported.content,
        files: [
          ...imported.content.files,
          { path: "assets/verify.sh", fromFile: pickedScript },
          { path: "assets/plain.sh", text: script("plain text") },
        ],
      });
      const assertExecutable = async (
        id: string,
        relative: string,
        expected: string,
      ) => {
        const file = path.join(
          c.capabilities.get(id).source!.location,
          relative,
        );
        assert.equal((await stat(file)).mode & 0o777, 0o700);
        assert.equal(execFileSync(file, { encoding: "utf8" }).trim(), expected);
      };
      await assertExecutable(id, "check.sh", "imported");
      await assertExecutable(id, "assets/verify.sh", "selected");

      const edit = (
        await c.command({
          type: "capabilities.editor.open",
          kind: "skill",
          mode: "edit",
          source: { kind: "entry", id },
        })
      ).capabilityEditor!;
      const files = edit.content.files.map((file) =>
        file.path === "check.sh"
          ? { ...file, path: "scripts/renamed.sh", text: script("edited") }
          : file,
      );
      assert.equal(await save(edit.id, { ...edit.content, files }), id);
      await assertExecutable(id, "scripts/renamed.sh", "edited");
      const copy = (
        await c.command({
          type: "capabilities.editor.open",
          kind: "skill",
          mode: "copy",
          source: { kind: "entry", id },
        })
      ).capabilityEditor!;
      const copyId = await save(copy.id, {
        ...copy.content,
        name: "Executable skill copy",
      });
      await assertExecutable(copyId, "scripts/renamed.sh", "edited");
      await assertExecutable(copyId, "assets/verify.sh", "selected");
      assert.equal(
        (
          await stat(
            path.join(
              c.capabilities.get(copyId).source!.location,
              "assets/plain.sh",
            ),
          )
        ).mode & 0o777,
        0o600,
      );
      assert.equal((await stat(originalScript)).mode & 0o777, 0o755);
      assert.equal((await stat(pickedScript)).mode & 0o777, 0o750);
    } finally {
      await f.close();
    }
  },
);

test("startup separates managed plugin skills once, keeps ids, attachments, links and individual switches", async () => {
  const f = await fixture();
  try {
    const dir = path.join(
      f.dir,
      "capability-packages",
      "created-legacy",
      "my-pack",
    );
    const raw = JSON.stringify({
      schema: 1,
      name: "Earlier pack",
      version: "1.0.0",
      skills: ["skills/foo", "skills/bar"],
      skillKeys: ["alpha", "beta"],
      skillRefs: ["product-writing"],
      resources: ["assets/note.md", "assets/other.md"],
    });
    for (const slug of ["foo", "bar"]) {
      const folder = path.join(dir, "skills", slug);
      await mkdir(folder, { recursive: true });
      await writeFile(
        path.join(folder, "SKILL.md"),
        capabilitySkillFile({
          name: "Earlier " + slug,
          slug,
          summary: "Review sources.",
          instructions:
            slug === "foo"
              ? "Use [note](../../assets/note.md)."
              : "Read the supplied document.",
        }),
      );
    }
    await mkdir(path.join(dir, "assets"));
    await writeFile(path.join(dir, "assets/note.md"), "[more](other.md)");
    await writeFile(path.join(dir, "assets/other.md"), "[return](note.md)");
    await writeFile(path.join(dir, "skills/foo/check.sh"), "exit 0", {
      mode: 0o700,
    });
    await writeFile(path.join(dir, "selfme-plugin.json"), raw);
    const initial = f.runtime.capabilities;
    const id = initial.add(
      {
        section: "plugins",
        name: "Earlier pack",
        summary: "Legacy methods.",
        source: { kind: "directory", location: dir },
      },
      initial.revision,
    );
    const [one, two] = initial.get(id).components!;
    assert.equal(initial.get(one).packageId, id);
    initial.change(two, "disable", initial.revision);
    await f.reopen();
    const c = f.runtime.capabilities;
    assert.deepEqual(c.get(id).skillRefs, [one, two, "product-writing"]);
    assert.equal(c.get(one).packageId, undefined);
    assert.ok(c.editablePackage(c.get(one)));
    assert.equal(c.availability(two).available, false);
    assert.match(c.load(one).content, /resources\/assets\/note.md/);
    assert.equal(
      c.readResource(one, "resources/assets/other.md").content,
      "[return](note.md)",
    );
    const script = path.join(c.get(one).source!.location, "check.sh");
    assert.equal(await readFile(script, "utf8"), "exit 0");
    if (process.platform !== "win32")
      assert.ok((await stat(script)).mode & 0o100);
    assert.equal(
      await readFile(path.join(dir, "selfme-plugin.json"), "utf8"),
      raw,
    );
    assert.throws(
      () => c.change(one, "remove-custom", c.revision),
      /Earlier pack/,
    );
    const revision = c.revision;
    const folder = c.get(id).source!.location;
    await f.reopen();
    const next = f.runtime.capabilities;
    assert.equal(next.revision, revision);
    assert.equal(next.get(id).source!.location, folder);
    next.change(id, "remove-custom", revision);
    assert.equal(next.availability(two).available, false);
    assert.ok(next.availability(one).available);
    assert.equal(next.get(one).name, "Earlier foo");
  } finally {
    await f.close();
  }
});

test("a conflict in the second skill rolls back the first and allows retrying the same plugin", async () => {
  const f = await fixture();
  try {
    const c = f.runtime;
    const dir = path.join(f.dir, "capability-packages");
    await mkdir(dir, { recursive: true });
    const before = await readdir(dir);
    const revision = c.capabilities.revision;
    const form = (
      await c.command({
        type: "capabilities.editor.open",
        kind: "plugin",
        mode: "new",
      })
    ).capabilityEditor!;
    assert.equal(form.content.kind, "plugin");
    const create = (name: string) => ({
      ...form.content,
      name: "A transactional plugin",
      summary: "Review and publish.",
      bundledSkills: ["Early step", name].map((label, i) => ({
        directory: "skills/step-" + i,
        definition: {
          kind: "skill" as const,
          name: label,
          slug: "step-" + i,
          summary: "Review the source.",
          instructions: "Report the evidence.",
          files: [],
        },
      })),
    });
    const save = (name: string) =>
      c.command({
        type: "capabilities.editor.save",
        id: form.id,
        content: create(name),
      });
    await assert.rejects(
      save(c.capabilities.get("product-writing").name),
      /同名技能/,
    );
    assert.equal(c.capabilities.revision, revision);
    assert.ok(!c.capabilities.hasMethodName("skills", "Early step"));
    assert.deepEqual(await readdir(dir), before);
    const plugin = (await save("Another step")).capabilityEntryId!;
    assert.equal(c.capabilities.get(plugin).skillRefs?.length, 2);
    await f.reopen();
    assert.equal(f.runtime.capabilities.get(plugin).skillRefs?.length, 2);
  } finally {
    await f.close();
  }
});

test("plugin creation publishes editable standalone methods and copies reuse their identities", async () => {
  const f = await fixture();
  try {
    const c = f.runtime;
    const open = (mode: "edit" | "copy", id: string) =>
      c.command({
        type: "capabilities.editor.open",
        kind: "plugin",
        mode,
        source: { kind: "entry", id },
      });
    const save = async (id: string, content: CapabilityMethodContent) =>
      (await c.command({ type: "capabilities.editor.save", id, content }))
        .capabilityEntryId!;
    const resource = path.join(f.dir, "note.md");
    await writeFile(resource, "An actual attached resource.");
    await c.command({ type: "attachment.grant", paths: [resource] });
    const draft = (
      await c.command({
        type: "capabilities.editor.open",
        kind: "plugin",
        mode: "new",
      })
    ).capabilityEditor!;
    assert.equal(draft.content.kind, "plugin");
    const member = (slug: string, name: string) => ({
      directory: "skills/" + slug,
      definition: {
        kind: "skill" as const,
        slug,
        name,
        summary: "Use verifiable evidence.",
        instructions: "Read the brief.",
        files: [],
      },
    });
    const id = await save(draft.id, {
      ...draft.content,
      name: "My delivery pack",
      summary: "Two review steps",
      files: [{ path: "assets/note.md", fromFile: resource }],
      toolIds: ["browser-tools"],
      bundledSkills: [
        member("source-check", "Source check"),
        member("delivery-check", "Delivery check"),
      ],
    });
    const [one, two] = c.capabilities.get(id).components!;
    assert.equal(c.capabilities.get(two).name, "Delivery check");
    const originalFolder = c.capabilities.get(id).source!.location;
    const manifestPath = path.join(originalFolder, "selfme-plugin.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.deepEqual(manifest.skills, []);
    assert.deepEqual(manifest.skillRefs, [one, two]);
    assert.equal(c.capabilities.get(two).packageId, undefined);
    assert.ok(c.capabilities.editablePackage(c.capabilities.get(two)));
    assert.deepEqual((await readdir(originalFolder)).sort(), [
      "assets",
      "selfme-plugin.json",
    ]);
    const folder = {
      type: "resource.file",
      source: { kind: "plugin-folder", pluginId: id },
    } as const;
    const before = (await c.command(folder)).localFile!;
    assert.equal(before.kind, "folder");
    assert.equal(before.path, originalFolder);
    await assert.rejects(
      c.command({ ...folder, source: { ...folder.source, pluginId: two } }),
      /没有本地文件夹入口/,
    );
    assert.match(c.capabilities.load(two).content, /Read the brief/);
    assert.equal(
      c.capabilities.readResource(id, "assets/note.md").content,
      "An actual attached resource.",
    );
    const edit = (await open("edit", id)).capabilityEditor!;
    assert.equal(edit.content.kind, "plugin");
    assert.deepEqual(edit.content.bundledSkills, []);
    assert.deepEqual(edit.content.skillIds, [one, two]);
    const skill = (
      await c.command({
        type: "capabilities.editor.open",
        kind: "skill",
        mode: "edit",
        source: { kind: "entry", id: two },
      })
    ).capabilityEditor!;
    assert.equal(skill.content.kind, "skill");
    assert.match(skill.skillHeaders[""], /selfme-display-name: Delivery check/);
    await save(skill.id, {
      ...skill.content,
      instructions: "Verify the staged result.",
    });
    assert.match(c.capabilities.load(two).content, /Verify the staged result/);
    assert.equal(
      await save(edit.id, {
        ...edit.content,
        version: "2.0.0",
        skillIds: [two],
      }),
      id,
    );
    assert.deepEqual(c.capabilities.get(id).components, [two]);
    assert.equal(c.capabilities.get(one).name, "Source check");
    const after = (await c.command(folder)).localFile!;
    assert.notEqual(after.path, before.path);
    assert.equal(after.path, c.capabilities.get(id).source!.location);
    assert.equal(c.capabilities.get(id).version, "2.0.0");

    const authorCopy = (await open("copy", id)).capabilityEditor!;
    const authorCopyId = await save(authorCopy.id, {
      ...authorCopy.content,
      name: "My delivery pack copy",
    });
    const [copiedAuthor] = c.capabilities.get(authorCopyId).components!;
    assert.equal(copiedAuthor, two);
    assert.equal(c.capabilities.get(copiedAuthor).packageId, undefined);
    assert.equal(c.capabilities.get(copiedAuthor).authoredInPlugin, undefined);

    const builtin = (await open("copy", "design-studio")).capabilityEditor!;
    const copiedId = await save(builtin.id, {
      ...builtin.content,
      name: "My design pack",
    });
    const copied = c.capabilities.get(copiedId);
    assert.ok(
      copied.components?.every(
        (id) => !c.capabilities.get(id).authoredInPlugin,
      ),
    );
    assert.deepEqual(copied.tools, ["browser-tools"]);
    assert.deepEqual(
      copied.skillRefs,
      c.capabilities.get("design-studio").components,
    );
    assert.equal(
      copied.components?.length,
      c.capabilities.get("design-studio").components?.length,
    );
    assert.match(
      c.capabilities.load(copied.components![0]).content,
      /interaction-design/,
    );
    assert.match(
      c.capabilities.readResource(copiedId, "templates/task-check.md").content,
      /核对|验证/,
    );
  } finally {
    await f.close();
  }
});

const respond = (response: ServerResponse, value: unknown) =>
  response
    .writeHead(200, { "Content-Type": "application/json" })
    .end(JSON.stringify(value));
async function body(request: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part);
  return Buffer.concat(parts).toString();
}
async function mcp(
  request: IncomingMessage,
  response: ServerResponse,
  available: boolean,
) {
  if (!available) {
    response.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
    return;
  }
  if (request.method !== "POST") {
    response.writeHead(405).end();
    return;
  }
  const call = JSON.parse(await body(request));
  if (call.id === undefined) {
    response.writeHead(202).end();
    return;
  }
  let result: unknown;
  if (call.method === "initialize")
    result = {
      protocolVersion: call.params.protocolVersion,
      serverInfo: { name: "local-fixture", version: "1" },
      capabilities: { tools: {} },
    };
  else if (call.method === "tools/list")
    result = call.params?.cursor
      ? {
          tools: [
            {
              name: request.url === "/duplicate" ? "read_first" : "read_second",
              inputSchema: { type: "object" },
            },
          ],
        }
      : {
          tools: [{ name: "read_first", inputSchema: { type: "object" } }],
          nextCursor: "next",
        };
  else if (call.method === "tools/call")
    result = { content: [{ type: "text", text: "Evidence from the service" }] };
  respond(response, { jsonrpc: "2.0", id: call.id, result });
}

async function restored(runtime: Runtime, id: string) {
  const signal = AbortSignal.timeout(5000);
  while (runtime.capabilities.availability(id).checking)
    await once(runtime, "snapshot", { signal });
}

function assertConnector(runtime: Runtime, id: string, enabled: boolean) {
  const snapshot = runtime.snapshot();
  const entry = snapshot.capabilities!.entries.find((e) => e.id === id)!;
  assert.equal(entry.availability.available, enabled);
  assert.equal(entry.toolCount, enabled ? 2 : undefined);
  const choice = composerSources({ snapshot, tr: (text) => text }).find(
    (s) => s.reference?.kind === "connector" && s.reference.id === id,
  );
  assert.ok(choice);
  assert.equal(!!choice.disabled, !enabled);
  for (const tool of AGENT_TOOL_IDS) {
    const name = ownedMcpServerName(id, tool);
    const config = runtime.capabilities.mcpConfig([], true, tool);
    assert.equal(
      (config["mcp_servers." + name] as { enabled: boolean }).enabled,
      enabled,
      tool,
    );
    assert.equal(
      runtime.capabilities.connectorInstructions(config, tool).includes(name),
      enabled,
      tool,
    );
  }
}

test("MCP discovery must not overwrite an earlier tool with the same name on a later page", async () => {
  const server = createServer(
    (request, response) => void mcp(request, response, true),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base =
    "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const list = (path: string) =>
    listConnectorTools(
      { kind: "http", location: base + path },
      tmpdir(),
      AbortSignal.timeout(5000),
    );
  try {
    await assert.rejects(list("/duplicate"), /工具名称重复/);
    assert.deepEqual(Object.keys(await list("/valid")), [
      "read_first",
      "read_second",
    ]);
  } finally {
    server.close();
  }
});

test("a protected connector discovers paginated tools, persists auth separately and uses it through the registered MCP endpoint", async () => {
  const f = await fixture();
  const access = "test-token-in-memory";
  let hits = 0;
  let publicAccess = false;
  let denied = false;
  const server = createServer((request, response) => {
    hits++;
    if (denied) return response.writeHead(401).end();
    void mcp(
      request,
      response,
      request.url === "/mcp" &&
        (publicAccess || request.headers.authorization === "Bearer " + access),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address =
    "http://127.0.0.1:" + (server.address() as { port: number }).port + "/mcp";
  try {
    const save = (input: {
      name: string;
      url?: string;
      id?: string;
      token?: string;
    }) =>
      f.runtime.command({
        type: "capabilities.connector.save",
        id: input.id,
        expectedRevision: f.runtime.capabilities.snapshot().revision,
        details: {
          address: input.url ?? address,
          name: input.name,
          summary: "Read connected evidence",
        },
        ...(input.token && {
          authorization: { kind: "token" as const, token: input.token },
        }),
      });
    assert.deepEqual((await save({ name: "Protected" })).connectorCheck, {
      state: "authorization",
    });
    assert.equal(f.vault.size, 0);
    const created = await save({ name: "Protected", token: access });
    assert.equal(created.connectorCheck?.state, "connected");
    const { id, tools } = created.connectorCheck as Extract<
      ConnectorCheck,
      { state: "connected" }
    >;
    assert.equal(tools, 2);
    assert.equal(
      created.snapshot.capabilities?.entries.find((entry) => entry.id === id)
        ?.toolCount,
      2,
    );
    assert.equal(JSON.stringify(created.snapshot).includes(access), false);
    assert.equal(f.vault.size, 1);
    const previousHits = hits;
    assert.deepEqual((await save({ id, name: "Renamed" })).connectorCheck, {
      state: "saved",
      id,
    });
    assert.equal(hits, previousHits);
    assert.deepEqual(
      (await save({ id, name: "Unsaved", url: address + "/missing" }))
        .connectorCheck,
      { state: "authorization" },
    );
    assert.equal(f.runtime.capabilities.get(id).source?.location, address);
    assert.equal(f.runtime.capabilities.get(id).name, "Renamed");
    publicAccess = true;
    await assert.rejects(
      f.runtime.command({
        type: "capabilities.connector.save",
        id,
        expectedRevision: f.runtime.capabilities.snapshot().revision,
        details: { address, name: "Replacement", summary: "" },
        authorization: { kind: "browser" },
      }),
      /未发起浏览器授权/,
    );
    assert.equal(f.runtime.capabilities.get(id).name, "Renamed");
    assert.equal(f.vault.size, 1);
    publicAccess = false;
    const revision = f.runtime.capabilities.snapshot().revision;
    await f.reopen();
    await restored(f.runtime, id);
    assert.equal(f.runtime.capabilities.snapshot().revision, revision);
    assertConnector(f.runtime, id, true);
    for (const tool of AGENT_TOOL_IDS) {
      const connector = f.runtime.capabilities.mcpConfig([], true, tool)[
        "mcp_servers." + ownedMcpServerName(id, tool)
      ] as { enabled: boolean; url: string };
      assert.ok(connector.enabled);
      assert.ok(!connector.url.includes(access));
      const transport = new StreamableHTTPClientTransport(
        new URL(connector.url),
      );
      const client = new Client({ name: "local-test", version: "1" });
      try {
        await client.connect(transport);
        const result = await client.callTool({
          name: "read_first",
          arguments: {},
        });
        assert.match(JSON.stringify(result), /Evidence from the service/);
      } finally {
        await client.close();
      }
    }
    const relay = () =>
      (Object.values(f.runtime.capabilities.mcpConfig())[0] as { url: string })
        .url;
    const reconnect = () =>
      f.runtime.command({
        type: "capabilities.change",
        id,
        action: "connect",
        expectedRevision: f.runtime.capabilities.snapshot().revision,
      });
    const original = relay();
    denied = true;
    assert.equal((await fetch(original, { method: "POST" })).status, 401);
    assert.equal((await fetch(original)).status, 404);
    assertConnector(f.runtime, id, false);
    assert.equal(f.vault.size, 1);
    await f.reopen();
    await restored(f.runtime, id);
    assert.equal(f.runtime.capabilities.availability(id).label, "连接失败");
    assertConnector(f.runtime, id, false);
    denied = false;
    await reconnect();
    assertConnector(f.runtime, id, true);
    const replacement = relay();
    assert.notEqual(replacement, original);
    denied = true;
    assert.equal((await reconnect()).connectorCheck?.state, "authorization");
    assert.equal((await fetch(replacement)).status, 404);
    assertConnector(f.runtime, id, false);

    f.vault.clear();
    const beforeMissingCredential = hits;
    await f.reopen();
    await restored(f.runtime, id);
    assertConnector(f.runtime, id, false);
    assert.equal((await reconnect()).connectorCheck?.state, "authorization");
    assert.equal(
      hits,
      beforeMissingCredential,
      "never fall back to an anonymous request",
    );
    denied = false;
    await save({ id, name: "Restored", token: access });
    assertConnector(f.runtime, id, true);
    await f.runtime.command({
      type: "capabilities.change",
      id,
      action: "remove-custom",
      expectedRevision: f.runtime.capabilities.snapshot().revision,
    });
    assert.equal(f.vault.size, 0);
  } finally {
    await f.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("public MCP restoration respects manual disconnect, address replacement and changes during startup", async () => {
  const f = await fixture();
  let hold = false;
  let hits = 0;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = createServer(async (request, response) => {
    hits++;
    if (hold && request.url === "/old") await wait;
    if (!response.destroyed) await mcp(request, response, true);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const revision = () => f.runtime.capabilities.snapshot().revision;
  const save = (path: string, id?: string) =>
    f.runtime.command({
      type: "capabilities.connector.save",
      id,
      expectedRevision: revision(),
      details: { name: "Calendar", address: url + path, summary: "" },
    });
  try {
    const created = (await save("/old")).connectorCheck!;
    assert.equal(created.state, "connected");
    const { id } = created;
    await f.reopen();
    await restored(f.runtime, id);
    assertConnector(f.runtime, id, true);

    hold = true;
    const hit = once(server, "request", { signal: AbortSignal.timeout(5000) });
    await f.reopen();
    await hit;
    assertConnector(f.runtime, id, false);
    assert.ok(f.runtime.capabilities.availability(id).checking);
    // Idle background discovery can be cancelled, and must not block an update.
    await f.runtime.prepareForUpdate();
    const retry = once(server, "request", {
      signal: AbortSignal.timeout(5000),
    });
    await f.reopen();
    await retry;
    await save("/new", id);
    release();
    await restored(f.runtime, id);
    assertConnector(f.runtime, id, true);
    assert.equal(f.runtime.capabilities.get(id).source?.location, url + "/new");

    await f.runtime.command({
      type: "capabilities.change",
      id,
      action: "disconnect",
      expectedRevision: revision(),
    });
    const before = hits;
    await f.reopen();
    assert.equal(f.runtime.capabilities.availability(id).label, "未连接");
    assertConnector(f.runtime, id, false);
    await f.reopen();
    assert.equal(hits, before);
  } finally {
    release();
    await f.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("browser authorization verifies the loopback state, exchanges a PKCE code, and records only the checked connector", async () => {
  const f = await fixture();
  let url = "";
  let challenge = "";
  let acceptedToken = "browser-token";
  let refreshAttempts = 0;
  const server = createServer(async (request, response) => {
    if (request.url?.startsWith("/.well-known/oauth-protected-resource")) {
      respond(response, {
        resource: url + "/mcp",
        authorization_servers: [url],
      });
    } else if (request.url === "/.well-known/oauth-authorization-server") {
      respond(response, {
        issuer: url,
        authorization_endpoint: url + "/authorize",
        token_endpoint: url + "/token",
        registration_endpoint: url + "/register",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        authorization_response_iss_parameter_supported: true,
      });
    } else if (request.url === "/register") {
      respond(response, {
        ...JSON.parse(await body(request)),
        client_id: "native-test",
      });
    } else if (request.url === "/token") {
      const values = new URLSearchParams(await body(request));
      if (values.get("grant_type") === "refresh_token") {
        refreshAttempts++;
        if (
          values.get("refresh_token") === "refresh-secret" &&
          acceptedToken === "rotated-token"
        )
          respond(response, {
            access_token: acceptedToken,
            token_type: "Bearer",
          });
        else
          response
            .writeHead(400, { "Content-Type": "application/json" })
            .end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      const verified = createHash("sha256")
        .update(values.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        !challenge ||
        verified !== challenge ||
        values.get("code") !== "local-code"
      ) {
        response.writeHead(400).end();
        return;
      }
      respond(response, {
        access_token: "browser-token",
        refresh_token: "refresh-secret",
        token_type: "Bearer",
      });
    } else if (
      request.url === "/mcp" &&
      request.headers.authorization === "Bearer " + acceptedToken
    ) {
      await mcp(request, response, true);
    } else {
      response
        .writeHead(401, {
          "WWW-Authenticate":
            'Bearer resource_metadata="' +
            url +
            '/.well-known/oauth-protected-resource/mcp"',
        })
        .end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  try {
    const view = await f.runtime.command({
      type: "capabilities.connector.save",
      expectedRevision: f.runtime.capabilities.snapshot().revision,
      details: { name: "Browser test", summary: "", address: url + "/mcp" },
      authorization: { kind: "browser" },
    });
    assert.equal(view.connectorCheck?.state, "authorizing");
    const flow = view.connectorCheck as Extract<
      ConnectorCheck,
      { state: "authorizing" }
    >;
    const authorization = new URL(flow.url);
    challenge = authorization.searchParams.get("code_challenge")!;
    assert.equal(
      authorization.searchParams.get("code_challenge_method"),
      "S256",
    );
    const callback = new URL(authorization.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "local-code");
    callback.searchParams.set("iss", url);
    callback.searchParams.set("state", "wrong");
    assert.equal((await fetch(callback)).status, 400);
    callback.searchParams.set(
      "state",
      authorization.searchParams.get("state")!,
    );
    assert.equal((await fetch(callback)).status, 200);
    for (let i = 0; i < 100; i++) {
      const status = await f.runtime.command({
        type: "capabilities.connector.authorization",
        attemptId: flow.attemptId,
        action: "status",
      });
      if (status.connectorCheck?.state === "connected") {
        assert.equal(status.connectorCheck.tools, 2);
        assert.equal(f.vault.size, 1);
        assert.equal(
          JSON.stringify(status.snapshot).includes("browser-token"),
          false,
        );
        const { id } = status.connectorCheck;
        acceptedToken = "rotated-token";
        await f.reopen();
        await restored(f.runtime, id);
        assertConnector(f.runtime, id, true);
        assert.equal(refreshAttempts, 1);
        assert.doesNotMatch(
          JSON.stringify(f.runtime.snapshot()),
          /browser-token|rotated-token|refresh-secret/,
        );
        const relay = (
          Object.values(f.runtime.capabilities.mcpConfig())[0] as {
            url: string;
          }
        ).url;
        acceptedToken = "expired";
        assert.equal(
          (await fetch(relay, { method: "POST", body: "{}" })).status,
          401,
        );
        assertConnector(f.runtime, id, false);
        assert.equal((await fetch(relay)).status, 404);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("OAuth did not complete");
  } finally {
    await f.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
