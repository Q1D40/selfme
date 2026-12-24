// Opt-in, local only. Run on an idle unlocked Mac with TextEdit closed.
// No model call, no saved images. Only the new test PID and owned search
// field can receive input. The launcher menu is inspected, never changed.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { intent } from "../tests/awaken-fixture.ts";
import { AwakenNativeChannel } from "../apps/desktop/src/awaken-native.ts";
import {
  AwakenVisual,
  screenPoint,
} from "../apps/desktop/src/awaken-visual.ts";

const ensure = (p, m) => {
  if (!p) throw Object.assign(new Error(m), { code: m });
};
ensure(
  process.platform === "darwin" && process.argv.includes("--local-only"),
  "requires --local-only on macOS",
);
ensure(
  spawnSync("/usr/bin/pgrep", ["-x", "TextEdit"]).status === 1,
  "close TextEdit first",
);
const [x, y, width, height] = execFileSync(
  "xcrun",
  [
    "swift",
    "-e",
    "import CoreGraphics; let b=CGDisplayBounds(CGMainDisplayID());print(Int(b.origin.x),Int(b.origin.y),Int(b.width),Int(b.height))",
  ],
  { encoding: "utf8" },
)
  .trim()
  .split(/\s+/)
  .map(Number);
const display = { x, y, width, height };
const channel = new AwakenNativeChannel(
  resolve(
    process.env.AW_BIN ||
      join("dist", "awaken", "darwin", process.arch, "SelfMeAwaken"),
  ),
  () => {},
  6000,
);
const call = (operation, f, action, h) =>
  channel.call({
    operation,
    display,
    focus: f?.focus,
    stamp: f?.stamp,
    action,
    fence: h?.fence,
  });
let app,
  workspace,
  stamp,
  dirty = false,
  mode = "start",
  searchOpen = false,
  menuOpen = false;
const capture = async () => {
  let f;
  for (let j = 0; j < 6; j++) {
    try {
      f = await call("visualFrame");
      break;
    } catch (e) {
      if (e.code !== "changed") throw e;
      await sleep(145);
    }
  }
  ensure(f, "no stable frame");
  ensure(!f.held && (!stamp || f.stamp === stamp), "physical input");
  ensure(
    app && (f.focus.startsWith(app.pid + ":") || (f.search && searchOpen)),
    "outside probe",
  );
  stamp ??= f.stamp;

  return f;
};
const hit = async (f, a) => {
  try {
    return await call("visualTarget", f, a);
  } catch (e) {
    console.log("  native refused", a.kind, e.code);
    throw e;
  }
};
const input = (f, a, h) => call("visualInput", f, a, h);
async function send(f, a, check = () => true) {
  const h = await hit(f, a);
  ensure(check(h), "unbound control");
  const r = await input(f, a, h);
  ensure(r.stamp === stamp, "stamp changed");
  return h;
}
const observed = async (name, fn) => {
  mode = name;
  try {
    await fn();
    console.log(name, "ok");
  } catch (e) {
    console.log(name, "failed", e.code || e.name);
    process.exitCode = 1;
  }
};
async function test() {
  const p = await channel.call({ operation: "permissions" });
  ensure(p.screen && p.input, "screen/input unavailable");
  workspace = mkdtempSync(join(tmpdir(), "selfme-awaken-local-"));
  const file = join(workspace, "Blank-" + randomUUID() + ".txt");
  writeFileSync(file, "", { mode: 0o600 });
  const pid = Number(
    execFileSync(
      "xcrun",
      [
        "swift",
        "-e",
        `import AppKit
 let config = NSWorkspace.OpenConfiguration()
 config.createsNewApplicationInstance = true
 config.addsToRecentItems = false
 config.activates = true
 config.arguments = ["-ApplePersistenceIgnoreState","YES"]
 NSWorkspace.shared.open([URL(fileURLWithPath:CommandLine.arguments.last!)],withApplicationAt:URL(fileURLWithPath:"/System/Applications/TextEdit.app"),configuration:config) { app,error in
  print(app?.processIdentifier ?? -1)
  exit(0)
 }
 RunLoop.main.run()`,
        file,
      ],
      { encoding: "utf8", timeout: 8000 },
    ).trim(),
  );
  ensure(Number.isSafeInteger(pid) && pid > 0, "launch failed");
  app = { pid };
  await sleep(1600);
  const start = await capture();
  ensure(
    !start.search && start.editing && !start.menu?.length,
    "expected blank foreground document",
  );
  const probe = "Awaken-" + randomUUID().slice(0, 8);
  const check = async (f, value) =>
    (await hit(f, { kind: "type", fieldCheck: value })).valueMatches === true;
  ensure(await check(start, ""), "document not empty");
  const decide = (kind, args = {}) => ({
    kind,
    intent: intent(),
    target: "",
    text: "",
    x: null,
    y: null,
    x2: null,
    y2: null,
    deltaY: null,
    key: null,
    ...args,
  });
  const io = {
    platform: "darwin",
    available: () => true,
    activity() {},
    close() {},
    hide() {},
    async aim(p, c, v) {
      return v();
    },
    stable() {
      return true;
    },
    async guide(mark, ok) {
      return ok();
    },
    clearGuide() {},
    trace() {},
    capture,
    hit,
    async input(f, a, h) {
      ensure(
        !dirty &&
          !searchOpen &&
          a.kind === "type" &&
          a.text === probe &&
          h.editable &&
          (await check(f, "")),
        "unexpected input",
      );
      dirty = true;
      return input(f, { ...a, fieldCheck: "" }, h);
    },
    async plan() {
      return dirty
        ? decide("done")
        : decide("type", {
            intent: intent("ordinary", { body: "literal" }),
            text: probe,
            target: "Document",
          });
    },
  };
  await observed("real-editor", async () => {
    const agent = new AwakenVisual(io, "en", { speed: "fast", guidance: "" });
    try {
      const out = await agent.run(
        randomUUID(),
        "Type " + probe + " into the empty document",
        false,
      );
      ensure(
        out.ok && out.outcome.kind === "done",
        "incomplete-" + (out.error || out.outcome?.kind),
      );
      await sleep(180);
      ensure(await check(await capture(), probe), "editor readback");
    } finally {
      agent.close();
    }
  });
  if (dirty) {
    const f = await capture();
    ensure(await check(f, probe), "undo not safe");
    await send(f, { kind: "key", key: "Undo" });
    await sleep(180);
    ensure(await check(await capture(), ""), "undo failed");
    dirty = false;
  }
  await observed("real-spotlight", async () => {
    const queries = ["TextEidt", "TextEdit"];
    let index = 0,
      opened = false;
    const expected = (i) =>
      i &&
      [i.name, ...(i.aliases || [])].some(
        (n) => n === start.application || n === "TextEdit",
      );
    const agent = new AwakenVisual(
      {
        ...io,
        async plan(c) {
          if (index === 0)
            return decide("search", {
              intent: intent("open", {
                application: queries[0],
                quote: "Open",
              }),
              text: queries[0],
              target: queries[0],
            });
          if (opened) {
            ensure(
              !c.frame.search && c.frame.application === start.application,
              "launch result changed",
            );
            return decide("done");
          }
          ensure(
            c.ownedSearch && c.ownedSearch.tried.length === index,
            "search ownership lost",
          );
          if (index === 1)
            return decide("search", {
              intent: intent("open", {
                application: queries[1],
                quote: "Open",
              }),
              text: queries[1],
              target: queries[1],
            });
          if (!expected(c.frame.selectedApp)) return decide("wait");
          const row = c.frame.selectedApp;
          return decide("doubleClick", {
            intent: intent("open", { application: row.name, quote: "Open" }),
            x: row.x,
            y: row.y,
            target: row.name,
          });
        },
        async input(f, a, h) {
          if (a.kind === "search") {
            ensure(
              a.text === queries[index] &&
                f.search === !!index &&
                !!a.replaceSearch === !!index,
              "search outside probe",
            );
            searchOpen = true;
            const result = await input(f, a, h);
            index++;
            return result;
          }
          ensure(
            index === 2 &&
              !opened &&
              a.kind === "doubleClick" &&
              a.selectedLaunch === f.selectedApp?.name &&
              expected(f.selectedApp) &&
              h.search &&
              h.label === a.selectedLaunch &&
              h.launcher,
            "not a bound app result",
          );
          const r = await input(f, a, h);
          opened = true;
          return r;
        },
      },
      "en",
      { speed: "fast", guidance: "" },
    );
    try {
      const out = await agent.run(
        randomUUID(),
        "Open any plain text editor",
        false,
      );
      console.log(
        "  queries",
        index,
        "selected",
        opened,
        out.error || out.outcome?.kind,
      );
      ensure(out.ok && opened, "not launched");
    } finally {
      agent.close();
    }
  });
  if (searchOpen) {
    for (let i = 0; i < 4; i++) {
      await sleep(300);
      const f = await capture();
      if (!f.search) break;
      try {
        await send(f, { kind: "key", key: "Escape" });
      } catch (e) {
        if (!["aim_moved", "changed"].includes(e.code)) throw e;
      }
    }
    searchOpen = false;
    ensure(!(await capture()).search, "search not dismissed");
  }
  await observed("real-launcher-menu", async () => {
    const f = await capture();
    const icon = f.launchers?.find(
      (i) =>
        i.name === start.application || (i.aliases || []).includes("TextEdit"),
    );
    ensure(icon, "no visible icon");
    const a = { kind: "rightClick", point: screenPoint(f, icon) };
    const h = await send(
      f,
      a,
      (h) => h.launcher && h.label === icon.name && !!h.ownerRef,
    );
    menuOpen = true;
    await sleep(470);
    const after = await capture();
    const rows = after.menu?.filter((r) => r.owner === h.label) || [];
    ensure(rows.length > 0, "unbound rows");
    const branches = rows.filter((r) => r.submenu);
    console.log("  bound rows", rows.length, "submenus", branches.length);
    ensure(branches.length === 1, "multiple branches");
    const branch = branches[0];
    const point = screenPoint(after, branch);
    await send(
      after,
      { kind: "move", point },
      (i) =>
        i.submenu &&
        i.label === branch.label &&
        i.ownerRef === h.ownerRef &&
        i.dockOwner === h.label,
    );
    await sleep(640);
    const child = await capture();
    const children =
      child.menu?.filter(
        (r) => r.owner === h.label && r.path?.includes(branch.label),
      ) || [];
    console.log("  bound children", children.length);
    ensure(children.length > 0, "no child rows");
    for (const row of children) {
      const i = await hit(child, {
        kind: "click",
        point: screenPoint(child, row),
      });
      ensure(
        i.ownerRef === h.ownerRef &&
          i.dockOwner === h.label &&
          i.label === row.label,
        "wrong menu parent",
      );
    }
  });
  if (menuOpen) {
    for (let j = 0; j < 2; j++) {
      const f = await capture();
      if (!f.menu?.length) break;
      await send(f, { kind: "key", key: "Escape" });
      await sleep(260);
    }
    menuOpen = false;
  }
}
try {
  await test();
} catch (e) {
  console.log("stopped", mode, e.code || e.name);
  process.exitCode = 1;
} finally {
  let clean = false;
  try {
    ensure(app, "no app");
    const f = await capture();
    clean =
      !dirty &&
      !f.search &&
      !f.menu?.length &&
      f.focus.startsWith(app.pid + ":") &&
      f.editing;
  } catch {}
  if (app && clean && workspace) {
    spawnSync("xcrun", [
      "swift",
      "-e",
      `import AppKit;import ApplicationServices;if let a=NSRunningApplication(processIdentifier:${app.pid}),a.bundleIdentifier=="com.apple.TextEdit"{func get(_ n:AXUIElement,_ k:String)->Any?{var o:CFTypeRef?;AXUIElementCopyAttributeValue(n,k as CFString,&o);return o};let ax=AXUIElementCreateApplication(a.processIdentifier);if let ws=get(ax,"AXWindows") as? [AXUIElement],ws.count==1,let path=get(ws[0],"AXDocument") as? String,path.contains("${workspace.split("/").pop()}"){_ = a.terminate()}}`,
    ]);
    await sleep(600);
  }
  const closed =
    !!app && spawnSync("/bin/ps", ["-p", String(app.pid)]).status === 1;
  if (closed && workspace) rmSync(workspace, { recursive: true, force: true });
  if (!closed && app) process.exitCode = 1;
  console.log("test process closed", closed);
  channel.close();
  await channel.whenClosed();
}
