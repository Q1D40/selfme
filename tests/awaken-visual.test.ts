import { indicatedFrame } from "../apps/desktop/src/awaken-display.ts";
import { inputChange } from "../apps/desktop/src/awaken-intent.ts";
import { grounded } from "../apps/desktop/src/awaken-execution.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  AwakenVisual,
  visualInput,
  screenPoint,
  type Hit,
  type Guide,
  type VisualIO,
  type VisualInput,
} from "../apps/desktop/src/awaken-visual.ts";
import {
  decisionRequest,
  readDecision,
  decide,
  probeVision,
  AccessPrompt,
  VisualError,
  type Context,
  type Decision,
  type DesktopFrame,
} from "../apps/desktop/src/awaken-decision.ts";
import { liveConfiguration } from "../apps/desktop/src/awaken-api.ts";

import { intent, utteranceCases } from "./awaken-fixture.ts";
import { quitControl } from "../apps/desktop/src/awaken-intent.ts";
import { AwakenService } from "../apps/desktop/src/awaken-service.ts";
import { bindLauncher, visibleApp } from "../apps/desktop/src/awaken-routes.ts";
import {
  awakenCommand,
  storedAwakenPreferences,
} from "../packages/contracts/src/awaken.ts";
const d = (
  kind: Decision["kind"],
  fields: Partial<Decision> = {},
): Decision => ({
  kind,
  x: null,
  y: null,
  x2: null,
  y2: null,
  target: "",
  text: "",
  key: null,
  deltaY: null,
  ...fields,
});
const openDecision = (application: string, quote: string) =>
  d("openApp", {
    target: application,
    intent: intent("open", { application, quote }),
  });
const sendIntent = (
  quote = "发送",
  fields: Partial<NonNullable<Decision["intent"]>> = {},
) => intent("send", { body: "authored", quote, ...fields });
const followUp = (quote = "发送") =>
  sendIntent(quote, { relation: "continue", body: "existing" });
const windowDecision = (
  kind: Decision["kind"],
  placement: NonNullable<Decision["intent"]>["placement"] = null,
  target = "Example",
) =>
  d(kind, {
    target,
    intent: intent("ordinary", { placement }),
    x: 340,
    y: 115,
    x2: 380,
    y2: 140,
  });
const frame = (over: Partial<DesktopFrame> = {}): DesktopFrame => ({
  width: 1200,
  height: 800,
  bounds: { x: -2400, y: 90, width: 2400, height: 1600 },
  stamp: "user0",
  focus: "id-only",
  application: "Example",
  jpeg: "snap0",
  search: false,
  ...over,
});
const click = d("click", { x: 175, y: 350, target: "View" });
function rig(
  t: import("node:test").TestContext,
  decisions: Decision[],
  platform: Context["platform"] = "darwin",
) {
  const sent: VisualInput[] = [];
  const aims: unknown[] = [];
  const guide: Guide[] = [];
  const history: Context[] = [];
  let current = frame();
  const hit: Hit = {
    role: "AXButton",
    label: "View",
    application: "Example",
    protected: false,
    editable: false,
    launcher: false,
    search: false,
    fence: "start",
  };
  const io: VisualIO = {
    platform,
    available: () => true,
    trace() {},
    activity() {},
    close() {},
    hide() {},
    async capture() {
      return current;
    },
    async hit() {
      return { ...hit };
    },
    async aim(p, c, v) {
      aims.push([p, c]);
      return v();
    },
    stable() {
      return true;
    },
    async input(_, a) {
      sent.push(a);
      current = { ...current, jpeg: "snap" + sent.length };
      return { stamp: current.stamp };
    },
    async plan(c) {
      history.push(c);
      const next = decisions.shift();
      assert.ok(next, "unexpected step");
      return next;
    },
    async guide(mark, ok) {
      guide.push(mark);
      return ok();
    },
    clearGuide() {
      guide.length = 0;
    },
  };
  const agent = new AwakenVisual(io, "zh-CN", { speed: "fast" });
  t.after(() => agent.close());
  return {
    io,
    agent,
    hit,
    sent,
    aims,
    guide,
    history,
    update: (f: Partial<DesktopFrame>) => {
      current = { ...current, ...f };
    },
    run: (text = "处理", recheck = false) =>
      agent.run(randomUUID(), text, recheck),
  };
}
test("Legacy Awaken settings keep only the local pace and cannot send old text", () => {
  const begin = { type: "begin", mode: "desktop", id: randomUUID() };
  for (const speed of ["deliberate", "balanced", "fast"]) {
    const legacy = { speed, guidance: "private-legacy-text" };
    const preferences = storedAwakenPreferences.parse(legacy);
    assert.deepEqual(preferences, { speed });
    assert.ok(awakenCommand.safeParse({ ...begin, preferences }).success);
    assert.equal(
      awakenCommand.safeParse({ ...begin, preferences: legacy }).success,
      false,
    );
  }
  for (const stored of [null, {}, { speed: "invalid" }])
    assert.deepEqual(storedAwakenPreferences.parse(stored), {
      speed: "balanced",
    });
});
test("Bilingual identity and the desktop request are independent of UI locale, private bounds, credentials and model output", async () => {
  const key = "sk-" + randomUUID();
  const signal = new AbortController().signal;
  for (const locale of ["en", "zh-CN"] as const) {
    const zh = locale === "zh-CN";
    const c: Context = {
      locale,
      platform: "darwin",
      recent: [],
      steps: [],
      frame: frame(),
      text: zh ? "你是谁" : "Who are you?",
      recheck: false,
    };
    const legacy = { ...c, guidance: "private-legacy-text" };
    const q = decisionRequest(legacy);
    assert.doesNotMatch(
      JSON.stringify(q),
      /private-legacy-text|personalPreferences/,
    );
    assert.equal(q.store, false);
    assert.ok(
      q.instructions.includes("我是 SelfMe 的觉醒助手") &&
        q.instructions.includes("I’m SelfMe Awaken"),
    );
    assert.ok(liveConfiguration(locale).instructions.includes("觉醒助手"));
    assert.equal(liveConfiguration(locale).delegation.type, "client");
    assert.equal(q.input[0].content.length, 2);
    const response = await decide(key, c, signal, async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      assert.equal(init?.redirect, "error");
      assert.ok(!String(init?.body).includes(key));
      assert.ok(!String(init?.body).includes("id-only"));
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  relation: "new",
                  intent: "ordinary",
                  pointerOnly: false,
                  readings: [],
                  goals: [],
                  checks: [],
                  action: {
                    kind: "answer",
                    text: zh
                      ? "我是 SelfMe 的觉醒助手。"
                      : "I’m SelfMe Awaken.",
                  },
                }),
              },
            ],
          },
        ],
      });
    });
    assert.equal(response.kind, "answer");
    assert.equal(response.text.includes("觉醒"), zh);
  }
  const r = await probeVision(key, "zh-CN", signal, async (_url, o) => {
    assert.equal(JSON.parse(String(o?.body)).input[0].content.length, 1);
    return Response.json(
      { error: { code: "model_not_found", message: key } },
      { status: 404 },
    );
  });
  assert.deepEqual(r, { ok: false, error: "access" });
  assert.equal(
    awakenCommand.safeParse({
      type: "visual",
      id: randomUUID(),
      turn: randomUUID(),
      text: "test",
      model: "override",
    }).success,
    false,
  );
});
test("Screen coordinates are scaled with the display origin. Protected targets and out-of-range positions cannot become input", () => {
  const f = frame();
  assert.deepEqual(screenPoint(f, click), { x: -2049, y: 791 });
  for (const bad of [
    d("click", { x: 1200, y: 0, target: "go" }),
    d("move", { x: -1, y: 0, target: "go" }),
    d("drag", { x: 400, y: 430, x2: 500, y2: 900, target: "select" }),
    d("search", { text: "Terminal" }),
    d("search", { text: "/foo/bar" }),
    d("type", { text: "javascript:alert(1)" }),
    d("type", { text: "text\nreturn" }),
  ])
    assert.equal(visualInput(f, bad), undefined);
  assert.equal(visualInput(f, d("key", { key: "Find" }))?.key, "Find");
});
for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": visible launcher, aim, target recheck, changed frame, end without another permission or speech",
    async (t) => {
      const r = rig(t, [openDecision("Editor", "打开"), d("done")], platform);
      r.hit.launcher = true;
      r.hit.label = "Editor";
      r.update({ launchers: [{ name: "Editor", x: 102, y: 720 }] });
      assert.deepEqual(await r.run("打开编辑器"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.deepEqual(r.sent, [
        { kind: "click", point: { x: -2195, y: 1531 } },
      ]);
      assert.deepEqual(r.aims, [[r.sent[0].point, true]]);
      assert.equal(r.history[1].frame?.jpeg, "snap1");
    },
  );
  test(
    platform +
      ": searching is separate from activating a visible application result, never select a web result",
    async (t) => {
      const r = rig(
        t,
        [
          d("search", { text: "编辑器" }),
          d("doubleClick", { x: 41, y: 51, target: "编辑器" }),
          d("done"),
        ],
        platform,
      );
      const input = r.io.input;
      r.io.input = async (f, a, h) => {
        const o = await input(f, a, h);
        r.update({
          search: a.kind === "search",
          selectedApp:
            a.kind === "search" ? { x: 163, y: 95, name: "编辑器" } : undefined,
          focus: a.kind === "search" ? "system" : "editor",
        });
        Object.assign(r.hit, { label: "编辑器", launcher: true, search: true });
        return o;
      };
      assert.deepEqual(await r.run(), { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(
        r.sent.map((s) => s.kind),
        ["search", "doubleClick"],
      );
      assert.deepEqual(
        r.sent[1].point,
        screenPoint(frame(), { x: 163, y: 95 }),
      );
      r.update({ search: true });
      r.hit.launcher = false;
      r.io.plan = async () => click;
      const bad = await r.run();
      assert.deepEqual(bad, { ok: false, error: "noTarget" });
      assert.equal(r.sent.length, 2);
    },
  );
  test(
    platform +
      ": focus, text entry and result verification, with no unconditional Return",
    async (t) => {
      const r = rig(
        t,
        [click, d("type", { text: "中文 English" }), click, d("done")],
        platform,
      );
      r.hit.editable = true;
      assert.deepEqual(await r.run(), { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(
        r.sent.map((s) => s.kind),
        ["click", "type", "click"],
      );
      assert.equal(r.history.length, 4);
    },
  );
}
test("A changed focus, human input, unstable pixels, vanished pointer, or protected control prevents dispatch", async (t) => {
  for (const failure of [
    "focus",
    "takeover",
    "obscured",
    "pointer",
    "protected",
  ] as const) {
    const r = rig(t, [click, click, click]);
    r.io.aim = async () => {
      if (failure === "focus") r.update({ focus: "someone else" });
      if (failure === "takeover") r.update({ stamp: "user1" });
      return failure !== "pointer";
    };
    r.io.stable = () => failure !== "obscured";
    r.hit.protected = failure === "protected";
    const result = await r.run();
    assert.ok(
      result.ok ? result.outcome?.kind === "handoff" : result.error === failure,
    );
    assert.equal(r.sent.length, 0);
  }
});
test("Cancelling before arrival prevents the click. A new request keeps the correction context but not the old action", async (t) => {
  const r = rig(t, [click, d("answer", { text: "已停下。" })]);
  const waiting = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<void>();
  r.io.aim = async () => {
    started.resolve();
    return waiting.promise;
  };
  const p = r.run("请点左侧");
  await started.promise;
  const next = await r.run("改一下，先别点");
  waiting.resolve(true);
  assert.deepEqual(await p, { ok: false, error: "cancelled" });
  assert.equal(next.ok, true);
  assert.equal(r.sent.length, 0);
  assert.match(r.history[1].recent.join(""), /请点左侧/);
  assert.equal(r.history[1].steps.length, 0);
});
test("An unrequested send is blocked without a takeover or a resumable request", async (t) => {
  const r = rig(t, [click]);
  r.hit.label = "发送";
  assert.deepEqual(await r.run("帮我写邮件"), {
    ok: false,
    error: "unverifiedDraft",
  });
  assert.deepEqual(await r.run("检查", true), {
    ok: false,
    error: "cancelled",
  });
  assert.equal(r.sent.length, 0);
});
test("A private verification is checked once on a fresh frame", async (t) => {
  const r = rig(t, [d("handoff", { target: "access" }), d("done")]);
  assert.deepEqual(await r.run("打开仪表盘"), {
    ok: true,
    outcome: { kind: "handoff", reason: "manualAccess" },
  });
  r.agent.pause(true);
  assert.deepEqual(await r.agent.stream(), { ok: false, error: "cancelled" });
  r.agent.pause(false);
  r.update({ jpeg: "fresh" });
  assert.deepEqual(await r.run("检查", true), {
    ok: true,
    outcome: { kind: "done" },
  });
  assert.deepEqual(await r.run("检查", true), {
    ok: false,
    error: "cancelled",
  });
  assert.equal(r.history[1].text, "打开仪表盘");
  assert.equal(r.history[1].frame?.jpeg, "fresh");
  assert.equal(r.history[1].recheck, true);
  assert.equal(r.sent.length, 0);
});
test("A screen guide is not a click. A question without accessible pixels still gets an answer", async (t) => {
  const r = rig(t, [
    d("box", {
      x: 23,
      y: 14,
      x2: 56,
      y2: 44,
      target: "zoom",
      text: "点这里放大。",
    }),
    d("answer", { text: "我是 SelfMe 的觉醒助手。" }),
  ]);
  await r.run("在哪放大？");
  assert.equal(r.guide[0].kind, "box");
  assert.equal(r.sent.length, 0);
  r.io.capture = async () => {
    throw new VisualError("window");
  };
  const answer = await r.run("你是谁");
  assert.equal(r.guide.length, 0);
  assert.equal(r.history[1].frame, undefined);
  assert.ok(answer.ok && answer.outcome?.kind === "answer");
});
test("No fake success on identical frames, and no double-click retry on an uncertain result", async (t) => {
  const r = rig(t, [click, d("done"), d("done")]);
  r.io.capture = async () => frame();
  assert.deepEqual(await r.run(), { ok: false, error: "uncertain" });
  assert.equal(r.sent.length, 1);
});
test("The visual desktop host refuses legacy window commands and stale turns, and checks the decision endpoint before saving a credential", async (t) => {
  let actual = 0,
    ss = 0,
    approved = false;
  const r = rig(t, [d("answer", { text: "你好" })]);
  const service = new AwakenService({
    available: () => true,
    permission: async () => true,
    desktopReady: () => true,
    signal() {},
    present() {},
    createVisual: () => r.agent,
    vault: {
      hasEntry: async () => false,
      command: async (action) => {
        if (action === "write") ss++;
        return null;
      },
    },
    probeVision: async () =>
      approved ? { ok: true } : { ok: false, error: "access" },
    exchange: async () => ({ ok: true, sdp: "test" }),
    releaseDisplay: async () => {
      actual++;
      return { ok: true };
    },
  });
  t.after(() => service.stop());
  const id = randomUUID(),
    turn = randomUUID();
  const connect = {
    type: "connect",
    id,
    locale: "zh-CN",
    key: "sk-" + randomUUID(),
    sdp: "v=0".padEnd(96, "a"),
  };
  await service.command({ type: "begin", id, mode: "probe" });
  assert.deepEqual(await service.command(connect), {
    ok: false,
    error: "access",
  });
  assert.equal(ss, 0);
  service.stop();
  approved = true;
  await service.command({ type: "begin", id, mode: "desktop" });
  await service.command(connect);
  const ready = await service.command({ type: "ready", id });
  assert.ok(ready.ok && ready.visual);
  assert.deepEqual(await service.command({ type: "applications", id }), {
    ok: false,
    error: "protocol",
  });
  assert.equal(actual, 0);
  const action = { type: "visual", id, turn, text: "你好" };
  assert.equal((await service.command(action)).ok, true);
  assert.deepEqual(await service.command(action), {
    ok: false,
    error: "cancelled",
  });
  await wait(0);
});

test("Only the owning desktop can release a display, and pending native work is never recycled", async (t) => {
  const { ComputerUseService } =
    await import("../packages/engine/src/computer-use.ts");
  let idle = false,
    attempts = 0;
  const service = new ComputerUseService(
    {
      platform: "darwin",
      relinquishDisplay() {
        attempts++;
        return idle;
      },
      async call<T>(
        r: import("../packages/engine/src/computer-driver.ts").NativeComputerRequest,
      ) {
        assert.equal(r.operation, "permissions");
        return { input: true, screen: true } as T;
      },
      close() {},
    },
    () => {},
  );
  t.after(() => service.close());
  const id = randomUUID(),
    other = randomUUID();
  const take = { type: "reserveDisplay" as const, id };
  assert.equal(awakenCommand.safeParse(take).success, false);
  await service.refresh();
  assert.deepEqual(service.reserveDisplay(id), { ok: false, error: "busy" });
  idle = true;
  assert.equal(service.reserveDisplay(id).ok, true);
  service.releaseDisplay(other);
  assert.deepEqual(service.reserveDisplay(other), {
    ok: false,
    error: "busy",
  });
  await assert.rejects(
    service.call(
      { runId: other, alive: () => true, allowControl: true },
      { operation: "open", application: "Test App", access: "control" },
    ),
    { code: "busy" },
  );
  assert.equal(attempts, 2);
  service.releaseDisplay(id);
  assert.equal(service.reserveDisplay(other).ok, true);
});

test("Awaken shortcuts are opt-in, fixed, atomic on conflict and remove only their own binding", async () => {
  const { AwakenShortcut } =
    await import("../apps/desktop/src/awaken-shortcut.ts");
  const keys = new Map<string, () => void>();
  keys.set("Control+Shift+Space", () => {});
  let times = 0;
  const key = new AwakenShortcut(
    {
      register(name, cb) {
        if (keys.has(name)) return false;
        keys.set(name, cb);
        return true;
      },
      unregister(name) {
        keys.delete(name);
      },
    },
    () => {
      times++;
    },
  );
  assert.equal(
    awakenCommand.safeParse({ type: "shortcut", choice: "Command+Q" }).success,
    false,
  );
  assert.equal(key.configure("off"), true);
  assert.equal(keys.size, 1);
  assert.equal(key.configure("f8"), true);
  assert.equal(key.configure("f8"), true);
  assert.equal(key.configure("space"), false);
  keys.get("Control+Shift+F8")?.();
  assert.equal(times, 1);
  key.close();
  assert.deepEqual([...keys.keys()], ["Control+Shift+Space"]);
});

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": the pointer waits for a spoken or typed value. The missing value completes the original task once",
    async (t) => {
      const r = rig(
        t,
        [
          click,
          d("ask", { text: "要填哪个数字？" }),
          d("type", { text: "123" }),
          d("done", {
            checks: [
              { goal: 1, evidence: "Sheet visible" },
              { goal: 2, evidence: "Cell shows 123" },
            ],
          }),
        ],
        platform,
      );
      let returns = 0,
        pulses = 0;
      r.io.finish = () => returns++;
      r.io.feedback = () => pulses++;
      r.hit.editable = true;
      assert.deepEqual(await r.run("打开表格然后填入数字"), {
        ok: true,
        outcome: { kind: "ask", text: "要填哪个数字？" },
      });
      assert.equal(returns, 0);
      assert.equal(pulses, 1);
      r.update({ jpeg: "field after user reply" });
      assert.deepEqual(await r.run("123"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.equal(r.history[2].pending?.request, "打开表格然后填入数字");
      assert.equal(r.history[2].pending?.question, "要填哪个数字？");
      assert.match(r.history[2].pending!.progress.join(""), /click/);
      assert.equal(r.history[2].frame?.jpeg, "field after user reply");
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["click", "type"],
      );
      assert.equal(returns, 1);
    },
  );
  test(
    platform +
      ": a focus-only or empty click cancels the old target, human editing and effective clicks take priority",
    async (t) => {
      for (const kind of [
        "blank",
        "focus",
        "typed",
        "userClick",
        "right",
        "drag",
        "caret",
      ] as const) {
        const r = rig(
          t,
          [click, d("click", { x: 505, y: 305, target: "View" }), d("done")],
          platform,
        );
        r.update({
          stamp: "v2:0:0:0:0",
          editing: kind === "caret",
          caret: "1",
        });
        r.io.changed = () => kind === "userClick";
        let first = true;
        r.io.aim = async () => {
          if (first) {
            first = false;
            r.update({
              stamp:
                kind === "typed"
                  ? "v2:1:0:0:0"
                  : kind === "right"
                    ? "v2:0:0:1:0"
                    : kind === "drag"
                      ? "v2:0:1:0:1"
                      : kind === "caret"
                        ? "v2:0:0:0:0"
                        : "v2:0:1:0:0",
              focus: kind === "focus" ? "field" : "id-only",
              jpeg: kind === "blank" ? "snap0" : "new",
              editing: kind === "focus" || kind === "caret",
              caret: "2",
            });
          }
          return true;
        };
        const result = await r.run();
        if (kind === "blank" || kind === "focus") {
          assert.ok(result.ok);
          assert.deepEqual(
            r.sent.map((s) => s.point),
            [screenPoint(frame(), { x: 505, y: 305 })],
          );
          assert.ok(
            r.history[1].steps.some((s) => s.includes("No input was sent")),
          );
        } else {
          assert.deepEqual(result, { ok: false, error: "takeover" }, kind);
          assert.equal(r.sent.length, 0);
        }
      }
    },
  );
  test(
    platform +
      ": right-click is followed by a fresh menu observation. An unrelated button or menu cannot silently quit",
    async (t) => {
      for (const label of ["Quit", "Force Quit", "Quit Another", "Sign out"]) {
        const r = rig(
          t,
          [
            d("rightClick", { target: "Writer", x: 210, y: 670 }),
            d("click", {
              target: label,
              intent: intent("quit", { quote: "Quit", application: "Writer" }),
              x: 198,
              y: 340,
            }),
            d("done"),
          ],
          platform,
        );
        Object.assign(r.hit, {
          label: "Writer",
          launcher: true,
          application: "Dock",
        });
        const send = r.io.input;
        r.io.input = async (f, a, h) => {
          const result = await send(f, a, h);
          if (a.kind === "rightClick")
            Object.assign(r.hit, {
              role:
                platform === "win32" ? "ControlType.MenuItem" : "AXMenuItem",
              dockOwner: "Writer",
              label,
              launcher: false,
            });
          return result;
        };
        const result = await r.run("Quit Writer");
        assert.equal(r.history[1].frame?.jpeg, "snap1");
        assert.equal(
          result.ok ? result.outcome?.kind : result.error,
          label === "Quit"
            ? "done"
            : label === "Sign out"
              ? "noTarget"
              : "closePending",
          label,
        );
        assert.deepEqual(
          r.sent.map((a) => a.kind),
          label === "Quit" ? ["rightClick", "click"] : ["rightClick"],
        );
      }
    },
  );
}

test("A still-running Dock indicator blocks a premature completion and never replays Quit", async (t) => {
  const r = rig(t, [
    {
      ...click,
      intent: intent("quit", { application: "Editor", quote: "Quit" }),
    },
    d("done"),
    d("done"),
  ]);
  Object.assign(r.hit, {
    application: "Editor",
    label: "Quit Editor",
    role: "AXMenuItem",
  });
  r.update({ launchers: [{ name: "Editor", x: 42, y: 120, running: true }] });
  assert.deepEqual(await r.run("Quit Editor"), {
    ok: false,
    error: "closePending",
  });
  assert.equal(r.sent.length, 1);
});

test("SelfMe stays outside ambient sharing. A direct user request can reveal it and only matching commands can close the app", async (t) => {
  const r = rig(t, [
    d("showStudio", { intent: intent("studio", { quote: "打开" }) }),
    d("done"),
    d("quitStudio"),
    d("hideStudio", { intent: intent("studio", { quote: "隐藏" }) }),
    d("endAwaken", { intent: intent("studio", { quote: "结束" }) }),
  ]);
  const actions: string[] = [];
  let open = false;
  r.io.session = (action) => {
    actions.push(action);
    open = action === "showStudio";
    return true;
  };
  r.io.capture = async (explicit) =>
    open
      ? frame({
          studio: true,
          application: "SelfMe",
          jpeg: explicit ? "authorized" : "unexpected",
        })
      : frame();
  assert.ok((await r.run("打开 SelfMe")).ok);
  assert.equal(r.history[1].frame?.jpeg, "authorized");
  assert.deepEqual(await r.agent.stream(), { ok: false, error: "window" });
  assert.equal((await r.run("现在是几点")).ok, false);
  assert.ok((await r.run("隐藏 SelfMe")).ok);
  assert.ok((await r.run("结束觉醒")).ok);
  assert.deepEqual(actions, ["showStudio", "hideStudio", "endAwaken"]);
});

test("Interrupt while waiting discards clarification, pointer and old actions", async (t) => {
  const r = rig(t, [
    click,
    d("ask", { text: "Which city?" }),
    d("answer", { text: "A new question" }),
  ]);
  let returned = 0;
  r.io.finish = () => returned++;
  await r.run("Look up a city.");
  r.agent.cancel();
  assert.equal(returned, 1);
  await r.run("What can you do?");
  assert.equal(r.history[2].pending, undefined);
  assert.equal(r.sent.length, 1);
});

test("A new visible route after a failed search, with no blind Enter or input to the old window", async (t) => {
  const r = rig(t, [d("search", { text: "Writer" }), click, d("done")]);
  const send = r.io.input;
  r.io.input = async (f, a, h) => {
    if (a.kind === "search") throw new VisualError("unavailable", true);
    return send(f, a, h);
  };
  assert.ok((await r.run("Open Writer")).ok);
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["click"],
  );
});

test("An ambiguous search dispatch never retries and a rejected system shortcut cannot run twice", async (t) => {
  for (const before of [true, false]) {
    const search = d("search", { text: "Writer" });
    const r = rig(t, [search, before ? search : click, d("done")]);
    let calls = 0;
    r.io.input = async () => {
      calls++;
      throw new VisualError("unavailable", before);
    };
    const out = await r.run("Open Writer");
    assert.equal(out.ok, false);
    assert.equal(calls, 1);
  }
});
test("Changing a draft while a target is in flight cancels the click. No click is queued on resumption", async (t) => {
  const r = rig(t, [click, d("answer", { text: "No change" })]);
  const aimed = Promise.withResolvers<void>();
  let typing = false;
  r.io.aim = async () => {
    typing = true;
    aimed.resolve();
    return true;
  };
  r.io.composing = () => typing;
  const pending = r.run("Click here");
  await aimed.promise;
  await wait(60);
  assert.equal(r.sent.length, 0);
  typing = false;
  assert.ok((await r.run("Don't click, describe it.")).ok);
  assert.deepEqual(await pending, { ok: false, error: "cancelled" });
  assert.equal(r.sent.length, 0);
});

test("A different JPEG outside the target window cannot prove or replay a click", async (t) => {
  for (const next of [d("done"), click]) {
    const r = rig(t, [click, d("done"), next]);
    r.io.effect = () => false;
    const result = await r.run("Open the inspector");
    assert.equal(result.ok, false);
    assert.equal(r.sent.length, 1);
  }
});

test("A short quit answer is scoped to a native SelfMe question and never accepted out of context", async (t) => {
  for (const reply of ["退出", "是", "不要退出", "隐藏"]) {
    const r = rig(t, [
      d("ask", { text: "隐藏窗口还是退出？", target: "mode" }),
      reply === "退出" || reply === "隐藏"
        ? d(reply === "退出" ? "quitStudio" : "hideStudio", {
            intent: intent("studio", { quote: reply, relation: "continue" }),
          })
        : d("done"),
      d("quitStudio"),
    ]);
    const actions: string[] = [];
    r.io.session = (kind) => {
      actions.push(kind);
      return true;
    };
    const question = await r.run("关闭 SelfMe");
    assert.ok(question.ok && question.outcome?.kind === "ask");
    await r.run(reply);
    await r.run("退出");
    assert.deepEqual(
      actions,
      reply === "退出"
        ? ["quitStudio"]
        : reply === "隐藏"
          ? ["hideStudio"]
          : [],
    );
  }
});
test("An unresolved ordinary task does not mute the session or require the user to take over", async (t) => {
  const r = rig(t, [
    d("handoff", { target: "Missing value" }),
    d("handoff", { target: "Missing value" }),
  ]);
  assert.deepEqual(await r.run("Find the file"), {
    ok: false,
    error: "noTarget",
  });
  assert.equal(r.sent.length, 0);
});

test("A normal Quit control must match the visible owner, not a force quit or other app", () => {
  assert.ok(quitControl("写作助手", "退出", "AXMenuItem"));
  assert.ok(quitControl("Writer", "退出写作助手", "AXMenuItem", ["写作助手"]));
  for (const label of [
    "Quit Viewer",
    "强制退出",
    "退出登录",
    "Force Quit",
    "退出程序并清空",
  ])
    assert.equal(quitControl("Writer", label, "AXMenuItem"), false);
  assert.equal(quitControl("Writer", "Quit", "AXButton"), false);
});
const intended = {
  recipient: "Visible conversation",
  audience: "assistant",
  goal: null,
} as const;
const draftText = "你好，简单介绍一下自己。";
const submit = d("sendChat", {
  message: intended,
  x: 512,
  y: 408,
  target: "发送",
});
function draftRig(
  t: import("node:test").TestContext,
  plan: Decision[],
  platform: Context["platform"] = "darwin",
) {
  const r = rig(t, plan, platform);
  const runInput = r.io.input;
  r.update({ editing: true });
  Object.assign(r.hit, {
    label: "输入消息，按 Enter 发送",
    role: "AXTextArea",
    editable: true,
  });
  r.io.input = async (f, a, h) => {
    const out = await runInput(f, a, h);
    if (a.kind === "type")
      Object.assign(r.hit, {
        role: "AXButton",
        label: "发送",
        editable: false,
        matchesDraft: true,
      });
    return out;
  };
  return r;
}
for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": a user-corrected launcher resolves a repeated question only for a unique visible icon",
    async (t) => {
      const r = rig(
        t,
        [
          d("ask", { target: "app", text: "你说的是哪个应用？" }),
          d("click", { x: 65, y: 88, target: "星光" }),
          d("done"),
        ],
        platform,
      );
      await r.run("打开编辑器");
      const icon = { name: "星光", x: 65, y: 88 };
      r.update({ launchers: [icon] });
      Object.assign(r.hit, { label: icon.name, launcher: true });
      const out = await r.run("是星光");
      assert.deepEqual(out, { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(r.sent, [
        { kind: "click", point: screenPoint(frame(), icon) },
      ]);
      assert.equal(
        visibleApp(frame({ launchers: [icon, icon] }), "星光"),
        undefined,
      );
      assert.equal(visibleApp(frame({ launchers: [icon] }), "星"), undefined);
    },
  );
  test(
    platform +
      ": unlabelled controls, chat editor and explicit AI submission require three different proofs",
    async (t) => {
      const r = draftRig(
        t,
        [
          click,
          d("type", {
            intent: sendIntent(),
            text: draftText,
            message: intended,
          }),
          submit,
          d("done", { delivery: "visible" }),
        ],
        platform,
      );
      const hit = r.io.hit;
      r.io.hit = async (f, a) =>
        !r.sent.length
          ? {
              ...r.hit,
              role: "group",
              label: "",
              editable: false,
              visual: true,
            }
          : hit(f, a);
      const out = await r.run("新建对话，随便输入点消息发送");
      assert.deepEqual(out, { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["click", "type", "click"],
      );
      assert.equal(r.sent[1].text, draftText);
      assert.equal(r.sent[2].expectedDraft, draftText);
      assert.ok(r.history[2].draftReady);
      assert.equal(
        JSON.stringify(decisionRequest(r.history[2])).includes(draftText),
        false,
      );
    },
  );
  test(
    platform +
      ": menu hit on the underlying view is re-observed, never dispatched as a quit",
    async (t) => {
      const r = rig(
        t,
        [
          d("rightClick", { ...click, kind: "rightClick", target: "Writer" }),
          d("click", {
            x: 70,
            y: 100,
            target: "退出",
            intent: intent("quit", { application: "Writer", quote: "关闭" }),
          }),
          d("click", {
            x: 72,
            y: 111,
            target: "退出",
            intent: intent("quit", { application: "Writer", quote: "关闭" }),
          }),

          d("done"),
        ],
        platform,
      );
      const hit = r.io.hit;
      r.io.hit = async (f, a) => ({
        ...(await hit(f, a)),
        application: "Writer",
        ...(r.history.length === 3
          ? { role: "AXMenuItem", label: "退出" }
          : { role: "AXGroup", label: "", visual: true }),
      });
      assert.deepEqual(await r.run("帮我关闭 Writer"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["rightClick", "click"],
      );
      assert.equal(r.history[2].recovery?.reason, "noTarget");
    },
  );
}
test("Unverified pixels are not clickable, no repeated attempts or false success", async (t) => {
  for (const next of [click, d("done")]) {
    const r = rig(t, [click, next]);
    Object.assign(r.hit, { label: "", role: "AXGroup" });
    assert.deepEqual(await r.run(), { ok: false, error: "noTarget" });
    assert.equal(r.sent.length, 0);
    assert.equal(r.aims.length, 0);
    assert.equal(r.history.length, 2);
  }
});
test("A prompt should be written by Awaken. A generic click cannot replace an explicit AI send. The exact draft is submitted once", async (t) => {
  const r = draftRig(t, [
    d("handoff", { target: "submit", intent: sendIntent() }),
    d("type", { intent: sendIntent(), text: draftText, message: intended }),
    submit,
    submit,
  ]);
  const out = await r.run("输入一句问候并发送");
  assert.deepEqual(out, { ok: false, error: "uncertain" });
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["type", "click"],
  );
  const r2 = draftRig(t, [
    d("type", { intent: sendIntent(), text: draftText, message: intended }),
    click,
    submit,
    d("done", { delivery: "visible" }),
  ]);
  assert.deepEqual(await r2.run("输入一句问候并发送"), {
    ok: true,
    outcome: { kind: "done" },
  });
  assert.deepEqual(
    r2.sent.map((a) => a.kind),
    ["type", "click"],
  );
  assert.ok(r2.sent[1].expectedDraft);
});
test("Do not send a draft without intent, after a change, a pause, or in a different window", async (t) => {
  for (const mode of [
    "draft",
    "different",
    "pause",
    "focus",
    "edited",
    "takeover",
    "wrongButton",
  ]) {
    const r = draftRig(t, [
      d("type", { text: draftText, message: intended }),
      d("done"),
      submit,
    ]);
    await r.run("只输入不发送");
    if (mode === "different") r.update({ application: "Elsewhere" });
    if (mode === "focus") r.update({ focus: "newWindow" });
    if (mode === "pause") {
      r.agent.pause(true);
      r.agent.pause(false);
    }
    if (mode === "edited") r.hit.matchesDraft = false;
    if (mode === "takeover") r.update({ stamp: "user1" });
    if (mode === "wrongButton") r.hit.label = "发送到群聊";
    const out = await r.run(
      mode === "draft" ? "仅写草稿，不要发送" : "现在发送",
    );
    assert.ok(!out.ok || out.outcome?.kind === "handoff", mode);
    assert.deepEqual(
      r.sent.map((a) => a.kind),
      ["type"],
      mode,
    );
  }
});

test("Exact launch names match a localized Dock item locally. Never guess or act on a compound request.", async (t) => {
  for (const text of ["打开星桥", "请帮我打开星桥。", "Open Skybridge"]) {
    const r = rig(t, [openDecision("Skybridge", text)]);
    r.io.resolve = async () => undefined;
    const win = { x: -2230, y: 90, width: 800, height: 600 };
    const icon = {
      name: "Skybridge",
      aliases: ["星桥"],
      running: false,
      x: 44,
      y: 145,
    };
    r.update({ launchers: [icon] });
    const apply = r.io.input;
    r.io.input = async (...args) => {
      const result = await apply(...args);
      r.update({
        application: "星桥",
        aliases: ["Skybridge"],
        windowBounds: win,
        focus: "target",
      });
      return result;
    };
    Object.assign(r.hit, {
      application: "Dock",
      launcher: true,
      label: icon.name,
    });
    assert.deepEqual(await r.run(text), {
      ok: true,
      outcome: { kind: "done" },
    });
    assert.deepEqual(
      r.sent.map((v) => v.kind),
      ["click"],
    );
    assert.equal(r.history.length, 1);
  }
  for (const text of [
    "请不要打开星桥",
    "怎么打开星桥？",
    "打开星桥，然后写点什么",
    "打开星",
    "open Skybridge and type",
    "打开星桥",
  ]) {
    const r = rig(t, [d("ask", { target: "app", text: "哪个？" })]);
    r.io.resolve = async () => undefined;
    r.update({
      launchers: [
        { name: "Skybridge", aliases: ["星桥"], x: 44, y: 145 },
        ...(text === "打开星桥" ? [{ name: "星桥", x: 13, y: 14 }] : []),
      ],
    });
    await r.run(text);
    assert.equal(r.history.length, 1);
    assert.equal(r.sent.length, 0);
  }
});
test("Stopped Dock duplicates cannot own a window. Ambiguous launches and multiple possible running copies stay unresolved", () => {
  const active = {
    name: "City Map",
    aliases: ["云图"],
    running: true,
    x: 480,
    y: 720,
  };
  for (const other of [false, true, undefined]) {
    const f = frame({
      launchers: [{ ...active, x: 80, running: other }, active],
    });
    assert.equal(visibleApp(f, "云图"), undefined);
    assert.equal(bindLauncher(d("openApp", { target: "云图" }), f), undefined);
    assert.equal(
      visibleApp(f, "云图", "running"),
      other === false ? active : undefined,
    );
    assert.equal(
      bindLauncher(d("quitApp", { target: "云图" }), f)?.step.x,
      other === false ? 480 : undefined,
    );
    assert.equal(
      bindLauncher(d("quitApp", { target: "云图" }), {
        ...f,
        application: active.name,
        aliases: active.aliases,
      })?.purpose,
      "quit",
    );
  }
});
test("Regular foreground quit uses only the active application's real Quit item. Exited is distinct from hiding a window.", async (t) => {
  for (const label of [
    "Quit Skybridge",
    "退出星桥",
    "Force Quit",
    "退出登录",
  ]) {
    const r = rig(t, [
      d("quitApp", {
        target: "Skybridge",
        intent: intent("quit", { application: "Skybridge", quote: "关了" }),
      }),
    ]);
    r.io.resolve = async () => undefined;
    r.update({ application: "Skybridge", aliases: ["星桥"] });
    Object.assign(r.hit, {
      application: "Skybridge",
      aliases: ["星桥"],
      role: "AXMenuItem",
      label,
    });
    const apply = r.io.input;
    r.io.input = async (...args) => ({
      ...(await apply(...args)),
      exited: true,
    });
    const result = await r.run("帮我把星桥关了");
    const normal = ["Quit Skybridge", "退出星桥"].includes(label);
    assert.equal(
      result.ok ? result.outcome?.kind : result.error,
      normal ? "done" : label === "Force Quit" ? "closePending" : "noTarget",
      label,
    );
    assert.equal(r.aims.length, 0);
    assert.deepEqual(
      r.sent.map((a) => a.key),
      normal ? ["QuitApp"] : [],
    );
    assert.equal(r.history.length, 1);
  }
});
test("An already open app can enter its own main screen. Only an explicit entry request can press a single local account button.", async (t) => {
  for (const [text, label, expected] of [
    ["点击进入星桥", "进入星桥", true],
    ["请点一下进入星桥。", "进入星桥", true],
    ["点击进入星桥", "登录", true],
    ["点击登录", "登录", true],
    ["打开星桥", "进入星桥", true],
    ["打开星桥", "登录", false],
    ["打开星桥", "授权并登录", false],
    ["点击进入星桥", "登录并同意协议", false],
    ["请不要进入星桥", "登录", false],
    ["点击进入星河", "登录", false],
    ["请点击进入星桥", "允许访问", false],
    ["Click Sign In", "Sign In", true],
  ] as const) {
    const r = rig(t, [
      text === "请不要进入星桥"
        ? d("done")
        : d("enterApp", {
            x: 200,
            y: 365,
            target: label,
            intent: intent(text === "打开星桥" ? "open" : "enter", {
              application: text === "点击进入星河" ? "星河" : "Skybridge",
              quote: text,
            }),
          }),
      d("done"),
    ]);
    r.update({
      application: "Skybridge",
      aliases: ["星桥"],
      windowBounds: frame().bounds,
      launchers: [{ name: "Skybridge", aliases: ["星桥"], x: 17, y: 340 }],
    });
    Object.assign(r.hit, { application: "Skybridge", label, role: "AXButton" });
    r.io.resolve = async (_, q) =>
      q.kind === "entry" && !r.sent.length
        ? { x: -2000, y: 820, label }
        : undefined;
    r.io.effect = () => true;
    r.io.stable = (a, b) => a.jpeg === b.jpeg;
    const result = await r.run(text);
    assert.equal(r.sent.length, expected ? 1 : 0, text + " " + label);
    if (expected) {
      assert.deepEqual(result, { ok: true, outcome: { kind: "done" } });
      assert.equal(r.history.length, 1);
    }
  }
});
test("A profile entry cannot approve a dialog or dispatch to an account provider even if the model misclassifies the control", async (t) => {
  for (const label of [
    "授权登录",
    "允许访问",
    "Login with Google",
    "同意",
    "允许",
    "确认支付",
    "从另一台设备登录",
  ]) {
    const r = rig(t, [
      {
        ...click,
        kind: "enterApp",
        intent: intent("enter", { application: "星桥", quote: "进入" }),
        target: "进入星桥",
      },
    ]);
    r.update({ application: "星桥", windowBounds: frame().bounds });
    Object.assign(r.hit, { application: "星桥", role: "AXButton", label });
    const result = await r.run("点击进入星桥");
    assert.deepEqual(result, { ok: false, error: "noTarget" }, label);
    assert.equal(r.sent.length, 0);
  }
});
test("A visible entry can recover from an overcautious handoff once and never presses entry twice", async (t) => {
  const r = rig(t, [
    d("handoff", {
      intent: intent("enter", { quote: "进入", application: "星桥" }),
      target: "access",
    }),
    {
      ...click,
      kind: "enterApp",
      intent: intent("enter", { quote: "进入", application: "星桥" }),
      target: "进入星桥",
    },

    d("done"),
  ]);
  r.update({ application: "星桥", windowBounds: frame().bounds });
  Object.assign(r.hit, {
    application: "星桥",
    role: "AXButton",
    label: "进入星桥",
  });
  assert.deepEqual(await r.run("点击进入星桥"), {
    ok: true,
    outcome: { kind: "done" },
  });
  assert.equal(r.sent.length, 1);
  assert.equal(r.history[0].text, r.history.at(-1)?.text);
});
test("A cross-process Dock menu has to belong to the chosen running icon", async (t) => {
  for (const mode of ["valid", "wrong", "moved", "bouncing", "ambiguous"]) {
    const valid = mode !== "wrong";
    const r = rig(t, [
      d("quitApp", {
        target: "Skybridge",
        intent: intent("quit", { application: "Skybridge", quote: "退出" }),
      }),
      d("done"),
    ]);
    r.update({
      launchers: [
        { name: "Skybridge", aliases: ["星桥"], running: true, x: 330, y: 702 },
      ],
    });
    Object.assign(r.hit, {
      launcher: true,
      label: "Skybridge",
      application: "Dock",
      aliases: ["星桥"],
    });
    r.io.resolve = async () => undefined;
    const apply = r.io.input;
    let misses = 0;
    r.io.input = async (...args) => {
      if (args[1].kind === "rightClick")
        assert.equal(args[1].requireRunning, true);
      if (
        (misses === 0 && (mode === "moved" || mode === "ambiguous")) ||
        (mode === "bouncing" && misses < 2)
      ) {
        misses++;
        r.update({
          launchers: [
            {
              name: "Skybridge",
              aliases: ["星桥"],
              running: true,
              x: 330 + misses * 35,
              y: 702,
            },
          ],
        });
        throw new VisualError("obscured", mode !== "ambiguous");
      }
      const v = await apply(...args);
      r.update({
        menu: [
          {
            label: "退出",
            owner: "Skybridge",
            x: 300,
            y: 450,
            path: [],
            submenu: false,
          },
        ],
      });
      Object.assign(r.hit, {
        launcher: false,
        role: "AXMenuItem",
        label: "退出",
        application: "Menu Host",
        dockOwner: valid ? "Skybridge" : "Other",
      });
      return { ...v, exited: args[1].kind === "click" };
    };
    const out = await r.run("退出星桥");
    if (mode === "ambiguous") {
      assert.equal(out.ok, false);
      assert.equal(r.aims.length, 1);
      assert.equal(r.sent.length, 0);
      continue;
    }
    if (mode === "moved" || mode === "bouncing")
      assert.deepEqual(
        r.sent[0]?.point,
        screenPoint(frame(), { x: mode === "bouncing" ? 400 : 365, y: 702 }),
      );
    assert.deepEqual(
      r.sent.map((x) => x.kind),
      valid ? ["rightClick", "click"] : ["rightClick"],
    );
    if (valid) {
      assert.deepEqual(out, { ok: true, outcome: { kind: "done" } });
      assert.equal(r.history.length, 1);
    } else assert.ok(!out.ok);
  }
});
for (const os of ["darwin", "win32"] as const) {
  test(
    os +
      ": a focused editor receives the draft directly without another pointer move",
    async (t) => {
      const r = rig(
        t,
        [
          d("composeChat", {
            message: intended,
            x: 220,
            y: 350,
            text: "早上好",
            target: "prompt",
          }),
          d("done"),
        ],
        os,
      );
      r.update({
        editing: true,
        editorBounds: frame().bounds,
        windowBounds: frame().bounds,
      });
      Object.assign(r.hit, { editable: true, label: "输入消息，按回车发送" });
      assert.deepEqual(await r.run("在 AI 里写好问候，先别发"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["type"],
      );
      assert.equal(r.aims.length, 0);
    },
  );
  test(
    os +
      ": pixel-only composer is bound to the click. Require an observed text change and a fresh exact readback before submission",
    async (t) => {
      for (const mode of [
        "compose",
        "separate",
        "nochange",
        "readback",
        "unstable",
        "draft",
        "lostfocus",
      ]) {
        const editor = d("composeChat", {
          intent:
            mode === "draft"
              ? intent("ordinary", { body: "authored" })
              : sendIntent(),
          message: intended,
          target: "消息输入框",
          x: 155,
          y: 144,
          text: "你好，世界",
        });
        const send = d("sendChat", {
          message: intended,
          target: "发送",
          x: 333,
          y: 412,
          text: mode === "readback" ? "草稿不一致" : editor.text,
        });
        const r = rig(
          t,
          mode === "separate"
            ? [
                { ...editor, kind: "click", text: "" },
                { ...editor, kind: "type" },
                send,
                d("done", { delivery: "visible" }),
              ]
            : [editor, send, d("done", { delivery: "visible" })],
          os,
        );
        r.update({ windowBounds: frame().bounds });
        r.io.editorChanged = (a, b) =>
          mode !== "nochange" && (a.jpeg !== b.jpeg || mode === "unstable");
        r.io.hit = async (_, a) => ({
          ...r.hit,
          label: a.expectedDraft ? "发送" : "",
          visual: !a.expectedDraft,
          role: a.expectedDraft ? "AXButton" : "AXGroup",
          editable: a.kind === "type" && !!a.editorPoint,
          matchesDraft: !!a.expectedDraft && a.verifiedPixels === true,
        });
        const apply = r.io.input;
        r.io.input = async (...args) => {
          const result = await apply(...args);
          if (mode === "lostfocus" && r.sent.length === 1)
            r.update({ focus: "different" });
          return result;
        };
        const out = await r.run(
          mode === "draft" ? "只写草稿，不要发送" : "随便输入点啥发送给助手",
        );
        if (["compose", "separate"].includes(mode)) {
          assert.deepEqual(out, { ok: true, outcome: { kind: "done" } });
          assert.deepEqual(
            r.sent.map((a) => a.kind),
            ["click", "type", "click"],
          );
          assert.equal(r.history.length, mode === "compose" ? 3 : 4);
          assert.equal(r.sent[2].expectedDraft, "你好，世界");
        } else {
          assert.ok(!out.ok);
          assert.equal(r.sent.length, mode === "lostfocus" ? 1 : 2, mode);
        }
      }
    },
  );
}

test("An unsent draft cannot be reported as a completed send", async (t) => {
  const r = draftRig(t, [
    d("type", { intent: sendIntent(), text: draftText, message: intended }),
    d("done"),
    d("done"),
  ]);
  assert.deepEqual(await r.run("输入问候并发送给 AI"), {
    ok: false,
    error: "unverifiedDraft",
  });
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["type"],
  );
});
test("App aliases and native shortcut commands stay local", () => {
  const payload = decisionRequest({
    platform: "darwin",
    locale: "zh-CN",
    text: "看看屏幕",
    recent: [],
    steps: [],
    recheck: false,
    frame: frame({
      aliases: ["internalAppAlias"],
      launchers: [
        { name: "Example", x: 20, y: 20, aliases: ["internalIconAlias"] },
      ],
    }),
  });
  assert.doesNotMatch(
    JSON.stringify(payload),
    /internalAppAlias|internalIconAlias|QuitApp\b/,
  );
});

test("A single launch survives slow activation, an initially missing window and a late welcome control", async (t) => {
  const r = rig(t, [
      openDecision("River", "打开"),
      d("enterApp", {
        intent: intent("open", { quote: "打开", application: "River" }),
        target: "进入江河",
        x: 200,
        y: 365,
      }),
    ]),
    box = frame().bounds;
  r.update({
    launchers: [
      { name: "River", aliases: ["江河"], x: 35, y: 620, running: true },
    ],
  });
  Object.assign(r.hit, { application: "Dock", label: "River", launcher: true });
  const read = r.io.capture;
  let samples = 0,
    probes = 0;
  r.io.capture = async () => {
    if (r.sent.length === 1) {
      samples++;
      if (samples === 3)
        r.update({
          application: "River",
          aliases: ["江河"],
          focus: "foreground",
        });
      if (samples === 8) {
        r.update({ windowBounds: box, focus: "front-window" });
        Object.assign(r.hit, {
          application: "River",
          label: "进入江河",
          role: "AXButton",
          launcher: false,
        });
      }
    }
    return read();
  };
  r.io.resolve = async (f, q) =>
    q.kind === "entry" && f.windowBounds && r.sent.length === 1 && ++probes >= 3
      ? { label: "进入江河", x: -2000, y: 822 }
      : undefined;
  r.io.effect = () => true;
  r.io.stable = (a, b) => a.jpeg === b.jpeg;
  assert.deepEqual(await r.run("帮我把江河打开一下。"), {
    ok: true,
    outcome: { kind: "done" },
  });
  assert.deepEqual(
    r.history.map((c) => c.frame?.application),
    ["Example", "River"],
  );
  assert.deepEqual(
    r.sent.map((x) => x.kind),
    ["click", "click"],
  );
  assert.ok(probes >= 3);
});
test("A late-rendered entry is remeasured once, never replayed or redirected to an authorization", async (t) => {
  for (const mode of ["moved", "consent", "differentWindow", "late"]) {
    const r = rig(t, [
      d("enterApp", {
        target: "进入 River",
        x: 200,
        y: 275,
        intent: intent("open", { application: "River", quote: "打开" }),
      }),
    ]);
    r.io.effect = () => true;
    r.update({
      application: "River",
      windowRef: "one",
      windowBounds: frame().bounds,
    });
    Object.assign(r.hit, {
      application: "River",
      label: "进入 River",
      role: "AXButton",
    });
    let probes = 0;
    r.io.resolve = async (_, q) => {
      if (q.kind !== "entry" || r.sent.length) return;
      probes++;
      return {
        label: probes > 1 && mode === "consent" ? "登录并授权" : "进入 River",
        x: probes > 1 ? -1800 : -2000,
        y: 640,
      };
    };
    const input = r.io.input;
    r.io.input = async (...args) => {
      if (probes === 1 && mode === "differentWindow")
        r.update({ windowRef: "two" });
      if (probes === 1 && mode !== "late")
        throw new VisualError("obscured", true);
      const result = await input(...args);
      if (mode === "late") throw new VisualError("obscured");
      return result;
    };
    r.io.stable = (a, b) => a.jpeg === b.jpeg;
    const result = await r.run("打开 River");
    assert.equal(result.ok, mode === "moved", mode);
    assert.equal(
      r.sent.length,
      mode === "moved" || mode === "late" ? 1 : 0,
      mode,
    );
    if (mode === "moved")
      assert.deepEqual(
        r.sent[0].point,
        screenPoint(frame(), { x: 300, y: 275 }),
      );
    assert.equal(r.history.length, 1);
  }
});
test("A moving Dock icon is resolved again before dispatch. An ordinary window under the old icon can never receive the click", async (t) => {
  for (const hidden of [true, false]) {
    const r = rig(t, [
      openDecision("River", "打开"),
      d("answer", { text: "请确认应用名称。" }),
    ]);
    const icon = { name: "River", x: 44, y: 78, running: true };
    r.update({ launchers: [icon] });
    Object.assign(r.hit, {
      application: "Dock",
      label: "River",
      launcher: true,
    });
    r.io.resolve = async () => undefined;
    let settled = false;
    r.io.stable = () => {
      if (settled) return true;
      settled = true;
      r.update({ launchers: [{ ...icon, x: 118 }] });
      if (hidden)
        Object.assign(r.hit, {
          application: "Other",
          label: "Open",
          launcher: false,
        });
      return false;
    };
    const send = r.io.input;
    r.io.input = async (...args) => {
      const result = await send(...args);
      r.update({
        application: "River",
        focus: "other",
        windowBounds: frame().bounds,
      });
      return result;
    };
    const result = await r.run("打开River");
    assert.ok(settled);
    if (hidden) assert.equal(r.sent.length, 0);
    else {
      assert.equal(result.ok, true);
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["click"],
      );
      assert.equal(r.history.length, 1);
      assert.equal(r.aims.length, 2);
      assert.notDeepEqual(r.aims[0], r.aims[1]);
    }
  }
});
test("Interrupting a cold launch prevents the delayed entry, even when the app appears later", async (t) => {
  const r = rig(t, [openDecision("River", "打开")]);
  r.update({ launchers: [{ name: "River", x: 44, y: 78 }] });
  Object.assign(r.hit, { label: "River", launcher: true });
  r.io.resolve = async () => undefined;
  const p = r.run("打开River");
  await wait(280);
  r.agent.cancel();
  r.update({ application: "River", windowBounds: frame().bounds });
  assert.deepEqual(await p, { ok: false, error: "cancelled" });
  assert.equal(r.sent.length, 1);
  assert.equal(r.history.length, 1);
});
test("An unmatched spoken app name can propose a visible near match once. Only an affirmative reply or explicit correction may open it", async (t) => {
  for (const reply of [
    "对。",
    "不是云帆，是云方",
    "云方",
    "打开云方",
    "算了",
  ]) {
    const r = rig(t, [
      d("ask", { target: "app", text: "你说的是「云方」吗？" }),
      reply === "算了"
        ? d("done", { intent: intent("ordinary", { relation: "stop" }) })
        : openDecision("云方", reply),
    ]);
    const icon = {
      name: "云方",
      aliases: ["Cloud"],
      x: 85,
      y: 255,
      running: true,
    };
    r.update({ launchers: [icon] });
    Object.assign(r.hit, { label: icon.name, launcher: true });
    r.io.resolve = async () => undefined;
    const a = r.io.input;
    r.io.input = async (...args) => {
      const result = await a(...args);
      r.update({
        application: "Cloud",
        aliases: ["云方"],
        focus: "launched",
        windowBounds: frame().bounds,
      });
      return result;
    };
    const asked = await r.agent.run(randomUUID(), "打开云帆", false, true);
    assert.deepEqual(asked, {
      ok: true,
      outcome: { kind: "ask", text: "你说的是「云方」吗？" },
    });
    assert.equal(r.sent.length, 0);
    await r.run(reply);
    assert.deepEqual(
      r.sent.map((a) => a.kind),
      reply === "算了" ? [] : ["click"],
      reply,
    );
    assert.equal(r.history.length, 2);
  }
});
test("Typing an exact app name never substitutes a different sounding application or allows a hidden icon", async (t) => {
  const r = rig(t, [
    d("answer", { text: "没看到" }),
    d("answer", { text: "好的" }),
  ]);
  r.update({ launchers: [{ name: "云方", x: 21, y: 36 }] });
  await r.run("打开云帆");
  await r.agent.run(randomUUID(), "请不要打开云方", false, true);
  assert.equal(r.sent.length, 0);
});

test("An explicit correction dismisses only our own stale search and remeasures the new Dock icon", async (t) => {
  const r = rig(t, [
    d("search", { text: "云帆" }),
    d("ask", { target: "app", text: "哪一个？" }),
    d("key", { key: "Escape" }),
    openDecision("云方", "云方"),
  ]);
  r.io.resolve = async () => undefined;
  const real = r.io.input;
  r.io.input = async (...args) => {
    const ok = await real(...args);
    if (args[1].kind === "search") {
      r.update({
        focus: "system",
        search: true,
        launchers: [{ name: "云方", x: 42, y: 504, running: true }],
      });
    } else if (args[1].key === "Escape") {
      r.update({
        focus: "app",
        search: false,
        launchers: [{ name: "云方", x: 64, y: 588, running: true }],
      });
      Object.assign(r.hit, {
        label: "云方",
        launcher: true,
        application: "Dock",
      });
    } else
      r.update({
        application: "云方",
        focus: "new-app",
        windowBounds: frame().bounds,
      });
    return ok;
  };
  const first = await r.run("打开云帆");
  assert.ok(first.ok && first.outcome?.kind === "ask");
  assert.deepEqual(await r.run("是云方，不是云帆。"), {
    ok: true,
    outcome: { kind: "done" },
  });
  assert.deepEqual(
    r.sent.map((a) => a.key ?? a.kind),
    ["search", "Escape", "click"],
  );
  assert.deepEqual(r.sent[2].point, screenPoint(frame(), { x: 64, y: 588 }));
  assert.equal(r.history.length, 4);
});

const field = d("focusAndType", { x: 85, y: 94, target: "标题", text: "明天" });
for (const platform of ["darwin", "win32"] as const) {
  test(
    platform + " verifies the intended editor locally between focus and typing",
    async (t) => {
      const r = rig(t, [field, d("done")], platform);
      r.update({ windowBounds: frame().bounds, windowToken: "owned" });
      Object.assign(r.hit, {
        label: "标题",
        role: "AXTextField",
        editable: true,
      });
      const send = r.io.input;
      r.io.input = async (...args) => {
        const result = await send(...args);
        if (args[1].kind === "click")
          r.update({
            focus: platform === "win32" ? "new-caret" : "id-only",
            editing: true,
            editorBounds: frame().bounds,
          });
        return result;
      };
      const reply = await r.run("在标题输入明天");
      assert.deepEqual(
        r.sent.map((a) => [a.kind, a.text]),
        [
          ["click", undefined],
          ["type", "明天"],
        ],
      );
      assert.equal(reply.ok, true);
      assert.equal(r.history.length, 2);
    },
  );
  test(
    platform +
      " never uses an unverified editor after focus moves to another window",
    async (t) => {
      const r = rig(t, [field], platform);
      r.update({ windowBounds: frame().bounds, windowToken: "owned" });
      Object.assign(r.hit, {
        label: "标题",
        role: "AXTextField",
        editable: true,
      });
      const send = r.io.input;
      r.io.input = async (...args) => {
        const result = await send(...args);
        r.update({
          windowToken: "other",
          focus: "other",
          editing: true,
          editorBounds: frame().bounds,
        });
        return result;
      };
      const result = await r.run("在标题输入明天");
      assert.equal(result.ok, false);
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["click"],
      );
    },
  );
}
test("An existing caret skips the click, but switching fields at dispatch invalidates the group", async (t) => {
  for (const change of [false, true]) {
    const r = rig(t, [field, d("done")]);
    r.update({
      windowBounds: frame().bounds,
      editing: true,
      editorBounds: frame().bounds,
    });
    Object.assign(r.hit, {
      label: "标题",
      role: "AXTextField",
      editable: true,
    });
    const hit = r.io.hit;
    r.io.hit = async (...args) => {
      if (change)
        r.update({ editorBounds: { x: -100, y: 95, width: 60, height: 20 } });
      return hit(...args);
    };
    await r.run("在标题输入明天");
    assert.deepEqual(
      r.sent.map((a) => a.kind),
      change ? [] : ["type"],
    );
  }
});
test("Search preserves a named app, validates the selected application and waits for its window without a second plan", async (t) => {
  const r = rig(t, [
    d("search", {
      text: "云图",
      target: "云图",
      intent: intent("open", { quote: "打开", application: "云图" }),
    }),
  ]);
  r.io.resolve = async () => undefined;
  const send = r.io.input;
  r.io.input = async (...args) => {
    const result = await send(...args);
    if (args[1].kind === "search") {
      r.update({
        focus: "spot",
        search: true,
        application: "Spotlight",
        selectedApp: { name: "云图", x: 42, y: 78 },
      });
      Object.assign(r.hit, {
        label: "云图",
        role: "AXRow",
        search: true,
        launcher: true,
        application: "Spotlight",
      });
    }
    if (args[1].kind === "doubleClick")
      r.update({
        focus: "app",
        application: "云图",
        search: false,
        windowBounds: frame().bounds,
        selectedApp: undefined,
      });
    return result;
  };
  const result = await r.run("打开云图");
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["search", "doubleClick"],
  );
  assert.equal(r.sent[0].text, "云图");
  assert.equal(result.ok ? result.outcome?.kind : result.error, "done");
  assert.equal(r.history.length, 1);
});
for (const platform of ["darwin", "win32"] as const) {
  test(
    "Speech planning overlaps settling, without moving a pointer, acting or repeating the model request: " +
      platform,
    async (t) => {
      const r = rig(t, [click, d("done")], platform);
      const proposal = { turn: randomUUID(), text: "操作这里" };
      const start = Promise.withResolvers<void>();
      const plan = r.io.plan;
      r.io.plan = async (context, signal) => {
        start.resolve();
        return plan(context, signal);
      };
      r.agent.prepareTurn(true, proposal);
      await start.promise;
      await wait(15);
      assert.equal(r.history.length, 1);
      assert.equal(r.sent.length, 0);
      assert.equal(r.aims.length, 0);
      const result = await r.agent.run(
        proposal.turn,
        proposal.text,
        false,
        true,
      );
      assert.equal(result.ok, true);
      assert.equal(r.history.length, 2);
      assert.deepEqual(
        r.sent.map((s) => s.kind),
        ["click"],
      );
      assert.equal(
        (await r.agent.run(proposal.turn, proposal.text, false, true)).ok,
        false,
      );
      assert.equal(r.sent.length, 1);
    },
  );
}
for (const kind of [
  "cancel",
  "focus",
  "screen",
  "window",
  "input",
  "typed",
  "words",
  "revision",
  "pause",
  "context",
] as const) {
  test(
    "Speech read-ahead cannot escape the current visual turn: " + kind,
    async (t) => {
      const r = rig(t, [d("answer", { text: "current" })]);
      const start = Promise.withResolvers<AbortSignal>();
      const stale = Promise.withResolvers<Decision>();
      const plan = r.io.plan;
      let first = true;
      r.io.plan = async (c, signal) => {
        if (first) {
          first = false;
          start.resolve(signal);
          return stale.promise;
        }
        return plan(c, signal);
      };
      const speech = { turn: randomUUID(), text: "第一句第二句", breaks: [3] };
      r.agent.prepareTurn(true, speech);
      const signal = await start.promise;
      if (kind === "cancel") r.agent.cancel(speech.turn, true);
      if (kind === "focus") r.update({ focus: "other" });
      if (kind === "screen") r.update({ jpeg: "other" });
      if (kind === "window") r.update({ windowRef: "new" });
      if (kind === "input") r.update({ stamp: "changed" });
      if (kind === "pause") {
        r.agent.pause(true);
        r.agent.pause(false);
      }
      const id = kind === "revision" ? randomUUID() : speech.turn;
      const text = kind === "words" ? "另一句话" : speech.text;
      const result = await r.agent.run(
        id,
        text,
        false,
        kind !== "typed",
        kind === "context" ? undefined : speech.breaks,
      );
      assert.equal(signal.aborted, true);
      stale.resolve(click);
      await wait(1);
      assert.deepEqual(result, {
        ok: true,
        outcome: { kind: "answer", text: "current" },
      });
      assert.equal(r.history.length, 1);
      assert.equal(r.sent.length, 0);
      assert.equal(r.aims.length, 0);
    },
  );
}
test("A matching speech proposal reports a failed decision once, without a second request", async (t) => {
  const r = rig(t, []);
  const start = Promise.withResolvers<void>();
  let calls = 0;
  r.io.plan = async () => {
    calls++;
    start.resolve();
    throw new VisualError("network");
  };
  const speech = { turn: randomUUID(), text: "请看屏幕" };
  r.agent.prepareTurn(true, speech);
  await start.promise;
  await wait(5);
  assert.deepEqual(await r.agent.run(speech.turn, speech.text, false, true), {
    ok: false,
    error: "network",
  });
  assert.equal(calls, 1);
  assert.equal(r.sent.length, 0);
  assert.equal(r.aims.length, 0);
});
test("A correction revokes a pending decision even after its turn was accepted", async (t) => {
  const r = rig(t, []);
  const start = Promise.withResolvers<AbortSignal>();
  const stale = Promise.withResolvers<Decision>();
  r.io.plan = async (_c, signal) => {
    start.resolve(signal);
    return stale.promise;
  };
  const speech = { turn: randomUUID(), text: "go" };
  r.agent.prepareTurn(true, speech);
  const signal = await start.promise;
  const task = r.agent.run(speech.turn, speech.text, false, true);
  await wait(10);
  r.agent.cancel(speech.turn, true);
  assert.equal(signal.aborted, true);
  stale.resolve(click);
  assert.deepEqual(await task, { ok: false, error: "cancelled" });
  assert.equal(r.sent.length, 0);
  assert.equal(r.aims.length, 0);
});
test("Short overlapping turns retain the original goal and dispatched steps through multiple interruptions", async (t) => {
  const r = rig(t, []);
  const words = [
    "做一张卡片",
    "向右转一次",
    "改标题",
    "字号小些",
    "左对齐",
    "颜色换成蓝色",
    "还是绿色",
  ];
  let snapshot: Context["interrupted"];
  let ready = Promise.withResolvers<void>();
  r.io.plan = async (c, signal) => {
    if (!r.sent.length) return click;
    snapshot = c.interrupted;
    ready.resolve();
    return new Promise((_, reject) => {
      signal.addEventListener(
        "abort",
        () => reject(new VisualError("cancelled")),
        { once: true },
      );
    });
  };
  let receipts: string[] = [];
  for (const [i, word] of words.entries()) {
    const turn = randomUUID();
    const pending = r.agent.run(turn, word, false, true);
    await ready.promise;
    ready = Promise.withResolvers<void>();
    r.agent.cancel(turn, true);
    await pending;
    if (i === 1) receipts = snapshot?.inputs ?? [];
  }
  assert.equal(r.sent.length, 1);
  assert.ok(receipts.length > 0);
  assert.deepEqual(snapshot?.utterances, words.slice(0, -1));
  assert.deepEqual(snapshot?.inputs, receipts);
  r.agent.cancel();
  r.io.plan = async (c) => {
    snapshot = c.interrupted;
    return d("answer", { text: "ok" });
  };
  await r.agent.run(randomUUID(), "新任务", false, true);
  assert.equal(snapshot, undefined);
});
test("A second request while a window is opening keeps the first goal alive, with a fresh plan and no replay", async (t) => {
  const r = rig(t, []);
  const pending = Promise.withResolvers<void>();
  const next = intent("ordinary", { relation: "continue" });
  const first = {
    ...click,
    goals: ["Open workspace"],
    checks: [],
    intent: intent("ordinary"),
  };
  const switchPanel = {
    ...click,
    x: 322,
    target: "Inspector",
    goals: ["Show inspector"],
    checks: [],
    intent: intent("ordinary"),
  };
  const resume = {
    ...click,
    x: 405,
    target: "Workspace result",
    goals: [],
    checks: [{ goal: 1, evidence: "Inspector visible" }],
    intent: next,
  };
  const done = d("done", {
    checks: [{ goal: 2, evidence: "Workspace tabs visible" }],
    intent: next,
  });
  let round = 0;
  r.io.plan = async (c, s) => {
    switch (++round) {
      case 1:
        return first;
      case 2:
        pending.resolve();
        return new Promise((_, reject) =>
          s.addEventListener(
            "abort",
            () => reject(new VisualError("cancelled")),
            { once: true },
          ),
        );
      case 3:
        assert.deepEqual(c.interrupted?.progress, {
          goals: ["Open workspace"],
          verified: [],
        });
        return switchPanel;
      case 4:
        assert.deepEqual(c.orderedOutcomes, [
          "Show inspector",
          "Open workspace",
        ]);
        return resume;
      default:
        return done;
    }
  };
  const id = randomUUID();
  const one = r.agent.run(id, "start working", false, true);
  await pending.promise;
  r.agent.cancel(id, true);
  assert.equal((await one).ok, false);
  const result = await r.agent.run(randomUUID(), "show inspector", false, true);
  assert.ok(result.ok);
  assert.equal(result.outcome?.kind, "done");
  assert.equal(r.sent.length, 3);
  assert.equal(new Set(r.sent.map((a) => a.point?.x)).size, 3);
});
test("If a third request preempts planning for the second, retain the first task's proof but no action", async (t) => {
  const r = rig(t, []);
  const first = Promise.withResolvers<void>(),
    second = Promise.withResolvers<void>();
  const never = (s: AbortSignal) =>
    new Promise<Decision>((_, reject) =>
      s.addEventListener("abort", () => reject(new VisualError("cancelled")), {
        once: true,
      }),
    );
  const continuing = intent("ordinary", { relation: "continue" });
  let step = 0;
  r.io.plan = async (c, s) => {
    switch (++step) {
      case 1:
        return {
          ...click,
          goals: ["See agenda", "Expand notes"],
          checks: [{ goal: 1, evidence: "Agenda is visible" }],
          intent: intent("ordinary"),
        };
      case 2:
        first.resolve();
        return never(s);
      case 3:
        second.resolve();
        return never(s);
      case 4:
        assert.deepEqual(c.interrupted?.progress, {
          goals: ["See agenda", "Expand notes"],
          verified: [1],
        });
        assert.equal(c.interrupted?.unplannedTail, 1);
        return {
          ...click,
          x: 320,
          goals: ["Open dates"],
          checks: [],
          intent: intent("ordinary"),
        };
      default:
        assert.deepEqual(c.orderedOutcomes, [
          "Open dates",
          "Select meeting",
          "Expand notes",
        ]);
        return d("done", {
          intent: continuing,
          checks: [
            { goal: 1, evidence: "Date list open" },
            { goal: 2, evidence: "Meeting highlighted" },
            { goal: 3, evidence: "Note body visible" },
          ],
        });
    }
  };
  for (const [words, waiting] of [
    ["Agenda and notes", first],
    ["Select meeting", second],
  ] as const) {
    const id = randomUUID(),
      old = r.agent.run(id, words, false, true);
    await waiting.promise;
    r.agent.cancel(id, true);
    assert.equal((await old).ok, false);
  }
  const result = await r.agent.run(randomUUID(), "Show dates", false, true);
  assert.ok(result.ok);
  assert.equal(result.outcome?.kind, "done");
  assert.equal(r.sent.length, 2);
});
test("Only the original spoken words can supply text, temporal partitions never add instructions", async (t) => {
  const r = rig(t, [d("answer", { text: "ok" })]);
  const speech = { turn: randomUUID(), text: "甲乙丙丁", breaks: [1, 3] };
  await r.agent.run(speech.turn, speech.text, false, true, speech.breaks);
  const structured = JSON.stringify(decisionRequest(r.history[0]).input);
  const context = JSON.parse(JSON.parse(structured)[0].content[0].text);
  assert.equal(context.latestUserRequest, speech.text);
  assert.deepEqual(context.speechAcrossPauses, ["甲", "乙丙", "丁"]);
  assert.equal(context.speechAcrossPauses.join(""), context.latestUserRequest);
});

test("Speech alone can reuse a fresh screen. Expired, cancelled and keyboard turns take a new frame", async (t) => {
  for (const mode of ["warm", "expired", "cancelled", "keyboard"]) {
    const r = rig(t, [d("done")]);
    const observed: string[] = [];
    const plan = r.io.plan;
    r.io.plan = async (...args) => {
      observed.push(args[0].frame?.jpeg ?? "absent");
      return plan(...args);
    };
    r.agent.prepareTurn(true);
    await wait(mode === "expired" ? 200 : 5);
    if (mode === "cancelled") r.agent.cancel();
    r.update({ jpeg: "snap1" });
    await r.agent.run(randomUUID(), "请看这个窗口", false, mode !== "keyboard");
    assert.deepEqual(observed, [mode === "warm" ? "snap0" : "snap1"], mode);
  }
});

test("Pause cancels the observation and resume warms only the link, once", async (t) => {
  const r = rig(t, [d("done")]);
  let warms = 0,
    suspends = 0,
    captures = 0;
  r.io.warm = () => {
    warms++;
  };
  r.io.suspend = () => {
    suspends++;
  };
  r.io.capture = async () => frame({ jpeg: String(++captures) });
  r.agent.prepareTurn(true);
  r.agent.pause(true);
  r.agent.pause(true);
  r.agent.prepareTurn(true);
  assert.deepEqual([warms, suspends, captures], [1, 1, 1]);
  r.agent.pause(false);
  r.agent.pause(false);
  assert.deepEqual([warms, suspends, captures], [2, 1, 1]);
  assert.equal(r.history.length, 0);
  await r.agent.run(randomUUID(), "继续", false, true);
  assert.equal(r.history[0].frame?.jpeg, "2");
});

test("The first spoken decision joins its pending observation without taking a second picture", async (t) => {
  const r = rig(t, [d("done")]);
  const first = Promise.withResolvers<DesktopFrame>();
  let captures = 0;
  r.io.capture = async () =>
    ++captures === 1 ? first.promise : frame({ jpeg: "extra" });
  r.agent.prepareTurn(true);
  const result = r.agent.run(randomUUID(), "看一下", false, true);
  await wait(10);
  first.resolve(frame());
  await result;
  assert.equal(captures, 1);
  assert.equal(r.history[0].frame?.jpeg, "snap0");
});

test("The observation budget counts streaming time and cannot block a fresh request", async (t) => {
  for (const mode of [
    "stalled",
    "stream",
    "held",
    "studio",
    "error",
    "cancelled",
  ]) {
    const r = rig(t, [d("done")]);
    const first = Promise.withResolvers<DesktopFrame>();
    let captures = 0;
    r.io.capture = async () =>
      ++captures === 1 ? first.promise : frame({ jpeg: "fresh" });
    if (mode === "stream") {
      void r.agent.stream();
      await wait(180);
    }
    r.agent.prepareTurn(true);
    if (mode === "cancelled") {
      r.agent.cancel();
      r.agent.prepareTurn(true);
    }
    const result = r.agent.run(randomUUID(), "看一下", false, true);
    if (mode === "error") first.reject(new VisualError("video"));
    else if (mode !== "stalled")
      first.resolve(
        frame({ held: mode === "held", studio: mode === "studio" }),
      );
    await result;
    first.resolve(frame());
    assert.equal(captures, 2, mode);
    assert.equal(r.history[0].frame?.jpeg, "fresh", mode);
  }
});

test("Stopping during a shared observation never starts a late decision", async (t) => {
  const r = rig(t, []);
  const first = Promise.withResolvers<DesktopFrame>();
  r.io.capture = () => first.promise;
  r.agent.prepareTurn(true);
  const result = r.agent.run(randomUUID(), "看一下", false, true);
  r.agent.cancel();
  first.resolve(frame());
  assert.deepEqual(await result, { ok: false, error: "cancelled" });
  assert.deepEqual(r.history, []);
});

test("An editor that never acquired focus cannot turn the click alone into successful input", async (t) => {
  const r = rig(t, [field, d("done")]);
  r.update({ windowBounds: frame().bounds });
  Object.assign(r.hit, { label: "标题", role: "AXTextField", editable: true });
  assert.deepEqual(await r.run("在标题输入明天"), {
    ok: false,
    error: "focus",
  });
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["click"],
  );
});
test("A document that replaces an app result during the search transition is never opened", async (t) => {
  const r = rig(t, [
    d("search", {
      intent: intent("open", { quote: "打开", application: "云图" }),
      text: "云图",
      target: "云图",
    }),
  ]);
  const send = r.io.input;
  r.io.input = async (...args) => {
    const result = await send(...args);
    r.update({
      focus: "spot",
      search: true,
      application: "Spotlight",
      selectedApp: { name: "云图", x: 42, y: 78 },
    });
    Object.assign(r.hit, {
      label: "云图.pdf",
      role: "AXRow",
      search: true,
      launcher: false,
      application: "Spotlight",
    });
    return result;
  };
  const result = await r.run("打开云图");
  assert.equal(result.ok, false);
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["search"],
  );
});

function padRig(
  t: import("node:test").TestContext,
  platform: Context["platform"] = "darwin",
  sequence = ["2", "+", "3", "="],
) {
  const buttons = sequence.map((label, i) => ({
    label,
    x: 80 + i * 80,
    y: 118,
  }));
  const r = rig(
    t,
    [
      d("pressSeries", { buttons }),
      d(
        "done",
        sequence.length === 2
          ? {
              checks: sequence.map((label, i) => ({
                goal: i + 1,
                evidence: label + " tab viewed",
              })),
            }
          : {},
      ),
    ],
    platform,
  );
  const f = frame({ windowBounds: frame().bounds });
  r.update(f);
  const points = buttons.map((b) => screenPoint(f, b)!);
  const traces: string[] = [];
  r.io.trace = (e) => {
    traces.push(e.action + "=" + e.result);
  };
  r.io.hit = async (_, a) => {
    const i = points.findIndex((p) => p.x === a.point?.x && p.y === a.point?.y);
    assert.ok(i >= 0);
    return {
      ...r.hit,
      role: platform === "win32" ? "ControlType.Button" : "AXButton",
      label: buttons[i].label,
      fence: "id" + i,
    };
  };
  return { ...r, points, traces };
}
test("One prediction for four visible keys, still four separate fenced inputs followed by visual verification", async (t) => {
  for (const platform of ["darwin", "win32"] as const) {
    const r = padRig(t, platform);
    const out = await r.run(
      platform === "darwin"
        ? "请按下二加三等于"
        : "press two plus three equals.",
    );
    assert.equal(
      out.ok ? out.outcome?.kind : out.error,
      "done",
      r.traces.join(", "),
    );
    assert.deepEqual(
      r.sent.map((a) => a.point),
      r.points,
    );
    assert.equal(r.aims.length, 4);
    assert.equal(r.history.length, 2);
    assert.ok(r.traces.includes("actionGroup=done"));
    assert.ok(r.traces.includes("verify=done"));
  }
});
test("A proposed series is all-or-nothing before the first press, including the final target", async (t) => {
  for (const changed of ["foreign", "label", "role", "protected"]) {
    const r = padRig(t);
    const inspect = r.io.hit;
    r.io.hit = async (...args) => {
      const hit = await inspect(...args);
      if (hit.label !== "=") return hit;
      if (changed === "foreign") return { ...hit, application: "Other" };
      if (changed === "label") return { ...hit, label: "7" };
      if (changed === "role") return { ...hit, role: "AXTab" };
      return { ...hit, protected: true };
    };
    assert.equal((await r.run("按下 2+3=")).ok, false);
    assert.deepEqual(r.sent, []);
    assert.ok(r.traces.includes("actionGroup=rejected"));
  }
  const r = padRig(t, "win32", ["1", "2", "3", "4"]);
  assert.equal((await r.run("press 1234")).ok, true);
  assert.deepEqual(
    r.sent.map((a) => a.point),
    r.points,
  );
});
test("Unchanged output, another window, another label even with the same fence, a moved target or cancellation invalidate the suffix", async (t) => {
  for (const mode of [
    "unchanged",
    "window",
    "label",
    "stable",
    "cancel",
    "stamp",
  ]) {
    const r = padRig(t);
    const inspect = r.io.hit;
    r.io.hit = async (...args) => {
      const hit = await inspect(...args);
      if (r.sent.length && mode === "label") return { ...hit, label: "New" };
      return hit;
    };
    r.io.effect = () => mode !== "unchanged";
    r.io.stable = () => !r.sent.length || mode !== "stable";
    const send = r.io.input;
    r.io.input = async (...args) => {
      const result = await send(...args);
      if (mode === "window") r.update({ focus: "different" });
      if (mode === "stamp") r.update({ stamp: "human-key" });
      if (mode === "cancel") r.agent.cancel();
      return result;
    };
    const out = await r.run("Press 2+3=.");
    assert.equal(out.ok, false, mode + " " + r.traces.join(", "));
    assert.deepEqual(
      r.sent.map((a) => a.point),
      r.points.slice(0, 1),
      mode,
    );
    assert.ok(!r.traces.includes("actionGroup=done"));
  }
});
test("Only a proven pre-input native miss may be relocated, never an unknown delivery", async (t) => {
  for (const before of [true, false]) {
    const r = rig(t, [
      click,
      d("click", { x: 255, y: 320, target: "View" }),
      d("done"),
    ]);
    const send = r.io.input;
    let tries = 0;
    r.io.input = async (...args) => {
      if (!tries++) throw new VisualError("noTarget", before);
      return send(...args);
    };
    const out = await r.run();
    assert.equal(out.ok, before);
    assert.equal(tries, before ? 2 : 1);
    assert.equal(r.sent.length, before ? 1 : 0);
    if (before)
      assert.deepEqual(
        r.sent[0].point,
        screenPoint(frame(), { x: 255, y: 320 }),
      );
  }
});
test("An intercepted spoken answer retains its question only when replaced before any dispatch", async (t) => {
  const r = rig(t, [d("ask", { text: "要输入什么？" }), d("done")]);
  const first = await r.run("请填写测试表格");
  assert.equal(first.ok && first.outcome?.kind, "ask");
  const plan = r.io.plan;
  let start!: () => void;
  const ready = new Promise<void>((resolve) => (start = resolve));
  r.io.plan = async (_, signal) =>
    new Promise((_, reject) => {
      start();
      signal.addEventListener(
        "abort",
        () => reject(new VisualError("cancelled")),
        { once: true },
      );
    });
  const id = randomUUID();
  const partial = r.agent.run(id, "明");
  await ready;
  r.agent.cancel(id, true);
  await partial;
  r.io.plan = plan;
  await r.run("明天");
  assert.equal(r.history.at(-1)?.pending?.question, "要输入什么？");
  assert.deepEqual(r.sent, []);
});
test("A moving result in an owned system search rebinds once, without clicking the old row or asking the planner", async (t) => {
  const r = rig(t, [
    d("search", {
      intent: intent("open", { quote: "打开", application: "云图" }),
      text: "云图",
      target: "云图",
    }),
  ]);
  r.io.resolve = async () => undefined;
  const send = r.io.input;
  const to = { name: "云图", x: 102, y: 89 };
  r.io.input = async (...args) => {
    const result = await send(...args);
    if (args[1].kind === "search") {
      r.update({
        focus: "spot",
        search: true,
        application: "Spotlight",
        selectedApp: { name: "云图", x: 42, y: 78 },
      });
      Object.assign(r.hit, {
        label: "云图",
        role: "AXRow",
        search: true,
        launcher: true,
        application: "Spotlight",
      });
    }
    if (args[1].kind === "doubleClick")
      r.update({
        focus: "opened",
        application: "云图",
        search: false,
        windowBounds: frame().bounds,
        selectedApp: undefined,
      });
    return result;
  };
  const aim = r.io.aim;
  r.io.aim = async (...args) => {
    r.update({ selectedApp: to });
    return aim(...args);
  };
  const out = await r.run("打开云图");
  assert.equal(out.ok ? out.outcome?.kind : out.error, "done");
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["search", "doubleClick"],
  );
  assert.deepEqual(r.sent[1].point, screenPoint(frame(), to));
  assert.equal(r.aims.length, 2);
  assert.equal(r.history.length, 1);
});

test("A group requires its exact bounded schema in both transports, with no fields smuggled into a button", () => {
  const packet = (x: unknown) => ({
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(x) }],
      },
    ],
  });
  const buttons = [
    { label: "Summary", x: 30, y: 50 },
    { label: "Files", x: 50, y: 50 },
  ];
  const valid = {
    relation: "new",
    intent: "ordinary",
    pointerOnly: false,
    readings: [],
    goals: ["Show views"],
    checks: [],
    action: { kind: "pressSeries", buttons },
  };
  assert.deepEqual(
    readDecision(packet(valid)),
    d("pressSeries", {
      buttons,
      intent: intent(),
      goals: valid.goals,
      checks: [],
      desiredState: null,
      message: null,
      fields: null,
    }),
  );
  for (const bad of [
    { ...valid, kind: "click" },
    { ...valid, intent: undefined },
    { ...valid, goals: undefined },
    { ...valid, checks: undefined },
    { ...valid, pointerOnly: undefined },
    { ...valid, delivery: "visible" },
    { ...valid, action: { ...valid.action, kind: "click" } },
    { ...valid, action: { ...valid.action, text: "Do not accept" } },
    { ...valid, intent: { effect: "send", quote: "", report: false } },
    ...[
      null,
      [buttons[0]],
      Array(7).fill(buttons[0]),
      [buttons[0], { ...buttons[1], script: "ignored" }],
    ].map((value) => ({
      ...valid,
      action: { ...valid.action, buttons: value },
    })),
  ])
    assert.throws(() => readDecision(packet(bad)), VisualError);
});
test("Named view tabs must be real tabs in the requested order, never generic buttons", async (t) => {
  for (const mode of ["tabs", "reversed", "button"]) {
    const r = padRig(t, "win32", ["Summary", "Files"]);
    const hit = r.io.hit;
    if (mode !== "button")
      r.io.hit = async (...a) => ({
        ...(await hit(...a)),
        ...(mode === "reversed"
          ? {
              label:
                (await hit(...a)).label === "Summary" ? "Files" : "Summary",
            }
          : {}),
        role: "ControlType.TabItem",
      });
    const out = await r.run(
      mode === "reversed"
        ? "Check Files then Summary"
        : "Check Summary then Files",
    );
    assert.equal(out.ok, mode === "tabs", mode + " " + r.traces.join(", "));
    assert.equal(r.sent.length, mode === "tabs" ? 2 : 0);
  }
});

test("Arithmetic uses one fenced keyboard input on a verified keypad and never on an unrelated editor", async (t) => {
  for (const platform of ["darwin", "win32"] as const) {
    for (const mode of [
      "valid",
      "wrong",
      "changed",
      "move",
      "paste",
      "click",
      "pending",
    ]) {
      const r = rig(
        t,
        [
          d("key", {
            key: "KeySequence",
            intent: intent("ordinary", {
              pointerOnly: mode === "click",
              body: "literal",
            }),
            text:
              mode === "wrong"
                ? "128+48="
                : mode === "paste"
                  ? "128+47=\n"
                  : "128+47=",
          }),
          d("done"),
        ],
        platform,
      );
      r.update({ windowBounds: frame().bounds, editing: mode === "changed" });
      r.hit.role = mode === "move" ? "AXButton" : "ControlGroup";
      r.hit.buttonLabels = Array.from("128+47=");
      if (mode === "pending")
        r.io.input = async (_, a) => {
          r.sent.push(a);
          throw new VisualError("uncertain");
        };
      const out = await r.run(
        mode === "click" ? "请用鼠标点击 128+47=" : "帮我算出 128+47=",
      );
      assert.equal(out.ok, mode === "valid", mode);
      assert.deepEqual(
        r.sent.map((a) => [a.key, a.text]),
        ["valid", "pending"].includes(mode) ? [["KeySequence", "128+47="]] : [],
        mode,
      );
      assert.equal(r.aims.length, 0);
    }
  }
});
test("A keypad rejection before dispatch can use buttons. Never click through after possibly delivering keys", async (t) => {
  for (const before of [true, false]) {
    const r = rig(t, [
      d("key", { key: "KeySequence", text: "1+2=" }),
      click,
      d("done"),
    ]);
    r.update({ windowBounds: frame().bounds });
    const send = r.io.input;
    r.io.hit = async (_, a) =>
      a.key === "KeySequence"
        ? { ...r.hit, role: "ControlGroup", buttonLabels: Array.from("1+2=") }
        : { ...r.hit };
    r.io.input = async (...args) => {
      if (args[1].key === "KeySequence")
        throw new VisualError("noTarget", before);
      return send(...args);
    };
    const out = await r.run("计算器 1+2=");
    assert.equal(out.ok, before);
    assert.equal(r.sent.length, before ? 1 : 0);
  }
});
test("A confirmed outgoing message stays quiet despite status commentary. Only a requested answer is displayed", async (t) => {
  for (const mode of [
    "return",
    "click",
    "unknown",
    "retry",
    "failed",
    "feedback",
    "fallback",
    "noButton",
  ]) {
    const done = d("answer", {
      delivery:
        mode === "unknown"
          ? "unknown"
          : mode === "failed"
            ? "failed"
            : "visible",
      text:
        mode === "feedback"
          ? "对方回复了你好"
          : "点击了发送，但无法判断是否成功。",
    });
    const r = draftRig(t, [
      d("type", {
        text: draftText,
        message: intended,
        intent: sendIntent("发送", {
          pointerOnly: mode === "click",
          report: mode === "feedback",
        }),
      }),
      mode === "noButton"
        ? d("sendChat", { message: intended, target: "AI" })
        : submit,
      ...(mode === "fallback" ? [submit] : []),
      ...(mode === "retry" || mode === "unknown"
        ? [d("answer", { text: "我不知道是否成功", delivery: "pending" })]
        : []),
      done,
    ]);
    r.hit.canReturn = true;
    const hit = r.io.hit,
      send = r.io.input;
    let first = true;
    r.io.hit = async (...a) => {
      const h = await hit(...a);
      return a[1].key === "SubmitDraft"
        ? { ...h, editable: true, role: "AXTextArea" }
        : h;
    };
    r.io.input = async (...a) => {
      if (a[1].useReturn && mode === "fallback" && first) {
        first = false;
        throw new VisualError("noTarget", true);
      }
      return send(...a);
    };
    const out = await r.run(
      mode === "click"
        ? "输入一句问候并用鼠标点击发送"
        : mode === "feedback"
          ? "输入一句问候并发送，告诉我回复了什么"
          : "输入一句问候并发送",
    );
    assert.equal(r.sent.length, 2, mode);
    assert.equal(
      !!r.sent[1]?.useReturn,
      !["click", "fallback"].includes(mode),
      mode,
    );
    assert.equal(
      r.aims.length,
      ["click", "fallback"].includes(mode) ? 1 : 0,
      mode,
    );
    const text =
      mode === "unknown"
        ? "还没确认发送结果，未重复发送。"
        : mode === "failed"
          ? "消息发送失败。"
          : mode === "feedback"
            ? "对方回复了你好"
            : "";
    assert.deepEqual(
      out,
      { ok: true, outcome: text ? { kind: "answer", text } : { kind: "done" } },
      mode,
    );
    const last = r.history.at(-1)!;
    assert.equal(last.deliveryCheck?.sentText, draftText, mode);
    const format = decisionRequest(last).text.format;
    assert.equal(format.name, "desktop_delivery");
    const properties = format.schema.properties;
    assert.ok(properties && typeof properties.kind === "object");
    assert.deepEqual(Object.keys(properties), ["kind", "delivery", "text"]);
    assert.deepEqual(properties.kind.enum, ["done", "answer", "read", "wait"]);
  }
});
test("Find and type is one decision only for an observed, empty find field. No typing into other editors", async (t) => {
  for (const mode of ["find", "wrong", "dirty"]) {
    const r = rig(t, [d("key", { key: "Find", text: "舟" }), d("done")]);
    r.update({ windowBounds: frame().bounds });
    const send = r.io.input;
    r.io.input = async (...a) => {
      const result = await send(...a);
      if (a[1].key === "Find") {
        r.update({ editing: true, editorBounds: frame().bounds });
        Object.assign(r.hit, {
          label: "Find",
          editable: true,
          findField: mode !== "wrong",
          valueMatches: mode !== "dirty",
          role: "AXTextField",
        });
      }
      return result;
    };
    const out = await r.run("查找舟");
    assert.equal(out.ok, mode === "find", mode);
    assert.deepEqual(
      r.sent.map((a) => a.key ?? a.text),
      mode === "find" ? ["Find", "舟"] : ["Find"],
    );
    assert.equal(r.history.length, 2);
  }
});
test("Tab order is advisory. Preflight all empty fields, verify every value, correct a misdirected tab without typing into it", async (t) => {
  for (const platform of ["darwin", "win32"] as const)
    for (const mode of [
      "direct",
      "wrongTab",
      "changed",
      "badRead",
      "protected",
      "filled",
      "unrequested",
    ]) {
      const fields = [
        { x: 100, y: 65, value: "松山" },
        { x: 290, y: 290, value: "晨风" },
      ];
      const r = rig(
        t,
        [
          d("fillFields", {
            fields,
            ...(mode === "direct"
              ? { finishOnMatch: true, intent: intent(), goals: ["Fill"] }
              : {}),
          }),
          d("done"),
        ],
        platform,
      );
      const origin = frame({
        windowBounds: frame().bounds,
        windowToken: "same",
      });
      const ps = fields.map((p) => screenPoint(origin, p)!);
      const boxes = ps.map((p) => ({ ...p, width: 45, height: 30 }));
      let index = 0;
      const written = ["", mode === "filled" ? "old" : ""];
      r.update({ ...origin, editing: true, editorBounds: boxes[0] });
      r.io.hit = async (_, a) => {
        const i = a.point ? ps.findIndex((p) => p.x === a.point!.x) : index;
        return {
          ...r.hit,
          role: "AXTextField",
          editable: true,
          protected: mode === "protected" && i === 1,
          fence: "field" + i,
          label: "Title" + i,
          valueMatches: written[i] === a.fieldCheck,
        };
      };
      const send = r.io.input;
      r.io.input = async (...a) => {
        const result = await send(...a);
        const action = a[1];
        if (action.kind === "type")
          written[index] = mode === "badRead" ? "error" : action.text!;
        if (action.key === "Tab") index = mode === "wrongTab" ? 2 : 1;
        if (action.kind === "click") index = 1;
        r.update({
          editing: index !== 2,
          editorBounds: boxes[index],
          windowToken: mode === "changed" ? "different" : "same",
          focus: platform === "win32" ? "caret" + index : origin.focus,
        });
        return result;
      };
      const out = await r.run(
        mode === "unrequested" ? "只填松山" : "把标题填成松山，代号填成晨风",
      );
      const ok = mode === "direct" || mode === "wrongTab";
      assert.equal(
        out.ok,
        ok,
        platform + " " + mode + " " + JSON.stringify(out),
      );
      if (ok) {
        assert.equal(r.history.length, mode === "direct" ? 1 : 2);
        assert.deepEqual(written, ["松山", "晨风"]);
        assert.deepEqual(
          r.sent.map((a) => a.key ?? a.kind),
          mode === "direct"
            ? ["type", "Tab", "type"]
            : ["type", "Tab", "click", "type"],
        );
      } else
        assert.equal(
          r.sent.length,
          mode === "changed" || mode === "badRead" ? 1 : 0,
          mode,
        );
    }
});

test("The same literal sequence works on unfamiliar panels without an app-specific route", async (t) => {
  for (const [request, sequence] of [
    ["输入 12847", "12847"],
    ["Enter 8÷4=", "8/4="],
    ["按下 0520", "0520"],
  ]) {
    const r = rig(t, [
      d("key", { key: "KeySequence", text: sequence }),
      d("done"),
    ]);
    r.update({ windowBounds: frame().bounds });
    r.hit.role = "ControlGroup";
    r.hit.buttonLabels = Array.from(sequence);
    assert.equal((await r.run(request)).ok, true, request);
    assert.deepEqual(
      r.sent.map((a) => a.text),
      [sequence],
    );
    assert.equal(r.aims.length, 0);
  }
  const r = rig(t, [
    d("key", { key: "KeySequence", text: "2+3=" }),
    click,
    d("done"),
  ]);
  r.update({ windowBounds: frame().bounds });
  r.hit.role = "ControlGroup";
  r.hit.buttonLabels = Array.from("2+3=");
  r.io.effect = () => false;
  assert.equal((await r.run("输入 2+3=")).ok, false);
  assert.deepEqual(
    r.sent.map((a) => a.text),
    ["2+3="],
  );
});
test("Delivery verification rejects instructions, missing evidence and unchanged screens", async (t) => {
  const packet = (s: unknown) => ({
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(s) }],
      },
    ],
  });
  const good = { kind: "done", delivery: "visible", text: "" };
  assert.equal(readDecision(packet(good), 200, true).delivery, "visible");
  for (const bad of [
    submit,
    { ...good, kind: "sendChat" },
    { ...good, x: 5 },
    { kind: "done", text: "" },
  ])
    assert.throws(() => readDecision(packet(bad), 200, true), VisualError);
  const r = draftRig(t, [
    d("type", { intent: sendIntent(), text: draftText, message: intended }),
    submit,
    d("done", { delivery: "visible" }),
    d("done", { delivery: "visible" }),
  ]);
  r.io.effect = (a) => a.jpeg === "snap0";
  const out = await r.run("输入问候并发送");
  assert.deepEqual(out, {
    ok: true,
    outcome: { kind: "answer", text: "还没确认发送结果，未重复发送。" },
  });
  assert.equal(r.sent.length, 2);
  assert.equal(r.history.at(-1)?.deliveryCheck?.retry, true);
});

test("Editing and navigation use named keys with no pointer travel. A protected field, negation or mouse request cancels the shortcut", async (t) => {
  const commands = [
    ["SelectAll", "全选"],
    ["Undo", "撤销"],
    ["Redo", "重做"],
    ["NewTab", "新建浏览器标签页"],
    ["NextTab", "切换下一个标签"],
    ["PreviousTab", "上一个标签"],
    ["Back", "浏览器后退"],
    ["Forward", "浏览器前进"],
    ["PageDown", "向下翻页"],
    ["PageUp", "向上翻页"],
    ["ShiftTab", "切换至上一个输入框"],
  ] as const;
  for (const platform of ["darwin", "win32"] as const) {
    for (const [key, text] of commands) {
      const r = rig(t, [d("key", { key }), d("done")], platform);
      const editing = ["SelectAll", "Undo", "Redo", "ShiftTab"].includes(key);
      r.update({ editing, windowBounds: frame().bounds });
      if (editing)
        Object.assign(r.hit, {
          label: "Title",
          role: platform === "darwin" ? "AXTextField" : "ControlType.Edit",
          editable: true,
        });
      assert.equal((await r.run(text)).ok, true, key);
      assert.deepEqual(r.sent, [{ kind: "key", key }]);
      assert.equal(r.aims.length, 0);
    }
    for (const text of [
      "不要撤销",
      "用鼠标点击撤销",
      "撤销密码输入",
      "怎么撤销？",
    ]) {
      const r = rig(
        t,
        [
          text === "撤销密码输入" || text === "用鼠标点击撤销"
            ? d("key", {
                key: "Undo",
                intent: intent("ordinary", {
                  pointerOnly: text === "用鼠标点击撤销",
                }),
              })
            : d("answer", { text: "没有操作" }),
          d("done"),
        ],
        platform,
      );
      r.update({ editing: true, windowBounds: frame().bounds });
      Object.assign(r.hit, {
        label: text.includes("密码") ? "密码" : "Title",
        role: "AXTextField",
        editable: true,
      });
      await r.run(text);
      assert.equal(r.sent.length, 0, text);
    }
  }
});

const windowFixture = {
  windowArea: { x: -1840, y: 310, width: 620, height: 415 },
  windowBounds: { x: -1840, y: 310, width: 620, height: 415 },
  workArea: { x: -2400, y: 120, width: 2400, height: 1510 },
  windowRef: "local:1234",
  aliases: ["云图"],
};
for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": direct window operations are scoped, observable and independent of Quit",
    async (t) => {
      for (const [request, op, anchor] of [
        ["关闭云图窗口", "closeWindow"],
        ["帮我把云图窗口关掉", "closeWindow"],
        ["关闭这个窗口，不要退出应用", "closeWindow"],
        ["Close the Example window", "closeWindow"],
        ["Minimize the active window", "minimizeWindow"],
        ["还原窗口", "restoreWindow"],
        ["最大化当前窗口", "maximizeWindow"],
        ["放大这个窗口", "resizeWindow"],
        ["帮我拖动云图的窗口", "moveWindow"],
        ["请把云图窗口往右拖一点", "moveWindow"],
        ["Move the active window to the left", "moveWindow", "left"],
        ["把窗口居中", "moveWindow", "center"],
        ["把窗口放到左下角", "moveWindow", "bottomLeft"],
      ] as const) {
        const r = rig(t, [windowDecision(op, anchor)], platform);
        r.update(windowFixture);
        Object.assign(r.hit, { role: "WindowControl", label: op });
        const send = r.io.input;
        r.io.input = async (...args) => ({
          ...(await send(...args)),
          verified: true,
        });
        const reply = await r.run(request);
        assert.deepEqual(
          reply,
          { ok: true, outcome: { kind: "done" } },
          request,
        );
        assert.equal(r.history.length, 1, request);
        assert.equal(r.sent.length, 1);
        const a = r.sent[0];
        assert.equal(a.kind, "window");
        assert.equal(a.windowOp, op);
        assert.equal(a.windowRef, windowFixture.windowRef);
        assert.equal(a.key, undefined);
        if (op === "moveWindow") {
          assert.ok(a.destination && a.point && a.end && a.origin);
          assert.deepEqual(
            [a.end.x - a.point.x, a.end.y - a.point.y],
            [a.destination.x - a.origin.x, a.destination.y - a.origin.y],
          );
          if (request.includes("右")) assert.ok(a.destination.x > a.origin.x);
          if (request.includes("left")) assert.ok(a.destination.x < a.origin.x);
          if (request.includes("左下"))
            assert.deepEqual([a.destination.x, a.destination.y], [-2400, 1215]);
        }
        if (op === "resizeWindow")
          assert.ok(
            a.destination && a.origin && a.destination.width > a.origin.width,
          );
      }
    },
  );
  test(
    platform +
      ": a window swap, ambiguous command or a negative instruction must never close a different window",
    async (t) => {
      for (const text of [
        "不要关闭这个窗口",
        "怎么关闭当前窗口？",
        "关闭其他应用的窗口",
        "关闭云图的标签页",
        "Do not close this window",
        "Close the browser tab",
      ]) {
        const r = rig(
          t,
          [
            d("closeWindow", { target: "Another application" }),
            d("answer", { text: "未执行" }),
          ],
          platform,
        );
        r.update(windowFixture);
        Object.assign(r.hit, { role: "WindowControl", label: "closeWindow" });
        await r.run(text);
        assert.equal(r.sent.length, 0, text);
      }
      const swap = rig(t, [windowDecision("moveWindow", "left")], platform);
      swap.update(windowFixture);
      Object.assign(swap.hit, { role: "WindowControl", label: "moveWindow" });
      swap.io.aim = async () => {
        swap.update({ windowRef: "replacement" });
        return true;
      };
      await swap.run("移动当前窗口");
      assert.equal(swap.sent.length, 0);
    },
  );
  test(
    platform +
      ": disappearance must be verified, and an inconclusive close never becomes a quit or retry",
    async (t) => {
      const r = rig(t, [windowDecision("closeWindow")], platform);
      r.update(windowFixture);
      Object.assign(r.hit, { role: "WindowControl", label: "closeWindow" });
      assert.deepEqual(await r.run("关闭云图窗口"), {
        ok: false,
        error: "windowClosePending",
      });
      assert.equal(r.history.length, 1);
      assert.equal(r.sent.length, 1);
    },
  );
  test(
    platform +
      ": a failed native lookup can inspect the menu before input; a late failure cannot replay",
    async (t) => {
      for (const mode of ["closed", "no-effect", "late"]) {
        const late = mode === "late";
        const r = rig(
          t,
          [
            windowDecision("closeWindow"),
            d("click", { x: 180, y: 160, target: "关闭窗口" }),
            d("done"),
          ],
          platform,
        );
        r.update(windowFixture);
        const hit = r.io.hit;
        const send = r.io.input;
        r.io.hit = async (f, a) => {
          if (a.kind !== "window")
            return {
              ...(await hit(f, a)),
              role: "AXMenuItem",
              label: "关闭窗口",
            };
          if (!late) throw new VisualError("noTarget", true);
          return {
            ...(await hit(f, a)),
            role: "WindowControl",
            label: "closeWindow",
          };
        };
        r.io.input = async (...args) => {
          const response = await send(...args);
          if (late) throw new VisualError("noTarget");
          r.update({
            windowRef: undefined,
            windowBounds: undefined,
            windowArea: undefined,
            application: "Desktop",
            focus: "other",
          });
          return response;
        };
        let reads = 0;
        r.io.windowClosed = async (ref) => {
          assert.equal(ref, windowFixture.windowRef);
          reads++;
          // One missing sample could just be a switching animation.
          return mode === "closed" || reads === 1;
        };
        const reply = await r.run("关闭云图窗口");
        assert.equal(r.sent.length, 1);
        assert.equal(r.sent[0].kind, late ? "window" : "click");
        assert.equal(reply.ok, mode === "closed");
        assert.equal(reads, late ? 0 : mode === "closed" ? 2 : 10);
        if (mode === "no-effect")
          assert.deepEqual(reply, { ok: false, error: "windowClosePending" });
        if (!late)
          assert.match(r.history[1].steps.join(" "), /File or Window menu/);
      }
    },
  );
  test(
    platform +
      ": list reordering binds both ends, rejects a changed row and cannot turn into an upload",
    async (t) => {
      for (const mode of ["stable", "moved", "upload", "unrelated"]) {
        const r = rig(
          t,
          [
            mode === "unrelated"
              ? d("answer", { text: "第一行内容" })
              : d("drag", {
                  x: 400,
                  y: 160,
                  x2: 400,
                  y2: 235,
                  target: "Row 1",
                }),
            d("done"),
          ],
          platform,
        );
        r.update(windowFixture);
        const row = platform === "darwin" ? "AXRow" : "ControlType.ListItem";
        let probes = 0;
        r.io.hit = async (_, action) =>
          action.kind === "move"
            ? {
                ...r.hit,
                role: row,
                label: mode === "upload" ? "Upload" : "Row 2",
                fence:
                  ++probes > 1 && mode === "moved" ? "replacement" : "second",
              }
            : { ...r.hit, role: row, label: "Row 1" };
        r.io.dragChanged = () => true;
        const result = await r.run(
          mode === "unrelated" ? "检查第一行的内容" : "把第一行拖到第二行下方",
        );
        assert.equal(r.sent.length, mode === "stable" ? 1 : 0, mode);
        if (mode === "stable") {
          assert.ok(result.ok);
          assert.ok(probes >= 2);
          assert.equal(r.sent[0].dropFence, "second");
        }
      }
    },
  );
  test(
    platform +
      ": drag receipt is scoped to the gesture, never an unrelated animation or an unsafe destination",
    async (t) => {
      for (const scenario of [
        "changed",
        "unchanged",
        "protected",
        "foreign",
        "native",
      ]) {
        const r = rig(
          t,
          [
            d("drag", { x: 400, y: 160, x2: 485, y2: 160, target: "level" }),
            d("done"),
          ],
          platform,
        );
        r.update(windowFixture);
        Object.assign(r.hit, { role: "AXSlider", label: "level" });
        const send = r.io.input,
          hit = r.io.hit;
        r.io.hit = async (f, a) => ({
          ...(await hit(f, a)),
          ...(a.kind === "move"
            ? scenario === "protected"
              ? { protected: true }
              : scenario === "foreign"
                ? { application: "Other" }
                : {}
            : {}),
        });
        r.io.input = async (...args) => ({
          ...(await send(...args)),
          verified: scenario === "native",
        });
        r.io.dragChanged = () => scenario === "changed";
        r.io.effect = () => true;
        const result = await r.run("向右拖动滑块");
        assert.equal(
          r.sent.length,
          ["protected", "foreign"].includes(scenario) ? 0 : 1,
        );
        assert.equal(
          result.ok,
          ["changed", "native"].includes(scenario),
          scenario,
        );
      }
    },
  );
}
test("Window identities and work areas remain local. Missing AX metadata is unknown, not proof of absence", () => {
  const ctx: Context = {
    locale: "zh-CN",
    text: "能看到窗口吗",
    recent: [],
    steps: [],
    recheck: false,
    platform: "darwin",
  };
  const p = (frame: DesktopFrame) =>
    JSON.stringify(decisionRequest({ ...ctx, frame }));
  assert.doesNotMatch(
    p(frame(windowFixture)),
    /local:1234|windowArea|workArea|-1840|云图/,
  );
  assert.doesNotMatch(p(frame()), /foregroundWindowVisible/);
});
test("A running background app is brought forward once before performing its window action", async (t) => {
  const r = rig(t, [
    d("activateApp", {
      target: "云图",
      intent: intent("open", { quote: "关闭云图窗口", application: "云图" }),
    }),
    windowDecision("closeWindow", null, "云图"),
  ]);
  r.io.resolve = async () => undefined;
  r.update({
    ...windowFixture,
    aliases: [],
    launchers: [
      { name: "云图", x: 210, y: 712, running: false },
      { name: "云图", x: 320, y: 712, running: true },
    ],
  });
  const send = r.io.input;
  r.io.hit = async (f, a) =>
    a.kind === "window"
      ? {
          ...r.hit,
          application: f.application,
          label: "closeWindow",
          role: "WindowControl",
        }
      : {
          ...r.hit,
          application: "Dock",
          role: "AXApplicationDockItem",
          launcher: true,
          label: "云图",
        };
  r.io.input = async (...args) => {
    const out = await send(...args);
    if (args[1].kind === "click") {
      assert.equal(args[1].requireRunning, true);
      r.update({ application: "云图", focus: "front", windowRef: "new:123" });
    }
    return { ...out, verified: args[1].kind === "window" };
  };
  assert.deepEqual(await r.run("关闭云图窗口"), {
    ok: true,
    outcome: { kind: "done" },
  });
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["click", "window"],
  );
  assert.equal(r.sent[1].windowRef, "new:123");
});

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": a routine request cannot silently turn into instructions for the person",
    async (t) => {
      for (const kind of ["ask", "answer"] as const) {
        const r = rig(
          t,
          [
            d(kind, {
              text: "Could you operate it?",
              goals: ["change the view"],
              checks: [],
            }),
            click,
            d("done", {
              checks: [{ goal: 1, evidence: "List view selected" }],
            }),
          ],
          platform,
        );
        const out = await r.run(
          kind === "ask" ? "切换成列表布局" : "switch to the list layout",
        );
        assert.deepEqual(out, { ok: true, outcome: { kind: "done" } });
        assert.equal(r.sent.length, 1);
        assert.equal(r.history.length, 3);
      }
      const help = rig(
        t,
        [d("answer", { text: "请你手动点击右侧的按钮。" })],
        platform,
      );
      assert.equal((await help.run("请告诉我怎么打开列表视图")).ok, true);
      assert.equal(help.sent.length, 0);
      const ask = rig(
        t,
        [d("ask", { text: "要输入哪几个数字？", target: "number" })],
        platform,
      );
      assert.deepEqual(await ask.run("输入数字"), {
        ok: true,
        outcome: { kind: "ask", text: "要输入哪几个数字？" },
      });
    },
  );
  test(
    platform +
      ": a navigation target is judged by the real menu item, not by the model's description of the final goal",
    async (t) => {
      const menu =
        platform === "darwin" ? "AXMenuItem" : "ControlType.MenuItem";
      for (const label of [
        "选项",
        "View",
        "删除文件",
        "Remove Account",
        "Sign Out",
        "删除全部",
      ]) {
        const safe = ["选项", "View"].includes(label);
        const r = rig(
          t,
          [
            { ...click, target: safe ? "查看移除快捷方式的选项" : "View" },
            d("done"),
          ],
          platform,
        );
        Object.assign(r.hit, { label, role: menu });
        const out = await r.run("展开选项");
        assert.equal(
          out.ok ? out.outcome?.kind : out.error,
          safe ? "done" : "noTarget",
          label,
        );
        assert.equal(r.sent.length, Number(safe));
      }
    },
  );
  test(
    platform +
      ": opening the context menu is not completion of a follow-up goal",
    async (t) => {
      const open = { ...click, kind: "rightClick" } as Decision;
      const r = rig(
        t,
        [
          { ...open, goals: ["open", "view"] },
          d("done"),
          click,
          d("done", {
            checks: [
              { goal: 1, evidence: "View menu opened" },
              { goal: 2, evidence: "List view is active" },
            ],
          }),
        ],
        platform,
      );
      assert.deepEqual(await r.run("打开右键菜单，然后切换成列表视图"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.deepEqual(
        r.sent.map((x) => x.kind),
        ["rightClick", "click"],
      );
      const justMenu = rig(t, [open, d("done")], platform);
      assert.deepEqual(await justMenu.run("打开右键菜单"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.equal(justMenu.history.length, 2);
    },
  );
  test(
    platform +
      ": a failed presentation request keeps the conversation live and a genuinely protected action stays protected",
    async (t) => {
      for (const [request, target] of [
        ["移除任务栏快捷方式", "unavailable"],
        ["更改设置，调整窗口布局", "unavailable"],
        ["卸载程序并从程序坞移除", "protected"],
        ["删除文件", "protected"],
      ] as const) {
        const r = rig(
          t,
          [d("handoff", { target }), d("handoff", { target })],
          platform,
        );
        const out = await r.run(request);
        if (target === "protected")
          assert.ok(out.ok && out.outcome?.kind === "handoff");
        else assert.deepEqual(out, { ok: false, error: "noTarget" });
        assert.equal(r.history.length, 2);
        assert.equal(r.sent.length, 0);
      }
    },
  );
}

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": an early done on an unfamiliar multi-step task gets a fresh assessment without replaying the first click",
    async (t) => {
      const first = {
        ...click,
        goals: ["切换到时间线", "按月份查看"],
        target: "Timeline",
      };
      const second = { ...click, x: 691, target: "Month" };
      const proof = {
        checks: [
          { goal: 1, evidence: "Selected timeline" },
          { goal: 2, evidence: "Monthly view active" },
        ],
      };
      const r = rig(t, [first, d("done"), second, d("done", proof)], platform);
      const request = "切换到时间线，然后按月份查看";
      const result = await r.run(request);
      assert.deepEqual(result, { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(r.history[2].orderedOutcomes, [
        "切换到时间线",
        "按月份查看",
      ]);
      assert.deepEqual(
        r.sent.map((x) => x.point),
        [screenPoint(frame(), first), screenPoint(frame(), second)],
      );
      assert.equal(r.history.length, 4);
      const combined = rig(
        t,
        [
          first,
          d("done"),
          d("done", {
            checks: [
              { goal: 1, evidence: "Report selected" },
              { goal: 2, evidence: "Report preview visible" },
            ],
          }),
        ],
        platform,
      );
      assert.deepEqual(
        await combined.run("Pick the report and then display it"),
        { ok: true, outcome: { kind: "done" } },
      );
      assert.equal(combined.sent.length, 1);
      assert.equal(combined.history.length, 3);
    },
  );
  test(
    platform +
      ": changing a view never authorizes deleting content, clearing history or resetting an account",
    async (t) => {
      for (const [label, navigation] of [
        ["退出全屏幕", true],
        ["Exit Full Screen", true],
        ["Reset Zoom", true],
        ["清空筛选条件", true],
        ["清空搜索历史", false],
        ["退出账号", false],
        ["Reset Password", false],
        ["清空筛选条件并删除数据", false],
      ] as const) {
        const r = rig(t, [{ ...click, target: label }, d("done")], platform);
        Object.assign(r.hit, {
          role: platform === "darwin" ? "AXMenuItem" : "ControlType.MenuItem",
          label,
        });
        const out = await r.run(label);
        assert.equal(
          out.ok ? out.outcome?.kind : out.error,
          navigation
            ? "done"
            : label === "退出账号"
              ? "closePending"
              : "noTarget",
          label,
        );
        assert.equal(r.sent.length, Number(navigation));
      }
    },
  );
}

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": self-correction replaces the failed query. A search result doesn't need the launcher's identity",
    async (t) => {
      const selected = { name: "珊瑚稿纸", x: 202, y: 114 };
      const r = rig(
        t,
        [
          d("search", { text: "珊瑚草纸" }),
          d("search", { text: selected.name }),
          d("doubleClick", { ...selected, target: selected.name }),
          d("done"),
        ],
        platform,
      );
      const prior = r.io.input;
      r.io.input = async (f, a, h) => {
        const out = await prior(f, a, h);
        if (a.kind === "search") {
          r.update({
            search: true,
            application: "Search",
            focus: "search",
            selectedApp: a.replaceSearch ? selected : undefined,
            launchers: a.replaceSearch
              ? [{ ...selected, dockRef: "icon", x: 51, y: 624 }]
              : [],
          });
          Object.assign(r.hit, {
            application: "Search",
            search: true,
            launcher: !!a.replaceSearch,
            label: selected.name,
          });
        } else
          r.update({
            application: selected.name,
            focus: "actual",
            search: false,
            selectedApp: undefined,
          });
        return out;
      };
      const result = await r.run("随便打开一个文本编辑器");
      assert.deepEqual(result, { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(
        r.sent.map((a) => [a.kind, a.replaceSearch ?? false]),
        [
          ["search", false],
          ["search", true],
          ["doubleClick", false],
        ],
      );
      assert.equal(r.sent[2].selectedLaunch, selected.name);
    },
  );
  test(platform + ": do not replace an unrelated live search", async (t) => {
    const r = rig(
      t,
      [d("search", { text: "Ruler" }), d("search", { text: "Ruler" })],
      platform,
    );
    r.update({ search: true, focus: "user search" });
    const res = await r.run("打开一款绘图工具");
    assert.equal(res.ok, false);
    assert.equal(r.sent.length, 0);
  });
  for (const audience of ["direct", "group"] as const) {
    test(
      platform +
        " " +
        audience +
        ": compose in the already focused field, verify the same destination and submit once",
      async (t) => {
        const message = { recipient: "设计研究", audience, goal: 1 };
        const r = draftRig(
          t,
          [
            d("composeChat", {
              intent: sendIntent(),
              x: 360,
              y: 404,
              text: draftText,
              target: "正文",
              message,
            }),
            { ...submit, message },
            d("wait", { delivery: "pending" }),
            d("done", { delivery: "visible" }),
          ],
          platform,
        );
        const bounds = frame().bounds;
        r.update({
          windowBounds: bounds,
          windowRef: "active",
          editorBounds: bounds,
        });
        const result = await r.run("在当前对话里发送一条问候");
        assert.deepEqual(result, { ok: true, outcome: { kind: "done" } });
        assert.deepEqual(
          r.sent.map((a) => a.kind),
          ["type", "click"],
        );
        assert.equal(r.sent[1].expectedDraft, draftText);
      },
    );
  }
  test(
    platform +
      ": target, audience, permission or draft change invalidates a pending submission",
    async (t) => {
      const message = {
        recipient: "研究组",
        audience: "group",
        goal: null,
      } as const;
      for (const which of [
        "recipient",
        "audience",
        "permission",
        "text",
        "focus",
      ]) {
        const r = draftRig(
          t,
          [
            d("type", {
              text: draftText,
              message,
              intent: which === "permission" ? intent() : sendIntent(),
            }),
            {
              ...submit,
              message:
                which === "recipient"
                  ? { ...message, recipient: "研究组 B" }
                  : which === "audience"
                    ? { ...message, audience: "direct" }
                    : message,
            },
          ],
          platform,
        );
        const input = r.io.input;
        r.io.input = async (...a) => {
          const out = await input(...a);
          if (which === "text") r.hit.matchesDraft = false;
          if (which === "focus") r.update({ focus: "other", editing: false });
          return out;
        };
        const result = await r.run(
          which === "permission" ? "只写草稿，不要发送" : "发送一句问候",
        );
        assert.equal(result.ok, false, which);
        assert.deepEqual(
          r.sent.map((a) => a.kind),
          ["type"],
          which,
        );
      }
    },
  );
  test(
    platform +
      ": move over an observed parent before changing the state of a particular shortcut",
    async (t) => {
      const icon = { name: "雨燕", x: 35, y: 44, dockRef: "id1" };
      const branch = {
        label: "More",
        x: 77,
        y: 155,
        submenu: true,
        path: [],
        owner: icon.name,
      };
      const child = {
        label: "Keep in Dock",
        x: 150,
        y: 167,
        submenu: false,
        path: [branch.label],
        owner: icon.name,
        checked: true,
      };
      const r = rig(
        t,
        [
          d("rightClick", { ...icon, target: icon.name }),
          d("move", { ...branch, target: branch.label }),
          d("click", {
            ...child,
            target: child.label,
            intent: intent("shortcut", {
              pinned: false,
              application: "雨燕",
              quote: "取消固定",
            }),
            desiredState: false,
          }),
          d("done"),
        ],
        platform,
      );
      r.update({ launchers: [icon] });
      Object.assign(r.hit, {
        label: icon.name,
        launcher: true,
        ownerRef: icon.dockRef,
        application: "Shell",
      });
      const prior = r.io.input;
      r.io.input = async (f, a, h) => {
        const out = await prior(f, a, h);
        const row =
          a.kind === "rightClick"
            ? branch
            : a.kind === "move"
              ? child
              : undefined;
        if (row) {
          r.update({ menu: [row] });
          Object.assign(r.hit, {
            launcher: false,
            label: row.label,
            dockOwner: icon.name,
            role: platform === "darwin" ? "AXMenuItem" : "ControlType.MenuItem",
            submenu: row.submenu,
            menuPath: row.path,
            checked: "checked" in row ? row.checked : undefined,
          });
        } else r.update({ menu: undefined });
        return out;
      };
      const result = await r.run("取消固定任务栏上的雨燕");
      assert.deepEqual(result, { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["rightClick", "move", "click"],
      );
      assert.equal(r.sent[2].dockOwner, icon.name);
    },
  );
}

test("AX becomes editable after a click with no reported field rectangle. Reordered JSON must not change identity", async (t) => {
  const r = rig(t, [field, d("done")]);
  const { x, y, width, height } = frame().bounds;
  r.update({ windowBounds: { x, y, width, height }, windowRef: "document" });
  Object.assign(r.hit, {
    role: "AXGroup",
    visual: true,
    label: "",
    editable: false,
  });
  const send = r.io.input;
  r.io.input = async (f, a, h) => {
    const result = await send(f, a, h);
    if (a.kind === "click") {
      r.update({
        editing: true,
        editorBounds: undefined,
        windowBounds: { height, width, x, y },
        bounds: { width, height, y, x },
      });
      Object.assign(r.hit, {
        role: "AXTextArea",
        visual: false,
        editable: true,
      });
    }
    return result;
  };
  assert.deepEqual(await r.run("填入明天"), {
    ok: true,
    outcome: { kind: "done" },
  });
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["click", "type"],
  );
  assert.deepEqual(r.sent[1].editorPoint, screenPoint(frame(), field));
});
test("A replacement or displaced editor cannot reuse an earlier anchor", async (t) => {
  for (const option of [
    { windowRef: "other" },
    { windowBounds: { ...frame().bounds, x: 25 } },
    { held: true },
  ]) {
    const r = rig(t, [field, d("done")]);
    r.update({ windowBounds: frame().bounds, windowRef: "doc" });
    Object.assign(r.hit, {
      role: "AXGroup",
      visual: true,
      label: "",
      editable: false,
    });
    const send = r.io.input;
    r.io.input = async (f, a, h) => {
      const out = await send(f, a, h);
      if (a.kind === "click") r.update({ editing: true, ...option });
      return out;
    };
    const result = await r.run("填入明天");
    assert.deepEqual(
      r.sent.map((a) => a.kind),
      ["click"],
    );
    assert.equal(result.ok, false);
  }
});
test("A dispatch with no verified composition cannot complete an explicit send by claiming done", async (t) => {
  const r = draftRig(t, [
    d("type", { intent: sendIntent(), text: draftText, message: intended }),
    d("done"),
    d("done"),
  ]);
  r.io.effect = () => false;
  assert.equal((await r.run("发送一句问候")).ok, false);
  assert.deepEqual(
    r.sent.map((a) => a.kind),
    ["type"],
  );
});

test("The destination cannot move to a different window while aiming or while checking the receipt", async (t) => {
  for (const when of ["aim", "after"]) {
    const r = draftRig(t, [
      d("type", {
        intent: sendIntent("发"),
        text: draftText,
        message: intended,
      }),
      submit,
      d("done", { delivery: "visible" }),
    ]);
    r.update({ windowRef: "one" });
    const aim = r.io.aim;
    const input = r.io.input;
    r.io.aim = async (...a) => {
      if (when === "aim") r.update({ windowRef: "other" });
      return aim(...a);
    };
    r.io.input = async (...a) => {
      const res = await input(...a);
      if (when === "after" && a[1].kind === "click")
        r.update({ windowRef: "other" });
      return res;
    };
    assert.equal((await r.run("发一句问候给当前联系人")).ok, false);
    assert.deepEqual(
      r.sent.map((a) => a.kind),
      when === "aim" ? ["type"] : ["type", "click"],
    );
  }
});
test("An explicit delivery request can survive one clarification but not a changed instruction", async (t) => {
  for (const proceed of [true, false]) {
    const m = { recipient: "约稿组", audience: "group", goal: null } as const;
    const r = draftRig(t, [
      d("ask", { text: "要写什么？", target: "content" }),
      d("type", {
        text: draftText,
        message: m,
        intent: proceed
          ? sendIntent("发送", { relation: "continue" })
          : intent("ordinary", { relation: "correct" }),
      }),
      { ...submit, message: m },
      d("done", { delivery: "visible" }),
    ]);
    const initial = await r.run("给当前群聊发送一条消息");
    assert.ok(initial.ok && initial.outcome?.kind === "ask");
    const result = await r.run(proceed ? "就写一句问候" : "只写草稿，不要发");
    assert.equal(result.ok, proceed);
    assert.deepEqual(
      r.sent.map((a) => a.kind),
      proceed ? ["type", "click"] : ["type"],
    );
    if (proceed)
      assert.equal(r.history.at(-1)?.deliveryCheck?.recipient, m.recipient);
  }
});

test("A quoted message is kept intact in both languages, independent of its verbs", () => {
  for (const text of [
    "输入“请发给他，然后关闭”，先别发送",
    'Type "send it", do not send',
    "先写一下我发出去的消息",
  ]) {
    const q = decisionRequest({
      platform: "darwin",
      locale: "en",
      text,
      steps: [],
      recent: [],
      recheck: false,
    });
    assert.equal(
      JSON.parse(q.input[0].content[0].text!).latestUserRequest,
      text,
    );
  }
});

const group = { recipient: "讨论组", audience: "group", goal: null } as const;
const composition = d("composeChat", {
  message: group,
  target: "消息",
  x: 155,
  y: 144,
  text: "下午见",
});
const post = d("sendChat", {
  message: group,
  x: 333,
  y: 412,
  target: "发送",
  text: composition.text,
});
const visible = d("done", { delivery: "visible" });
function pixelChat(
  t: import("node:test").TestContext,
  plan: Decision[],
  platform: Context["platform"],
) {
  const r = rig(t, plan, platform);
  r.update({ windowBounds: frame().bounds, windowRef: "host:81" });
  r.io.editorChanged = (a, b) => a.jpeg !== b.jpeg;
  r.io.hit = async (_, a) => ({
    ...r.hit,
    label: a.expectedDraft ? "发送" : "",
    visual: !a.expectedDraft,
    role: a.expectedDraft ? "AXButton" : "AXGroup",
    editable: a.kind === "type" && !!a.editorPoint,
    matchesDraft: !!a.expectedDraft && a.verifiedPixels === true,
  });
  return r;
}

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      " voice follow-up can send a verified draft across silence or an interrupted observation",
    async (t) => {
      for (const mode of ["separate", "interrupt", "early", "text"]) {
        const split = mode === "interrupt" || mode === "early";
        const r = pixelChat(
          t,
          [
            {
              ...composition,
              intent: split
                ? sendIntent("发送", { body: "literal" })
                : intent("ordinary", { body: "literal" }),
            },
            ...(split ? [] : [d("done")]),
            {
              ...post,
              intent: followUp(mode === "interrupt" ? "发送" : "可以发了"),
            },
            visible,
          ],
          platform,
        );
        const orig = r.io.plan;
        const input = r.io.input;
        r.io.input = async (...args) => {
          const result = await input(...args);
          if (mode === "early" && args[1].kind === "type")
            setImmediate(() => r.agent.cancel("first", true));
          return result;
        };
        r.io.plan = async (c, sig) => {
          if (
            mode === "interrupt" &&
            r.sent.length === 2 &&
            c.text.includes("下午见")
          ) {
            r.agent.cancel("first", true);
            return d("done");
          }
          return orig(c, sig);
        };
        const a = await r.agent.run(
          "first",
          split ? "给这个群发送‘下午见’" : "给这个群写‘下午见’，先别发",
          false,
          mode !== "text",
        );
        assert.equal(a.ok, !split, mode);
        const b = await r.agent.run(
          "next",
          mode === "interrupt" ? "发送" : "可以发了",
          false,
          mode !== "text",
        );
        assert.deepEqual(b, { ok: true, outcome: { kind: "done" } }, mode);
        assert.deepEqual(
          r.sent.map((a) => a.kind),
          ["click", "type", "click"],
          mode,
        );
        assert.equal(r.sent[2].expectedDraft, composition.text);
        assert.equal(r.history.at(-2)?.draftReady, true);
      }
    },
  );
  test(
    platform +
      " draft continuation invalidates stale context or intent before submission",
    async (t) => {
      for (const changed of [
        "screen",
        "person",
        "audience",
        "text",
        "app",
        "window",
        "physical",
        "unrelated",
        "stop",
        "pause",
        "negative",
        "quoted",
        "expiry",
        "recheck",
        "question",
        "changedMessage",
      ]) {
        const proposal =
          changed === "person"
            ? { ...post, message: { ...group, recipient: "其他群" } }
            : changed === "audience"
              ? { ...post, message: { ...group, audience: "direct" as const } }
              : changed === "text"
                ? { ...post, text: "其他文字" }
                : post;
        const r = pixelChat(
          t,
          [
            composition,
            d("done"),
            ...(changed === "unrelated" ? [d("answer", { text: "好" })] : []),
            proposal,
            visible,
          ],
          platform,
        );
        await r.run("输入一句话");
        if (changed === "screen") r.update({ jpeg: "new typing" });
        if (changed === "window") r.update({ windowRef: "host:82" });
        if (changed === "app") r.update({ application: "Different" });
        if (changed === "physical") r.update({ stamp: "user2" });
        if (changed === "unrelated") await r.run("现在几点了");
        if (changed === "stop") r.agent.cancel();
        if (changed === "pause") {
          r.agent.pause(true);
          r.agent.pause(false);
        }
        const now = Date.now;
        try {
          if (changed === "expiry") Date.now = () => now() + 70000;
          await r.run(
            changed === "negative"
              ? "先别发了"
              : changed === "quoted"
                ? "写‘现在发’"
                : changed === "question"
                  ? "可以发了吗？"
                  : changed === "changedMessage"
                    ? "改成明天见再发送"
                    : "发送",
            changed === "recheck",
          );
          assert.deepEqual(
            r.sent.map((a) => a.kind),
            ["click", "type"],
            changed,
          );
        } finally {
          Date.now = now;
        }
      }
    },
  );
  test(
    platform +
      " submission in flight is consumed before a cancellation and cannot be replayed",
    async (t) => {
      const r = draftRig(
        t,
        [
          d("type", {
            text: composition.text,
            message: group,
            intent: sendIntent("发个消息"),
          }),
          post,
          { ...post, intent: followUp() },
          post,
          visible,
        ],
        platform,
      );
      const input = r.io.input;
      r.io.input = async (...args) => {
        const out = await input(...args);
        if (args[1].expectedDraft) r.agent.cancel("a", true);
        return out;
      };
      await r.agent.run("a", "给群里发个消息");
      const decisions = r.history.length;
      assert.deepEqual(await r.agent.run("b", "发送"), {
        ok: false,
        error: "uncertain",
      });
      assert.equal(r.history.length, decisions + 1);
      assert.equal(r.sent.filter((a) => a.expectedDraft).length, 1);
    },
  );
  test(
    platform +
      " window placement does not spend a planner turn per menu or split voice phrase",
    async (t) => {
      for (const [words, edge] of [
        ["把云图挪到右边", "right"],
        ["把这个窗口，往左挪一点", "step"],
        ["把这个窗口放在屏幕右半边", "right"],
        ["把窗口拖到右侧去", "right"],
        ["窗口靠左放", "left"],
        ["移一下当前窗口到右边", "right"],
        ["move this window a little to the left", "step"],
        ["move Example to the right side of the screen", "right"],
      ]) {
        const r = rig(
          t,
          [
            edge === "step"
              ? { ...windowDecision("moveWindow"), x2: 300 }
              : windowDecision("moveWindow", edge as "left" | "right"),
          ],
          platform,
        );
        r.update(windowFixture);
        Object.assign(r.hit, { role: "WindowControl", label: "moveWindow" });
        const apply = r.io.input;
        r.io.input = async (...args) => ({
          ...(await apply(...args)),
          verified: true,
        });
        const result = await r.agent.run("placement", words, false, true);
        assert.deepEqual(
          result,
          { ok: true, outcome: { kind: "done" } },
          words,
        );
        assert.equal(r.history.length, 1, words);
        assert.equal(r.sent.length, 1, words);
        const x = r.sent[0].destination!.x;
        if (edge === "step")
          assert.ok(
            x < windowFixture.windowArea.x && x > windowFixture.workArea.x,
            words,
          );
        else assert.equal(x, edge === "right" ? -620 : -2400, words);
      }
      for (const words of [
        "把这个文件拖到右边",
        "把窗口里的图片移到左边",
        "把别的应用移到屏幕右边",
        "把这个窗口往左移然后关闭",
        "把这段文字往右移",
        "别移动窗口",
        "帮我看看窗口怎么拖到左边",
        "move the selected text to the right",
        "把云图发到右边",
        "拖到右边",
        "把其他窗口挪到右边",
      ]) {
        const r = rig(t, [d("ask", { text: "哪个？" })], platform);
        r.update(windowFixture);
        await r.run(words);
        assert.equal(r.history.length, 1, words);
        assert.equal(r.sent.length, 0, words);
      }
    },
  );
}

test("A partial speech fragment before a complete send never exposes a draft to an unrelated action", async (t) => {
  for (const fragment of ["可以", "停下", "先别发"]) {
    const r = pixelChat(
      t,
      [
        composition,
        d("done"),
        { ...post, intent: followUp("可以发了") },
        visible,
      ],
      "darwin",
    );
    await r.run("写给讨论组，先别发");
    const plan = r.io.plan;
    r.io.plan = async (c, s) => {
      if (c.text === fragment) {
        assert.equal(c.draftFromEarlierTurn, true);
        if (fragment !== "可以")
          return d("done", {
            intent: intent("ordinary", { relation: "stop" }),
          });
        r.agent.cancel("fragment", true);
        return d("done");
      }
      return plan(c, s);
    };
    await r.agent.run("fragment", fragment, false, true);
    const result = await r.agent.run("complete", "可以发了", false, true);
    assert.equal(result.ok, fragment === "可以", fragment);
    assert.equal(
      r.sent.filter((a) => a.expectedDraft).length,
      fragment === "可以" ? 1 : 0,
    );
  }
});
test("A replaced conversation cannot be rewritten by a follow-up to the old draft", async (t) => {
  const r = pixelChat(
    t,
    [
      composition,
      d("done"),
      { ...post, intent: followUp("发吧") },
      post,
      visible,
    ],
    "win32",
  );
  await r.run("先写给讨论组");
  r.update({ windowRef: "different" });
  const n = r.history.length;
  assert.deepEqual(await r.run("发吧"), {
    ok: false,
    error: "unverifiedDraft",
  });
  assert.equal(r.history.length, n + 1);
  assert.deepEqual(
    r.sent.map((x) => x.kind),
    ["click", "type"],
  );
});

test("Window commands bind the two requested outcomes to one observed application", async (t) => {
  for (const initial of ["front", "background", "closed"]) {
    const r = rig(t, [
      ...(initial === "front"
        ? []
        : [{ ...openDecision("文稿", "打开"), goals: ["launch", "move"] }]),
      {
        ...windowDecision("moveWindow", "right", "文稿"),
        goals: ["launch", "move"],
        checks: [{ goal: 1, evidence: "The named document app is in front" }],
      },
      d("done", { checks: [{ goal: 2, evidence: "Window at right edge" }] }),
    ]);
    r.io.resolve = async () => undefined;
    r.update({
      ...windowFixture,
      aliases: initial === "front" ? ["文稿"] : [],
      launchers: [
        { name: "文稿", x: 210, y: 712, running: initial !== "closed" },
      ],
    });
    const real = r.io.input;
    r.io.hit = async (f, a) =>
      a.kind === "window"
        ? {
            ...r.hit,
            application: f.application,
            label: "moveWindow",
            role: "WindowControl",
          }
        : {
            ...r.hit,
            application: "Dock",
            role: "AXApplicationDockItem",
            launcher: true,
            label: "文稿",
          };
    r.io.input = async (...args) => {
      const out = await real(...args);
      if (args[1].kind === "click")
        r.update({ application: "文稿", focus: "new", windowRef: "live:2" });
      return { ...out, verified: args[1].kind === "window" };
    };
    assert.deepEqual(
      await r.run("打开文稿，然后把窗口挪到最右边"),
      { ok: true, outcome: { kind: "done" } },
      initial,
    );
    assert.equal(r.history.length, initial === "front" ? 2 : 3);
    assert.equal(
      r.sent.at(-1)?.windowRef,
      initial === "front" ? windowFixture.windowRef : "live:2",
    );
    assert.equal(r.sent.at(-1)?.destination?.x, -620);
    assert.deepEqual(
      r.sent.map((x) => x.kind),
      initial === "front" ? ["window"] : ["click", "window"],
    );
  }
  for (const request of [
    "打开文稿然后把云图窗口挪到右边",
    "打开别的应用然后把窗口移到右边",
    "打开云图然后移动窗口然后打开菜单",
    "不要打开云图然后移动窗口",
    "打开云图然后关闭窗口",
  ]) {
    const r = rig(t, [d("ask", { text: "需要操作哪个窗口？" })]);
    r.update(windowFixture);
    const result = await r.run(request);
    assert.ok(result.ok && result.outcome?.kind === "ask", request);
    assert.equal(r.sent.length, 0, request);
  }
});
test("Move already at the requested edge verifies the live window without menu or input", async (t) => {
  for (const changed of [false, true]) {
    const r = rig(t, [windowDecision("moveWindow", "right")]);
    const placed = { ...windowFixture.windowArea, x: -620 };
    r.update({ ...windowFixture, windowArea: placed, windowBounds: placed });
    const read = r.io.capture;
    let n = 0;
    r.io.capture = async (...args) => {
      if (++n === 2 && changed) r.update(windowFixture);
      return read(...args);
    };
    const result = await r.run("把窗口放到最右边");
    assert.equal(result.ok, !changed);
    assert.equal(r.history.length, 1);
    assert.equal(r.sent.length, 0);
    assert.equal(n, 2);
  }
});

test("A missed send coordinate gets one new observation without handing the task back to the speaker", async (t) => {
  for (const shifted of [false, true]) {
    const corrected = { ...post, x: post.x! + 40 };
    const r = draftRig(t, [
      d("type", {
        intent: sendIntent("发"),
        text: composition.text,
        message: group,
      }),
      post,
      corrected,
      visible,
    ]);
    const hit = r.io.hit;
    r.io.hit = async (f, a) => {
      const original = await hit(f, a);
      if (!a.expectedDraft) return original;
      const wrong = !shifted || a.point?.x === screenPoint(f, post)?.x;
      return { ...original, label: wrong ? "附件" : "发送(S)" };
    };
    const result = await r.run("发条消息到当前群");
    assert.equal(r.history[2]?.requireSendButton, true);
    assert.deepEqual(r.history[2]?.missedSend, { x: post.x, y: post.y });
    assert.deepEqual(
      result,
      shifted
        ? { ok: true, outcome: { kind: "done" } }
        : { ok: false, error: "unverifiedDraft" },
    );
    assert.equal(r.sent.filter((a) => a.expectedDraft).length, shifted ? 1 : 0);
  }
});

test("A reply identifying an existing destination can resume only the verified draft for that recipient", async (t) => {
  for (const same of [true, false]) {
    const reply = same ? group.recipient : "另一个群";
    const r = pixelChat(
      t,
      [
        { ...composition, intent: sendIntent("发一条") },
        d("ask", { target: "recipient", text: "发给哪个群？" }),
        {
          ...post,
          intent: followUp("发一条"),
          message: { ...group, recipient: reply },
        },
        visible,
      ],
      "darwin",
    );
    const ask = await r.run("给当前群发一条问候");
    assert.ok(ask.ok && ask.outcome?.kind === "ask");
    const result = await r.run(reply);
    assert.equal(r.history[2].draftReady, true);
    assert.equal(result.ok, same);
    assert.equal(r.sent.filter((x) => x.kind === "type").length, 1);
    assert.equal(r.sent.filter((x) => x.expectedDraft).length, same ? 1 : 0);
  }
});

test("Only user utterances can establish a literal. An occurrence inside the dictation cannot attest a separate effect", () => {
  const c: Context = {
    text: "出的消息",
    locale: "zh-CN",
    recheck: false,
    platform: "darwin",
    steps: [],
    recent: [],
    pending: {
      request: "写入我是觉醒，",
      question: "发送？",
      replies: ["这是我发"],
      progress: [],
    },
  };
  const proposal = d("composeChat", {
    text: "我是觉醒，这是我发出的消息",
    message: intended,
    intent: intent("send", {
      relation: "continue",
      quote: "发出",
      body: "literal",
    }),
  });
  assert.equal(grounded(c, proposal), false);
  assert.equal(
    grounded(c, {
      ...proposal,
      intent: intent("send", {
        relation: "continue",
        quote: "发送",
        body: "literal",
      }),
    }),
    false,
  );
  c.text += "，然后发出";
  assert.equal(grounded(c, proposal), true);
  assert.equal(grounded(c, { ...proposal, text: "随意修改的消息" }), false);
  assert.equal(
    grounded(c, {
      ...proposal,
      intent: intent("send", {
        relation: "new",
        quote: "发出",
        body: "literal",
      }),
    }),
    false,
  );
  assert.equal(
    grounded(
      { ...c, text: "输入请取消发送" },
      {
        ...proposal,
        text: "请取消发送",
        intent: intent("send", {
          relation: "new",
          quote: "发送",
          body: "literal",
        }),
      },
    ),
    false,
  );
});
test("The planner, not a phrase in the user text, chooses the operation even on a direct native match", async (t) => {
  const r = rig(t, [
    d("answer", { intent: intent(), text: "这是一段正文。" }),
    d("done", { intent: intent("ordinary", { relation: "stop" }) }),
  ]);
  r.update({
    application: "Example",
    launchers: [{ name: "Example", x: 100, y: 100, running: true }],
  });
  for (const text of ["退出 Example", "Stop"]) await r.run(text);
  assert.deepEqual(
    r.history.map((c) => c.text),
    ["退出 Example", "Stop"],
  );
  assert.deepEqual(r.sent, []);
});
test("A failed observation keeps the actual user turn available to the next planner without replay", async (t) => {
  const r = rig(t, [
    d("answer", {
      text: "好的",
      intent: intent("ordinary", { relation: "correct" }),
    }),
  ]);
  const plan = r.io.plan;
  r.io.plan = async () => {
    throw new VisualError("timeout");
  };
  assert.equal((await r.run("上一条请求")).ok, false);
  r.io.plan = plan;
  await r.run("更正");
  assert.match(JSON.stringify(r.history[0].recent), /上一条请求/);
  assert.deepEqual(r.sent, []);
});

test("A planned search stays a search even if there is an identical visible launcher", () => {
  const f = frame({ launchers: [{ name: "Paper", x: 90, y: 100 }] });
  assert.deepEqual(
    visualInput(
      f,
      d("search", {
        text: "Paper",
        target: "Paper",
        intent: intent("open", { application: "Paper", quote: "look up" }),
      }),
    ),
    { kind: "search", text: "Paper" },
  );
});
test("A new window is a new decision point. A matching welcome button alone cannot cause an extra click", async (t) => {
  const r = rig(t, [
    openDecision("River", "Open"),
    d("done", { intent: intent() }),
  ]);
  r.update({ launchers: [{ name: "River", x: 35, y: 620, running: true }] });
  Object.assign(r.hit, { application: "Dock", label: "River", launcher: true });
  const dispatch = r.io.input;
  r.io.input = async (...a) => {
    const result = await dispatch(...a);
    r.update({
      application: "River",
      windowBounds: frame().bounds,
      focus: "window",
    });
    Object.assign(r.hit, {
      application: "River",
      label: "Enter River",
      role: "AXButton",
      launcher: false,
    });
    return result;
  };
  r.io.resolve = async (_, q) =>
    q.kind === "entry" ? { label: "Enter River", x: -2000, y: 822 } : undefined;
  const result = await r.run("Open River and stay on the welcome screen");
  assert.deepEqual(
    r.history.map((c) => c.frame?.application),
    ["Example", "River"],
  );
  assert.equal(r.sent.length, 1);
  assert.equal(result.ok, true);
});

test("No command, literal or exact app name can take an input path before a model decision", async (t) => {
  for (const platform of ["darwin", "win32"] as const) {
    const r = rig(
      t,
      utteranceCases.map(() =>
        d("answer", { intent: intent(), text: "reply" }),
      ),
      platform,
    );
    for (const { name, text } of utteranceCases) {
      r.update({
        application: name,
        launchers: [{ name, x: 100, y: 120, running: true }],
      });
      const out = await r.run(text);
      assert.deepEqual(out, {
        ok: true,
        outcome: { kind: "answer", text: "reply" },
      });
    }
    assert.deepEqual(
      r.history.map((c) => c.text),
      utteranceCases.map((c) => c.text),
    );
    assert.deepEqual(r.sent, []);
    assert.deepEqual(r.aims, []);
  }
});

test("A planner can format dictated lines in order without fabricating or reusing content", () => {
  const c: Context = {
    platform: "darwin",
    locale: "zh-CN",
    recent: [],
    steps: [],
    recheck: false,
    spoken: true,
    text: "请分行输入，开头是海风，下一行写月色。",
  };
  const step = d("focusAndType", {
    x: 160,
    y: 200,
    text: "海风\n月色",
    intent: intent("ordinary", { body: "literal" }),
  });
  assert.ok(grounded(c, step));
  for (const text of ["月色\n海风", "海风\n海风", "海风\n山色", "\n\n"])
    assert.ok(!grounded(c, { ...step, text }));
  assert.ok(!grounded({ ...c, spoken: false }, step));
  assert.ok(!grounded(c, { ...step, message: intended }));
});
test("Voice evidence survives ASR punctuation across interrupted segments without turning a quoted action into permission", () => {
  const c: Context = {
    platform: "darwin",
    locale: "zh-CN",
    recent: [],
    steps: [],
    recheck: false,
    spoken: true,
    interrupted: { utterances: ["请在这里输入“春天”"], inputs: [] },
    text: "“来了”, 明天出发, 然后发送。",
  };
  const step = d("composeChat", {
    message: intended,
    text: "春天来了，明天出发",
    intent: intent("send", {
      relation: "continue",
      quote: "发送",
      body: "literal",
    }),
  });
  assert.equal(grounded(c, step), true);
  assert.equal(grounded({ ...c, spoken: false }, step), false);
  assert.equal(grounded(c, { ...step, text: "春天来了，今天出发" }), false);
  assert.equal(
    grounded(
      { ...c, text: "“来了”, 明天发送" },
      { ...step, text: "春天来了，明天发送" },
    ),
    false,
  );
  assert.equal(
    grounded({ ...c, text: "“来了”, 明天出发, 然后取消" }, step),
    false,
  );
  assert.equal(
    grounded(
      { ...c, text: "“来了”, 订单 #193, 然后发送" },
      { ...step, text: "春天来了，订单 #139" },
    ),
    false,
  );
});

test("A visual drag must start and end on the same verified foreground canvas", async (t) => {
  for (const platform of ["darwin", "win32"] as const) {
    for (const mode of [
      "same",
      "different",
      "missing",
      "outside",
      "editable",
      "foreign",
      "covered",
      "protected",
    ]) {
      const r = rig(
        t,
        [
          d("drag", {
            target: "Tile",
            x: 365,
            y: 160,
            x2: mode === "outside" ? 900 : 480,
            y2: 262,
          }),
          d("done"),
        ],
        platform,
      );
      r.update({
        ...windowFixture,
        windowRef: mode === "missing" ? undefined : windowFixture.windowRef,
      });
      const hit = {
        ...r.hit,
        visual: true,
        label: "",
        role: platform === "darwin" ? "AXWebArea" : "ControlType.Pane",
        fence: "surface",
      };
      r.io.hit = async (_, action) =>
        action.kind === "move"
          ? {
              ...hit,
              ...(mode === "different"
                ? { fence: "other" }
                : mode === "editable"
                  ? { editable: true }
                  : mode === "foreign"
                    ? { application: "Elsewhere" }
                    : mode === "covered"
                      ? { role: "AXImage" }
                      : mode === "protected"
                        ? { protected: true }
                        : {}),
            }
          : hit;
      r.io.dragChanged = () => true;
      await r.run("Rearrange this tile.");
      assert.equal(
        r.sent.length,
        mode === "same" ? 1 : 0,
        platform + ":" + mode,
      );
    }
  }
});

test("A transient focus ring does not cause another paid decision before the new view is visible", async (t) => {
  const r = rig(t, [click, d("done")]);
  const next = r.io.plan;
  r.io.plan = async (c, signal) => {
    if (!r.history.length)
      await new Promise((resolve) => setTimeout(resolve, 1950));
    return next(c, signal);
  };
  r.io.changed = (_, after) => after.jpeg === "new-view";
  const capture = r.io.capture;
  let samples = 0;
  r.io.capture = async () => {
    const f = await capture();
    if (!r.sent.length) return f;
    return { ...f, jpeg: ++samples === 1 ? "focus-ring" : "new-view" };
  };
  await r.run("Open the details panel");
  assert.equal(r.sent.length, 1);
  assert.equal(r.history[1]?.frame?.jpeg, "new-view");
});

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": settle a model-designated switch only on exact readback in the same view",
    async (t) => {
      for (const mode of [
        "exact",
        "missing",
        "other",
        "more",
        "intermediate",
        "unchanged",
        "replaced",
        "protected",
      ]) {
        const d1 = d("click", {
          target: "View",
          x: 145,
          y: 245,
          desiredState: true,
          finishOnMatch: mode !== "intermediate",
          intent: intent(),
          goals: mode === "more" ? ["Show", "Explain"] : ["Show"],
        });
        const r = rig(
          t,
          [d1, d("ask", { target: "next", text: "check?" })],
          platform,
        );
        r.update({ windowRef: "W", windowBounds: frame().bounds });
        r.io.hit = async () => ({
          ...r.hit,
          role: platform === "darwin" ? "AXCheckBox" : "ControlType.CheckBox",
          checked: r.sent.length > 0 && mode !== "unchanged",
          toggleRef:
            mode === "missing"
              ? undefined
              : mode === "other" && r.sent.length
                ? "B"
                : "A",
          protected: !!r.sent.length && mode === "protected",
        });
        const input = r.io.input;
        r.io.input = async (...args) => {
          const result = await input(...args);
          if (mode === "replaced") r.update({ windowRef: "X" });
          return result;
        };
        const reply = await r.run("Show the view");
        assert.equal(r.sent.length, 1, mode);
        assert.equal(r.history.length, mode === "exact" ? 1 : 2, mode);
        assert.equal(
          reply.ok && reply.outcome?.kind === "done",
          mode === "exact",
          mode,
        );
      }
    },
  );
}
test("A show-only task needs the workspace itself. A model flag cannot turn another surface into proof", async (t) => {
  for (const visible of [true, false]) {
    const r = rig(t, [
      d("showStudio", {
        finishOnMatch: true,
        intent: intent("studio", { quote: "显示" }),
        goals: ["打开"],
      }),
      d("ask", { target: "next", text: "check?" }),
    ]);
    let requested = false;
    r.io.session = () => (requested = true);
    r.io.capture = async (explicit) =>
      visible && requested && explicit
        ? frame({ application: "SelfMe", studio: true })
        : frame();
    const reply = await r.run("显示 SelfMe");
    assert.equal(r.history.length, visible ? 1 : 2);
    assert.equal(reply.ok && reply.outcome?.kind === "done", visible);
  }
});

for (const body of ["literal", "authored"] as const)
  test(
    "A " +
      body +
      " field can finish only on an independent exact value match, never on mere input delivery",
    async (t) => {
      for (const mode of [
        "exact",
        "stale",
        "different",
        "followup",
        "visual",
        "multiple",
      ]) {
        const r = rig(t, [
          d("type", {
            intent: intent("ordinary", { body }),
            goals: mode === "multiple" ? ["fill", "review"] : ["fill"],
            target: "Venue",
            text: "A27",
            finishOnMatch: mode !== "followup",
          }),
          d("ask", { text: "check?", target: "next" }),
        ]);
        r.update({
          editing: true,
          editorBounds: frame().bounds,
          windowBounds: frame().bounds,
        });
        r.io.hit = async (_, act) => ({
          ...r.hit,
          role: "AXTextField",
          label: "Venue",
          editable: true,
          visual: mode === "visual",
          fence:
            act.fieldCheck !== undefined && mode === "stale"
              ? "changed"
              : "same",
          valueMatches: act.fieldCheck === "A27" && mode !== "different",
        });
        const reply = await r.run(
          body === "literal"
            ? "Fill the venue with A27"
            : "Invent a short venue code and fill in the venue",
        );
        assert.equal(
          reply.ok && reply.outcome?.kind === "done",
          mode === "exact",
          mode,
        );
        assert.equal(r.sent.length, 1, mode);
        assert.equal(r.history.length, mode === "exact" ? 1 : 2, mode);
      }
    },
  );

test("Monitor changes move the indicator before capture. Stale or disconnected displays never return pixels", async () => {
  const left = frame().bounds,
    right = { x: 0, y: -160, width: 1920, height: 1080 };
  let shown = left;
  const order: string[] = [];
  const live = await indicatedFrame(
    () => shown,
    async () => {
      if (shown === left) {
        order.push("geometry");
        return { foregroundDisplay: right };
      }
      order.push("capture");
      return frame({ bounds: right, jpeg: "new" });
    },
    (area) => {
      order.push("move");
      shown = area;
      return true;
    },
  );
  assert.equal(live.jpeg, "new");
  assert.deepEqual(order, ["geometry", "move", "capture"]);
  for (const cause of ["unplug", "defer", "moved", "stale", "oscillating"]) {
    shown = left;
    let count = 0;
    await assert.rejects(
      indicatedFrame(
        () => shown,
        async () => {
          count++;
          if (cause === "moved") {
            shown = right;
            return frame();
          }
          if (cause === "stale" && shown === right) return frame();
          return { foregroundDisplay: shown === left ? right : left };
        },
        (area) => {
          if (cause === "unplug") return false;
          if (cause !== "defer") shown = area;
          return true;
        },
      ),
      VisualError,
    );
    assert.ok(count <= 3, cause);
  }
});
test("One click to focus a field or place the caret discards the old plan. Typing or switching apps preempts it", () => {
  const a = frame({
    windowToken: "w",
    editing: true,
    stamp: "v2:3:6:0:1",
    caret: "x",
  });
  const b = { ...a, stamp: "v2:3:7:0:1", jpeg: "caret moved", caret: "y" };
  assert.equal(inputChange(a, b), "observe");
  assert.equal(inputChange(a, { ...b, application: "Other" }), "input");
  assert.equal(inputChange(a, { ...b, stamp: "v2:4:7:0:1" }), "input");
  assert.equal(inputChange(a, { ...b, stamp: "v2:3:8:0:1" }), "input");
  assert.notEqual(inputChange(a, { ...b, windowToken: "other" }), "observe");
});
for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      " monitors, fullscreen and editor replacement invalidate stale input",
    async (t) => {
      const rect = { x: -2180, y: 120, width: 1180, height: 800 };
      for (const [event, delta] of Object.entries({
        "different monitor": { bounds: { ...frame().bounds, x: 0 } },
        fullscreen: { windowBounds: frame().bounds },
        "other window": { windowRef: "w2" },
        "new editor": { editorRef: "e2" },
      })) {
        const typing = event === "new editor";
        const r = rig(
          t,
          [
            typing
              ? d("type", {
                  text: "Q",
                  target: "Editor",
                  intent: intent("ordinary", { body: "literal" }),
                })
              : click,
          ],
          platform,
        );
        r.update({
          windowBounds: rect,
          windowRef: "w1",
          editorRef: "e1",
          editing: true,
          editorBounds: rect,
        });
        r.hit.editable = typing;
        const hit = r.io.hit;
        r.io.hit = async (...args) => {
          const target = await hit(...args);
          r.update(delta);
          return target;
        };
        const result = await r.run("Enter Q");
        assert.equal(result.ok, false, event);
        assert.equal(r.sent.length, 0, event);
      }
    },
  );
  test(
    platform +
      " a multi-line continuation belongs to this editor only and never produces a submit key",
    async (t) => {
      const editor = (text: string) =>
        d("type", {
          target: "Editor",
          text,
          intent: intent("ordinary", { body: "literal" }),
        });
      const r = rig(
        t,
        [
          editor("Alpha"),
          d("done"),
          editor("\nBeta"),
          d("done"),
          d("answer", { text: "Different" }),
        ],
        platform,
      );
      r.update({
        editing: true,
        editorBounds: frame().bounds,
        windowBounds: frame().bounds,
        windowRef: "one",
        editorRef: "private-editor-reference",
        multiline: true,
      });
      Object.assign(r.hit, {
        editable: true,
        multiline: true,
        role: platform === "win32" ? "ControlType.Document" : "AXTextArea",
        label: "Notes",
      });
      assert.ok((await r.run("Write Alpha")).ok);
      assert.ok((await r.run("Next line, Beta")).ok);
      assert.deepEqual(
        r.sent.map((a) => [a.kind, a.text]),
        [
          ["type", "Alpha"],
          ["type", "\nBeta"],
        ],
      );
      assert.ok(r.history[2]?.continuingEditor);
      assert.ok(
        !JSON.stringify(decisionRequest(r.history[2])).includes(
          "private-editor-reference",
        ),
      );
      r.update({ editorRef: "e2" });
      await r.run("What's visible?");
      assert.equal(!!r.history[4]?.continuingEditor, false);
      assert.equal(
        visualInput(frame({ editing: true }), editor("\nBeta")),
        undefined,
      );
      assert.equal(
        visualInput(frame({ editing: true, multiline: true }), {
          ...editor("\nBeta"),
          kind: "composeChat",
        }),
        undefined,
      );
    },
  );
  test(
    platform +
      " a cookie decision never transfers to a permission prompt or a protected screen",
    async (t) => {
      const accept = "Accept all cookies";
      for (const mode of [
        "minimal",
        "ask",
        "allowed",
        "wrong",
        "system",
        "old",
      ]) {
        const text =
          mode === "minimal"
            ? "仅允许必要 Cookie"
            : mode === "system"
              ? "Allow"
              : accept;
        const permitted = mode === "allowed" || mode === "minimal";
        const choice =
          mode === "minimal" || mode === "ask"
            ? intent("ordinary")
            : intent("cookies", { quote: "accept all cookies" });
        const r = rig(
          t,
          [
            d("click", { ...click, target: text, intent: choice }),
            d("ask", { target: "choice", text: "More?" }),
          ],
          platform,
        );
        Object.assign(r.hit, {
          webButton: mode !== "wrong" && mode !== "system",
          label: text,
        });
        const reply = await r.run(
          mode === "old" ? "Read this" : "Please accept all cookies",
        );
        assert.equal(r.sent.length, permitted ? 1 : 0, mode);
        if (mode === "ask")
          assert.ok(reply.ok && reply.outcome?.kind === "ask");
      }
      const prompt = rig(t, [click], platform);
      prompt.io.capture = async () => {
        throw new AccessPrompt();
      };
      assert.deepEqual(await prompt.run(), {
        ok: true,
        outcome: { kind: "handoff", reason: "manualAccess" },
      });
      assert.equal(prompt.history.length, 0);
      assert.equal(prompt.sent.length, 0);
    },
  );
  test(
    platform +
      " SelfMe resolves a draft field only after an explicit request. Replacing the conversation aborts the insert",
    async (t) => {
      for (const switched of [true, false]) {
        const r = rig(
          t,
          [
            d("showStudio", { intent: intent("studio", { quote: "打开" }) }),
            d("focusAndType", {
              intent: intent("ordinary", { body: "literal" }),
              x: 255,
              y: 320,
              text: "Hi",
              target: "Composer",
              finishOnMatch: true,
            }),
            d("done"),
          ],
          platform,
        );
        r.io.session = () => {
          r.update({
            studio: true,
            application: "SelfMe",
            studioDraft: true,
            windowToken: "thread",
            windowBounds: frame().bounds,
          });
          return true;
        };
        Object.assign(r.hit, {
          studio: true,
          application: "SelfMe",
          role: "draftfield",
          editable: true,
        });
        const commit = r.io.input;
        r.io.input = async (...args) => {
          const out = await commit(...args);
          if (args[1].kind === "click") {
            r.update({
              editing: true,
              editorRef: "draft",
              editorBounds: frame().bounds,
              windowToken: switched ? "new" : "thread",
              multiline: true,
            });
          }
          return { ...out, verified: true };
        };
        const result = await r.run("打开 SelfMe 写入 Hi");
        assert.deepEqual(
          r.sent.map((a) => a.kind),
          switched ? ["click"] : ["click", "type"],
        );
        assert.equal(result.ok, !switched);
      }
    },
  );
}

test("Screen values preserve leading zeros and separators and cannot stand in for user permission", () => {
  const c: Context = {
    text: "Use the two fields",
    frame: frame(),
    locale: "en",
    platform: "darwin",
    steps: [],
    recent: [],
    recheck: false,
    readings: [
      { label: "code", value: "03A" },
      { label: "city", value: "Arc" },
    ],
  };
  const op = d("type", {
    text: "03A",
    intent: intent("ordinary", { body: "observed" }),
  });
  for (const text of ["03A", ",03A", "03A, Arc", "(Arc)"])
    assert.ok(grounded(c, { ...op, text }));
  for (const text of ["3A", "03A, Start", "\n03A", "03", "Arc\t03A", "(, )"])
    assert.ok(!grounded(c, { ...op, text }));
  for (const kind of [
    "composeChat",
    "sendChat",
    "key",
    "click",
    "openApp",
    "pressSeries",
  ] as const)
    assert.ok(!grounded(c, { ...op, kind }));
  for (const effect of ["open", "shortcut", "cookies", "send"] as const)
    assert.ok(
      !grounded(c, {
        ...op,
        intent: intent(effect, { body: "observed", quote: "Use" }),
      }),
    );
  for (const changes of [
    { recheck: true },
    { draftReady: true },
    { frame: frame({ search: true }) },
    { frame: frame({ held: true }) },
    { frame: frame({ studio: true }) },
  ])
    assert.ok(!grounded({ ...c, ...changes }, op));
  assert.ok(
    !grounded(c, { ...op, intent: intent("ordinary", { body: "literal" }) }),
  );
  assert.ok(
    !grounded(c, d("click", { intent: intent("cookies", { quote: "Arc" }) })),
  );
});
test("Only a follow-up can copy the previous readout and only once", async (t) => {
  const turn = d("answer", { text: "Receipt X013" });
  const { run, history } = rig(t, [
    turn,
    d("answer", { text: "Here" }),
    d("answer", { text: "Finished" }),
  ]);
  await run("What is the receipt?");
  await run("Which one?");
  await run("Check again");
  assert.equal(history[1].lastAnswer, turn.text);
  assert.equal(history[2].lastAnswer, "Here");
  const op = d("type", {
    text: "X013",
    intent: intent("ordinary", { body: "observed", relation: "continue" }),
  });
  assert.ok(grounded(history[1], op));
  assert.ok(!grounded(history[2], op));
  assert.ok(
    !grounded(history[1], {
      ...op,
      intent: intent("ordinary", { body: "observed", relation: "new" }),
    }),
  );
});

for (const platform of ["win32", "darwin"] as const) {
  for (const changed of ["correct", "swapped", "taken"] as const) {
    test("Foreground-only transfer " + platform + " " + changed, async (t) => {
      const op = d("focusAndType", {
        x: 840,
        y: 350,
        text: "B-136",
        target: "Document",
        readings: [{ label: "code", value: "B-136" }],
        intent: intent("ordinary", { body: "observed" }),
      });
      const r = rig(t, [op, d("done")], platform);
      const bounds = { x: 0, y: 0, width: 1200, height: 800 };
      const dest = { x: 650, y: 60, width: 540, height: 700 };
      r.update({
        bounds,
        windowBounds: { x: 10, y: 60, width: 545, height: 700 },
        windowRef: "front",
      });
      const write = r.io.input;
      r.io.hit = async (f, a) =>
        a.focusOnly
          ? {
              ...r.hit,
              role: "WindowSurface",
              application: "Notes",
              label: "Notes",
              focusRef: "doc",
              fence: "raise",
            }
          : {
              ...r.hit,
              role: "AXTextArea",
              editable: true,
              label: "Document",
              application: f.application,
              fence: "editor",
            };
      r.io.input = async (f, a, h) => {
        const result = await write(f, a, h);
        if (a.focusOnly)
          r.update({
            focus: "next",
            application: "Notes",
            windowBounds: dest,
            editorBounds: dest,
            editing: true,
            windowRef: changed === "swapped" ? "other" : "doc",
            stamp: changed === "taken" ? "user1" : f.stamp,
          });
        return result;
      };
      const outcome = await r.run(
        "Copy the code from the left into the document on the right",
      );
      assert.equal(r.sent[0]?.focusOnly, true, JSON.stringify(outcome));
      assert.equal(r.sent[0].text, undefined);
      assert.equal(
        r.sent.length,
        changed === "correct" ? 2 : 1,
        JSON.stringify(outcome),
      );
      if (changed === "correct") {
        assert.equal(r.sent[1].kind, "type");
        assert.equal(r.sent[1].text, op.text);
        assert.ok(outcome.ok, JSON.stringify(outcome));
      } else assert.equal(outcome.ok, false);
    });
  }
}

test("A value survives the answer to a clarification, never a new task, pause or timeout", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const ask = d("ask", {
    text: "Which column?",
    target: "column",
    readings: [{ label: "record", value: "W027" }],
  });
  const op = d("type", {
    text: "W027",
    intent: intent("ordinary", { body: "observed", relation: "continue" }),
  });
  for (const stop of ["continue", "pause", "expiry"]) {
    const { run, agent, history } = rig(t, [ask, d("answer", { text: "OK" })]);
    const res = await run("Read the record and ask which column");
    assert.ok(res.ok);
    assert.equal(res.outcome?.kind, "ask");
    if (stop === "pause") {
      agent.pause(true);
      agent.pause(false);
    }
    if (stop === "expiry") t.mock.timers.tick(61000);
    await run("Use the last one");
    assert.equal(grounded(history[1], op), stop === "continue");
    assert.ok(
      !grounded(history[1], {
        ...op,
        intent: intent("ordinary", { body: "observed", relation: "new" }),
      }),
    );
  }
});
test("Updated readings supersede stale ones and are omitted during checks and protected views", () => {
  const c: Context = {
    text: "Copy the total",
    frame: frame(),
    locale: "en",
    platform: "darwin",
    steps: [],
    recent: [],
    recheck: false,
    readings: [{ label: "total", value: "stale-number" }],
  };
  const op = d("type", {
    text: "stale-number",
    readings: [{ label: "total", value: "fresh-number" }],
    intent: intent("ordinary", { body: "observed" }),
  });
  assert.ok(!grounded(c, op));
  assert.ok(grounded(c, { ...op, text: "fresh-number" }));
  assert.ok(JSON.stringify(decisionRequest(c)).includes("stale-number"));
  for (const changes of [
    { recheck: true },
    { draftReady: true },
    { frame: frame({ search: true }) },
    { frame: frame({ studio: true }) },
    { frame: frame({ held: true }) },
  ])
    assert.ok(
      !JSON.stringify(decisionRequest({ ...c, ...changes })).includes(
        "stale-number",
      ),
    );
});

const visitWebsite = d("visitSite", {
  target: "preferred",
  text: "https://www.mozilla.org/",
  intent: intent("website", { quote: "Mozilla" }),
  goals: ["visit Mozilla"],
  checks: [],
});
const websiteComplete = d("done", {
  intent: intent(),
  checks: [{ goal: 1, evidence: "Mozilla home page and site logo visible" }],
});
for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": visit a site across displays even with duplicate launch icons, then verify without typing or replay",
    async (t) => {
      const r = rig(t, [visitWebsite, d("wait"), websiteComplete], platform);
      r.update({
        launchers: [
          { x: 20, y: 20, name: "Browser" },
          { x: 24, y: 20, name: "Browser" },
        ],
      });
      let opened = 0;
      r.io.web = (req) => ({
        open: async () => {
          opened++;
          assert.equal(req.browser, "preferred");
          r.update({
            jpeg: "loading",
            application: "Browser",
            focus: "other space",
            bounds: { x: 0, y: 0, width: 1400, height: 930 },
          });
        },
        visible: (f) => f.application === "Browser",
      });
      const go = r.io.plan;
      r.io.plan = async (c, s) => {
        const step = await go(c, s);
        if (step.kind === "wait") r.update({ jpeg: "real page" });
        if (step.kind === "done") assert.equal(c.frame?.jpeg, "real page");
        return step;
      };
      assert.deepEqual(await r.run("Visit Mozilla"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.equal(opened, 1);
      assert.equal(r.sent.length, 0);
      assert.equal(r.history.length, 3);
    },
  );
}
test("Dispatch is not success. A new tab without proof must not cause another visit", async (t) => {
  const r = rig(t, [visitWebsite, visitWebsite, visitWebsite]);
  let opened = 0;
  r.io.web = () => ({
    open: async () => {
      opened++;
      r.update({ jpeg: "new tab", application: "Browser", focus: "Browser" });
    },
    visible: () => true,
  });
  assert.deepEqual(await r.run("Visit Mozilla"), {
    ok: false,
    error: "webUnconfirmed",
  });
  assert.equal(opened, 1);
  assert.deepEqual(r.sent, []);
});
test("Browser unavailable, launch failure, or user input during planning stop before keystrokes or permission handoff", async (t) => {
  for (const error of ["browserUnavailable", "webLaunch", "takeover"]) {
    const r = rig(t, [visitWebsite]);
    let attempts = 0;
    r.io.web = () =>
      error === "browserUnavailable"
        ? undefined
        : {
            open: async () => {
              attempts++;
              throw Error("Launch failed");
            },
            visible: () => false,
          };
    const plan = r.io.plan;
    r.io.plan = async (c, s) => {
      const step = await plan(c, s);
      if (error === "takeover") r.update({ stamp: "changed" });
      return step;
    };
    assert.deepEqual(await r.run("Visit Mozilla"), { ok: false, error });
    assert.equal(attempts, error === "webLaunch" ? 1 : 0);
    assert.deepEqual(r.sent, []);
  }
});
test("Cancellation during the Space animation never reopens a site or executes the next step", async (t) => {
  const r = rig(t, [visitWebsite, click]);
  const turn = randomUUID();
  const launched = Promise.withResolvers<void>();
  r.io.web = () => ({
    open: async () => {
      launched.resolve();
    },
    visible: () => false,
  });
  const result = r.agent.run(turn, "Visit Mozilla", false);
  await launched.promise;
  r.agent.cancel(turn);
  assert.deepEqual(await result, { ok: false, error: "cancelled" });
  assert.deepEqual(r.sent, []);
});

test("Address controls trigger a website proposal rather than generic handoff or blind keystrokes", async (t) => {
  const r = rig(t, [
    d("type", { text: "https://www.mozilla.org/" }),
    visitWebsite,
    websiteComplete,
  ]);
  r.update({ editing: true, windowBounds: frame().bounds });
  Object.assign(r.hit, {
    role: "AXTextField",
    label: "Address bar",
    editable: true,
  });
  const trace: string[] = [];
  r.io.trace = (e) => {
    trace.push(e.action + "/" + e.result);
  };
  r.io.web = () => ({
    open: async () => {
      r.update({ jpeg: "mozilla" });
    },
    visible: () => true,
  });
  assert.deepEqual(await r.run("Visit Mozilla"), {
    ok: true,
    outcome: { kind: "done" },
  });
  assert.ok(trace.includes("route/webAddress"));
  assert.deepEqual(r.sent, []);
});
test("A protected field takes precedence over an address label and does not permit website launch", async (t) => {
  const r = rig(t, [d("type", { text: "hello" })]);
  r.update({ editing: true, windowBounds: frame().bounds });
  Object.assign(r.hit, {
    role: "AXSecureTextField",
    label: "URL password",
    editable: true,
    protected: true,
  });
  r.io.web = () => {
    assert.fail("must not visit");
  };
  const result = await r.run("type hello");
  assert.equal(result.ok && result.outcome?.kind, "handoff");
  assert.deepEqual(r.sent, []);
});
test("Evidence on the old screen or opening a blank tab cannot finish a website task", async (t) => {
  for (const final of [
    d("done", { checks: [] }),
    d("handoff", { target: "unavailable" }),
  ]) {
    const r = rig(t, [
      { ...visitWebsite, checks: websiteComplete.checks },
      final,
      final,
    ]);
    let launches = 0;
    r.io.web = () => ({
      open: async () => {
        launches++;
        r.update({ jpeg: "blank" });
      },
      visible: () => true,
    });
    assert.deepEqual(await r.run("Visit Mozilla"), {
      ok: false,
      error: "webUnconfirmed",
    });
    assert.equal(launches, 1);
    assert.deepEqual(r.sent, []);
  }
});
test("Multiple launcher installations never become a speech error or a guess based on pointer hit", async (t) => {
  const open = openDecision("Paper", "Paper");
  const other = d("click", { x: 15, y: 60, target: "Paper" });
  for (const candidates of [
    [open, open],
    [open, other, other],
  ]) {
    const r = rig(t, candidates);
    r.update({
      launchers: [
        { name: "Paper", x: 15, y: 60, dockRef: "one" },
        { name: "Paper", x: 52, y: 60, dockRef: "two" },
      ],
    });
    Object.assign(r.hit, { label: "Paper", launcher: true, ownerRef: "one" });
    assert.deepEqual(await r.run("Open Paper"), {
      ok: false,
      error: "launcherAmbiguous",
    });
    assert.deepEqual(r.sent, []);
  }
});

test("Real planner envelope carries the expected editor through Tab and ShiftTab. A different focus never receives the literal.", async (t) => {
  for (const platform of ["darwin", "win32"] as const)
    for (const key of ["Tab", "ShiftTab"] as const) {
      for (const target of ["match", "other", "missing"]) {
        const action = {
          kind: "key",
          key,
          text: "M64",
          body: "literal",
          x: target === "missing" ? null : 360,
          y: target === "missing" ? null : 280,
        };
        const packet = {
          relation: "new",
          intent: "ordinary",
          pointerOnly: false,
          goals: ["enter M64"],
          checks: [],
          readings: [],
          action,
        };
        const step = readDecision({
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: JSON.stringify(packet) }],
            },
          ],
        });
        const r = rig(
          t,
          [
            step,
            d("done", {
              checks:
                target === "match"
                  ? [{ goal: 1, evidence: "M64 is in the field" }]
                  : [],
            }),
            d("done", { checks: [] }),
          ],
          platform,
        );
        const f = frame();
        r.update({
          editing: true,
          windowBounds: f.bounds,
          windowToken: "window",
          editorBounds: { x: -1900, y: 340, width: 250, height: 90 },
        });
        Object.assign(r.hit, {
          label: "Product name",
          role: "AXTextField",
          editable: true,
          valueMatches: true,
        });
        const send = r.io.input;
        r.io.input = async (f, a, h) => {
          const result = await send(f, a, h);
          if (a.kind === "key")
            r.update({
              editorBounds: {
                x: -1720,
                y: target === "other" ? 850 : 605,
                width: 270,
                height: 100,
              },
              editing: true,
              focus: "next-field",
            });
          return result;
        };
        const r1 = await r.run("Go to the next field and type M64");
        assert.deepEqual(
          r.sent.map((a) => a.key ?? a.text),
          target === "match" ? [key, "M64"] : target === "other" ? [key] : [],
          platform + key + target,
        );
        assert.equal(r1.ok, target === "match", JSON.stringify(r1));
      }
    }
});

test("Speech provenance accepts equivalent digits only for the whole model-selected ordinary field value", () => {
  const c: Context = {
    locale: "zh-CN",
    spoken: true,
    platform: "darwin",
    recheck: false,
    recent: [],
    steps: [],
    text: "请把数量填为零七三九。",
  };
  const step = d("type", {
    intent: intent("ordinary", { body: "literal" }),
    text: "0739",
  });
  assert.equal(grounded(c, step), true);
  assert.equal(grounded({ ...c, text: "〇七三九" }, step), true);
  assert.equal(grounded({ ...c, spoken: false }, step), false);
  for (const text of [
    "739",
    "073",
    "0793",
    "07",
    "73",
    "00739",
    "0739.0",
    "0740",
  ])
    assert.equal(grounded(c, { ...step, text }), false);
  assert.equal(
    grounded({ ...c, text: "请输入0739" }, { ...step, text: "739" }),
    false,
  );
  assert.equal(
    grounded(c, { ...step, kind: "composeChat", message: intended }),
    false,
  );
  assert.equal(
    grounded(c, { ...step, kind: "key", key: "KeySequence" }),
    false,
  );
  assert.equal(grounded({ ...c, draftReady: true }, step), false);
  assert.equal(
    grounded({ ...c, text: "输入一百二十七" }, { ...step, text: "127" }),
    false,
  );
});

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      " one explicit clear uses only the editor under the same focus and is never repeated",
    async (t) => {
      const clear = d("key", {
        key: "ClearEditor",
        intent: intent("clear", { quote: "清空正文" }),
      });
      for (const mode of [
        "ordinary",
        "password",
        "changed",
        "missingQuote",
        "readOnly",
        "visual",
        "repeat",
      ]) {
        const r = rig(
          t,
          [clear, ...(mode === "repeat" ? [clear] : []), d("done")],
          platform,
        );
        r.update({
          editing: true,
          editorRef: "one",
          windowRef: "a",
          windowBounds: frame().bounds,
        });
        Object.assign(r.hit, {
          role: "AXTextArea",
          label: mode === "password" ? "密码" : "Title",
          editable: mode !== "readOnly",
          visual: mode === "visual",
        });
        if (mode === "changed") {
          const hit = r.io.hit;
          r.io.hit = async (...args) => {
            const h = await hit(...args);
            r.update({ editorRef: "two" });
            return h;
          };
        }
        const result = await r.run(
          mode === "missingQuote" ? "保持原样" : "请清空正文",
        );
        assert.equal(
          r.sent.length,
          mode === "ordinary" || mode === "repeat" ? 1 : 0,
          mode,
        );
        if (mode === "ordinary") {
          assert.ok(result.ok);
          assert.equal(r.sent[0].key, "ClearEditor");
        }
        if (mode === "repeat") assert.ok(!result.ok);
      }
    },
  );
  test(
    platform +
      " moving focus clicks cannot replenish a failed multiline insertion budget",
    async (t) => {
      const attempts = Array.from({ length: 12 }, (_, i) =>
        d("focusAndType", {
          x: 250 + 20 * i,
          y: 315,
          target: "Field " + i,
          text: "A\nB",
          intent: intent("ordinary", { body: "authored" }),
        }),
      );
      const r = rig(t, attempts, platform);
      r.update({
        editing: true,
        editorRef: "single-line",
        multiline: false,
        windowBounds: frame().bounds,
        windowRef: "document",
      });
      Object.assign(r.hit, {
        role: "AXTextField",
        label: "Title",
        editable: true,
      });
      const reasons: string[] = [];
      r.io.trace = (e) => {
        if (e.action === "route") reasons.push(e.result);
      };
      const result = await r.run("Write a document here");
      assert.equal(result.ok, false);
      assert.ok(
        r.sent.every((action) => action.kind === "click") && r.sent.length <= 3,
      );
      assert.ok(reasons.includes("multiline"));
      assert.ok(r.history.length <= 3);
    },
  );
  test(
    platform +
      " multiline custom document text needs a fresh click, never a synthetic submit or a clipboard operation",
    async (t) => {
      const ordinary = d("focusAndType", {
        x: 200,
        y: 312,
        target: "Document",
        text: "First\nSecond",
        intent: intent("ordinary", { body: "authored" }),
      });
      const r = rig(t, [ordinary, d("done")], platform);
      r.update({
        editing: false,
        windowBounds: frame().bounds,
        windowRef: "custom",
      });
      r.io.hit = async (_, a) => ({
        ...r.hit,
        visual: true,
        label: "",
        role: "AXGroup",
        editable: a.kind === "type",
      });
      const result = await r.run("Write two lines");
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["click", "type"],
      );
      assert.equal(r.sent[1].text, ordinary.text);
      assert.equal(r.sent[1].documentText, true);
      assert.deepEqual(r.sent[1].editorPoint, r.sent[0].point);
      assert.ok(result.ok);
      const type = { ...ordinary, kind: "type" as const };
      const f = frame({ windowBounds: frame().bounds });
      assert.equal(visualInput(f, type), undefined);
      assert.equal(
        visualInput({ ...f, editing: true }, type, r.sent[0].point),
        undefined,
      );
      assert.equal(
        visualInput(f, { ...type, intent: sendIntent() }, r.sent[0].point),
        undefined,
      );
      assert.equal(
        visualInput(f, { ...type, kind: "composeChat" }, r.sent[0].point),
        undefined,
      );
    },
  );
}

const chooseButton = (
  target: string,
  quote: string,
  relation: "new" | "continue" | "correct" = "new",
) =>
  d("click", {
    x: 105,
    y: 110,
    target,
    intent: intent("choice", { quote, relation }),
    desiredState: null,
    finishOnMatch: false,
  });
const choiceQuestion = d("ask", {
  target: "choice",
  text: "保留更改，还是放弃？",
  intent: intent(),
});
for (const platform of ["darwin", "win32"] as const) {
  const role = platform === "darwin" ? "AXButton" : "ControlType.Button";
  test(
    platform +
      " answering a choice consumes the prompt but keeps the original dictation for the rest of the task",
    async (t) => {
      const original = "选择一种排序方式，随后在说明里写保留原始日期";
      const choice = chooseButton("按名称", "按名称", "continue");
      const write = d("type", {
        text: "保留原始日期",
        intent: intent("ordinary", { relation: "continue", body: "literal" }),
      });
      const r = rig(
        t,
        [
          d("ask", { target: "choice", text: "如何排序？", intent: intent() }),
          choice,
          choice,
          write,
          d("done"),
          d("done"),
        ],
        platform,
      );
      Object.assign(r.hit, { role, label: "按名称" });
      const send = r.io.input;
      r.io.input = async (...args) => {
        const result = await send(...args);
        if (args[1].kind === "click") {
          r.update({ editing: true });
          Object.assign(r.hit, {
            role: platform === "darwin" ? "AXTextField" : "ControlType.Edit",
            label: "说明",
            editable: true,
          });
        }
        return result;
      };
      const ask = await r.run(original);
      assert.ok(ask.ok && ask.outcome?.kind === "ask");
      assert.deepEqual(await r.run("按名称"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.deepEqual(
        r.sent.map((a) => a.text || a.kind),
        ["click", "保留原始日期"],
      );
      const after = r.history.find((h) => h.taskInputs);
      assert.ok(after);
      assert.equal(after.pending, undefined);
      assert.ok(
        JSON.stringify(decisionRequest(after).input).includes(original),
      );
      assert.ok(!grounded(after, { ...write, text: "保留原始日期并发送" }));
      assert.ok(
        !grounded(after, chooseButton("旧选项", "保留原始日期", "continue")),
      );
      await r.run("换个话题");
      assert.equal(r.history.at(-1)?.taskInputs, undefined);
    },
  );
  test(
    platform +
      " an explicit one-time choice works on a permission button without extending it to another scope",
    async (t) => {
      const once = chooseButton("Allow once", "只允许这一次");
      const broader = chooseButton("Always allow", "只允许这一次");
      for (const variant of [
        "modal",
        "inline",
        "broader",
        "changed",
        "locked",
      ]) {
        const r = rig(
          t,
          [once, variant === "broader" ? broader : once, d("done")],
          platform,
        );
        if (variant !== "inline")
          r.update({
            dialogRef: "request",
            dialogButtons: [
              { label: "Allow once", x: -1878, y: 432 },
              { label: "Always allow", x: -1620, y: 432 },
            ],
          });
        Object.assign(r.hit, {
          role,
          label: "Allow once",
          protected: variant === "locked",
        });
        const send = r.io.input;
        r.io.input = async (...args) => {
          const ack = await send(...args);
          r.update({ dialogRef: undefined, dialogButtons: undefined });
          return ack;
        };
        if (variant === "changed")
          r.io.aim = async () => {
            r.update({ dialogRef: "different-request" });
            return true;
          };
        const reply = await r.run("让它读取刚选的素材，只允许这一次。");
        if (variant === "modal" || variant === "inline") {
          assert.deepEqual(reply, { ok: true, outcome: { kind: "done" } });
          assert.equal(r.sent.length, 1);
          assert.equal(r.sent[0].kind, "click");
          assert.equal(
            r.sent[0].choiceSurface,
            variant === "modal" ? "request" : "",
          );
        } else {
          assert.equal(r.sent.length, 0, variant);
          assert.ok(!reply.ok || reply.outcome?.kind !== "done");
        }
      }
    },
  );
  test(
    platform +
      " prompt resolves by native label, not the predicted position or the default button",
    async (t) => {
      const answer = chooseButton("Don’t Save", "放弃这份更改", "continue");
      const r = rig(t, [choiceQuestion, answer, answer, d("done")], platform);
      r.update({
        dialogRef: "local-only-id",
        dialogButtons: [
          { x: -2100, y: 361, label: "Save" },
          { x: -1900, y: 493, label: "Don't Save" },
        ],
      });
      Object.assign(r.hit, { role, label: "Don't Save" });
      const asked = await r.run("关掉当前标签");
      assert.ok(asked.ok && asked.outcome?.kind === "ask");
      assert.equal(r.sent.length, 0);
      const response = await r.run("直接放弃这份更改就行。");
      assert.deepEqual(response, { ok: true, outcome: { kind: "done" } });
      assert.equal(r.sent.length, 1);
      assert.deepEqual(r.sent[0].point, { x: -1899, y: 493 });
      assert.equal(r.sent[0].choiceSurface, "local-only-id");
      const review = r.history.find((x) => x.reviewChoice)!;
      assert.ok(review);
      const request = decisionRequest(review);
      const context = JSON.stringify(request.input);
      assert.match(context, /直接放弃这份更改/);
      assert.doesNotMatch(context, /local-only-id|user0|Don.t Save|id-only/);
      assert.ok(!review.intent);
    },
  );
  test(
    platform +
      " a spoken answer can be checked in parallel without independent authority to click",
    async (t) => {
      const answer = chooseButton("Only once", "就这一次", "continue");
      for (const mode of ["agree", "decline", "error", "cancel"]) {
        const r = rig(
          t,
          [
            choiceQuestion,
            mode === "cancel" ? d("answer", { text: "停下了" }) : answer,
            d("done"),
          ],
          platform,
        );
        r.update({
          dialogRef: "prompt",
          dialogButtons: [{ label: "Only once", x: -1900, y: 493 }],
        });
        Object.assign(r.hit, { role, label: "Only once" });
        const result = await r.run("打开预览");
        assert.ok(result.ok && result.outcome?.kind === "ask");
        let overlap = false;
        let started = false;
        let aborted = false;
        const plan = r.io.plan;
        r.io.plan = async (c, s) => {
          if (c.pending && started) overlap = true;
          return plan(c, s);
        };
        r.io.reviewChoice = async (c, s) => {
          assert.ok(c.reviewChoice && !c.intent && !c.recent.length);
          started = true;
          s.addEventListener(
            "abort",
            () => {
              aborted = true;
            },
            { once: true },
          );
          await wait(5);
          assert.equal(r.sent.length, 0);
          if (mode === "error") throw new VisualError("network");
          return mode === "decline"
            ? chooseButton("Always", "就这一次", "continue")
            : answer;
        };
        await r.agent.run(randomUUID(), "就这一次", false, true);
        assert.ok(overlap);
        if (mode === "cancel") assert.ok(aborted);
        assert.equal(r.sent.length, mode === "agree" ? 1 : 0, mode);
      }
    },
  );
  test(
    platform +
      " only the exact decision on the current surface is eligible, not button text or a previous answer",
    async (t) => {
      const ok = chooseButton("Apply now", "应用一次", "continue");
      for (const mode of [
        "question",
        "review",
        "focus",
        "replacement",
        "takeover",
        "button",
        "protected",
        "recheck",
        "old",
        "other",
        "delivery",
        "unverified",
      ]) {
        const r = rig(
          t,
          [
            choiceQuestion,
            ok,
            mode === "review"
              ? chooseButton("Not now", "应用一次")
              : mode === "unverified"
                ? d("handoff", { target: "unavailable" })
                : ok,
          ],
          platform,
        );
        r.update({ dialogRef: "first" });
        Object.assign(r.hit, { role, label: "Apply now" });
        await r.run("我还没想好");
        if (mode === "question") r.update({ dialogRef: "second" });
        if (mode === "old") r.update({ stamp: "newer" });
        if (mode === "other") r.hit.application = "Other";
        if (mode === "protected") r.hit.protected = true;
        if (mode === "delivery") r.hit.label = "发送";
        r.io.aim = async () => {
          if (mode === "focus") r.update({ focus: "other" });
          if (mode === "replacement") r.update({ dialogRef: "replaced" });
          if (mode === "takeover") r.update({ stamp: "user1" });
          if (mode === "button") r.hit.fence = "different";
          return true;
        };
        const result = await r.run("应用一次", mode === "recheck");
        assert.equal(r.sent.length, 0, mode);
        assert.ok(!result.ok || result.outcome?.kind !== "done", mode);
      }
    },
  );
  test(
    platform +
      " ambiguous native labels cannot be resolved by coordinate guessing",
    async (t) => {
      const pick = chooseButton("Keep", "保留");
      const r = rig(t, [pick, pick, pick, pick], platform);
      r.update({
        dialogRef: "sheet",
        dialogButtons: [
          { x: -2010, y: 293, label: "Keep" },
          { x: -1900, y: 493, label: "KEEP " },
        ],
      });
      Object.assign(r.hit, { role, label: "Keep" });
      const result = await r.run("保留");
      assert.equal(r.sent.length, 0);
      assert.ok(!result.ok);
    },
  );
  test(
    platform +
      " a stale dialog cannot receive a second answer through a different button",
    async (t) => {
      const pick = chooseButton("Preview", "预览");
      const again = chooseButton("Switch", "切换");
      const r = rig(t, [pick, pick, again, again, d("done")], platform);
      r.update({ dialogRef: "stale" });
      Object.assign(r.hit, { role, label: "Preview" });
      const input = r.io.input;
      r.io.input = async (...args) => {
        const receipt = await input(...args);
        Object.assign(r.hit, { label: "Switch", fence: "next-button" });
        return receipt;
      };
      await r.run("先预览，下一个窗口再切换");
      assert.equal(r.sent.length, 1);
    },
  );
  test(
    platform +
      " a choice at the end of a close command does not repeat the close or pause the microphone",
    async (t) => {
      const option = chooseButton("Keep local", "只保留本地版本", "continue");
      const r = rig(
        t,
        [windowDecision("closeWindow"), option, option, d("done")],
        platform,
      );
      r.update(windowFixture);
      const input = r.io.input;
      Object.assign(r.hit, { role: "WindowControl", label: "closeWindow" });
      let closed = false;
      r.io.input = async (...args) => {
        const receipt = await input(...args);
        if (args[1].kind === "window") {
          r.update({ dialogRef: "sheet", focus: "dialog" });
          Object.assign(r.hit, { role, label: "Keep local" });
          return { ...receipt, verified: false };
        }
        closed = true;
        r.update({ dialogRef: undefined, focus: "after" });
        return receipt;
      };
      r.io.windowClosed = async () => closed;
      const reply = await r.run("关闭这个窗口，只保留本地版本");
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["window", "click"],
      );
      assert.deepEqual(reply, { ok: true, outcome: { kind: "done" } });
    },
  );
  test(
    platform +
      " user may change the requested choice verbally. The independent reading cannot redirect a click",
    async (t) => {
      const change = chooseButton("Continue editing", "别关了", "correct");
      const r = rig(
        t,
        [
          d("handoff", { target: "unsaved" }),
          choiceQuestion,
          change,
          change,
          d("done"),
        ],
        platform,
      );
      r.update({ dialogRef: "panel" });
      Object.assign(r.hit, { role, label: "Continue editing" });
      const result = await r.run("关闭");
      assert.ok(result.ok && result.outcome?.kind === "ask");
      assert.deepEqual(await r.run("改主意了，别关了"), {
        ok: true,
        outcome: { kind: "done" },
      });
      assert.equal(r.sent.length, 1);
    },
  );
}
test("An operator choice must quote a current instruction. No old quote, arbitrary key, repeated check or message send", () => {
  const c: Context = {
    locale: "zh-CN",
    platform: "win32",
    text: "用第二个吧",
    recent: ["覆盖文件"],
    pending: {
      request: "覆盖文件",
      replies: [],
      progress: [],
      question: "确定吗？",
    },
    steps: [],
    recheck: false,
  };
  const choice = chooseButton("Second", "第二个", "continue");
  assert.ok(grounded(c, choice));
  assert.ok(!grounded(c, chooseButton("Second", "覆盖文件", "continue")));
  assert.ok(!grounded(c, chooseButton("Second", "确定吗", "continue")));
  assert.ok(!grounded({ ...c, recheck: true }, choice));
  assert.ok(!grounded(c, { ...choice, kind: "key", key: "Escape" }));
  assert.ok(!grounded(c, { ...choice, kind: "sendChat" }));
  assert.ok(!grounded(c, { ...choice, finishOnMatch: true }));
});

// These are planner proposals. Only the planner decides what the request means.
for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      " binds multi-tab requests by identity, renews positions and preserves unrelated tabs",
    async (t) => {
      const r = rig(
        t,
        [
          d("closeTabs", {
            intent: intent("tabs", { quote: "archive" }),
            slots: [1, 3],
            goals: ["remove archive views", "show report"],
            checks: [],
          }),
          d("selectTab", {
            intent: intent("tabs", { quote: "report" }),
            slots: [1],
            checks: [
              { goal: 1, evidence: "two requested archive views removed" },
            ],
          }),
          d("done", {
            intent: intent(),
            checks: [{ goal: 2, evidence: "report is selected" }],
          }),
        ],
        platform,
      );
      const scope = "window-opaque";
      r.update({ windowRef: scope });
      let list = ["a", "b", "c", "d"],
        active = "d";
      const events: string[] = [];
      r.io.inspectSurface = async () => ({
        owner: scope,
        tabs: list.map((ref, i) => ({
          ref,
          title: ref === "b" ? "report" : ref === "d" ? "notes" : "archive",
          x: -900 + i * 100,
          y: 190,
          selected: ref === active,
          close: { x: -881 + i * 100, y: 190 },
        })),
      });
      r.io.surfaceInput = async (_, a) => {
        assert.ok(a.kind === "useTab");
        assert.equal(a.owner, scope);
        assert.equal(
          a.point.x,
          (a.closing ? -881 : -900) + 100 * list.indexOf(a.ref),
        );
        if (a.closing) list = list.filter((id) => id !== a.ref);
        else active = a.ref;
        events.push(a.ref);
        r.update({ jpeg: "frame" + events.length });
        return { stamp: "user0" };
      };
      const result = await r.run("archive report");
      assert.deepEqual(events, ["c", "a", "b"]);
      assert.deepEqual(list, ["b", "d"]);
      assert.equal(active, "b");
      assert.deepEqual(result, { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(r.history[2].progressState?.verified, [1]);
    },
  );
  test(
    platform +
      " rechecks a moving close control after the first tab has disappeared",
    async (t) => {
      const r = rig(
        t,
        [
          d("closeTabs", {
            intent: intent("tabs", { quote: "both" }),
            slots: [1, 3],
          }),
          d("done"),
        ],
        platform,
      );
      let list = ["first", "other", "last"];
      const sent: string[] = [];
      let frames = 0;
      r.update({ windowRef: "w" });
      r.io.inspectSurface = async () => {
        // The remaining tabs begin expanding after the first snapshot.
        const shift = list.length === 2 && frames++ > 0 ? 32 : 0;
        return {
          owner: "w",
          tabs: list.map((ref, i) => ({
            ref,
            title: ref === "other" ? "keep" : "report",
            selected: ref === "other",
            x: -900 + i * 130,
            y: 180,
            close: { x: -875 + i * 130 + shift, y: 180 },
          })),
        };
      };
      r.io.surfaceInput = async (_, a) => {
        assert.ok(a.kind === "useTab");
        if (a.ref === "first") assert.equal(a.point.x, -843);
        sent.push(a.ref);
        list = list.filter((ref) => ref !== a.ref);
        r.update({ jpeg: "view" + sent.length });
        return { stamp: "user0" };
      };
      const result = await r.run("close both reports");
      assert.deepEqual(sent, ["last", "first"]);
      assert.deepEqual(list, ["other"]);
      assert.deepEqual(result, { ok: true, outcome: { kind: "done" } });
    },
  );
  test(
    platform +
      " waits through unstable desktop frames without issuing a second activation",
    async (t) => {
      const r = rig(
        t,
        [
          d("answer", { text: "seen" }),
          d("returnWindow", {
            intent: intent("window", { quote: "earlier" }),
            slots: [1],
          }),
          d("done"),
        ],
        platform,
      );
      r.update({ windowRef: "earlier" });
      let dispatched = 0,
        unsettled = 0;
      const capture = r.io.capture;
      r.io.capture = async () => {
        if (dispatched && unsettled++ < 2) throw new VisualError("obscured");
        return capture();
      };
      r.io.inspectSurface = async (f) => ({ owner: f.windowRef, tabs: [] });
      r.io.surfaceInput = async (_, a) => {
        assert.equal(a.kind, "returnWindow");
        dispatched++;
        r.update({ windowRef: a.owner, focus: "restored", jpeg: "verified" });
        return { stamp: "user0" };
      };
      await r.run("which window");
      r.update({ windowRef: "second", focus: "two" });
      const result = await r.run("go to earlier");
      assert.equal(dispatched, 1);
      assert.ok(result.ok);
      assert.equal(r.history.at(-1)?.frame?.windowRef, "earlier");
    },
  );
  test(
    platform +
      " stops a batch if a different tab replaces a requested target, even with the same title",
    async (t) => {
      const r = rig(
        t,
        [
          d("closeTabs", {
            intent: intent("tabs", { quote: "both" }),
            slots: [1, 2],
          }),
        ],
        platform,
      );
      r.update({ windowRef: "w" });
      const sent: string[] = [];
      r.io.inspectSurface = async () => ({
        owner: "w",
        tabs: (sent.length ? ["replacement"] : ["a", "b"]).map((ref, i) => ({
          title: "same",
          ref,
          selected: false,
          x: -1100 + i * 100,
          y: 340,
          close: { x: -1080 + i * 100, y: 340 },
        })),
      });
      r.io.surfaceInput = async (_, a) => {
        assert.ok(a.kind === "useTab");
        sent.push(a.ref);
        return { stamp: "user0" };
      };
      assert.deepEqual(await r.run("both"), { ok: false, error: "uncertain" });
      assert.deepEqual(sent, ["b"]);
    },
  );
  test(
    platform +
      " after a switch only confirmed source data is available and local window handles never enter a request",
    async (t) => {
      const r = rig(
        t,
        [
          d("answer", { text: "first window" }),
          d("returnWindow", {
            intent: intent("window", { quote: "earlier" }),
            slots: [1],
            readings: [
              { label: "id", value: "P–10" },
              { label: "city", value: "Paris" },
            ],
          }),
          d("done"),
          d("answer", { text: "next" }),
        ],
        platform,
      );
      r.update({ windowRef: "PRIVATE_ID_1", editing: true });
      r.io.inspectSurface = async (f) => ({ owner: f.windowRef, tabs: [] });
      r.io.checkReadings = async () => ["P-10", "not requested"];
      r.io.surfaceInput = async (f, a) => {
        assert.equal(a.kind, "returnWindow");
        assert.equal(a.owner, "PRIVATE_ID_1");
        assert.equal(f.windowRef, "PRIVATE_ID_2");
        r.update({ windowRef: a.owner, focus: "one", jpeg: "seen" });
        return { stamp: "user0" };
      };
      await r.run("which window");
      r.update({ windowRef: "PRIVATE_ID_2", focus: "two" });
      assert.equal((await r.run("go to earlier")).ok, true);
      const { decisionContext } =
        await import("../apps/desktop/src/awaken-decision.ts");
      assert.doesNotMatch(decisionContext(r.history[1]), /PRIVATE_ID/);
      assert.deepEqual(
        r.history[2].readings?.map((v) => v.value),
        ["P-10", "Paris"],
      );
      r.agent.pause(true);
      r.agent.pause(false);
      const q = await r.run("independent");
      assert.equal(r.history.at(-1)?.recentWindows?.length ?? 0, 0);
      assert.ok(q.ok);
    },
  );
  test(
    platform +
      " desktop settling between outcomes does not abort or double-open the destination",
    async (t) => {
      const r = rig(
        t,
        [
          {
            ...click,
            intent: intent(),
            goals: ["first", "visit Mozilla"],
            checks: [],
          },
          {
            ...visitWebsite,
            goals: [],
            checks: [{ goal: 1, evidence: "first panel is gone" }],
          },
          d("done", {
            intent: intent(),
            checks: [{ goal: 2, evidence: "Mozilla page visible" }],
          }),
        ],
        platform,
      );
      let opened = 0;
      const plan = r.io.plan;
      r.io.plan = async (c, s) => {
        const step = await plan(c, s);
        if (step.kind === "visitSite")
          r.update({ focus: "post-animation", windowRef: "after" });
        return step;
      };
      r.io.web = () => ({
        visible: (f) => f.application === "Browser",
        open: async () => {
          opened++;
          r.update({
            application: "Browser",
            windowRef: "site",
            focus: "site",
            jpeg: "arrived",
          });
        },
      });
      const reply = await r.run("first then visit Mozilla");
      assert.equal(opened, 1);
      assert.deepEqual(reply, { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(r.history.at(-1)?.progressState?.verified, [1]);
    },
  );
  test(
    platform +
      " editor preflight rejection is replanned but a possibly partial write cannot be repeated",
    async (t) => {
      for (const before of [true, false]) {
        const write = d("type", {
          text: "alpha",
          intent: intent("ordinary", { body: "literal" }),
        });
        const r = rig(t, [write, write, d("done")], platform);
        r.update({ editing: true, windowRef: "notepad", editorRef: "one" });
        Object.assign(r.hit, {
          label: "note",
          role: platform === "win32" ? "ControlType.Edit" : "AXTextField",
          editable: true,
        });
        const deliver = r.io.input;
        let calls = 0;
        r.io.input = async (...args) => {
          if (!calls++) {
            r.update({ editorRef: "two", focus: "new-caret" });
            throw new VisualError(before ? "obscured" : "focus", before);
          }
          return deliver(...args);
        };
        const reply = await r.run("alpha");
        assert.equal(calls, before ? 2 : 1);
        assert.equal(r.sent.length, before ? 1 : 0);
        if (!before) assert.deepEqual(reply, { ok: false, error: "uncertain" });
        else assert.equal(reply.ok, true);
      }
    },
  );
}

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      " speech preview only reuses a decision when the native tab identities also match",
    async (t) => {
      for (const changed of [false, true]) {
        const act = d("selectTab", {
          intent: intent("tabs", { quote: "record" }),
          slots: [1],
          finishOnMatch: true,
          goals: ["record"],
          checks: [],
        });
        const r = rig(t, [act, act], platform);
        const proposal = { turn: randomUUID(), text: "record" };
        let slot = "original",
          selected = false;
        r.update({ windowRef: "testWindow" });
        r.io.inspectSurface = async (f) => ({
          owner: f.windowRef,
          tabs: [{ title: "record", ref: slot, x: -900, y: 200, selected }],
        });
        r.io.surfaceInput = async (f, op) => {
          assert.ok(op.kind === "useTab" && op.ref === slot);
          selected = true;
          return { stamp: f.stamp };
        };
        const prepared = Promise.withResolvers<void>(),
          plan = r.io.plan;
        r.io.plan = async (c, s) => {
          prepared.resolve();
          return plan(c, s);
        };
        r.agent.prepareTurn(true, proposal);
        await prepared.promise;
        if (changed) slot = "replacement";
        const reply = await r.agent.run(
          proposal.turn,
          proposal.text,
          false,
          true,
        );
        assert.equal(selected, true);
        assert.equal(reply.ok, true);
        assert.equal(r.history.length, changed ? 2 : 1);
      }
    },
  );
  test(
    platform + " already positioned windows do not end a compound request",
    async (t) => {
      const r = rig(
        t,
        [
          {
            ...windowDecision("moveWindow", "right"),
            goals: ["position", "visit Mozilla"],
            checks: [],
          },
          {
            ...visitWebsite,
            checks: [{ goal: 1, evidence: "window on right edge" }],
          },
          d("done", {
            intent: intent(),
            checks: [{ goal: 2, evidence: "Mozilla title is visible" }],
          }),
        ],
        platform,
      );
      const placed = { ...windowFixture.windowArea, x: -620 };
      r.update({ ...windowFixture, windowArea: placed, windowBounds: placed });
      let visits = 0;
      r.io.web = () => ({
        visible: (f) => f.application === "Browser",
        open: async () => {
          visits++;
          r.update({
            application: "Browser",
            windowRef: "browser",
            focus: "browser",
            jpeg: "website",
          });
        },
      });
      const result = await r.run("position then visit Mozilla");
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(visits, 1);
      assert.equal(r.sent.length, 0);
    },
  );
  test(
    platform +
      " a menu close continues the remaining work after checking disappearance",
    async (t) => {
      const r = rig(
        t,
        [
          {
            ...windowDecision("closeWindow"),
            goals: ["close", "visit Mozilla"],
            checks: [],
          },
          d("click", { x: 180, y: 160, target: "Close Window" }),
          {
            ...visitWebsite,
            checks: [{ goal: 1, evidence: "old window is gone" }],
          },
          d("done", {
            checks: [{ goal: 2, evidence: "Mozilla site heading" }],
          }),
        ],
        platform,
      );
      r.update(windowFixture);
      const hit = r.io.hit,
        send = r.io.input;
      r.io.hit = async (f, a) => {
        if (a.kind === "window") throw new VisualError("noTarget", true);
        return {
          ...(await hit(f, a)),
          role: platform === "darwin" ? "AXMenuItem" : "ControlType.MenuItem",
          label: "Close Window",
        };
      };
      r.io.input = async (...args) => {
        const result = await send(...args);
        r.update({
          windowRef: undefined,
          windowArea: undefined,
          windowBounds: undefined,
          application: "Desktop",
          focus: "desktop",
        });
        return result;
      };
      let visits = 0;
      r.io.windowClosed = async (ref) => ref === windowFixture.windowRef;
      r.io.web = () => ({
        visible: (f) => f.application === "Browser",
        open: async () => {
          visits++;
          r.update({
            application: "Browser",
            windowRef: "browser",
            focus: "browser",
            jpeg: "website",
          });
        },
      });
      const outcome = await r.run("close window and visit Mozilla");
      assert.equal(outcome.ok, true, JSON.stringify(outcome));
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["click"],
      );
      assert.equal(visits, 1);
    },
  );
  test(
    platform +
      " a context menu can be opened on an unlabeled group inside the current window",
    async (t) => {
      const r = rig(
        t,
        [
          d("rightClick", {
            target: "content",
            x: 440,
            y: 210,
            intent: intent(),
          }),
          d("done"),
        ],
        platform,
      );
      r.update(windowFixture);
      Object.assign(r.hit, {
        role: platform === "darwin" ? "AXGroup" : "ControlType.Pane",
        label: "",
      });
      const result = await r.run("context menu");
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(
        r.sent.map((a) => a.kind),
        ["rightClick"],
      );
    },
  );
  test(
    platform +
      " optional window inspection can be absent, but never swallow an actual access prompt",
    async (t) => {
      for (const denied of [true, false]) {
        const r = rig(t, [d("answer", { text: "read" })], platform);
        r.update(windowFixture);
        r.io.surfaceInput = async () => {
          throw Error("unexpected action");
        };
        r.io.inspectSurface = async () => {
          throw denied ? new AccessPrompt() : new VisualError("window");
        };
        const reply = await r.run("read");
        assert.equal(r.history.length, denied ? 0 : 1);
        if (denied)
          assert.deepEqual(reply, {
            ok: true,
            outcome: { kind: "handoff", reason: "manualAccess" },
          });
        else assert.equal(reply.ok, true);
      }
    },
  );
}

for (const platform of ["darwin", "win32"] as const) {
  for (const mode of ["hold", "receipt", "repeat"] as const)
    test(
      platform +
        " keeps the original question, destination and proof through " +
        mode,
      async (t) => {
        const question = d("ask", {
          intent: intent(),
          target: "row",
          text: "Which row?",
          goals: ["use chosen row in the log"],
          checks: [],
        });
        const continuation = intent("ordinary", { relation: "continue" });
        const next =
          mode === "hold"
            ? [
                d("ask", {
                  intent: continuation,
                  target: "pending",
                  text: "Take your time.",
                }),
              ]
            : mode === "receipt"
              ? [d("answer", { intent: continuation, text: "Okay." })]
              : [
                  { ...question, intent: continuation },
                  { ...question, intent: continuation },
                ];
        const r = rig(
          t,
          [
            d("answer", { text: "The log" }),
            question,
            ...next,
            d("returnWindow", {
              intent: intent("window", {
                relation: "continue",
                quote: "the log",
              }),
              slots: [1],
            }),
            d("done", {
              intent: continuation,
              checks: [
                {
                  goal: 1,
                  evidence: "Chosen row visible in the original log.",
                },
              ],
            }),
          ],
          platform,
        );
        let returns = 0;
        r.io.inspectSurface = async (f) => ({ owner: f.windowRef!, tabs: [] });
        r.io.surfaceInput = async (_, op) => {
          assert.equal(op.kind, "returnWindow");
          assert.equal(op.owner, "journal");
          returns++;
          r.update({ windowRef: "journal", focus: "editor", jpeg: "record" });
          return { stamp: "user0" };
        };
        r.update({ windowRef: "journal", focus: "editor" });
        await r.run("What window is this?");
        r.update({ windowRef: "board", focus: "table" });
        await r.run("Show the row I choose in the log");
        const held = await r.run("One moment");
        assert.equal(held.ok && held.outcome?.kind, "ask");
        assert.equal(returns, 0);
        const resumed = await r.run("The fourth row");
        const pending = r.history.at(-2)?.pending;
        assert.equal(pending?.question, "Which row?");
        assert.equal(pending?.request, "Show the row I choose in the log");
        assert.deepEqual(pending?.replies, ["One moment"]);
        assert.equal(returns, 1);
        assert.equal(resumed.ok && resumed.outcome?.kind, "done");
      },
    );
  test(
    platform +
      " distinguishes a missing navigation quote from a stale slot and never dispatches either",
    async (t) => {
      const r = rig(
        t,
        [
          d("answer", { text: "Prior view" }),
          d("returnWindow", {
            intent: intent("window", { quote: "unspoken" }),
            slots: [1],
          }),
          d("returnWindow", {
            intent: intent("window", { quote: "prior" }),
            slots: [2],
          }),
          d("ask", {
            intent: intent(),
            target: "document",
            text: "Which document?",
          }),
        ],
        platform,
      );
      r.io.inspectSurface = async (f) => ({ owner: f.windowRef!, tabs: [] });
      let dis = 0;
      r.io.surfaceInput = async () => {
        dis++;
        return { stamp: "user0" };
      };
      r.update({ windowRef: "first" });
      await r.run("identify");
      r.update({ windowRef: "second", focus: "next" });
      const reply = await r.run("show prior document");
      assert.equal(reply.ok && reply.outcome?.kind, "ask");
      assert.deepEqual(
        r.history.at(-1)?.attempts?.map((v) => v.obstacle),
        ["navigationSource", "navigationSlot"],
      );
      assert.equal(dis, 0);
    },
  );
  test(
    platform +
      " last exact tab result retires only a sequence with independent prefix proof",
    async (t) => {
      const first = d("selectTab", {
        intent: intent("tabs", { quote: "ledger" }),
        slots: [2],
        goals: ["show ledger", "close notes"],
        checks: [],
      });
      const last = d("closeTabs", {
        intent: intent("tabs", { quote: "notes", relation: "continue" }),
        slots: [1],
        checks: [
          { goal: 1, evidence: "ledger tab selected and its table is visible" },
        ],
        finishOnMatch: true,
      });
      const r = rig(t, [first, last], platform);
      r.update({ windowRef: "view" });
      let ids = ["notes", "ledger"],
        active = "notes";
      r.io.inspectSurface = async () => ({
        owner: "view",
        tabs: ids.map((ref, i) => ({
          ref,
          title: ref,
          x: -750 + i * 120,
          y: 178,
          selected: ref === active,
          close: { x: -710 + i * 120, y: 178 },
        })),
      });
      r.io.surfaceInput = async (_, op) => {
        assert.ok(op.kind === "useTab");
        if (op.closing) ids = ids.filter((v) => v !== op.ref);
        else active = op.ref;
        r.update({ jpeg: ids.join() + active });
        return { stamp: "user0" };
      };
      const reply = await r.run("show ledger then close notes");
      assert.equal(reply.ok && reply.outcome?.kind, "done");
      assert.deepEqual(ids, ["ledger"]);
      assert.equal(active, "ledger");
      assert.equal(r.history.length, 2);
    },
  );
}

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": only an explicit, current SelfMe preview can be accepted by voice",
    async (t) => {
      const text = "给练习安排拟一条任务，先看看";
      const insert = "直接放进去";
      const result = "核对排练时间";
      const draft = d("draft", {
        text: result,
        intent: intent("studio", { quote: text }),
      });
      const accept = d("insertDraft", {
        intent: intent("studio", { quote: insert, relation: "continue" }),
      });
      const r = rig(t, [draft, accept], platform);
      const turn = randomUUID();
      assert.deepEqual(await r.agent.run(turn, text), {
        ok: true,
        outcome: { kind: "draft", text: result },
      });
      assert.deepEqual(
        await r.agent.run(randomUUID(), insert, false, true, undefined, turn),
        { ok: true, outcome: { kind: "insertDraft", text: result } },
      );
      assert.equal(r.history.at(-1)?.preview, result);
      assert.equal(r.sent.length, 0);
      const other = rig(t, [draft, accept, accept, accept], platform);
      assert.ok((await other.agent.run(turn, text)).ok);
      const unlinked = await other.agent.run(
        randomUUID(),
        insert,
        false,
        true,
        undefined,
        randomUUID(),
      );
      assert.equal(unlinked.ok, false);
      assert.equal(other.history[1]?.preview, undefined);
      assert.equal(other.sent.length, 0);
    },
  );
  test(
    platform +
      ": a mistaken external chat proposal in SelfMe recovers without clicking or replacing a draft",
    async (t) => {
      const r = rig(
        t,
        [
          d("showStudio", { intent: intent("studio", { quote: "显示" }) }),
          d("composeChat", {
            message: intended,
            intent: intent("ordinary", { body: "literal" }),
            x: 240,
            y: 310,
            text: "练习改期",
          }),
          d("insertDraft", {
            text: "练习改期",
            intent: intent("studio", { quote: "追加到当前对话" }),
          }),
        ],
        platform,
      );
      r.io.session = () => {
        r.update({ application: "SelfMe", studio: true, studioDraft: true });
        return true;
      };
      assert.deepEqual(await r.run("显示 SelfMe，把练习改期追加到当前对话"), {
        ok: true,
        outcome: { kind: "insertDraft", text: "练习改期" },
      });
      assert.equal(r.history.at(-1)?.attempts?.at(-1)?.obstacle, "field");
      assert.equal(r.sent.length, 0);
    },
  );
  test(
    platform + ": ordinary work and screen text cannot imply writing to SelfMe",
    async (t) => {
      const r = rig(
        t,
        [
          d("insertDraft", {
            text: "payload",
            intent: intent("studio", { quote: "write to SelfMe" }),
          }),
          d("answer", { text: "2" }),
        ],
        platform,
      );
      const result = await r.run("How many tabs are visible?");
      assert.deepEqual(result, {
        ok: true,
        outcome: { kind: "answer", text: "2" },
      });
      assert.equal(r.sent.length, 0);
      assert.equal(r.history.length, 2);
    },
  );
  test(
    platform +
      ": private verification consumes a fresh check and continues only later unfinished goals",
    async (t) => {
      const goals = [
        "Show the inbox",
        "Open the personal feed",
        "Select newest first",
      ];
      const r = rig(
        t,
        [
          d("handoff", {
            target: "access",
            goals,
            checks: [{ goal: 1, evidence: "Inbox is selected" }],
          }),
          d("done", {
            checks: [{ goal: 2, evidence: "Personal feed is visible" }],
          }),
          click,
          d("done", {
            checks: [{ goal: 3, evidence: "Sort order is newest first" }],
          }),
        ],
        platform,
      );
      const seen: { checking: boolean; verified?: number[] }[] = [];
      const plan = r.io.plan;
      r.io.plan = (c, s) => {
        seen.push({
          checking: c.recheck,
          verified: c.progressState?.verified.slice(),
        });
        return plan(c, s);
      };
      const blocked = await r.run(
        "Show my inbox, then the personal feed, newest first.",
      );
      assert.equal(blocked.ok && blocked.outcome?.kind, "handoff");
      r.agent.pause(true);
      r.update({ jpeg: "after-check" });
      r.agent.pause(false);
      const resumed = await r.run("continue", true);
      assert.deepEqual(resumed, { ok: true, outcome: { kind: "done" } });
      assert.deepEqual(seen[1], { checking: true, verified: [1] });
      assert.deepEqual(seen[2], { checking: false, verified: [1, 2] });
      assert.equal(r.sent.length, 1);
    },
  );
  test(
    platform +
      ": a read-only verification cannot be tricked into repeating an input",
    async (t) => {
      const r = rig(
        t,
        [d("handoff", { target: "access" }), click, click, click],
        platform,
      );
      await r.run("Show my account");
      r.agent.pause(true);
      r.agent.pause(false);
      assert.deepEqual(await r.run("continue", true), {
        ok: false,
        error: "uncertain",
      });
      assert.equal(r.sent.length, 0);
      assert.deepEqual(await r.run("continue", true), {
        ok: false,
        error: "cancelled",
      });
    },
  );
}
