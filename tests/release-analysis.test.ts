import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  analyzeRelease,
  type ReleaseAnalysisContext,
} from "../packages/engine/src/release-analysis.ts";
import type { ReleaseComponent } from "../packages/engine/src/release-tools.ts";
import {
  downloadReleaseArchive,
  ReleaseTools,
  supportedReleaseEngine,
} from "../packages/engine/src/release-tools.ts";
import { verifyReleaseInspection } from "../packages/engine/src/reconstruction-evidence.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { setTimeout as delay } from "node:timers/promises";

test("an updated dependency pin invalidates a managed tool without deleting the older copy", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-recipe-"));
  const recipe = path.join(root, "plugins/software-engineering/rea");
  const tools = new ReleaseTools(root, root, {});
  try {
    await mkdir(recipe, { recursive: true });
    const metadata = await readFile(
      "resources/capabilities/plugins/software-engineering/rea/package.json",
      "utf8",
    );
    const lock = '{"packages":{}}\n';
    await writeFile(path.join(recipe, "package.json"), metadata);
    await writeFile(
      path.join(recipe, "npm-shrinkwrap.json"),
      lock.replace("\n", "\r\n"),
    );
    const digest = createHash("sha256")
      .update(metadata.replaceAll("\r\n", "\n") + "\0" + lock + "\0")
      .digest("hex")
      .slice(0, 16);
    const version = JSON.parse(metadata).dependencies["rea-agents"];
    const file = path.join(
      root,
      "rea-" + version + "-" + digest,
      "node_modules/rea-agents/scripts/rea.mjs",
    );
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "// inert fixture");
    assert.equal((await tools.environment()).SELFME_REA_ENTRY, file);
    await writeFile(
      path.join(recipe, "npm-shrinkwrap.json"),
      '{"packages":{"changed":{}}}\n',
    );
    assert.equal((await tools.environment()).SELFME_REA_ENTRY, undefined);
    assert.equal(await readFile(file, "utf8"), "// inert fixture");
  } finally {
    await tools.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Deterministic protocol fixture for setup, permissions and error handling. Real provider
// coverage is exercised separately by smoke-workbench-delivery --function.
const fixtureRunner = `
import {readFileSync} from "node:fs"; import {createHash} from "node:crypto";
const args=process.argv.slice(2);
if(args[0]==="--version") {console.log("6.5.0"); process.exit(0);}
const sha=createHash("sha256").update(readFileSync(args[1])).digest("hex");
const select=args.find(s=>s.startsWith("--procedure="))?.slice(12);
const operations={"inspect-artifact":"inspect_artifact",decompile:"procedure_pseudo_code",xrefs:"xrefs",search:args.includes("procedures")?"search_procedures":"search_strings"};
if(select==="unknown"){console.error(JSON.stringify({code:"invalid_request",message:"Unknown function"}));process.exit(1);}
if(args[0]!=="inspect-artifact" && !process.env.FIXTURE_ENGINE){
console.error(JSON.stringify({code:"provider_unavailable",details:{candidate_ids:["ghidra"],rejections:[{provider_id:"ghidra",code:"not_configured"}]}}));process.exit(1);}
const code="a".repeat(15000)+" return count * 7 + 3;";
console.log(JSON.stringify({evidence_id:"sample-"+args[0],operation:operations[args[0]],subject:{digest:{sha256:sha}},
provider:{name:"Fixture"},parameters:{procedure:select},confidence:"observed",authority:"shipped-artifact",
normalized_result:args[0]==="decompile"?code:args[0]==="inspect-artifact"?{observations:[{entry:"ticket"}]}:[]}));
`;

async function setup() {
  const base = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-rea-test-")),
  );
  const cwd = path.join(base, "project"),
    runner = path.join(base, "rea.mjs");
  await mkdir(cwd);
  await writeFile(runner, fixtureRunner);
  await writeFile(path.join(cwd, "ticket"), "test release");
  const installed = new Set<ReleaseComponent>(),
    asked: ReleaseComponent[] = [];
  const ctx: ReleaseAnalysisContext = {
    cwd,
    en: true,
    writable: true,
    capabilities: path.resolve("resources/capabilities"),
    signal: new AbortController().signal,
    confirm: async (part) => {
      asked.push(part);
      return true;
    },
    tools: {
      environment: async () => ({
        ...process.env,
        PATH: "",
        SELFME_REA_ENTRY: installed.has("rea") ? runner : undefined,
        FIXTURE_ENGINE: installed.has("engine") ? "1" : undefined,
      }),
      needsJdk: async () => true,
      install: async (part) => {
        installed.add(part);
      },
    },
  };
  return {
    ctx,
    base,
    installed,
    asked,
    close: () => rm(base, { recursive: true, force: true }),
  };
}
const fn = { action: "decompile", artifact: "ticket", select: "ticket_total" };

test("engine downloads resume at the missing byte, accept an ordinary HTTPS stream, and reject a bad checksum", async (t) => {
  const scratch = await mkdtemp(
    path.join(os.tmpdir(), "selfme-official-download-"),
  );
  const data = Buffer.from("a small official release"),
    half = 8;
  const dist = {
    url: "https://downloads.example.test/release.zip",
    algorithm: "sha256" as const,
    value: createHash("sha256").update(data).digest("hex"),
    bytes: data.length,
  };
  const requestRanges: (string | undefined)[] = [];
  let ordinary = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, options?: RequestInit) => {
      const range = new Headers(options?.headers).get("range") ?? undefined;
      requestRanges.push(range);
      const start = Number(range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
      const response = ordinary
        ? new Response(data)
        : new Response(data.subarray(start, start === 0 ? half : undefined), {
            status: 206,
            headers: {
              "content-range":
                "bytes " + start + "-" + (data.length - 1) + "/" + data.length,
            },
          });
      Object.defineProperty(response, "url", { value: dist.url });
      return response;
    },
  );
  const source = new AbortController().signal;
  try {
    const file = path.join(scratch, "ranged");
    await downloadReleaseArchive(dist, file, source);
    assert.deepEqual(await readFile(file), data);
    assert.deepEqual(requestRanges, [
      "bytes=0-" + (data.length - 1),
      "bytes=" + half + "-" + (data.length - 1),
    ]);
    ordinary = true;
    requestRanges.length = 0;
    await downloadReleaseArchive(dist, path.join(scratch, "whole"), source);
    assert.deepEqual(requestRanges, [
      "bytes=0-" + (data.length - 1),
      undefined,
    ]);
    await assert.rejects(
      downloadReleaseArchive(
        { ...dist, value: "0".repeat(64) },
        path.join(scratch, "bad"),
        source,
      ),
      /校验/,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test(
  "a desktop launch can reuse the Mac's installed JDK 21 without JAVA_HOME or a developer PATH",
  { skip: process.platform !== "darwin" },
  async (t) => {
    let java: string;
    try {
      java = execFileSync("/usr/libexec/java_home", ["-F", "-v", "21"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      const release = await readFile(path.join(java, "release"), "utf8");
      if (
        !release.includes(
          'OS_ARCH="' + (process.arch === "arm64" ? "aarch64" : "x86_64") + '"',
        ) &&
        !(process.arch === "x64" && release.includes('OS_ARCH="amd64"'))
      )
        return t.skip("No matching host JDK.");
    } catch {
      return t.skip("A system JDK 21 is required for this desktop path check.");
    }
    const tools = new ReleaseTools(
      null,
      path.resolve("resources/capabilities"),
      { PATH: "/usr/bin:/bin" },
    );
    try {
      assert.equal(await tools.needsJdk(), false);
    } finally {
      await tools.close();
    }
  },
);

test(
  "a private engine and JDK remain usable if the original system Java goes away",
  { skip: !supportedReleaseEngine() },
  async (t) => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "selfme-existing-engine-"),
    );
    const engine = path.join(root, "ghidra-12.1.4-" + process.arch),
      manifest = path.join(
        engine,
        "ghidra_12.1.4_PUBLIC",
        "Ghidra",
        "application.properties",
      );
    const home = path.join(
      engine,
      "jdk-21.0.13.1+2",
      ...(process.platform === "darwin" ? ["Contents", "Home"] : []),
    );
    const tools = new ReleaseTools(
      root,
      path.resolve("resources/capabilities"),
      {},
      async () => undefined,
    );
    const network = t.mock.method(globalThis, "fetch", async () => {
      throw Error("Unexpected network request");
    });
    try {
      await mkdir(path.dirname(manifest), { recursive: true });
      await writeFile(manifest, "application.version=12.1.4");
      const natives = path.join(
        engine,
        "ghidra_12.1.4_PUBLIC/Ghidra/Features/Decompiler/os",
      );
      if (process.platform === "win32") {
        await mkdir(path.join(natives, "win_x86_64"), { recursive: true });
        await writeFile(
          path.join(natives, "win_x86_64/decompile.exe"),
          "fixture",
        );
      }
      await mkdir(path.join(home, "bin"), { recursive: true });
      await writeFile(
        path.join(
          home,
          "bin",
          process.platform === "win32" ? "javac.exe" : "javac",
        ),
        "",
      );
      assert.equal(await tools.needsJdk(), false);
      await tools.install("engine", new AbortController().signal);
      if (process.platform === "darwin") {
        const binary = await readFile(
          path.join(
            natives,
            process.arch === "arm64"
              ? "mac_arm_64/decompile"
              : "mac_x86_64/decompile",
          ),
        );
        assert.equal(binary.readUInt32LE(0), 0xfeedfacf);
        assert.equal(
          binary.readUInt32LE(4),
          process.arch === "arm64" ? 0x0100000c : 0x01000007,
        );
      }
      assert.equal((await tools.environment()).JAVA_HOME, home);
      assert.equal(network.mock.callCount(), 0);
    } finally {
      await tools.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("an installation decision made in the active chat resumes the actual tool call; a stopped turn cannot install", async () => {
  const f = await setup(),
    store = new Store(path.join(f.base, "core.sqlite"));
  const runtime = new Runtime(store, {
    automaticOutlines: false,
    releaseTools: f.ctx.tools,
    client: new CodexRPC(process.execPath, [
      path.resolve("tests/fixtures/app-server.mjs"),
    ]),
    toolInfo: { path: process.execPath, version: "fixture" },
  });
  const waitFor = async <T>(read: () => T | undefined) => {
    const until = Date.now() + 9000;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() >= until) throw Error("No expected chat state");
      await delay(30);
    }
  };
  try {
    await runtime.connect();
    const { projectId } = await runtime.command({
      type: "project.add",
      path: f.ctx.cwd,
    });
    const start = () =>
      runtime.command({
        type: "conversation.start",
        projectId,
        commandId: randomUUID(),
        text: "release-analysis-consent-fixture",
      });
    const first = (await start()).runId!;
    const approval = (id: string) =>
      waitFor(() => store.run(id).prompts.find((p) => p.releaseSetup));
    const early = await approval(first);
    assert.equal(early.releaseSetup, "rea");
    assert.equal(f.installed.size, 0);
    await runtime.command({
      type: "run.pause",
      runId: first,
      commandId: randomUUID(),
    });
    await waitFor(() => store.run(first).status === "paused" || undefined);
    await runtime.command({
      type: "run.end",
      runId: first,
      commandId: randomUUID(),
    });
    await assert.rejects(
      runtime.command({
        type: "prompt.answer",
        runId: first,
        promptId: early.id,
        decision: "accept",
        commandId: randomUUID(),
      }),
    );
    assert.equal(f.installed.size, 0);
    const id = (await start()).runId!;
    for (const component of ["rea", "engine"]) {
      const p = await approval(id);
      assert.equal(p.releaseSetup, component);
      await runtime.command({
        type: "prompt.answer",
        runId: id,
        promptId: p.id,
        decision: "accept",
        commandId: randomUUID(),
      });
    }
    await waitFor(() => store.run(id).status === "completed" || undefined);
    assert.deepEqual([...f.installed], ["rea", "engine"]);
    const source = store
      .items(id, true)
      .find(
        (i) =>
          i.type === "dynamicToolCall" &&
          i.details.includes('"selfme.release"'),
      );
    assert.equal(source?.status, "completed");
    assert.ok(
      (await readdir(f.ctx.cwd)).some((file) => /^REA-.*\.json$/.test(file)),
    );
  } finally {
    await runtime.close();
    await f.close();
  }
});

test("analysis installs only the missing components, resumes the same selection, and preserves checkable evidence", async () => {
  const f = await setup();
  try {
    const inventory = await analyzeRelease(f.ctx, {
      action: "inspect",
      artifact: "ticket",
      report: "inventory.json",
    });
    assert.deepEqual(f.asked, ["rea"]);
    assert.equal(inventory.operation, "inspect_artifact");
    const result = await analyzeRelease(f.ctx, fn);
    assert.deepEqual(f.asked, ["rea", "engine"]);
    assert.ok(result.report);
    assert.equal(result.procedure, fn.select);
    assert.equal(result.nextOffset, 12000);
    assert.equal(
      result.sha256,
      createHash("sha256").update("test release").digest("hex"),
    );
    const next = await analyzeRelease(
      {
        ...f.ctx,
        writable: false,
        tools: {
          ...f.ctx.tools,
          environment: async () => {
            throw Error("Reading a saved result must not restart REA");
          },
        },
      },
      {
        ...fn,
        offset: result.nextOffset,
        report: result.report,
      },
    );
    assert.match(next.excerpt, /return count \* 7 \+ 3/);
    const verified = await verifyReleaseInspection(
      f.ctx.cwd,
      [result.report, "ticket"],
      "return count * 7 + 3;",
      true,
      fn.select,
      true,
    );
    assert.match(verified.functions![0].excerpt, /return count \* 7 \+ 3;/);
    assert.ok(verified.functions![0].partial);
    await assert.rejects(
      verifyReleaseInspection(
        f.ctx.cwd,
        ["inventory.json", "ticket"],
        "ticket",
        true,
        undefined,
        true,
      ),
      /pseudocode/,
    );
    await assert.rejects(
      verifyReleaseInspection(
        f.ctx.cwd,
        [result.report, "ticket"],
        "return count",
        true,
        "other",
      ),
      /specified function/,
    );
    for (const action of ["functions", "strings", "references"]) {
      assert.equal(
        (
          await analyzeRelease(f.ctx, {
            action,
            artifact: "ticket",
            select: "missing",
          })
        ).excerpt,
        "[]",
      );
    }
    await assert.rejects(
      analyzeRelease(f.ctx, { ...fn, select: "unknown" }),
      /Unknown function/,
    );
    assert.deepEqual(f.asked, ["rea", "engine"]);
    await writeFile(path.join(f.ctx.cwd, "ticket"), "different build");
    await assert.rejects(
      verifyReleaseInspection(
        f.ctx.cwd,
        [result.report, "ticket"],
        "return count",
        true,
      ),
      /different build/,
    );
  } finally {
    await f.close();
  }
});

test("decline, cancellation and read-only analysis never silently install or publish; project boundaries and unrelated files are preserved", async () => {
  const f = await setup();
  try {
    await assert.rejects(
      analyzeRelease({ ...f.ctx, confirm: async () => false }, fn),
      /declined/,
    );
    await assert.rejects(
      analyzeRelease({ ...f.ctx, writable: false }, fn),
      /missing/,
    );
    assert.equal(f.installed.size, 0);
    const controller = new AbortController();
    await assert.rejects(
      analyzeRelease(
        {
          ...f.ctx,
          signal: controller.signal,
          confirm: async () => {
            controller.abort();
            return true;
          },
        },
        fn,
      ),
      /abort/i,
    );
    assert.equal(f.installed.size, 0);
    f.installed.add("rea");
    f.installed.add("engine");
    const result = await analyzeRelease({ ...f.ctx, writable: false }, fn);
    assert.equal(result.report, undefined);
    assert.deepEqual(await readdir(f.ctx.cwd), ["ticket"]);
    await assert.rejects(
      analyzeRelease(
        { ...f.ctx, writable: false },
        { ...fn, report: "out.json" },
      ),
      /cannot save/,
    );
    const outside = path.join(f.base, "outside.json");
    await writeFile(outside, "keep me");
    await assert.rejects(analyzeRelease(f.ctx, { ...fn, artifact: outside }));
    await assert.rejects(
      analyzeRelease(f.ctx, { ...fn, report: "../outside.json" }),
    );
    const occupied = path.join(f.ctx.cwd, "out.json");
    await writeFile(occupied, "user content");
    await assert.rejects(analyzeRelease(f.ctx, { ...fn, report: "out.json" }));
    assert.equal(await readFile(occupied, "utf8"), "user content");
    if (process.platform !== "win32") {
      await symlink(f.base, path.join(f.ctx.cwd, "outside"));
      await assert.rejects(
        analyzeRelease(f.ctx, { ...fn, report: "outside/outside.json" }),
      );
      await symlink(outside, path.join(f.ctx.cwd, "linked.json"));
      await assert.rejects(
        analyzeRelease(f.ctx, { ...fn, report: "linked.json" }),
      );
    }
    assert.equal(await readFile(outside, "utf8"), "keep me");
  } finally {
    await f.close();
  }
});
