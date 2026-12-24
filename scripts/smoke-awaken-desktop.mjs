// Bundled into a temporary, network-free Electron harness by the macOS smoke runner.
// Exercise the real screen helper, input fence and pointer. Only the model is
// replaced. No frames leave memory and only this process's fixture can receive input.
import { intent } from "../tests/awaken-fixture.ts";
import { app, screen, BrowserWindow, Menu } from "electron";
import {
  baseStep,
  inImage,
  bindLauncher,
  launcherMatches,
  matchesFront,
} from "../apps/desktop/src/awaken-routes.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { NativeComputerDriver } from "../packages/engine/src/computer-driver.ts";
import { ComputerUseService } from "../packages/engine/src/computer-use.ts";
import { AwakenLive } from "../apps/studio/src/awaken-live.ts";
import { visualDesktop } from "../apps/desktop/src/awaken-desktop.ts";

app.setPath("userData", __dirname);
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("mute-audio");
app.on("window-all-closed", () => {});
// Feed only synthetic speech events. The renderer decides when to start,
// replace or cancel the real desktop request, without a microphone or network.
async function spokenRequest(desktop, followUp = false) {
  const pending = Promise.withResolvers();
  let stream,
    turns = 0,
    cancelled = 0,
    punctuation;
  const session = new AwakenLive(
    {
      subscribe: () => () => {},
      async command(c) {
        if (c.type === "ready")
          return { ok: true, desktop: true, visual: true };
        if (c.type === "front") return { ok: true, skipped: true };
        if (c.type === "prepareVisual")
          desktop.prepareTurn(c.observe, c.speech);
        if (c.type === "stopVisual") desktop.cancel();
        if (c.type === "cancelVisual") {
          cancelled++;
          desktop.cancel(c.turn, c.replacing);
        }
        if (c.type === "visual") {
          turns++;
          try {
            assert.equal(c.spoken, true);
            assert.equal(
              c.text,
              followUp
                ? turns === 1
                  ? "给当前群写一句问候"
                  : "可以发了"
                : "请帮我打开松包",
            );
            assert.ok(turns <= (followUp ? 2 : 1));
            const requestNumber = turns;
            punctuation = setTimeout(
              () =>
                stream.event({
                  type: "session.input_transcript.delta",
                  delta: "。",
                }),
              230,
            );
            const reply = await desktop.run(
              c.turn,
              c.text,
              c.recheck,
              c.spoken,
              c.breaks,
            );
            if (followUp && requestNumber === 1)
              assert.deepEqual(reply, { ok: false, error: "cancelled" });
            else pending.resolve(reply);
            return reply;
          } catch (error) {
            pending.reject(error);
            return { ok: false, error: "cancelled" };
          }
        }
        return { ok: true };
      },
    },
    {
      async start(options) {
        stream = options;
      },
      enableMicrophone() {
        return true;
      },
      releaseMicrophone() {},
      send() {
        return true;
      },
      silence() {},
      close() {},
      async video() {
        return true;
      },
    },
    {
      render() {},
      destination: () => "",
      ended(e) {
        if (e) pending.reject(new Error(e));
      },
    },
  );
  const timer = setTimeout(
    () => pending.reject(new Error("Spoken launch timed out")),
    15000,
  );
  try {
    await session.start("zh-CN", "", undefined, true);
    if (followUp) {
      const plan = desktop.io.plan;
      desktop.io.activity = (turn, acting, performed, attempted) =>
        session.control({
          type: "activity",
          turn,
          acting,
          performed,
          attempted,
        });
      desktop.io.plan = async (context, signal) => {
        if (
          turns === 1 &&
          context.steps.some((s) => s.includes('"sent":"type"'))
        ) {
          stream.event({
            type: "session.input_transcript.delta",
            delta: "可以发了",
          });
          stream.event({
            type: "session.delegation.created",
            delegation: { id: "follow-up", target: "responses" },
          });
          assert.ok(signal.aborted);
          return { kind: "done" };
        }
        if (turns === 2 && !context.deliveryCheck) {
          assert.equal(context.draftReady, true);
          assert.equal(context.checkVisibleDraft, true);
        }
        return plan(context, signal);
      };
    }
    for (const delta of followUp
      ? ["给当前群", "写一句问候"]
      : ["请帮我打开", "松包"]) {
      stream.event({ type: "session.input_transcript.delta", delta });
      await delay(60);
    }
    stream.event({
      type: "session.delegation.created",
      delegation: { id: "isolated-launch", target: "responses" },
    });
    const reply = await pending.promise;
    assert.equal(turns, followUp ? 2 : 1);
    assert.equal(cancelled, followUp ? 1 : 0);
    console.log(
      followUp
        ? "Awaken speech interrupted observation after native composition. Next utterance reused only the live draft."
        : "Awaken split transcript + late punctuation: one uninterrupted desktop request.",
    );
    return reply;
  } finally {
    clearTimeout(timer);
    clearTimeout(punctuation);
    session.end();
  }
}
async function check(
  scroll = false,
  menu = false,
  quit = false,
  entry = false,
  pad = false,
) {
  const direct = quit === "command",
    dock = quit === "dock",
    followUp = entry === "follow-up",
    pixel = entry === "pixel" || followUp,
    slow = entry === "slow";
  let foreground;
  const [helper, executable] = process.argv.slice(2);
  const driver = new NativeComputerDriver("darwin", helper);
  const service = new ComputerUseService(driver, () => {});
  const id = randomUUID();
  const marker = path.join(__dirname, id);
  const bundle = path.resolve(executable, "../../..");
  const launch = spawn("/usr/bin/open", [
    "-n",
    "-W",
    bundle,
    "--args",
    "desktop-fixture",
    ...(pad
      ? ["pad-fixture"]
      : dock
        ? []
        : direct
          ? ["command-fixture"]
          : quit
            ? ["quit-fixture"]
            : pixel
              ? ["pixel-fixture"]
              : entry
                ? slow
                  ? ["entry-fixture", "slow-entry"]
                  : ["entry-fixture"]
                : []),
    marker,
  ]);
  let fixturePid = 0;
  let live;
  let departed = false;
  launch.on("exit", () => {
    departed = true;
  });
  try {
    await service.refresh();
    let target, diagnostic;
    for (let attempt = 0; attempt < 24 && !departed; attempt++) {
      await delay(250);
      if (!fixturePid)
        fixturePid = Number(
          await readFile(marker + ".pid", "utf8").catch(() => "0"),
        );
      if (!fixturePid) continue;
      const windows = await driver.call({
        operation: "list",
        application: "ai.selfme.desktop.computer-use-check",
      });
      target = windows.find(
        (w) => w.pid === fixturePid && w.title === "SelfMe Computer Use Check",
      );
      diagnostic = [
        windows.length,
        windows.filter((w) => w.pid === fixturePid).length,
      ];
      if (target) break;
    }
    assert.ok(
      target,
      `The dedicated test window is missing. exit=${launch.exitCode} pid=${fixturePid} candidates=${diagnostic}`,
    );
    const focus = await driver.call({ operation: "focus", window: target });
    assert.equal(
      focus.focused,
      true,
      "The isolated fixture could not acquire focus. No desktop input attempted.",
    );
    await delay(500);
    let stable;
    for (let i = 0; i < 10 && !departed && !stable; i++) {
      const windows = await driver.call({
        operation: "list",
        application: "ai.selfme.desktop.computer-use-check",
      });
      stable = windows.find(
        (w) => w.pid === fixturePid && w.title === target.title,
      );
      if (!stable) await delay(150);
    }
    assert.ok(stable, "Fixture did not settle");
    target = stable;
    assert.deepEqual(service.reserveDisplay(id), {
      ok: true,
    });
    // Another settings check must not claim the display.
    await service.refresh();
    if (dock || slow) {
      foreground = new BrowserWindow({
        width: 340,
        height: 164,
        show: false,
        webPreferences: { sandbox: true, partition: randomUUID() },
      });
      await foreground.loadURL(
        "data:text/html,<title>Local foreground</title>Dock test",
      );
      app.focus({ steal: true });
      foreground.show();
      foreground.focus();
      await delay(850);
      assert.ok(foreground.isFocused(), "Isolated foreground lost focus");
    }
    const display = screen.getDisplayMatching(target.bounds);
    const aims = [];
    const events = [];
    live = visualDesktop({
      hud: {
        sharedDisplay: display,
        enteringText: false,
        look(p) {
          aims.push(p);
        },
      },
      executable: process.argv[4],
      locale: "zh-CN",
      available: () => quit || !departed,
      runId: id,
      credential: async () => {
        throw Error("Network request not allowed");
      },
      signal() {},
      stop() {
        throw Error("Interrupted by user");
      },
      trace({ action, result }) {
        events.push(action + "=" + result);
      },
    });
    const grab = live.io.capture;
    live.io.capture = async (...args) => {
      try {
        const frame = await grab(...args);
        if (direct && !events.some((e) => e.startsWith("fixtureExit="))) {
          const title = "Local Desk Check";
          const match = frame.launchers?.filter((i) =>
            launcherMatches(i, title),
          );
          events.push(
            "fixtureExit=" +
              JSON.stringify({
                pid: frame.focus.startsWith(fixturePid + ":"),
                front: matchesFront(frame, title),
                running: match?.map((i) => i.running),
                route: bindLauncher(baseStep("quitApp", title), frame)?.purpose,
              }),
          );
        }
        return frame;
      } catch (e) {
        events.push("fixtureCapture=" + (e.code ?? "unknown"));
        throw e;
      }
    };
    const text = "独立验证 Applied 123";
    // Coordinates inside the owned Swift fixture, relative to its bottom left.
    const pointer = screen.getCursorScreenPoint();
    const plan = pixel
      ? [
          ["composeChat", 240, 126, "AI chat editor"],
          ["sendChat", 275, 25, "发送"],
          ["done"],
        ]
      : quit
        ? [
            ["rightClick", 306, 117, "应用菜单"],
            ["click", 306, 117, "退出"],
            ["done"],
          ]
        : menu
          ? [["rightClick", 306, 117], ["done"]]
          : scroll
            ? [["move", 306, 117], ["scroll", 306, 117], ["done"]]
            : [
                ["ask"],
                ["focusAndType", 100, 177],
                ["click", 77, 125, "Apply"],
                ["click", 82, 26, "Review"],
                ["click", 97, 56, "Finish review"],
                ["done"],
              ];
    let n = 0;
    live.io.plan = async ({ frame: f, pending, deliveryCheck }) => {
      const application = "Local Desk Check";
      if ((direct || dock || slow) && !events.includes("decision=done")) {
        if (direct) assert.ok(matchesFront(f, application));
        else
          assert.equal(
            f.launchers.filter((i) => launcherMatches(i, application)).length,
            1,
          );
        return {
          ...baseStep(slow ? "openApp" : "quitApp", application),
          intent: intent(slow ? "open" : "quit", {
            application,
            quote: slow ? "打开" : "关了",
          }),
        };
      }
      if (direct) throw Error("Expected normal Quit on the active fixture");
      if (pixel && deliveryCheck) {
        assert.equal(deliveryCheck.sentText, "你好，AI");
        const value = await readFile(marker + ".sent", "utf8").catch(() => "");
        return {
          kind: "done",
          delivery: value === deliveryCheck.sentText ? "visible" : "pending",
          text: "",
        };
      }
      if (slow && events.includes("click=done")) {
        assert.ok(matchesFront(f, application));
        const current = await live.io.resolve(f, {
          kind: "entry",
          name: f.application,
        });
        assert.ok(current);
        return {
          ...baseStep("enterApp", current.label, inImage(f, current)),
          intent: intent("open", { application, quote: "打开" }),
        };
      }
      if (dock || slow) {
        const fixtureIcons = f?.launchers?.filter((i) =>
          [i.name, ...(i.aliases ?? [])].includes("Local Desk Check"),
        );
        events.push(
          "dockMatches=" +
            fixtureIcons?.length +
            " running=" +
            fixtureIcons?.[0]?.running +
            " fg=" +
            foreground.isFocused(),
        );
        if (departed && events.includes("click=done")) return { kind: "done" };
        throw Error("not allowed to use fallback outside fixture");
      }
      if (entry && !pixel && n === 0 && !events.includes("click=done")) {
        const entryTarget = await live.io.resolve(f, {
          kind: "entry",
          name: f.application,
        });
        assert.ok(entryTarget);
        return {
          ...baseStep("enterApp", entryTarget.label, inImage(f, entryTarget)),
          intent: intent("enter", {
            quote: "进入",
            application: f.application,
          }),
        };
      }
      if (entry && n === 0 && events.includes("click=done")) {
        n++;
        return { kind: "done" };
      }
      if (quit && n === 2 && departed) {
        n++;
        return { kind: "done" };
      }
      assert.ok(
        f?.focus.startsWith(fixturePid + ":"),
        "Fixture lost focus or screen capture failed",
      );
      if (pad) {
        const bounds = f.windowBounds;
        assert.ok(bounds);
        if (pad === "keyboard") {
          if (n === 0) {
            n++;
            return {
              ...baseStep("key", ""),
              key: "KeySequence",
              text: "128+47=",
            };
          }
          assert.equal(await readFile(marker + ".keys", "utf8"), "128+47=");
          return { kind: "done" };
        }
        if (n++ === 0)
          return {
            kind: "pressSeries",
            buttons: Array.from("2+3=", (label, i) => ({
              label,
              x: Math.floor(
                ((bounds.x + 65 + i * 100 - f.bounds.x) * f.width) /
                  f.bounds.width,
              ),
              y: Math.floor(
                ((bounds.y + bounds.height - 100 - f.bounds.y) * f.height) /
                  f.bounds.height,
              ),
            })),
          };
        assert.equal(await readFile(marker + ".keys", "utf8"), "2+3=");
        return { kind: "done" };
      }
      const step = plan[n++];
      assert.ok(step, events.join(", "));
      const [kind, dx, dy, label] = step;
      events.push(kind);
      const bounds = f.windowBounds;
      assert.ok(
        bounds,
        "Fixture window must be independently observed on each screen",
      );
      if (label === "Finish review")
        assert.equal(Math.round(bounds.width), 420);
      else assert.equal(Math.round(bounds.width), 500);
      if (kind === "focusAndType")
        assert.equal(pending?.question, "输入什么？");
      const x = dx
        ? Math.floor(((bounds.x + dx - f.bounds.x) * f.width) / f.bounds.width)
        : null;
      const y = dy
        ? Math.floor(
            ((bounds.y + bounds.height - dy - f.bounds.y) * f.height) /
              f.bounds.height,
          )
        : null;
      return {
        kind,
        intent: pixel
          ? followUp
            ? kind === "sendChat"
              ? intent("send", {
                  relation: "continue",
                  quote: "可以发了",
                  body: "existing",
                })
              : intent("ordinary", { body: "authored" })
            : kind === "composeChat"
              ? intent("send", { quote: "发送", body: "authored" })
              : undefined
          : quit
            ? intent("quit", { quote: "退出", application })
            : undefined,
        message: pixel
          ? {
              recipient: "Fixture",
              audience: followUp ? "group" : "assistant",
              goal: null,
            }
          : null,
        x,
        y,
        x2: null,
        y2: null,
        text:
          pixel && kind !== "done"
            ? "你好，AI"
            : kind === "focusAndType"
              ? text
              : kind === "ask"
                ? "输入什么？"
                : "",
        target: scroll || menu ? "Gesture area" : (label ?? "Text field"),
        key: null,
        deltaY: kind === "scroll" ? 380 : null,
      };
    };
    const hit = live.io.hit;
    live.io.hit = async (f, action) => {
      const h = await hit(f, action);
      events.push("target:" + h.role);
      if (slow && h.launcher) {
        assert.equal(h.role, "AXApplicationDockItem");
        assert.equal(action.kind, "click");
        assert.equal(h.label, "Local Desk Check");
        return h;
      }
      if (dock) {
        if (action.kind === "rightClick") {
          assert.ok(
            h.launcher &&
              h.role === "AXApplicationDockItem" &&
              [h.label, ...(h.aliases ?? [])].includes("Local Desk Check"),
          );
          assert.equal(h.label, "Local Desk Check");
        } else {
          assert.ok(
            h.dockOwner === "Local Desk Check" &&
              action.kind === "click" &&
              h.role === "AXMenuItem" &&
              ["Quit", "退出"].includes(h.label),
          );
        }
        return h;
      }
      assert.ok(
        h.fence.startsWith(fixturePid + "|") ||
          (h.role === "ControlGroup" && f.focus.startsWith(fixturePid + ":")),
        "Unexpected window under pointer",
      );
      return h;
    };
    if (quit) {
      // Never aim at the newly revealed application. Once the menu has
      // been pressed, verify process termination using the fixture only.
      const capture = live.io.capture,
        input = live.io.input;
      let last;
      live.io.input = async (f, a, h) => {
        if (a.kind === "click" || a.key === "QuitApp") {
          if (!dock)
            assert.equal(h.label, direct ? "Quit Local Desk Check" : "退出");
          assert.equal(h.role, "AXMenuItem");
          last = f;
        }
        return input(f, a, h);
      };
      live.io.capture = async () => {
        if (!last) return capture();
        for (let i = 0; i < 25 && !departed; i++) await delay(50);
        assert.ok(departed, "The fixture should have quit");
        if (!dock)
          assert.equal(
            Number(await readFile(marker + ".quit", "utf8")),
            fixturePid,
          );
        return {
          ...last,
          application: "Desktop",
          focus: "finished",
          launchers: [],
        };
      };
    }
    if (slow) {
      // The Dock can briefly keep the previous temporary app in Recents.
      // Never select one of two same-name icons, even inside this fixture.
      let frame, visible;
      for (let i = 0; i < 12; i++) {
        frame = await live.io.capture();
        visible = frame.launchers.filter((x) => x.name === "Local Desk Check");
        if (
          visible.length === 1 &&
          visible[0].running &&
          visible[0].aliases?.includes("松包")
        )
          break;
        await delay(160);
      }
      assert.equal(
        visible.length,
        1,
        JSON.stringify(
          visible.map((x) => ({
            running: x.running,
            alias: x.aliases?.includes("松包"),
          })),
        ),
      );
      assert.equal(visible[0].running, true);
      assert.ok(visible[0].aliases.includes("松包"));
      assert.equal(bindLauncher(baseStep("openApp", "松瓣"), frame), undefined);
      assert.equal(aims.length, 0);
      console.log(
        "Awaken macOS speech: no phonetic substitution in native launcher.",
      );
    }
    const start = performance.now();
    let result =
      slow || followUp
        ? await spokenRequest(live, followUp)
        : await live.run(
            randomUUID(),
            pad === "keyboard"
              ? "用计算器计算 128+47="
              : pad
                ? "按下 2+3="
                : pixel
                  ? "给当前 AI 助手发送一句问候"
                  : entry
                    ? "请点击进入 Local Desk Check"
                    : direct || dock
                      ? "帮我把 Local Desk Check 关了"
                      : quit
                        ? "从菜单退出 Local Desk Check"
                        : menu
                          ? "打开测试区域的右键菜单"
                          : scroll
                            ? "在测试区域向下滚动"
                            : "输入并应用",
          );
    if (dock || direct || entry) {
      console.log(
        `Controlled request ${dock ? "Dock quit" : direct ? "active quit" : pixel ? "opaque editor" : "profile entry"} ${Math.round(performance.now() - start)} ms, ${events.filter((e) => e === "decision=done").length} simulated decisions`,
      );
    }
    if (!scroll && !menu && !quit && !entry && !pad) {
      assert.equal(result.outcome?.kind, "ask", events.join(", "));
      result = await live.run(randomUUID(), text);
    }
    live.close();
    service.releaseDisplay(id);
    assert.equal(
      result.ok ? result.outcome?.kind : result.error,
      "done",
      events.join(", "),
    );
    if (pad === "keyboard") {
      assert.equal(await readFile(marker + ".keys", "utf8"), "128+47=");
      assert.equal(aims.length, 0);
      assert.equal(n, 1);
      assert.ok(events.includes("keyboardPath=done"));
      console.log(
        "Awaken macOS arithmetic passed: exact keypad events in one action, zero pointer moves.",
      );
      return;
    }
    if (pad) {
      assert.equal(await readFile(marker + ".keys", "utf8"), "2+3=");
      assert.equal(n, 2);
      assert.equal(aims.length, 4);
      assert.ok(events.includes("actionGroup=done"), events.join(", "));
      console.log(
        "Awaken macOS confirmed all four keys exactly once with two simulated decisions and per-key visual and control checks.",
      );
      return;
    }
    if (pixel) {
      assert.equal(await readFile(marker + ".sent", "utf8"), "你好，AI");
      assert.ok(events.includes("editor=visual"), events.join(", "));
      assert.equal(aims.length, 2);
      console.log(
        "Awaken macOS custom editor passed: AXGroup, prompt typed and verified, exact local delivery once.",
      );
      return;
    }
    if (entry) {
      assert.equal(
        Number(await readFile(marker + ".entered", "utf8")),
        fixturePid,
      );
      assert.ok(events.includes("profileEntry=done"), events.join(", "));
      if (slow) {
        const remeasured = events.filter(
          (x) => x === "reobserve=started",
        ).length;
        assert.ok(remeasured <= 1, events.join(", "));
        assert.equal(aims.length, 2 + remeasured, events.join(", "));
        assert.equal(events.filter((x) => x === "click=done").length, 2);
        assert.ok(
          events.includes("launchWindow=stillWaiting"),
          events.join(", "),
        );
        assert.ok(
          events.filter((e) => e === "decision=done").length === 2,
          events.join(", "),
        );
        console.log(
          "Awaken macOS slow startup: one request, real Dock click, delayed window, separate entry decision on the new frame, no replay.",
        );
        return;
      }
      assert.equal(aims.length, 1);
      console.log(
        "Awaken macOS profile entry passed: one direct button, no auth or pause.",
      );
      return;
    }
    if (quit) {
      if (dock) {
        for (let attempt = 0; attempt < 20 && !departed; attempt++)
          await delay(50);
        assert.ok(departed);
        assert.equal(aims.length, 2);
        assert.ok(events.includes("dockMenu=done"));
        console.log(
          "Awaken macOS Dock passed: background fixture exited via actual Dock context menu.",
        );
        return;
      }
      if (direct) {
        for (let attempt = 0; attempt < 20 && !departed; attempt++)
          await delay(50);
        assert.equal(
          Number(await readFile(marker + ".quit", "utf8")),
          fixturePid,
        );
        assert.ok(events.includes("localQuit=done"), events.join(", "));
        assert.equal(events.filter((e) => e === "decision=done").length, 1);
        assert.ok(departed);
        assert.equal(aims.length, 0);
        console.log(
          "Awaken macOS normal Quit passed: real Command-Q menu, one modeled decision and no mouse.",
        );
        return;
      }
      assert.equal(aims.length, 2);
      assert.ok(departed);
      console.log(
        "Awaken macOS quit passed: normal Quit in an owned context menu, process exit confirmed.",
      );
      return;
    }
    assert.equal(aims.length, menu ? 1 : scroll ? 2 : 4);
    assert.equal(n, plan.length);
    const observed = await driver.call({
      operation: "observe",
      window: target,
      screenshot: false,
    });
    if (menu) {
      assert.ok(
        observed.elements.some((e) => e.value === "Context menu requested"),
        events.join(", ") +
          " " +
          JSON.stringify(observed.elements.map((e) => e.value)),
      );
      assert.deepEqual(
        screen.getCursorScreenPoint(),
        pointer,
        "Right-click changed the system pointer position",
      );
      console.log(
        "Awaken macOS desktop passed: right click routed only to the owned test view.",
      );
      return;
    }
    if (scroll) {
      assert.ok(
        observed.elements.some((e) => e.value === "Scroll received"),
        "The fixture did not receive the wheel event",
      );
      assert.deepEqual(
        screen.getCursorScreenPoint(),
        pointer,
        "Wheel changed the system pointer position",
      );
      console.log(
        "Awaken macOS desktop passed: targeted scrolling, system pointer position preserved.",
      );
      return;
    }
    assert.ok(events.includes("sequence=confirmed"), events.join(", "));
    assert.ok(
      JSON.stringify(observed.elements).includes(
        "Reviewed | Applied 1 | " + text,
      ),
      "Application did not receive input exactly once",
    );
    console.log(
      "Awaken macOS desktop passed: capture, clarification, grouped field focus and bilingual input, four targets across two windows, return and verified result.",
    );
  } finally {
    live?.close();
    foreground?.destroy();
    service.close();
    await writeFile(marker + ".end", "");
    for (let i = 0; i < 20 && !departed; i++) await delay(60);
    if (!departed) launch.kill();
  }
}
app
  .whenReady()
  .then(async () => {
    // Returning from this function ends a selected suite. Calling app.exit()
    // from a link in a promise chain can still start the next fixture before
    // Electron actually exits, leaving a second same-name app in the Dock.
    if (process.argv.includes("--follow-up-only"))
      return check(false, false, false, "follow-up");
    if (process.argv.includes("--gestures-only")) {
      return checkGestures();
    }
    if (process.argv.includes("--quit-only")) {
      for (let i = 0; i < 3; i++) await check(false, false, "command");
      return;
    }
    if (process.argv.includes("--web-only")) {
      return checkWebChat();
    }
    if (process.argv.includes("--dock-only")) {
      await check(false, false, false, "slow");
      return check(false, false, "dock");
    }
    await check(false, false, false, false, "keyboard");
    await check(false, false, false, false, true);
    await check(false, false, false, "pixel");
    await check(false, false, false, "follow-up");
    await check(false, false, "command");
    await check(false, false, false, true);
    await check(false, false, true);
    await check();
    await check(true);
    await check(false, true);
    await checkWebChat();
    await checkGestures();
  })
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error.message);
      app.exit(1);
    },
  );

// Exercise Chromium's actual contenteditable and icon-only buttons. The fixture
// has no account, storage, network, preload, clipboard or external destination.
async function checkWebChat() {
  const id = randomUUID();
  // Keep the isolated, owned form clear of system notification panels.
  const { x, y } = screen.getPrimaryDisplay().workArea;
  const w = new BrowserWindow({
    x: x + 30,
    y: y + 60,
    width: 660,
    height: 464,
    show: false,
    webPreferences: { sandbox: true, partition: id },
  });
  w.webContents.session.webRequest.onBeforeRequest((details, done) =>
    done({ cancel: !details.url.startsWith("data:") }),
  );
  const html = `<!doctype html><meta charset="UTF-8"><title>Local test assistant</title>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
    <style>body{font:22px system-ui;padding:30px}#newChat,button{display:block;width:70px;height:54px;border-radius:12px;background:#225;color:white;cursor:pointer}#newChat::before{content:"";display:block;width:40px;height:36px;margin:auto;background:linear-gradient(white,white) center/20px 2px no-repeat,linear-gradient(white,white) center/2px 20px no-repeat}#input{margin:24px 0;border:2px solid;padding:15px;min-height:48px}#input:empty::before{content:"输入消息，按 Enter 发送";color:#777}</style>
    <div id=newChat></div><p id=log>本地模型 · 空白会话</p>
    <div id=input contenteditable=true role=textbox aria-label="输入消息，按 Enter 发送"></div>
    <button id=send aria-label="发送">↑</button>
    <script>
    let created=0, sent=[],returns=0,clicks=0;
    input.addEventListener("keydown",e=>{
      if(e.key!=="Enter")return;
      e.preventDefault();returns++;
      const text=input.innerText;
      input.innerText="";
      setTimeout(()=>{sent.push(text);log.innerText="收到 "+sent.join(" / ")},180);
    });
    newChat.onclick=()=>{log.innerText="新会话 "+ ++created};
    send.onclick=()=>{clicks++;sent.push(input.innerText);log.innerText="收到 "+sent.join(" / ");input.innerText=""};
    </script>`;
  const events = [],
    aims = [];
  let live;
  try {
    await w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    app.focus({ steal: true });
    w.show();
    w.focus();
    await delay(480);
    assert.ok(w.isFocused(), "Owned web fixture lost focus");
    const b = w.getContentBounds();
    const display = screen.getDisplayMatching(b);
    const points = await w.webContents.executeJavaScript(
      'Object.fromEntries(["newChat","input","send"].map(id=>{const r=document.getElementById(id).getBoundingClientRect();return [id,[r.x+r.width/2,r.y+r.height/2]]}))',
    );
    live = visualDesktop({
      hud: {
        sharedDisplay: display,
        enteringText: false,
        look(p) {
          aims.push(p);
        },
      },
      executable: process.argv[4],
      locale: "zh-CN",
      available: () => w.isFocused(),
      runId: id,
      credential: async () => {
        throw Error("Network request not allowed");
      },
      signal() {},
      stop() {
        throw Error("Interrupted");
      },
      trace({ action, result }) {
        events.push(action + "=" + result);
      },
    });
    const hit = live.io.hit;
    live.io.hit = async (f, a) => {
      assert.ok(w.isFocused() && f.focus.startsWith(process.pid + ":"));
      const h = await hit(f, a);
      assert.ok(h.fence.startsWith(process.pid + "|"), "Wrong web window");
      events.push(
        h.role +
          (h.editable ? ":editor" : "") +
          (h.visual ? ":pixels" : "") +
          (h.matchesDraft ? ":matched" : ""),
      );
      return h;
    };
    const message = "现在几点？Answer in English.";
    const plan = [
      ["click", "newChat", "新建对话"],
      ["click", "input", "消息输入框"],
      ["type", "", "消息输入框"],
      ["sendChat", "send", "发送"],
      ["done"],
    ];
    live.io.plan = async ({ frame: f, draftReady, deliveryCheck }) => {
      if (deliveryCheck) {
        assert.equal(deliveryCheck.sentText, message);
        const sent = await w.webContents.executeJavaScript("sent");
        return {
          kind: "answer",
          text: "Unnecessary status",
          delivery: sent.includes(message) ? "visible" : "pending",
        };
      }
      assert.ok(f && f.focus.startsWith(process.pid + ":") && w.isFocused());
      // A native control may appear between hit testing and dispatch. Only
      // advance the fixture after a real input, never just a proposed step.
      const [kind, selector, target = ""] =
        plan[
          events.filter((e) => e === "click=done" || e === "type=done").length
        ];
      events.push(
        kind + (draftReady ? ":draft" : "") + (f.editing ? ":editing" : ""),
      );
      const xy = points[selector];
      return {
        kind,
        intent:
          kind === "type"
            ? intent("send", { quote: "发送", body: "authored" })
            : undefined,
        message: { recipient: "Fixture", audience: "assistant", goal: null },
        target,
        x: xy
          ? Math.floor(((b.x + xy[0] - f.bounds.x) * f.width) / f.bounds.width)
          : null,
        y: xy
          ? Math.floor(
              ((b.y + xy[1] - f.bounds.y) * f.height) / f.bounds.height,
            )
          : null,
        x2: null,
        y2: null,
        key: null,
        deltaY: null,
        text: kind === "type" ? message : "",
      };
    };
    const outcome = await live.run(
      randomUUID(),
      "在本地 AI 助手里新建对话，随便输入点消息发送",
    );
    const result = await w.webContents.executeJavaScript(
      '({created,sent,empty:input.innerText===""})',
    );
    assert.equal(
      outcome.ok ? outcome.outcome?.kind : outcome.error,
      "done",
      events.join(", ") + " " + JSON.stringify(result),
    );
    assert.deepEqual(result, { created: 1, sent: [message], empty: true });
    assert.ok(events.includes("locate=visual"), events.join(", "));
    assert.equal(aims.length, 2, events.join(", "));
    assert.deepEqual(
      await w.webContents.executeJavaScript("({returns,clicks})"),
      { returns: 1, clicks: 0 },
    );
    console.log(
      "Awaken macOS Chromium passed: icon-only New, rich editor, send hint, exact local delivery once.",
    );
    await w.webContents.executeJavaScript(
      'input.setAttribute("aria-label","消息输入框，Enter 换行，Ctrl+Enter 发送");input.focus()',
    );
    await delay(180);
    const snap = await live.io.capture();
    assert.ok(
      snap.editing,
      "active rich editor must be visible to native helper",
    );
    const prior = aims.length;
    let round = 0;
    const nextText = "问候 2";
    live.io.plan = async ({ frame: f, draftReady, deliveryCheck }) => {
      if (deliveryCheck) {
        const sent = await w.webContents.executeJavaScript("sent");
        return {
          kind: "done",
          delivery: sent.includes(nextText) ? "visible" : "pending",
        };
      }
      assert.ok(f.focus.startsWith(process.pid + ":") && w.isFocused());
      const step = ["composeChat", "sendChat", "done"][round++];
      const xy = points[step === "sendChat" ? "send" : "input"];
      if (step === "sendChat") assert.ok(draftReady);
      return {
        kind: step,
        intent:
          step === "composeChat"
            ? intent("send", { quote: "发送", body: "authored" })
            : undefined,
        message: { recipient: "Fixture", audience: "assistant", goal: null },
        x: Math.floor(((b.x + xy[0] - f.bounds.x) * f.width) / f.bounds.width),
        y: Math.floor(
          ((b.y + xy[1] - f.bounds.y) * f.height) / f.bounds.height,
        ),
        target: step === "sendChat" ? "发送" : "AI chat",
        text: step === "composeChat" ? nextText : "",
        x2: null,
        y2: null,
        key: null,
        deltaY: null,
      };
    };
    const resumed = await live.run(randomUUID(), "随便输入点啥发送给 AI 助手");
    assert.equal(resumed.outcome?.kind, "done", events.join(", "));
    assert.equal(
      aims.length - prior,
      1,
      "already focused editor should not be clicked again",
    );
    assert.deepEqual(await w.webContents.executeJavaScript("sent"), [
      message,
      nextText,
    ]);
    assert.deepEqual(
      await w.webContents.executeJavaScript("({returns,clicks})"),
      { returns: 1, clicks: 1 },
    );
    console.log(
      "Awaken macOS already-focused editor passed: no focus click, one delivery.",
    );
    // Exercise real tab order, including a focusable control between editors.
    for (const skip of [false, true]) {
      const web = (src) => w.webContents.executeJavaScript(src);
      const locations = await web(`
        document.body.innerHTML='<input id=first aria-label="Origin"><button id=between>Skip</button><input id=last aria-label="Title"><input id=findBox aria-label="Find">';
        between.tabIndex=${skip ? 0 : -1};
        document.querySelectorAll("input").forEach(e=>e.style="width:350px;height:38px;display:block;font-size:20px;margin:12px");
        first.focus();
        window.onkeydown=e=>{if(e.metaKey&&e.key==="f"){e.preventDefault();findBox.focus()}};
        [first,last].map(el=>{const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})`);
      await delay(300);
      let reads = 0;
      const moves = aims.length;
      live.io.plan = async ({ frame: f }) => {
        assert.ok(w.isFocused() && f.focus.startsWith(process.pid + ":"));
        if (reads++) return { kind: "done" };
        return {
          kind: "fillFields",
          fields: locations.map(([x, y], i) => ({
            x: Math.floor(((b.x + x - f.bounds.x) * f.width) / f.bounds.width),
            y: Math.floor(
              ((b.y + y - f.bounds.y) * f.height) / f.bounds.height,
            ),
            value: i ? "晨风" : "松山",
          })),
        };
      };
      const result = await live.run(
        randomUUID(),
        "将第一栏填为松山，标题填为晨风",
      );
      assert.equal(
        result.ok ? result.outcome?.kind : result.error,
        "done",
        events.slice(-30).join(", "),
      );
      assert.deepEqual(
        await web("[first.value,last.value,between.innerText]"),
        ["松山", "晨风", "Skip"],
      );
      assert.equal(reads, 2);
      assert.equal(aims.length - moves, skip ? 1 : 0);
      if (!skip) {
        let n = 0;
        live.io.plan = async () =>
          n++ ? { kind: "done" } : { kind: "key", key: "Find", text: "晨风" };
        const find = await live.run(randomUUID(), "查找晨风");
        assert.equal(
          find.ok ? find.outcome?.kind : find.error,
          "done",
          events.slice(-30).join(", "),
        );
        assert.equal(await web("findBox.value"), "晨风");
      }
    }
    console.log(
      "Awaken macOS forms passed: verified Find, two real fields, normal and interrupted tab order, no submission.",
    );
  } finally {
    live?.close();
    w.destroy();
  }
}

// Inspect receiver-side events, not just successful calls to the input driver.
async function checkGestures() {
  const display = screen.getPrimaryDisplay();
  const { x, y } = display.workArea;
  const own = async (frame = true) => {
    const w = new BrowserWindow({
      x: x + 60,
      y: y + 90,
      width: 640,
      height: 490,
      show: false,
      frame,
      closable: frame,
      webPreferences: { sandbox: true, partition: randomUUID() },
    });
    w.webContents.session.webRequest.onBeforeRequest((d, cb) =>
      cb({ cancel: !d.url.startsWith("data:") }),
    );
    await w.loadURL(
      "data:text/html;charset=utf-8," +
        encodeURIComponent(
          '<!doctype html><title>Gesture fixture</title><style>body{font:25px system-ui;margin:40px}button,input{display:block;width:340px;height:55px;margin:20px 0;font:inherit}</style><button id=a>Inspect row</button><button id=b>More</button><input id=bar aria-label="Level" type=range min=0 max=100 value=50><input id=txt type=text value="Select words in this area"><div id=out></div><script>window.log=[];function mark(m){log.push(m);out.textContent=log.join(" • ")};let last;a.onmousedown=()=>{last=performance.now()};a.onmouseup=()=>{if(performance.now()-last>500)mark("held")};a.onclick=e=>mark("click"+e.detail);a.ondblclick=e=>mark("double");b.oncontextmenu=e=>{e.preventDefault();mark("context")};</script>',
        ),
    );
    app.focus({ steal: true });
    w.show();
    w.focus();
    await delay(600);
    assert.ok(w.isFocused());
    return w;
  };
  let w = await own();
  const web = (source) => w.webContents.executeJavaScript(source);
  const events = [];
  const live = visualDesktop({
    hud: { sharedDisplay: display, enteringText: false, look() {} },
    locale: "zh-CN",
    executable: process.argv[4],
    runId: randomUUID(),
    available: () => true,
    stop() {
      throw Error("unexpected stop");
    },
    signal() {},
    trace({ action, result }) {
      events.push(action + "=" + result);
    },
    credential: async () => {
      throw Error("offline");
    },
  });
  const menu = Menu.getApplicationMenu();
  try {
    const check = (f, a) => {
      assert.ok(
        w.isFocused() &&
          f.focus.startsWith(process.pid + ":") &&
          f.windowRef?.startsWith(process.pid + ":"),
      );
      assert.ok(
        [
          "click",
          "doubleClick",
          "rightClick",
          "drag",
          "move",
          "hold",
          "window",
        ].includes(a.kind),
      );
    };
    const hit = live.io.hit,
      input = live.io.input;
    live.io.hit = async (f, a) => {
      check(f, a);
      const h = await hit(f, a);
      assert.ok(
        h.fence.startsWith(process.pid + (a.kind === "window" ? ":" : "|")),
      );
      return h;
    };
    live.io.input = async (f, a, h) => {
      check(f, a);
      return input(f, a, h);
    };
    const operation = (kind, placement = null) => ({ kind, placement });
    const simulateWindow = (f, cmd) => {
      const step = {
        ...baseStep(cmd.kind, f.application),
        intent: intent("ordinary", { placement: cmd.placement }),
      };
      if (cmd.kind === "resizeWindow") {
        const area = f.windowArea;
        const pt = inImage(f, {
          x: area.x + area.width - 8,
          y: area.y + area.height - 8,
        });
        Object.assign(step, pt, { x2: pt.x - 48, y2: pt.y - 37 });
      }
      return step;
    };
    const run = async (text, action) => {
      let i = 0;
      events.length = 0;
      live.io.plan = async ({ frame }) => {
        assert.ok(action && i < 2);
        if (i++ > 0) return baseStep("done", "");
        return Object.hasOwn(action, "placement")
          ? simulateWindow(frame, action)
          : action;
      };
      const reply = await live.run(randomUUID(), text);
      assert.equal(
        reply.ok ? reply.outcome.kind : reply.error,
        "done",
        text + " " + events.join(" "),
      );
      await delay(150);
    };
    const ref = await live.io.capture(true);
    assert.ok(ref.windowRef?.startsWith(process.pid + ":"));
    assert.equal(await live.io.windowClosed(ref.windowRef), false);
    const bounds = w.getContentBounds();
    for (const [kind, id, ratio, until, request] of [
      ["click", "a", 0.5, 0, "点击按钮"],
      ["doubleClick", "a", 0.5, 0, "双击按钮"],
      ["rightClick", "b", 0.5, 0, "右键点击"],
      ["hold", "a", 0.5, 0, "长按按钮"],
      ["drag", "bar", 0.5, 0.78, "拖动滑块"],
      ["drag", "txt", 0.08, 0.49, "拖动选择文字"],
    ]) {
      const [left, cy, width] = await web(
        "(()=>{const r=document.getElementById('" +
          id +
          "').getBoundingClientRect();return [r.x,r.y+r.height/2,r.width]})()",
      );
      const pt = (t) =>
        inImage(ref, { x: bounds.x + left + width * t, y: bounds.y + cy });
      const d = baseStep(kind, "Control", pt(ratio));
      if (until) {
        d.x2 = pt(until).x;
        d.y2 = pt(until).y;
      }
      await run(request, d);
    }
    assert.deepEqual(await web("log.slice(0,6)"), [
      "click1",
      "click1",
      "click2",
      "double",
      "context",
      "held",
    ]);
    assert.ok(await web("Number(bar.value)>65"));
    assert.ok(await web("txt.selectionEnd-txt.selectionStart>5"));
    const start = w.getBounds();
    await run("向右拖动窗口", operation("moveWindow", "right"));
    assert.ok(w.getBounds().x > start.x);
    await run("把窗口居中", operation("moveWindow", "center"));
    await run("缩小当前窗口", operation("resizeWindow"));
    const before = w.getBounds();
    assert.ok(before.width < start.width);
    await run("最大化当前窗口", operation("maximizeWindow"));
    assert.ok(w.getBounds().width > before.width);
    await run("还原当前窗口", operation("restoreWindow"));
    assert.deepEqual(w.getBounds(), before);
    await run("最小化当前窗口", operation("minimizeWindow"));
    assert.ok(w.isMinimized());
    w.restore();
    w.focus();
    await delay(600);
    // Simulate a window that declines the close, e.g. until its document
    // is saved. A changed display, menu or title cannot authorize a retry.
    let refused = 0;
    const refuseClose = (event) => {
      event.preventDefault();
      refused++;
      w.setTitle("Changes pending");
    };
    w.on("close", refuseClose);
    try {
      live.io.plan = async ({ frame }) =>
        simulateWindow(frame, operation("closeWindow"));
      const blocked = await live.run(randomUUID(), "关闭这个窗口");
      assert.deepEqual(blocked, { ok: false, error: "windowClosePending" });
      assert.equal(refused, 1);
      assert.ok(!w.isDestroyed() && w.isVisible());
      assert.equal(await live.io.windowClosed(ref.windowRef), false);
    } finally {
      w.off("close", refuseClose);
    }
    // A new, explicit instruction can close the same window.
    await run("关闭这个窗口", operation("closeWindow"));
    assert.ok(w.isDestroyed());
    assert.equal(await live.io.windowClosed(ref.windowRef), true);
    let closes = 0;
    w = await own(false);
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { label: "Fixture", submenu: [] },
        {
          label: "File",
          submenu: [
            {
              label: "Close",
              accelerator: "Command+W",
              click() {
                closes++;
                w.destroy();
              },
            },
          ],
        },
      ]),
    );
    await delay(250);
    await run("关闭当前窗口", operation("closeWindow"));
    assert.ok(w.isDestroyed());
    assert.equal(closes, 1, "Frameless fixture must use the foreground menu");
    console.log(
      "Awaken gestures passed: click, double-click, context menu, long press, range, text selection, window position, size, maximize/restore, minimize, declined close without retry, close by button or menu.",
    );
  } finally {
    live.close();
    Menu.setApplicationMenu(menu);
    if (!w.isDestroyed()) w.destroy();
  }
}
