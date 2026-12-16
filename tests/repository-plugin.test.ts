import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { CapabilityService } from "../packages/engine/src/capabilities.ts";
import { Store } from "../packages/engine/src/store.ts";
import type { GitRunner } from "../packages/engine/src/repository-plugin.ts";
const execute = promisify(execFile);
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const exec: typeof execute = ((
  file: string,
  args: string[],
  options: object = {},
) => execute(file, args, { ...options, env: gitEnv })) as typeof execute;
async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), "selfme-owned-plugin-repo-")),
    source = path.join(dir, "source");
  await mkdir(path.join(source, "skills/check"), { recursive: true });
  await writeFile(
    path.join(source, "selfme-plugin.json"),
    JSON.stringify({
      schema: 1,
      id: "owned-check",
      name: "Owned check",
      version: "2.4.1",
      skills: ["skills/check"],
      resources: ["guide.md"],
    }),
  );
  await writeFile(
    path.join(source, "skills/check/SKILL.md"),
    "---\nname: owned-check\ndescription: Read the real local result\n---\nUse the actual result.",
  );
  await writeFile(
    path.join(source, "guide.md"),
    "# Plugin guide\nThis is the original content.",
  );
  await writeFile(
    path.join(source, "package.json"),
    JSON.stringify({
      scripts: {
        postinstall: "node -e 'throw new Error(\"must not execute\")'",
      },
    }),
  );
  await writeFile(
    path.join(source, ".gitattributes"),
    "*.md filter=unexpected\n",
  );
  await exec("git", ["init", "--initial-branch=main", source]);
  await exec("git", ["-C", source, "add", "--all"]);
  await exec("git", [
    "-C",
    source,
    "-c",
    "user.name=SelfMe Test",
    "-c",
    "user.email=selfme-test@example.invalid",
    "commit",
    "-m",
    "Owned fixture",
  ]);
  const store = new Store(path.join(dir, "state.sqlite"));
  const run: GitRunner = async (args, options) => {
    args = [...args];
    if (args.includes("clone"))
      args[args.length - 2] = pathToFileURL(source).href;
    const value = await exec("git", args, { ...options, encoding: "buffer" });
    return value.stdout;
  };
  const input = {
    section: "plugins",
    name: "Repository method",
    summary: "",
    source: {
      kind: "repository",
      location: "https://example.invalid/owned.git",
    },
  };
  return {
    dir,
    source,
    store,
    run,
    input,
    close: async () => {
      store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test("repository addition reads a real Git revision without checkout or installation scripts and survives reopening", async () => {
  const f = await setup();
  try {
    const c = new CapabilityService(f.store, undefined, {
      repositoryGit: f.run,
    });
    const id = await c.addRepository(f.input, c.snapshot().revision),
      entry = c.get(id);
    assert.equal(entry.version, "2.4.1");
    assert.equal(entry.source!.kind, "repository");
    assert.match(entry.installation!.revision, /^[a-f0-9]{40,64}$/);
    assert.equal(c.get(id + ":0").name, "owned-check");
    assert.match(c.load(id + ":0").content, /actual result/);
    assert.match(c.readResource(id, "guide.md").content, /original content/);
    assert.ok(!(await readdir(entry.installation!.directory)).includes(".git"));
    const reopened = new CapabilityService(f.store);
    assert.equal(
      reopened.get(id).installation!.revision,
      entry.installation!.revision,
    );
    assert.equal(reopened.availability(id + ":0").available, true);
    c.change(id, "remove-custom", c.snapshot().revision);
    assert.match(
      await readFile(
        path.join(entry.installation!.directory, "guide.md"),
        "utf8",
      ),
      /original content/,
    );
  } finally {
    await f.close();
  }
});
test("an unsafe repository fails validation, leaves the original files untouched and cleans its staged installation", async () => {
  const f = await setup();
  try {
    await writeFile(path.join(f.dir, "outside.md"), "outside remains");
    await symlink(
      path.join(f.dir, "outside.md"),
      path.join(f.source, "linked.md"),
    );
    await exec("git", ["-C", f.source, "add", "--all"]);
    await exec("git", [
      "-C",
      f.source,
      "-c",
      "user.name=SelfMe Test",
      "-c",
      "user.email=selfme-test@example.invalid",
      "commit",
      "-m",
      "Unsafe symlink",
    ]);
    const c = new CapabilityService(f.store, undefined, {
        repositoryGit: f.run,
      }),
      before = c.snapshot();
    await assert.rejects(
      c.addRepository(f.input, before.revision),
      /链接|子模块/,
    );
    assert.deepEqual(c.snapshot(), before);
    assert.deepEqual(
      await readdir(path.join(f.dir, "capability-packages")),
      [],
    );
    assert.equal(
      await readFile(path.join(f.dir, "outside.md"), "utf8"),
      "outside remains",
    );
  } finally {
    await f.close();
  }
});
test("a catalogue change during download rejects the stale install and removes its downloaded files", async () => {
  const f = await setup();
  try {
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>((r) => (release = r)),
      ready = new Promise<void>((r) => (started = r));
    const run: GitRunner = async (args, options) => {
      if (args.includes("clone")) {
        started();
        await gate;
      }
      return f.run(args, options);
    };
    const c = new CapabilityService(f.store, undefined, { repositoryGit: run });
    const operation = c.addRepository(f.input, c.snapshot().revision);
    await ready;
    c.change("documents", "disable", c.snapshot().revision);
    release();
    await assert.rejects(operation, /已有变化/);
    assert.deepEqual(
      await readdir(path.join(f.dir, "capability-packages")),
      [],
    );
    assert.ok(
      !c.snapshot().entries.some((e) => e.source?.kind === "repository"),
    );
  } finally {
    await f.close();
  }
});
test("shutdown cancels an active download before it can publish a plugin or leave staging files", async () => {
  const f = await setup();
  try {
    let started!: () => void;
    const ready = new Promise<void>((r) => (started = r));
    const run: GitRunner = async (_args, options) => {
      started();
      return new Promise((_r, reject) => {
        options.signal!.addEventListener(
          "abort",
          () => reject(Error("aborted")),
          { once: true },
        );
      });
    };
    const c = new CapabilityService(f.store, undefined, { repositoryGit: run });
    const operation = c.addRepository(f.input, c.snapshot().revision);
    await ready;
    c.cancelDownloads();
    await assert.rejects(operation, /取消/);
    assert.deepEqual(
      await readdir(path.join(f.dir, "capability-packages")),
      [],
    );
    assert.equal(c.snapshot().entries.filter((e) => e.source).length, 0);
  } finally {
    await f.close();
  }
});
