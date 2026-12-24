// Local-only integration check. No screen, audio or instruction leaves this Mac.
// Refuse existing apps, changed focus, physical input and non-window actions.
import { intent } from "../tests/awaken-fixture.ts";
import { baseStep } from "../apps/desktop/src/awaken-routes.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AwakenNativeChannel } from "../apps/desktop/src/awaken-native.ts";
import { AwakenVisual } from "../apps/desktop/src/awaken-visual.ts";
assert.ok(
  process.argv.includes("--local-only") && process.platform === "darwin",
);
const swift = (code, ...args) =>
  execFileSync("xcrun", ["swift", "-e", code, ...args], {
    encoding: "utf8",
    timeout: 12000,
  }).trim();
const [width, height] = swift(
  "import CoreGraphics;let b=CGDisplayBounds(CGMainDisplayID());print(Int(b.width),Int(b.height))",
)
  .split(" ")
  .map(Number);
const display = { x: 0, y: 0, width, height };
const binary = resolve(
  process.env.AW_BIN ??
    join("dist", "awaken", "darwin", process.arch, "SelfMeAwaken"),
);
const temp = mkdtempSync(join(tmpdir(), "awaken-place-"));
const file = join(temp, "blank.txt");
writeFileSync(file, "", { mode: 0o600 });
const idle = (name) => spawnSync("/usr/bin/pgrep", ["-x", name]).status === 1;
const swiftOpen = `import AppKit
 let config=NSWorkspace.OpenConfiguration()
 config.createsNewApplicationInstance=true
 config.addsToRecentItems=false
 config.activates=true
 config.arguments=["-ApplePersistenceIgnoreState","YES"]
 let name=CommandLine.arguments[1],path=CommandLine.arguments[2]
 let app=URL(fileURLWithPath:"/System/Applications/"+name+".app")
 guard NSRunningApplication.runningApplications(withBundleIdentifier: Bundle(url:app)!.bundleIdentifier!).isEmpty else{exit(1)}
 let ready:(NSRunningApplication?,Error?)->Void={ app,_ in print(app?.processIdentifier ?? -1);exit(0)}
 if name=="TextEdit"{NSWorkspace.shared.open([URL(fileURLWithPath:path)],withApplicationAt:app,configuration:config,completionHandler:ready)}
 else{NSWorkspace.shared.openApplication(at:app,configuration:config,completionHandler:ready)}
 RunLoop.main.run()`;
async function run(name) {
  if (!idle(name)) {
    console.log("Skipped existing", name);
    return;
  }
  const channel = new AwakenNativeChannel(binary, () => {}, 6000);
  let pid,
    stamp,
    ref,
    original,
    operations = 0,
    decisions = 0,
    requested;
  const call = (operation, f, action, h) =>
    channel.call({
      operation,
      display,
      focus: f?.focus,
      stamp: f?.stamp,
      action,
      fence: h?.fence,
    });
  const capture = async () => {
    const f = await call("visualFrame");
    assert.ok(
      !f.held &&
        !f.studio &&
        !f.search &&
        !f.menu?.length &&
        f.focus.startsWith(pid + ":") &&
        f.windowArea &&
        f.windowRef,
      "Expected only the new foreground window",
    );
    ref ??= f.windowRef;
    stamp ??= f.stamp;
    assert.equal(f.stamp, stamp, "Intervening user input");
    assert.ok(f.windowRef === ref, "A different window was selected");
    return f;
  };
  const hit = (f, a) => call("visualTarget", f, a);
  const input = async (f, a, h) => {
    assert.ok(
      a.kind === "window" &&
        a.windowOp === "moveWindow" &&
        h.role === "WindowControl" &&
        a.windowRef === ref &&
        f.focus.startsWith(pid + ":") &&
        f.stamp === stamp,
    );
    operations++;
    return call("visualInput", f, a, h);
  };
  let agent;
  try {
    const permissions = await channel.call({ operation: "permissions" });
    assert.ok(
      permissions.input && permissions.screen,
      "Missing existing test permissions",
    );
    pid = Number(swift(swiftOpen, name, file));
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    await wait(1200);
    const start = await capture();
    original = start.windowArea;
    agent = new AwakenVisual(
      {
        platform: "darwin",
        available: () => true,
        activity() {},
        trace() {},
        close() {},
        hide() {},
        clearGuide() {},
        capture,
        hit,
        input,
        stable: () => true,
        aim: async (_p, _c, ok) => ok(),
        async plan() {
          decisions++;
          return {
            ...baseStep("moveWindow", start.application),
            intent: intent("ordinary", { placement: requested }),
          };
        },
      },
      "zh-CN",
    );
    const side = start.workArea;
    const left = side.x,
      right = side.x + side.width - original.width;
    const dest = original.x < (left + right) / 2 ? right : left;
    const go = async (words, expected) => {
      const begin = performance.now(),
        prior = operations;
      requested = expected === right ? "right" : "left";
      const before = decisions;
      const result = await agent.run(randomUUID(), words, false, true);
      const at = performance.now();
      const after = await capture();
      console.log(
        name,
        Math.round(at - begin) + "ms",
        "moves",
        operations - prior,
        "decisions",
        decisions,
        "verified",
        Math.abs(after.windowArea.x - expected) <= 3,
        result.error ?? result.outcome?.kind,
      );
      assert.ok(result.ok && result.outcome?.kind === "done");
      assert.ok(
        Math.abs(after.windowArea.x - expected) <= 3 &&
          Math.abs(after.windowArea.y - original.y) <= 3,
      );
      assert.equal(decisions - before, 1);
    };
    await go(
      "把" + start.application + "挪到" + (dest === right ? "右" : "左") + "边",
      dest,
    );
    await go(
      dest === right
        ? "move this window to the left"
        : "move this window to the right",
      dest === right ? left : right,
    );
    await go(
      "打开" +
        start.application +
        "，然后把窗口移到" +
        (dest === right ? "右" : "左") +
        "边",
      dest,
    );
    assert.equal(operations, 3);
    await go("把窗口移到" + (dest === right ? "右" : "左") + "边", dest);
    assert.equal(operations, 3, "A verified placement must not be repeated");
  } finally {
    agent?.close();
    if (original) {
      const f = await capture().catch(() => null);
      if (f) {
        const a = {
          kind: "window",
          windowOp: "moveWindow",
          windowRef: ref,
          origin: f.windowArea,
          destination: original,
        };
        const restored = await input(f, a, await hit(f, a));
        assert.equal(restored.verified, true, "Could not restore position");
      }
    }
    const stillOurs =
      !!pid && !!original && !!(await capture().catch(() => undefined));
    channel.close();
    await channel.whenClosed();
    if (stillOurs) {
      swift(
        'import AppKit; if let a=NSRunningApplication(processIdentifier:Int32(CommandLine.arguments[1])!), a.bundleURL?.path=="/System/Applications/"+CommandLine.arguments[2]+".app"{_ = a.terminate()}',
        String(pid),
        name,
      );
      await wait(600);
      assert.ok(idle(name), "Could not close test window");
    }
  }
}
try {
  for (const name of ["TextEdit", "Calculator"]) await run(name);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
