import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { AwakenNativeChannel } from "../apps/desktop/src/awaken-native.ts";
import {
  AwakenService,
  type AwakenDependencies,
} from "../apps/desktop/src/awaken-service.ts";
import { displayLease } from "../packages/contracts/src/display-lease.ts";
import type { AwakenVisual } from "../apps/desktop/src/awaken-visual.ts";

test("The two desktop runtimes bundle independently and only a typed lease can cross the boundary", async () => {
  const bundle = async (entryPoints: string[]) => {
    const output = await build({
      bundle: true,
      metafile: true,
      platform: "node",
      format: "esm",
      packages: "external",
      entryPoints,
      outdir: "unused",
      write: false,
    });
    return Object.keys(output.metafile.inputs).map((s) =>
      s.replaceAll("\\", "/"),
    );
  };
  const awaken = await bundle(
    [
      "desktop/src/awaken-desktop",
      "desktop/src/awaken-service",
      "desktop/src/awaken-hud",
      "studio/src/awaken-live",
    ].map((n) => "apps/" + n + ".ts"),
  );
  assert.ok(awaken.some((n) => n.endsWith("awaken-native.ts")));
  // Evaluation fixtures know the answers. They may import the runtime,
  // but the runtime must never have access to the fixture or its scorer.
  assert.deepEqual(
    awaken.filter((n) => /(^|\/)(?:scripts|tests|\.cache)\//.test(n)),
    [],
  );
  assert.deepEqual(
    awaken.filter((n) =>
      /packages\/engine\/|\/computer[-_]|\/cli[-/]|\/ComputerUse\./.test(n),
    ),
    [],
  );
  const traditional = await bundle([
    "packages/engine/src/computer-use.ts",
    "packages/engine/src/computer-driver.ts",
    "apps/desktop/src/computer-pointer.ts",
  ]);
  assert.deepEqual(
    traditional.filter((n) => /\/awaken[-.]/i.test(n)),
    [],
  );
  const id = randomUUID();
  for (const command of [
    { type: "reserveDisplay", id, action: "click" },
    { type: "release", id, window: "id" },
    { type: "visualInput", id },
    { type: "reserveDisplay", id: "" },
  ])
    assert.equal(displayLease.safeParse(command).success, false);
  const source = await readFile(
    "apps/desktop/native/windows/SelfMeComputerUse.csproj",
    "utf8",
  );
  assert.doesNotMatch(source, /Compile Include="Awaken/);
  assert.doesNotMatch(
    await readFile("apps/desktop/native/windows/SelfMeAwaken.csproj", "utf8"),
    /Compile Include="ComputerUse/,
  );
});
test("No example product, private fixture control ID, or scripted launcher setting in the production harness", async () => {
  for (const dir of [
    "apps/desktop/native/macos",
    "apps/desktop/native/windows",
    "apps/desktop/src",
    "apps/studio/src",
    "packages/contracts/src",
  ]) {
    for (const name of await readdir(dir)) {
      if (!/^(?:awaken.*|foreground-web)\.(ts|tsx|swift|cs)$/i.test(name))
        continue;
      const contents = await readFile(path.join(dir, name), "utf8");
      assert.doesNotMatch(
        contents,
        /Dispatch · East|Studio · Board|Workspace catalog|Shipment history|林青 · (策展组|技术组)|SELFME_AWAKEN_TEST_KEY/i,
        name,
      );
      assert.doesNotMatch(
        contents,
        /百度|baidu\.com|维基百科|wikipedia\.org|计算器|微信|豆包|豆瓣|WeChat|Weixin|Doubao|CalculatorApp|Microsoft\.WindowsCalculator|com\.apple\.calculator|Local Desk Check|unpinLauncher|pinLauncher|dockSetting|dockBinding|num[0-9]Button|plusButton|equalButton/i,
        name,
      );
    }
  }
});
test("Stopping during asynchronous preflight cannot reserve a display or resume work", async (t) => {
  const preflight = Promise.withResolvers<boolean>();
  let writes = 0;
  const deps: AwakenDependencies = {
    vault: { hasEntry: async () => true, command: async () => null },
    available: () => true,
    permission: async () => {
      writes++;
      return true;
    },
    desktopReady: () => preflight.promise,
    createVisual() {
      throw new Error("not reached");
    },
    reserveDisplay: async () => {
      writes++;
      return { ok: true };
    },
    signal() {},
    present() {
      writes++;
    },
  };
  const service = new AwakenService(deps);
  t.after(() => service.stop());
  const id = randomUUID();
  const pending = service.command({ type: "begin", mode: "desktop", id });
  await service.command({ type: "stop", id });
  preflight.resolve(true);
  assert.deepEqual(await pending, { ok: false, error: "cancelled" });
  assert.equal(writes, 0);
  assert.equal(service.running, false);
});
test("Releasing desktop ownership waits for input drain, including a rapid restart", async (t) => {
  const closed = Promise.withResolvers<void>();
  let held: string | undefined;
  const token = "sk-" + randomUUID();
  const service = new AwakenService({
    vault: { hasEntry: async () => true, command: async () => token },
    available: () => true,
    permission: async () => true,
    desktopReady: async () => true,
    reserveDisplay: async (id) => {
      held = id;
      return { ok: true };
    },
    releaseDisplay: async (id) => {
      assert.equal(held, id);
      held = undefined;
    },
    createVisual: () =>
      ({ close: () => closed.promise }) as unknown as AwakenVisual,
    exchange: async () => ({ ok: true, sdp: "test" }),
    signal() {},
    present() {},
  });
  t.after(() => service.stop());
  const id = randomUUID();
  const begin = { type: "begin", mode: "desktop", id };
  for (const cmd of [
    begin,
    { type: "connect", id, locale: "en", sdp: "v=0".padEnd(90, "a") },
    { type: "ready", id },
  ]) {
    assert.equal((await service.command(cmd)).ok, true);
  }
  service.stop();
  assert.ok(held);
  assert.deepEqual(await service.command({ ...begin, id: randomUUID() }), {
    ok: false,
    error: "busy",
  });
  closed.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(held, undefined);
  assert.equal(
    (await service.command({ ...begin, id: randomUUID() })).ok,
    true,
  );
});
test(
  "A late input receipt, interrupted drag and a second stop cannot reach the next revision",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "awaken-ipc-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = path.join(root, "peer");
    await writeFile(
      file,
      "#!" +
        process.execPath +
        "\n" +
        String.raw`
 const {createInterface}=require("node:readline");
 let held=false,attempts=0,id=0;
 function reply(id,value){console.log(JSON.stringify({id,ok:true,value}))}
 createInterface({input:process.stdin}).on("line",line=>{
   const m=JSON.parse(line);
   if(m.operation==="drag"){held=true;attempts++;id=m.id}
   if(m.operation==="crash")process.exit(2);
   if(m.operation==="barrier")setTimeout(()=>{
    held=false;reply(id,{old:true});reply(m.id,{through:m.through})
   },55);
   if(m.operation==="new")reply(m.id,{held,attempts});
 });
`,
      { mode: 0o700 },
    );
    const channel = new AwakenNativeChannel<{ operation: string }>(
      file,
      () => {},
    );
    t.after(() => channel.close());
    const drag = channel.call({ operation: "drag" });
    channel.interrupt();
    const stale = channel.call({ operation: "new" });
    channel.interrupt();
    const next = channel.call({ operation: "new" });
    await Promise.all([
      assert.rejects(drag, { code: "cancelled" }),
      assert.rejects(stale, { code: "cancelled" }),
    ]);
    assert.deepEqual(await next, { held: false, attempts: 1 });
    await assert.rejects(channel.call({ operation: "crash" }), {
      code: "disconnected",
    });
    await assert.rejects(channel.call({ operation: "new" }), {
      code: "cancelled",
    });
    channel.close();
    await channel.whenClosed();
  },
);
