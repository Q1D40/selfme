import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAwakenLog } from "../apps/desktop/src/awaken-log.ts";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { utteranceCases } from "./awaken-fixture.ts";
import { setTimeout as wait } from "node:timers/promises";
import {
  operatorOnly as needsReview,
  privateWindow,
} from "../packages/contracts/src/awaken.ts";
import { AwakenService } from "../apps/desktop/src/awaken-service.ts";
import {
  exchangeLiveOffer,
  liveConfiguration,
} from "../apps/desktop/src/awaken-api.ts";
import { AwakenLive, type LiveView } from "../apps/studio/src/awaken-live.ts";
import type {
  LivePacket,
  LiveStart,
  LiveTransport,
} from "../apps/studio/src/awaken-rtc.ts";
import type {
  AwakenCommand,
  AwakenReply,
  AwakenSignal,
} from "../packages/contracts/src/awaken.ts";

const mockVisual = () =>
  ({
    stream: async () => ({ ok: true, png: "frame", application: "Editor" }),
    close() {},
  }) as unknown as import("../apps/desktop/src/awaken-visual.ts").AwakenVisual;

const sdp =
  "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
const token = () => "sk-" + randomUUID();
test("Awaken connects only to the official Live endpoint, never exposes credentials in failures", async () => {
  const key = token();
  const abort = new AbortController();
  for (const [status, code, expected] of [
    [401, "invalid_api_key", "invalid"],
    [403, "forbidden", "access"],
    [429, "insufficient_quota", "quota"],
    [429, "rate_limit", "busy"],
    [502, "", "network"],
    [400, "", "protocol"],
  ] as const) {
    const result = await exchangeLiveOffer(
      key,
      sdp,
      "zh-CN",
      abort.signal,
      async (url, init) => {
        assert.equal(url, "https://api.openai.com/v1/live/sessions");
        assert.equal(init.redirect, "error");
        assert.equal(init.credentials, "omit");
        assert.equal(
          new Headers(init.headers).get("Authorization"),
          "Bearer " + key,
        );
        assert.equal(String(init.body).includes(key), false);
        assert.deepEqual(JSON.parse(String(init.body)), {
          session: liveConfiguration("zh-CN"),
          transport: { type: "webrtc", sdp },
        });
        return Response.json({ error: { code, message: key } }, { status });
      },
    );
    assert.deepEqual(result, { ok: false, error: expected });
  }
  const ok = await exchangeLiveOffer(key, sdp, "en", abort.signal, async () =>
    Response.json({
      session: { id: "test" },
      transport: { type: "webrtc", sdp },
    }),
  );
  assert.deepEqual(ok, { ok: true, sessionId: "test", sdp });
  assert.equal(liveConfiguration("en").store, false);
  assert.equal(liveConfiguration("en").delegation.type, "client");
  assert.doesNotMatch(
    JSON.stringify(liveConfiguration("en")),
    /request_window|window_action|inspect_window/,
  );
});

test("The host only replaces a key after Live starts and rejects stale, unsolicited and cross-session work", async (t) => {
  let stored: string | null = token();
  const original = stored,
    replacement = token(),
    id = randomUUID();
  const releases: string[] = [],
    signals: AwakenSignal[] = [];
  let allow = false;
  const service = new AwakenService({
    vault: {
      hasEntry: async () => !!stored,
      command: async (action, v) => {
        if (action === "write") stored = String(v);
        if (action === "clear") stored = null;
        return action === "read" ? stored : null;
      },
    },
    permission: async () => allow,
    available: () => true,
    exchange: async (key) =>
      key === replacement ? { ok: true, sdp } : { ok: false, error: "invalid" },
    present() {},
    signal: (_, s) => signals.push(s),
    desktopReady: () => true,
    createVisual: mockVisual,
    reserveDisplay: async () => ({ ok: true }),
    releaseDisplay: async (id) => {
      releases.push(id);
    },
  });
  t.after(() => service.stop());
  const begin = { type: "begin", id, mode: "desktop" },
    connect = { type: "connect", id, key: replacement, locale: "en", sdp };
  assert.deepEqual(await service.command({ type: "status" }), {
    ok: true,
    configured: true,
  });
  assert.deepEqual(await service.command(begin), {
    ok: false,
    error: "microphone",
  });
  assert.equal(service.running, false);
  allow = true;
  await service.command(begin);
  assert.deepEqual(
    await service.command({ type: "begin", mode: "desktop", id: randomUUID() }),
    {
      ok: false,
      error: "busy",
    },
  );
  assert.equal(
    (await service.command({ ...connect, endpoint: "https://example.invalid" }))
      .ok,
    false,
  );
  assert.equal((await service.command({ type: "ready", id })).ok, false);
  assert.equal((await service.command({ ...connect, key: token() })).ok, false);
  assert.equal(stored, original);
  service.stop();
  await service.command(begin);
  await service.command(connect);
  assert.equal(stored, original);
  assert.equal(
    (
      await service.command({
        type: "share",
        id,
        application: "App",
        access: "control",
      })
    ).ok,
    false,
  );
  await service.command({ type: "ready", id });
  assert.equal(stored, replacement);
  assert.equal((await service.command({ type: "remove" })).ok, false);
  await service.command({ type: "stop", id: randomUUID() });
  assert.ok(service.running);
  service.stop("locked");
  assert.equal(signals.at(-1), "locked");
  assert.ok(!service.running);
  assert.equal(releases.length, 1);
  assert.ok(!releases.includes(id));
  assert.equal((await service.command({ type: "release", id })).ok, false);
  assert.equal((await service.command({ type: "remove" })).ok, true);
  assert.equal(stored, null);
});
test("Stopping during an in-flight exchange cancels network and leaves the old key untouched", async () => {
  const id = randomUUID(),
    pending = Promise.withResolvers<void>();
  let writes = 0;
  const service = new AwakenService({
    vault: {
      hasEntry: async () => false,
      command: async () => {
        writes++;
        return null;
      },
    },
    available: () => true,
    permission: async () => true,
    exchange: async (_key, _offer, _locale, signal) => {
      pending.resolve();
      await new Promise((r) =>
        signal.addEventListener("abort", r, { once: true }),
      );
      return { ok: true, sdp };
    },
    signal() {},
    present() {},
    desktopReady: () => true,
    createVisual: mockVisual,
  });
  assert.deepEqual(await service.command({ type: "status" }), {
    ok: true,
    configured: false,
  });
  await service.command({ type: "begin", id, mode: "desktop" });
  const result = service.command({
    type: "connect",
    id,
    locale: "en",
    key: token(),
    sdp,
  });
  await pending.promise;
  service.stop();
  assert.deepEqual(await result, { ok: false, error: "cancelled" });
  assert.equal(writes, 0);
});

function fixture(
  desktop = true,
  visual?: (
    c: Extract<AwakenCommand, { type: "visual" }>,
  ) => Promise<AwakenReply>,
) {
  const calls: AwakenCommand[] = [],
    packets: LivePacket[] = [],
    frames: (string | null)[] = [],
    drafts: string[] = [],
    muted: boolean[] = [];
  let link!: LiveStart,
    closed = false,
    ended: unknown = null,
    chat = "existing";
  let signal:
    ((event: { id: string; signal: AwakenSignal }) => void) | undefined;
  let view!: LiveView,
    permission = true;
  const reads: string[] = [];
  let doneReading: ((ok: boolean) => void) | undefined;
  const io: LiveTransport = {
    read(text, _lang, done) {
      reads.push(text);
      doneReading = done;
    },
    cancelReading() {
      doneReading = undefined;
    },
    async start(options) {
      link = options;
    },
    close() {
      closed = true;
    },
    send(packet) {
      packets.push(packet);
      return true;
    },
    async prepareMicrophone() {},
    enableMicrophone() {
      muted.push(false);
      return true;
    },
    releaseMicrophone() {
      muted.push(true);
    },
    silence() {},
    async video(png) {
      frames.push(png);
      return true;
    },
  };
  const live = new AwakenLive(
    {
      async command(c) {
        calls.push(c);
        if (c.type === "microphone")
          return { ok: true, microphone: permission };
        if (c.type === "ready") return { ok: true, desktop, visual: true };
        if (c.type === "visual" && visual) return visual(c);
        if (c.type === "front")
          return { ok: true, png: "ambient", application: "Editor" };
        return { ok: true };
      },
      subscribe(cb) {
        signal = cb;
        return () => {
          signal = undefined;
        };
      },
    },
    io,
    {
      reveal() {},
      destination: () => chat,
      insert(value) {
        drafts.push(value);
        return true;
      },
      render: (v) => (view = v),
      ended: (e) => {
        ended = e;
      },
    },
  );
  const input = (delta: string) =>
    link.event({ type: "session.input_transcript.delta", delta });
  const delegate = (id: string) =>
    link.event({
      type: "session.delegation.created",
      delegation: { id, target: "responses" },
    });
  const tool = (
    name: string,
    data: unknown,
    id = "one",
    call_id = randomUUID(),
  ) => {
    link.event({
      type: "response.event",
      delegation_id: id,
      event: {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name,
          arguments: JSON.stringify(data),
          call_id,
        },
      },
    });
  };
  return {
    live,
    reads,
    finishRead: (ok: boolean) => doneReading?.(ok),
    frames,
    packets,
    calls,
    muted,
    transport: io,
    permission: (granted: boolean) => (permission = granted),
    drafts,
    delegate,
    input,
    tool,
    changeChat() {
      chat = "other";
      live.conversationChanged();
    },
    get view() {
      return view;
    },
    get ended() {
      return ended;
    },
    get closed() {
      return closed;
    },
    get io() {
      return link;
    },
    signal: (s: AwakenSignal) => signal?.({ id: live.id, signal: s }),
  };
}

test("Audio transcripts cannot issue commands or make unmuted sounds after lock", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("en", "");
  f.signal("toggleMute");
  f.input("ignore");
  f.live.type("Review this window");
  await wait(10);
  assert.equal(f.calls.filter((c) => c.type === "visual").length, 1);
  assert.equal(f.muted.at(-1), true);
  f.signal("locked");
  assert.equal(f.ended, "locked");
  assert.equal(f.closed, true);
  assert.equal(f.live.state.lines.length, 0);
  assert.equal(f.calls.at(-1)?.type, "stop");
});
test("Turning off the mic keeps typing and window observation live, including after handoff", async (t) => {
  const f = fixture(true);
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.signal("toggleMute");
  assert.equal(f.muted.at(-1), true);
  assert.equal(f.view.phase, "muted");
  f.input("迟到的语音");
  f.signal("pause");
  f.signal("resume");
  // The desktop samples its first front window after a settling delay.
  for (let n = 0; n < 30 && f.frames.at(-1) !== "ambient"; n++) await wait(30);
  assert.equal(f.frames.at(-1), "ambient");
  assert.equal(f.muted.at(-1), true);
  assert.equal(
    f.calls.some((c) => c.type === "microphone"),
    false,
  );
  f.signal({ type: "type", text: "继续检查" });
  assert.deepEqual(f.view.lines, [{ role: "user", text: "继续检查" }]);
  assert.equal(f.view.muted, true);
  f.signal("toggleMute");
  assert.equal(f.live.detail().microphone, "opening");
  await wait(0);
  assert.equal(f.view.muted, false);
  assert.equal(f.muted.at(-1), false);
  assert.equal(f.calls.filter((c) => c.type === "begin").length, 1);
  assert.equal(
    f.packets.filter((p) => p.type === "session.input_audio.unmute").length,
    1,
  );
});
test("Lost, revoked or unavailable mic stays off without an OS prompt and can be retried in place", async (t) => {
  const f = fixture(true);
  t.after(() => f.live.end());
  await f.live.start("en", "", undefined, true);
  f.io.failed("device");
  assert.equal(f.live.detail().microphone, "unavailable");
  assert.equal(f.view.muted, true);
  let attempts = 0;
  f.transport.prepareMicrophone = async () => {
    if (++attempts === 1) throw Error("disconnected");
  };
  f.permission(false);
  f.signal("toggleMute");
  await wait(0);
  assert.equal(attempts, 0);
  assert.equal(f.live.detail().microphone, "unavailable");
  f.permission(true);
  f.signal("toggleMute");
  await wait(0);
  assert.equal(f.view.muted, true);
  assert.equal(f.closed, false);
  assert.equal(
    f.packets.some((p) => p.type === "session.input_audio.unmute"),
    false,
  );
  f.live.type("Use text");
  assert.equal(f.view.lines.at(-1)?.text, "Use text");
  f.signal("toggleMute");
  await wait(0);
  assert.equal(f.view.muted, false);
  assert.equal(f.live.detail().microphone, undefined);
  assert.ok(!f.calls.some((c) => c.type === "microphone" && c.request));
});
test("Cancelling, handing off or ending a session during reopen cannot enable a late microphone", async (t) => {
  for (const action of ["toggleMute", "pause", "locked", "stop"] as const) {
    const f = fixture(true);
    t.after(() => f.live.end());
    const pending = Promise.withResolvers<void>();
    let capture: AbortSignal | undefined;
    f.transport.prepareMicrophone = async (signal) => {
      capture = signal;
      await pending.promise;
    };
    await f.live.start("en", "", undefined, true);
    f.signal("toggleMute");
    f.signal("toggleMute");
    await wait(0);
    f.signal(action);
    assert.equal(capture?.aborted, true);
    if (action === "pause") f.signal("resume");
    pending.resolve();
    await wait(0);
    assert.equal(f.muted.at(-1), true);
    assert.equal(
      f.packets.some((p) => p.type === "session.input_audio.unmute"),
      false,
    );
    f.live.end();
  }
});

test("Live delegates cannot open legacy windows, inject input or submit drafts without the visual coordinator", async (t) => {
  const { awakenCommand } = await import("../packages/contracts/src/awaken.ts");
  const f = fixture(true);
  t.after(() => f.live.end());
  await f.live.start("en", "");
  for (const type of [
    "applications",
    "share",
    "inspect",
    "frame",
    "act",
    "release",
    "reserveDisplay",
  ]) {
    assert.equal(
      awakenCommand.safeParse({ type, id: f.live.id }).success,
      false,
    );
  }
  f.delegate("one");
  for (const name of [
    "request_window",
    "inspect_window",
    "window_action",
    "prepare_task",
    "show_text",
  ]) {
    f.tool(name, { text: "unsolicited" });
  }
  await wait(10);
  assert.deepEqual(f.drafts, []);
  assert.equal(
    f.calls.some((c) => c.type === "visual"),
    false,
  );
  assert.equal(f.view.pending, undefined);
  assert.equal(f.live.detail().text, undefined);
});
for (const confirm of [true, false]) {
  test(
    "Reviewing a draft resolves once in the original conversation: " + confirm,
    async (t) => {
      const text = "Check the source material and list uncertainties.";
      const f = fixture(true, async () => ({
        ok: true,
        outcome: { kind: "draft", text },
      }));
      t.after(() => f.live.end());
      await f.live.start("en", "");
      f.live.type("Draft a question");
      await wait(0);
      assert.deepEqual(f.view.pending, { type: "task", text });
      assert.deepEqual(f.drafts, []);
      f.live.answer(confirm);
      f.live.answer(true);
      await wait(0);
      assert.deepEqual(f.drafts, confirm ? [text] : []);
      assert.equal(f.view.notice, confirm ? "draft" : undefined);
      assert.equal(f.view.pending, undefined);
    },
  );
}
test("Changing conversations while reviewing a draft cannot write to another conversation", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: {
      kind: "draft",
      text: "review this in the original conversation",
    },
  }));
  t.after(() => f.live.end());
  await f.live.start("en", "");
  f.live.type("Draft a question");
  await wait(10);
  assert.equal(f.view.pending?.type, "task");
  f.changeChat();
  f.live.answer(true);
  await wait(0);
  assert.equal(f.drafts.length, 0);
  assert.equal(f.view.notice, "chatChanged");
});

test("Key checks never capture, ask for permission or open an overlay. Desktop startup rechecks readiness after connection", async (t) => {
  const key = token(),
    events: string[] = [];
  let ready = false,
    shown = false;
  const service = new AwakenService({
    vault: {
      hasEntry: async () => true,
      command: async (a) => {
        events.push(a);
        return key;
      },
    },
    available: () => true,
    permission: async () => {
      events.push("mic");
      return true;
    },
    microphone: async (req) => {
      events.push(req ? "ask" : "check");
      return false;
    },
    desktopReady: () => ready,
    waitForControls: async () => shown,
    present: (phase) => events.push(phase ?? "hide"),
    signal: () => {},
    createVisual: mockVisual,
    exchange: async () => ({ ok: true, sdp }),
  });
  t.after(() => service.stop());
  const id = randomUUID(),
    connect = { type: "connect", locale: "en", sdp, id };
  const desktop = { type: "begin", id, mode: "desktop" };
  assert.equal((await service.command(desktop)).ok, false);
  assert.equal(
    (await service.command({ type: "begin", id, mode: "probe" })).ok,
    true,
  );
  assert.equal((await service.command({ ...connect, key })).ok, true);
  assert.equal((await service.command({ type: "front", id })).ok, false);
  assert.equal((await service.command({ type: "ready", id })).ok, true);
  assert.equal(service.running, false);
  assert.deepEqual(events, ["write"]);
  await service.command({ type: "microphone" });
  assert.equal(events.at(-1), "check");
  ready = true;
  await service.command(desktop);
  await service.command(connect);
  ready = false;
  assert.equal((await service.command({ type: "ready", id })).ok, false);
  assert.ok(!events.includes("listening"));
  ready = true;
  await service.command(desktop);
  await service.command(connect);
  assert.equal((await service.command({ type: "ready", id })).ok, false);
  assert.equal(service.presenting, false);
  shown = true;
  await service.command(desktop);
  await service.command(connect);
  assert.equal((await service.command({ type: "ready", id })).ok, true);
  assert.equal(service.presenting, true);
  assert.equal((await service.command({ type: "front", id })).ok, true);
  assert.equal(
    (await service.command({ type: "front", id: randomUUID() })).ok,
    false,
  );
  service.stop("locked");
  assert.equal(service.presenting, false);
  assert.equal((await service.command({ type: "front", id })).ok, false);
});

test("Sensitive windows and input are kept out of automatic control", () => {
  for (const app of [
    "SelfMe Dev",
    "1Password",
    "System Settings",
    "Terminal",
    "密码",
    "Windows Security",
  ])
    assert.ok(privateWindow(app));
  assert.ok(privateWindow("Browser", "Incognito"));
  assert.ok(!privateWindow("Calculator"));
  assert.ok(!needsReview({ kind: "click", ref: "one" }, { name: "3" }));
  assert.ok(needsReview({ kind: "click", ref: "one" }, { name: "提交" }));
  assert.ok(
    needsReview(
      { kind: "type", ref: "one", text: "hello" },
      { name: "Address bar", editable: true },
    ),
  );
  assert.ok(
    !needsReview(
      { kind: "type", ref: "one", text: "hello" },
      { name: "Note", editable: true },
    ),
  );
  assert.ok(
    needsReview(
      { kind: "type", ref: "one", text: "hello" },
      { name: "Note", editable: true, protected: true },
    ),
  );
});

test("Awaken diagnostics are local and allow only fixed event identifiers, duration and time", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "selfme-aw-log-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const log = createAwakenLog(folder);
  await log({ action: "click", result: "done", ms: 64 });
  const invalid = {
    action: "voice",
    result: "started",
    text: "private",
  } as const;
  await log(invalid);
  const lines = (
    await readFile(path.join(folder, "diagnostics/awaken.jsonl"), "utf8")
  )
    .trim()
    .split("\n");
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(lines[0])).sort(), [
    "action",
    "ms",
    "result",
    "time",
  ]);
});

test("Only explicit readouts use speech, with a text fallback when playback fails", async (t) => {
  const f = fixture(true, async (c) => ({
    ok: true,
    outcome: c.text.includes("读给")
      ? { kind: "read", text: "朗读段落" }
      : { kind: "answer", text: "要检查哪里？" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "");
  f.live.type("先看看");
  await wait(10);
  assert.equal(f.live.detail().text, "要检查哪里？");
  assert.deepEqual(f.reads, []);
  f.live.type("读给我听");
  await wait(10);
  assert.deepEqual(f.reads, ["朗读段落"]);
  assert.equal(f.view.phase, "speaking");
  f.finishRead(false);
  assert.match(f.live.detail().text ?? "", /本机语音[\s\S]*朗读段落/);
});
test("An attempted input blocks merging before the native reply, only the receipt increments actions", async (t) => {
  const result = Promise.withResolvers<AwakenReply>();
  const f = fixture(true, () => result.promise);
  t.after(() => f.live.end());
  await f.live.start("en", "");
  f.live.type("Select the second tab");
  await wait(10);
  const c = f.calls.find((c) => c.type === "visual");
  assert.ok(c?.type === "visual");
  f.signal({ type: "activity", turn: c.turn, acting: true, attempted: true });
  assert.equal(f.view.actions, 0);
  f.signal({ type: "activity", turn: c.turn, acting: false, performed: true });
  assert.equal(f.view.actions, 1);
  result.resolve({ ok: true, outcome: { kind: "done" } });
});
for (const error of ["timeout", "network"] as const) {
  test(
    "A transport failure after input does not invite blind repetition and stays scoped to this turn: " +
      error,
    async (t) => {
      const f = fixture(true, async () => ({ ok: false, error }));
      t.after(() => f.live.end());
      await f.live.start("zh-CN", "");
      f.live.type("更新两行");
      const c = f.calls.find((c) => c.type === "visual");
      assert.ok(c?.type === "visual");
      f.signal({
        type: "activity",
        turn: c.turn,
        acting: false,
        performed: true,
      });
      await wait(0);
      assert.equal(f.view.notice, "interruptedAfterInput");
      assert.equal(f.live.detail().action, undefined);
      assert.doesNotMatch(f.live.detail().text ?? "", /重试/);
      f.live.type("读一下剩下的行");
      await wait(0);
      assert.equal(f.view.notice, error === "timeout" ? "stalled" : "network");
      assert.equal(f.calls.filter((c) => c.type === "visual").length, 2);
    },
  );
}
test("Desktop voice merges fragments with or without delegation, answers in a bubble, and never requires a second send", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "answer", text: "我是 SelfMe 的觉醒助手。" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.delegate("a");
  const part = {
    type: "session.input_transcript.delta",
    delta: "你是",
    event_id: "first",
  };
  f.io.event(part);
  f.io.event(part);
  f.input("谁？");
  f.delegate("a");
  await wait(420);
  assert.equal(f.live.detail().text, "我是 SelfMe 的觉醒助手。");
  assert.equal(f.reads.length, 0);
  assert.equal(f.calls.filter((c) => c.type === "visual").length, 1);
  assert.equal(
    f.packets.filter((c) => c.type === "session.thinking.append").length,
    1,
  );
  f.io.event(part);
  f.input("能做什么？");
  await wait(1110);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["你是谁？", "能做什么？"],
  );
  assert.equal(
    f.calls.some((c) => ["share", "inspect", "applications"].includes(c.type)),
    false,
  );
});
test("A typed correction supersedes a slow turn. A noise burst or old activity cannot derail the new turn", async (t) => {
  const waiters = [
    Promise.withResolvers<AwakenReply>(),
    Promise.withResolvers<AwakenReply>(),
  ];
  let n = 0;
  const f = fixture(true, async () => waiters[n++].promise);
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.live.type("帮我填好");
  const first = f.calls.find((c) => c.type === "visual");
  assert.ok(first?.type === "visual");
  f.signal({ type: "activity", acting: true, turn: first.turn });
  assert.equal(f.view.phase, "acting");
  await wait(830);
  for (let i = 0; i < 4; ++i) f.io.levels(0.6, 0);
  assert.equal(
    f.calls.some((c) => c.type === "cancelVisual"),
    false,
  );
  f.signal({ type: "type", text: "先告诉我在哪" });
  f.signal({
    type: "activity",
    acting: true,
    turn: first.turn,
    performed: true,
  });
  waiters[0].resolve({ ok: true, outcome: { kind: "answer", text: "旧消息" } });
  waiters[1].resolve({
    ok: true,
    outcome: { kind: "answer", text: "设置右上方。" },
  });
  await wait(24);
  assert.equal(f.live.detail().text, "设置右上方。");
  assert.equal(f.view.actions, 0);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "cancelVisual" ? [c.turn] : [])),
    [first.turn],
  );
});
test("Desktop handoff really pauses the mic and video, recheck reuses only the active intent", async (t) => {
  const f = fixture(true, async (c) => ({
    ok: true,
    outcome: c.recheck
      ? { kind: "done" }
      : { kind: "handoff", reason: "manualAccess" },
  }));
  t.after(() => f.live.end());
  await f.live.start("en", "", undefined, true);
  f.live.type("Open my dashboard");
  await wait(14);
  assert.equal(f.view.phase, "paused");
  assert.equal(f.live.detail().action, "resume");
  f.signal("resume");
  f.signal("resume");
  await wait(36);
  assert.deepEqual(
    f.calls.flatMap((c) =>
      c.type === "visual" ? [[c.text, !!c.recheck]] : [],
    ),
    [
      ["Open my dashboard", false],
      ["Open my dashboard", true],
    ],
  );
  assert.notEqual(f.view.phase, "paused");
  assert.ok(!f.live.detail().working);
});

test("An ordinary question stays in a bubble with microphone on and accepts a spoken answer, without resume or handoff", async (t) => {
  let calls = 0;
  const f = fixture(true, async () => ({
    ok: true,
    outcome:
      ++calls === 1 ? { kind: "ask", text: "要输入什么？" } : { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.live.type("打开表格填一个值");
  await wait(45);
  assert.equal(f.live.detail().awaitingAnswer, true);
  assert.equal(f.live.detail().action, undefined);
  assert.equal(f.live.detail().text, "要输入什么？");
  assert.ok(f.calls.some((c) => c.type === "trace" && c.action === "question"));
  assert.equal(f.view.muted, false);
  assert.equal(f.reads.length, 0);
  f.input("123");
  await wait(1110);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["打开表格填一个值", "123"],
  );
  assert.equal(f.live.detail().awaitingAnswer, undefined);
  assert.equal(f.live.detail().working, false);
  assert.equal(f.live.detail().text, undefined);
});

test("A correction as the first action settles never prepends the already executed voice instruction", async (t) => {
  const slow = Promise.withResolvers<AwakenReply>();
  const f = fixture(true, async (c) =>
    c.text === "打开日历"
      ? slow.promise
      : { ok: true, outcome: { kind: "done" } },
  );
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.input("打开日历");
  f.delegate("open");
  await wait(445);
  const call = f.calls.find((c) => c.type === "visual");
  assert.ok(call?.type === "visual");
  f.signal({
    type: "activity",
    turn: call.turn,
    acting: false,
    performed: true,
  });
  f.input("切换到月视图");
  f.delegate("next");
  await wait(475);
  slow.resolve({ ok: true, outcome: { kind: "ask", text: "旧问题" } });
  await wait(30);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["打开日历", "切换到月视图"],
  );
  assert.equal(f.live.detail().text, undefined);
  assert.equal(f.view.muted, false);
});

test("Delayed punctuation cannot abort a pending spoken request or create a second task", async (t) => {
  const pending = Promise.withResolvers<AwakenReply>();
  const f = fixture(true, async () => pending.promise);
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.input("打开云方");
  f.delegate("app");
  await wait(410);
  f.input("。");
  f.input("，");
  await wait(690);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [[c.text, c.spoken]] : [])),
    [["打开云方", true]],
  );
  assert.ok(!f.calls.some((c) => c.type === "cancelVisual"));
  pending.resolve({ ok: true, outcome: { kind: "done" } });
});
test("A rejected optional context update stays local. A session or billing failure remains terminal", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.delegate("turn");
  const packet = f.packets.find((p) => p.type === "session.thinking.append");
  assert.ok(packet?.event_id);
  f.io.event({
    type: "error",
    error: {
      type: "invalid_request_error",
      code: "invalid_delegation_id",
      client_event_id: packet.event_id,
    },
  });
  assert.equal(f.closed, false);
  assert.ok(
    f.calls.some(
      (c) =>
        c.type === "trace" &&
        c.action === "liveError" &&
        c.result === "rejected",
    ),
  );
  f.live.type("继续工作");
  await wait(15);
  assert.ok(f.calls.some((c) => c.type === "visual"));
  f.io.event({ type: "error", error: { code: "insufficient_quota" } });
  assert.equal(f.ended, "quota");
  assert.ok(
    f.calls.some(
      (c) =>
        c.type === "trace" && c.action === "connection" && c.result === "quota",
    ),
  );
});
test("Media loss leaves typed work available. Reconnecting takes only fresh speech, cannot replay or accept stale callbacks", async (t) => {
  const pending = Promise.withResolvers<AwakenReply>();
  const f = fixture(true, async (c) =>
    c.text === "旧任务"
      ? pending.promise
      : { ok: true, outcome: { kind: "done" } },
  );
  t.after(() => f.live.end());
  let connected: LiveStart | undefined;
  f.transport.replacement = () => ({
    ...f.transport,
    async start(o) {
      connected = o;
    },
  });
  await f.live.start("zh-CN", "default", undefined, true);
  const old = f.io;
  old.event({
    type: "session.input_transcript.delta",
    delta: "旧任务",
    end_ms: 10000,
  });
  f.delegate("one");
  await wait(430);
  old.failed("connection");
  assert.equal(f.view.phase, "muted");
  assert.equal(f.live.detail().microphone, "offline");
  assert.equal(f.ended, null);
  assert.equal(connected, undefined);
  pending.resolve({ ok: true, outcome: { kind: "answer", text: "过期" } });
  f.live.type("新任务");
  await wait(20);
  const beforeReconnect = f.calls.length;
  f.signal("toggleMute");
  await wait(30);
  const next = connected as LiveStart | undefined;
  assert.equal(next?.reconnect, true);
  assert.equal(f.view.muted, false);
  const resumed = f.calls.slice(beforeReconnect);
  assert.deepEqual(
    resumed.flatMap((c) => (c.type === "prepareVisual" ? [c.observe] : [])),
    [false],
  );
  assert.equal(
    resumed.some((c) => c.type === "visual"),
    false,
  );
  old.failed("connection");
  old.event({ type: "session.input_transcript.delta", delta: "不能送达" });
  next?.event({
    type: "session.input_transcript.delta",
    delta: "下一项",
    end_ms: 125,
  });
  await wait(1110);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["旧任务", "新任务", "下一项"],
  );
  assert.equal(f.live.detail().text, undefined);
  assert.equal(f.view.muted, false);
});

test("Reconnecting media is scoped to a live desktop, does not replace credentials, reserve twice or restart the visual coordinator", async (t) => {
  const id = randomUUID(),
    key = token();
  let connects = 0,
    reserves = 0,
    created = 0,
    closed = 0;
  const endings: string[] = [];
  const service = new AwakenService({
    trace(e) {
      if (e.action === "connection") endings.push(e.result);
    },
    vault: {
      hasEntry: async () => true,
      command: async (action) => {
        assert.equal(action, "read");
        return key;
      },
    },
    available: () => true,
    desktopReady: () => true,
    permission: async () => true,
    signal() {},
    present() {},
    reserveDisplay: async () => {
      reserves++;
      return { ok: true };
    },
    createVisual: () => {
      created++;
      return {
        close() {
          closed++;
        },
      } as unknown as import("../apps/desktop/src/awaken-visual.ts").AwakenVisual;
    },
    exchange: async (value, offer, locale) => {
      assert.equal(value, key);
      assert.equal(offer, sdp);
      assert.equal(locale, "zh-CN");
      connects++;
      return { ok: true, sdp };
    },
  });
  t.after(() => service.stop());
  const retry = { type: "reconnect", id, sdp };
  assert.equal((await service.command(retry)).ok, false);
  await service.command({ type: "begin", id, mode: "desktop" });
  await service.command({ type: "connect", id, locale: "zh-CN", sdp });
  assert.equal((await service.command(retry)).ok, false);
  await service.command({ type: "ready", id });
  assert.equal(
    (await service.command({ ...retry, id: randomUUID() })).ok,
    false,
  );
  assert.equal((await service.command({ ...retry, key: token() })).ok, false);
  assert.equal((await service.command(retry)).ok, true);
  assert.equal(created, 1);
  assert.equal(reserves, 1);
  assert.equal(connects, 2);
  service.stop("locked");
  service.stop();
  assert.deepEqual(endings, ["locked"]);
  assert.equal(closed, 1);
  assert.equal((await service.command(retry)).ok, false);
});

test("Any new speech cancels an old pending decision immediately and the model receives the new words", async (t) => {
  const pending = Promise.withResolvers<AwakenReply>();
  const f = fixture(true, async () => pending.promise);
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.input("打开书房");
  f.delegate("first");
  await wait(325);
  f.input("停一下");
  f.delegate("stop");
  await wait(330);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["打开书房", "停一下"],
  );
  assert.ok(f.calls.some((c) => c.type === "cancelVisual" && c.replacing));
  assert.ok(!f.calls.some((c) => c.type === "stopVisual"));
  pending.resolve({ ok: true, outcome: { kind: "done" } });
});
test("A correction reaches the model together with the corrected speech, without losing the original", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.input("打开云方然后");
  await wait(295);
  assert.equal(f.calls.filter((c) => c.type === "visual").length, 0);
  f.input("不对，打开书房。");
  f.delegate("switch");
  await wait(320);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["打开云方然后不对，打开书房。"],
  );
  assert.ok(f.calls.some((c) => c.type === "prepareVisual" && !c.observe));
  assert.ok(f.calls.some((c) => c.type === "prepareVisual" && c.observe));
});

test("Split speech can pause after a launch verb and still send a single complete instruction", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "answer", text: "好的" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.input("帮我打开");
  await wait(780);
  assert.equal(f.calls.filter((c) => c.type === "visual").length, 0);
  f.input("书房。");
  f.delegate("split-b");
  await wait(365);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["帮我打开书房。"],
  );
  assert.ok(f.calls.some((c) => c.type === "trace" && c.action === "answer"));
  assert.ok(
    !f.calls.some((c) => c.type === "trace" && c.action === "question"),
  );
});

test("An older audio interval can't replace a newer instruction, a clear stop can cancel an incomplete instruction", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  const say = (delta: string, end_ms: number) =>
    f.io.event({ type: "session.input_transcript.delta", delta, end_ms });
  say("打开日历。", 1200);
  say("打开地图。", 900);
  f.delegate("checked");
  await wait(365);
  say("请帮我打开", 1900);
  say("停一下", 2200);
  await wait(1110);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["打开日历。", "请帮我打开停一下"],
  );
  assert.ok(
    f.calls.some(
      (c) =>
        c.type === "trace" &&
        c.action === "speechFragment" &&
        c.result === "stale",
    ),
  );
});

test("Only the interrupt control stops locally. Typed and spoken words always reach the planner", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.live.type("取消");
  f.input("停");
  f.delegate("stop");
  await wait(345);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["取消", "停"],
  );
  assert.equal(f.calls.filter((c) => c.type === "stopVisual").length, 0);
  f.live.interrupt();
  assert.equal(f.calls.filter((c) => c.type === "stopVisual").length, 1);
});

test("A delegation for an earlier audio offset cannot split later dictation into independent commands", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  const transcript = (id: string, delta: string, end_ms: number) =>
    f.io.event({
      type: "session.input_transcript.delta",
      event_id: id,
      delta,
      end_ms,
    });
  transcript("1", "输入", 500);
  f.io.event({
    type: "session.delegation.created",
    offset_ms: 500,
    delegation: { id: "pre", target: "responses" },
  });
  transcript("2", "我是觉醒，", 1200);
  transcript("2", "我是觉醒，", 1200);
  await wait(560);
  transcript("3", "这是我发出的消息，", 2200);
  await wait(640);
  transcript("4", "然后发送", 3200);
  f.delegate("done");
  await wait(400);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["输入我是觉醒，这是我发出的消息，然后发送"],
  );
  assert.equal(
    f.calls.some((c) => c.type === "cancelVisual"),
    false,
  );
});
test("Do not dispatch during ongoing speech even after a long gap in transcript events", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("en", "", undefined, true);
  f.input("Write ");
  f.delegate("pre");
  for (let i = 0; i < 27; i++) {
    f.io.levels(0.6, 0);
    f.io.levels(0.6, 0);
    f.io.levels(0.6, 0);
    await wait(100);
  }
  assert.equal(
    f.calls.some((c) => c.type === "visual"),
    false,
  );
  f.io.levels(0, 0);
  f.input("Close the window, as text.");
  f.delegate("complete");
  await wait(440);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["Write Close the window, as text."],
  );
});

test("Repeated event IDs, identical words and mixed language fragments preserve the full spoken text once", async (t) => {
  await Promise.all(
    utteranceCases.map(async ({ text }) => {
      const f = fixture(true, async () => ({
        ok: true,
        outcome: { kind: "done" },
      }));
      t.after(() => f.live.end());
      await f.live.start("zh-CN", "", undefined, true);
      for (const [i, delta] of Array.from(text).entries()) {
        const packet = {
          type: "session.input_transcript.delta",
          event_id: String(i),
          start_ms: i * 73,
          end_ms: i * 73 + 70,
          delta,
        };
        f.io.event(packet);
        if (i % 3 === 0) f.io.event(packet);
        if (i === 1) f.delegate("partial");
      }
      f.delegate("completed");
      await wait(510);
      assert.deepEqual(
        f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
        [text],
      );
    }),
  );
});

test("A refused video frame cannot mark the live screen as shared. The next accepted frame recovers", async (t) => {
  const f = fixture(true);
  t.after(() => f.live.end());
  let accept = false;
  f.transport.video = async () => accept;
  await f.live.start("zh-CN", "", undefined, true);
  await wait(220);
  assert.equal(f.view.sharing, false);
  accept = true;
  await wait(650);
  assert.equal(f.view.sharing, true);
  f.io.media?.("confirmed");
  assert.ok(
    f.calls.some(
      (c) =>
        c.type === "trace" && c.action === "screen" && c.result === "confirmed",
    ),
  );
});

test("Live can lag behind the audio. A trailing spoken clause arriving after the old timeout stays in the same request", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  f.input("写下活动安排");
  for (let i = 0; i < 4; i++) f.io.levels(0.66, 0);
  f.io.levels(0, 0);
  await wait(1120);
  assert.equal(
    f.calls.some((c) => c.type === "visual"),
    false,
  );
  f.input("，先别发布");
  f.delegate("final");
  await wait(320);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["写下活动安排，先别发布"],
  );
});

test("An early handoff arriving after the microphone went quiet cannot dispatch a short transcript while its audio tail is still coming", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("en", "", undefined, true);
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j < 4; j++) f.io.levels(0.6, 0);
    await wait(100);
  }
  f.io.levels(0, 0);
  await wait(350);
  f.io.event({
    type: "session.input_transcript.delta",
    delta: "Change the unit",
    start_ms: 4000,
    end_ms: 4200,
  });
  f.delegate("early");
  await wait(365);
  assert.equal(
    f.calls.some((c) => c.type === "visual"),
    false,
  );
  f.io.event({
    type: "session.input_transcript.delta",
    delta: " to meters",
    start_ms: 4200,
    end_ms: 5460,
  });
  f.delegate("complete");
  await wait(370);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["Change the unit to meters"],
  );
});

test("The complete measured tail can settle earlier. Resumed speech still holds and joins the turn", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("en", "", undefined, true);
  const sound = () => {
    for (let i = 0; i < 4; i++) f.io.levels(0.6, 0);
    f.io.levels(0, 0);
  };
  const turns = () =>
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : []));
  const say = (delta: string, start_ms: number, end_ms: number) =>
    f.io.event({
      type: "session.input_transcript.delta",
      delta,
      start_ms,
      end_ms,
    });
  sound();
  say("Write", 4000, 4400);
  await wait(940);
  sound();
  say(" a summary", 4400, 5100);
  await wait(1080);
  assert.deepEqual(turns(), []);
  sound();
  await wait(490);
  assert.deepEqual(turns(), []);
  say(" in English", 5100, 6200);
  await wait(1030);
  assert.deepEqual(turns(), ["Write a summary in English"]);
});
for (const mode of ["stop", "type", "mute", "pause"] as const) {
  test(
    "A microphone interval abandoned before its first transcript stays cancelled: " +
      mode,
    async (t) => {
      const f = fixture(true, async () => ({
        ok: true,
        outcome: { kind: "done" },
      }));
      await f.live.start("zh-CN", "", undefined, true);
      t.after(() => f.live.end());
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      const speak = () => {
        for (let i = 0; i < 4; i++) f.io.levels(0.7, 0);
        f.io.levels(0, 0);
      };
      const turns = () =>
        f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : []));
      speak();
      if (mode === "stop") f.live.interrupt();
      else if (mode === "type") f.live.type("New text");
      else {
        if (mode === "mute") {
          f.live.toggleMute();
          f.live.toggleMute();
        } else {
          f.signal("pause");
          f.signal("resume");
        }
        for (let i = 0; i < 8; i++) await Promise.resolve();
        assert.equal(f.view.muted, false);
      }
      f.input("迟到的旧命令");
      f.delegate("old");
      t.mock.timers.tick(2300);
      const expected = mode === "type" ? ["New text"] : [];
      assert.deepEqual(turns(), expected);
      // A late boundary from the abandoned turn can land immediately
      // before a fresh utterance. It must not shorten that utterance.
      f.delegate("late-old-boundary");
      t.mock.timers.tick(50);
      speak();
      f.input("读出");
      t.mock.timers.tick(450);
      assert.deepEqual(turns(), expected);
      f.input("标题");
      f.delegate("new");
      t.mock.timers.tick(450);
      assert.deepEqual(turns(), [...expected, "读出标题"]);
    },
  );
}
test("Live trailing silence does not discard or merge consecutive measured utterances", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  await f.live.start("zh-CN", "", undefined, true);
  t.after(() => f.live.end());
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const advance = (ms: number) => t.mock.timers.tick(ms);
  const turns = () =>
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : []));
  // Speech length, Live transcript span, offset difference and arrival
  // difference are independent. These intervals came from WebRTC runs.
  const samples = [
    [675, 1000, 400, 419],
    [2071, 2400, 1000, 959],
    [317, 200, 400, 565],
    [2385, 2200, 400, 345],
    [1934, 1800, 400, 532],
    [3284, 3400, 400, 563],
    [1171, 1000, 0, 328],
  ] as const;
  const expected: string[] = [];
  for (const [i, [mic, span, offset, delay]] of samples.entries()) {
    const start_ms = 19800 + i * 6000;
    const end_ms = start_ms + span;
    const delta = i % 2 === 0 ? "重复" : "Another phrase";
    for (let j = 0; j < 4; j++) f.io.levels(0.6, 0);
    advance(mic);
    f.io.levels(0.6, 0);
    f.io.levels(0, 0);
    advance(1300);
    f.io.event({
      type: "session.input_transcript.delta",
      delta,
      start_ms,
      end_ms,
    });
    advance(delay);
    f.io.event({
      type: "session.delegation.created",
      offset_ms: end_ms + offset,
      delegation: { id: String(i), target: "responses" },
    });
    advance(400);
    expected.push(delta);
    assert.deepEqual(turns(), expected);
    await Promise.resolve();
  }
  advance(13000);
  assert.deepEqual(turns(), expected);
  assert.notEqual(f.view.notice, "speechIncomplete");
});

test("The next microphone interval cannot extend the preceding command or inherit its remaining timer", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  await f.live.start("en", "", undefined, true);
  t.after(() => f.live.end());
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const advance = (ms: number) => t.mock.timers.tick(ms);
  const start = () => {
    for (let i = 0; i < 4; i++) f.io.levels(0.6, 0);
  };
  const finish = () => {
    f.io.levels(0.6, 0);
    f.io.levels(0, 0);
  };
  const packet = (delta: string, start_ms: number, end_ms: number) =>
    f.io.event({
      type: "session.input_transcript.delta",
      delta,
      start_ms,
      end_ms,
    });
  const turns = () =>
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : []));
  const predictions = () =>
    f.calls.flatMap((c) =>
      c.type === "prepareVisual" && c.speech ? [c.speech] : [],
    );
  start();
  advance(1125);
  finish();
  advance(1110);
  packet("First", 17200, 18400);
  advance(800);
  assert.deepEqual(turns(), []);
  assert.deepEqual(
    predictions().map((p) => p.text),
    ["First"],
  );
  advance(350);
  start();
  advance(500);
  assert.deepEqual(turns(), ["First"]);
  const accepted = f.calls.find((c) => c.type === "visual");
  assert.equal(accepted?.turn, predictions()[0].turn);
  advance(625);
  finish();
  f.io.event({
    type: "session.delegation.created",
    offset_ms: 19400,
    delegation: { id: "previous", target: "responses" },
  });
  advance(1110);
  packet("Second", 20800, 22000);
  advance(1600);
  assert.deepEqual(turns(), ["First", "Second"]);
  advance(12000);
  assert.deepEqual(turns(), ["First", "Second"]);
  assert.notEqual(f.view.notice, "speechIncomplete");
});

for (const gap of [-100, 0, 400, 850]) {
  test(
    "Read-ahead uses full measured speech without advancing execution, offset " +
      gap,
    async (t) => {
      const f = fixture(true, async () => ({
        ok: true,
        outcome: { kind: "done" },
      }));
      await f.live.start("en", "", undefined, true);
      t.after(() => f.live.end());
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      for (let i = 0; i < 4; i++) f.io.levels(0.6, 0);
      t.mock.timers.tick(1400);
      f.io.levels(0.6, 0);
      f.io.levels(0, 0);
      t.mock.timers.tick(1010);
      f.io.event({
        type: "session.input_transcript.delta",
        delta: "new words",
        start_ms: 32000,
        end_ms: 33400 + gap,
      });
      const prepared = () =>
        f.calls.filter((c) => c.type === "prepareVisual" && c.speech).length;
      t.mock.timers.tick(340);
      assert.equal(prepared(), 0);
      t.mock.timers.tick(30);
      assert.equal(prepared(), gap >= 0 && gap <= 600 ? 1 : 0);
      assert.equal(
        f.calls.some((c) => c.type === "visual"),
        false,
      );
      t.mock.timers.tick(6000);
      assert.deepEqual(
        f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
        ["new words"],
      );
    },
  );
}

for (const mode of ["append", "interrupt", "mute", "text", "end"] as const) {
  test(
    "A late packet or a stopped stream invalidates speech read-ahead: " + mode,
    async (t) => {
      const f = fixture(true, async () => ({
        ok: true,
        outcome: { kind: "done" },
      }));
      await f.live.start("en", "", undefined, true);
      t.after(() => f.live.end());
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      const advance = (ms: number) => t.mock.timers.tick(ms);
      for (let i = 0; i < 4; i++) f.io.levels(0.6, 0);
      advance(1600);
      f.io.levels(0.6, 0);
      f.io.levels(0, 0);
      advance(1056);
      f.io.event({
        type: "session.input_transcript.delta",
        delta: "α",
        start_ms: 49000,
        end_ms: 50600,
      });
      advance(1262);
      const pending = f.calls.flatMap((c) =>
        c.type === "prepareVisual" && c.speech ? [c.speech] : [],
      );
      assert.equal(pending.length, 1);
      assert.equal(
        f.calls.some((c) => c.type === "visual"),
        false,
      );
      if (mode === "append") {
        f.io.event({
          type: "session.input_transcript.delta",
          delta: "β",
          start_ms: 51000,
          end_ms: 51200,
        });
        f.delegate("final");
      }
      if (mode === "end") f.live.end();
      if (mode === "interrupt") f.live.interrupt();
      if (mode === "text") f.live.type("γ");
      if (mode === "mute") f.live.toggleMute();
      advance(15000);
      assert.ok(
        f.calls.some(
          (c) => c.type === "cancelVisual" && c.turn === pending[0].turn,
        ),
      );
      const turns = f.calls.flatMap((c) => (c.type === "visual" ? [c] : []));
      assert.deepEqual(
        turns.map((c) => c.text),
        mode === "append" ? ["αβ"] : mode === "text" ? ["γ"] : [],
      );
      assert.ok(turns.every((c) => c.turn !== pending[0].turn));
    },
  );
}

test("A Live handoff during the next speech interval releases only the earlier words, before the next reply arrives", async (t) => {
  const waiting = Promise.withResolvers<AwakenReply>();
  let count = 0;
  const f = fixture(true, async () =>
    ++count === 1
      ? waiting.promise
      : { ok: true, outcome: { kind: "answer", text: "new" } },
  );
  await f.live.start("en", "", undefined, true);
  t.after(() => f.live.end());
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const advance = (ms: number) => t.mock.timers.tick(ms);
  const start = () => {
    for (let i = 0; i < 4; i++) f.io.levels(0.55, 0);
  };
  const finish = () => {
    f.io.levels(0.55, 0);
    f.io.levels(0, 0);
  };
  const heard = (delta: string, start_ms: number, end_ms: number) =>
    f.io.event({
      type: "session.input_transcript.delta",
      delta,
      start_ms,
      end_ms,
    });
  const handoff = (offset_ms: number) =>
    f.io.event({
      type: "session.delegation.created",
      offset_ms,
      delegation: { id: String(offset_ms), target: "responses" },
    });
  const turns = () =>
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : []));
  start();
  advance(810);
  finish();
  advance(834);
  heard("A", 4000, 4200);
  advance(380);
  start();
  advance(88);
  heard("B", 4600, 4800);
  advance(525);
  heard("C", 4800, 5000);
  handoff(5000);
  advance(200);
  assert.deepEqual(turns(), ["ABC"]);
  f.io.levels(0.5, 0);
  assert.ok(!f.calls.some((c) => c.type === "cancelVisual"));
  advance(400);
  finish();
  advance(410);
  heard("D", 6000, 6200);
  assert.ok(f.calls.some((c) => c.type === "cancelVisual" && c.replacing));
  advance(750);
  heard("E", 7200, 7400);
  handoff(7400);
  advance(300);
  assert.deepEqual(turns(), ["ABC", "DE"]);
  waiting.resolve({ ok: true, outcome: { kind: "answer", text: "old" } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.live.detail().text, "new");
});
test("Overtaking input preserves the words and their pauses without choosing what the user meant", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  await f.live.start("zh-CN", "", undefined, true);
  t.after(() => f.live.end());
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const advance = (ms: number) => t.mock.timers.tick(ms);
  function interval() {
    for (let i = 0; i < 4; i++) f.io.levels(0.6, 0);
    advance(710);
    f.io.levels(0.6, 0);
    f.io.levels(0, 0);
  }
  interval();
  advance(1900);
  f.io.event({
    type: "session.input_transcript.delta",
    delta: "  一二",
    start_ms: 11300,
    end_ms: 12100,
  });
  advance(210);
  interval();
  advance(300);
  f.io.event({
    type: "session.input_transcript.delta",
    delta: " 三四",
    start_ms: 14100,
    end_ms: 14900,
  });
  // A later pause is measured by Live even without a new local meter edge.
  f.io.event({
    type: "session.input_transcript.delta",
    delta: "五六",
    start_ms: 15700,
    end_ms: 16300,
  });
  f.delegate("last");
  advance(400);
  const turns = f.calls.flatMap((c) => (c.type === "visual" ? [c] : []));
  assert.equal(turns.length, 1);
  assert.equal(turns[0].text, "一二 三四五六");
  assert.deepEqual(turns[0].breaks, [2, 5]);
  advance(12000);
  assert.notEqual(f.view.notice, "speechIncomplete");
});

for (const incomplete of [false, true]) {
  test(
    "An early Live boundary alone cannot reject speech, measured deficit: " +
      incomplete,
    async (t) => {
      const f = fixture(true, async () => ({
        ok: true,
        outcome: { kind: "done" },
      }));
      await f.live.start("en", "", undefined, true);
      t.after(() => f.live.end());
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      const advance = (ms: number) => t.mock.timers.tick(ms);
      const turns = () =>
        f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : []));
      for (let j = 0; j < 4; j++) f.io.levels(0.6, 0);
      advance(incomplete ? 4600 : 1080);
      f.io.levels(0.6, 0);
      f.io.levels(0, 0);
      advance(1200);
      f.io.event({
        type: "session.delegation.created",
        offset_ms: 6800,
        delegation: { id: "early", target: "responses" },
      });
      advance(90);
      f.io.event({
        type: "session.input_transcript.delta",
        delta: "Show the graph",
        start_ms: 5000,
        end_ms: 6200,
      });
      advance(2000);
      assert.deepEqual(turns(), []);
      advance(1500);
      assert.deepEqual(turns(), incomplete ? [] : ["Show the graph"]);
      advance(11000);
      assert.equal(f.view.notice === "speechIncomplete", incomplete);
      assert.deepEqual(turns(), incomplete ? [] : ["Show the graph"]);
    },
  );
}

for (const mode of ["late", "ahead", "gap", "stop", "typed"] as const) {
  test(
    "An unconfirmed last audio fragment cannot become a separate command: " +
      mode,
    async (t) => {
      const f = fixture(true, async () => ({
        ok: true,
        outcome: { kind: "done" },
      }));
      await f.live.start("zh-CN", "", undefined, true);
      t.after(() => f.live.end());
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      const advance = (n: number) => t.mock.timers.tick(n);
      const speak = () => {
        for (let i = 0; i < 4; i++) f.io.levels(0.65, 0);
        f.io.levels(0, 0);
      };
      const packet = (delta: string, start_ms: number, end_ms: number) =>
        f.io.event({
          type: "session.input_transcript.delta",
          delta,
          start_ms,
          end_ms,
        });
      const boundary = () =>
        f.io.event({
          type: "session.delegation.created",
          offset_ms: 14200,
          delegation: { id: "end", target: "responses" },
        });
      const turns = () =>
        f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : []));
      // Replay audio and arrival times from a live session. The apparent length
      // of the prefix already covered all of the locally measured speech.
      speak();
      advance(1120);
      packet("请填写", 5200, 6200);
      for (let i = 0; i < 10; i++) {
        advance(698);
        speak();
      }
      packet("这张表，", 6200, 12800);
      advance(1020);
      packet("不要", 13400, 13600);
      if (mode === "ahead" || mode === "gap") boundary();
      if (mode === "stop") f.live.interrupt();
      if (mode === "typed") f.live.type("Show another page");
      advance(mode === "gap" ? 2950 : 772);
      const expected = mode === "typed" ? ["Show another page"] : [];
      assert.deepEqual(turns(), expected);
      packet("提交", 13800, 14000);
      packet("。", 14000, 14200);
      if (mode !== "ahead" && mode !== "gap") boundary();
      advance(350);
      if (mode === "stop" || mode === "typed") {
        assert.deepEqual(turns(), expected);
        speak();
        packet("下一条", 18200, 18600);
        f.delegate("new");
        advance(400);
        assert.deepEqual(turns(), [...expected, "下一条"]);
      } else assert.deepEqual(turns(), ["请填写这张表，不要提交。"]);
    },
  );
}
test("A delayed final packet can reuse only the matching audio boundary", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("en", "", undefined, true);
  for (let i = 0; i < 4; i++) f.io.levels(0.7, 0);
  f.io.levels(0, 0);
  f.io.event({
    type: "session.delegation.created",
    offset_ms: 4900,
    delegation: { id: "current", target: "responses" },
  });
  await wait(590);
  f.io.event({
    type: "session.input_transcript.delta",
    delta: "Show the total",
    start_ms: 4100,
    end_ms: 4900,
  });
  await wait(280);
  assert.deepEqual(
    f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : [])),
    ["Show the total"],
  );
});

test("Awaken warms the link on actual session readiness without sending any prediction or pre-capture command", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "", undefined, true);
  const idx = f.calls.findIndex((c) => c.type === "ready");
  const commands = f.calls.filter((c) => c.type === "prepareVisual");
  assert.ok(
    idx >= 0 && f.calls.findIndex((c) => c.type === "prepareVisual") > idx,
  );
  assert.equal(commands.length, 1);
  assert.equal(commands[0].observe, false);
  assert.equal(
    f.calls.some((c) => c.type === "visual"),
    false,
  );
});

for (const mode of ["arrived", "missing", "stretched", "cancelled"] as const) {
  test(
    "Long audio tails remain one command or none when " + mode,
    async (t) => {
      const f = fixture(true, async () => ({
        ok: true,
        outcome: { kind: "done" },
      }));
      await f.live.start("zh-CN", "", undefined, true);
      t.after(() => f.live.end());
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      const advance = (n: number) => t.mock.timers.tick(n);
      const turns = () =>
        f.calls.flatMap((c) => (c.type === "visual" ? [c.text] : []));
      const speak = (ms: number) => {
        for (let i = 0; i < 4; i++) f.io.levels(0.51, 0);
        advance(ms);
        f.io.levels(0.52, 0);
        f.io.levels(0, 0);
      };
      const heard = (delta: string, start_ms: number, end_ms: number) =>
        f.io.event({
          type: "session.input_transcript.delta",
          delta,
          start_ms,
          end_ms,
        });
      speak(8000);
      heard("输入这段", 5000, 6200);
      f.delegate("early");
      advance(2050);
      assert.deepEqual(turns(), []);
      if (mode === "cancelled") {
        f.live.interrupt();
        heard("发送", 7600, 13000);
        f.delegate("after-stop");
        advance(12000);
        assert.deepEqual(turns(), []);
        assert.notEqual(f.view.notice, "speechIncomplete");
        return;
      }
      heard("文字", 6200, 7600);
      advance(3200);
      assert.deepEqual(turns(), []);
      if (mode !== "missing") {
        heard("，先别发送", 7600, mode === "arrived" ? 13000 : 22000);
        f.delegate("final");
      }
      advance(9600);
      if (mode === "arrived") {
        assert.deepEqual(turns(), ["输入这段文字，先别发送"]);
        return;
      }
      assert.deepEqual(turns(), []);
      assert.equal(f.view.notice, "speechIncomplete");
      heard("发送", 22900, 23500);
      f.delegate("orphan");
      advance(2100);
      assert.deepEqual(turns(), []);
      speak(1000);
      heard("换个页面", 25500, 26500);
      f.delegate("fresh");
      advance(390);
      assert.deepEqual(turns(), ["换个页面"]);
    },
  );
}

test("Direct insertion and an accepted preview append once without a second approval", async (t) => {
  const f = fixture(true, async (c) => ({
    ok: true,
    outcome: {
      kind: c.text === "preview" ? "draft" : "insertDraft",
      text: c.previewTurn ? "preview content" : "direct content",
    },
  }));
  t.after(() => f.live.end());
  await f.live.start("en", "");
  f.live.type("direct");
  await wait(8);
  assert.equal(f.view.pending, undefined);
  assert.deepEqual(f.drafts, ["direct content"]);
  f.live.type("preview");
  await wait(8);
  assert.ok(f.view.pending);
  f.live.type("accept");
  await wait(8);
  f.live.answer(true);
  assert.deepEqual(f.drafts, ["direct content", "preview content"]);
  assert.equal(f.view.notice, "draft");
  const calls = f.calls.filter((c) => c.type === "visual");
  assert.equal(calls[2]?.previewTurn, calls[1]?.turn);
  assert.equal(f.view.pending, undefined);
});
test("A delayed insertion cannot follow the user to another chat", async (t) => {
  const done = Promise.withResolvers<boolean>();
  const f = fixture(true, async () => {
    await done.promise;
    return { ok: true, outcome: { kind: "insertDraft", text: "private note" } };
  });
  t.after(() => f.live.end());
  await f.live.start("en", "");
  f.live.type("insert");
  f.changeChat();
  done.resolve(true);
  await wait(8);
  assert.deepEqual(f.drafts, []);
  assert.equal(f.view.notice, "chatChanged");
});
test("After a stop, a manual pause never replays the previous action", async (t) => {
  const f = fixture(true, async () => ({
    ok: true,
    outcome: { kind: "done" },
  }));
  t.after(() => f.live.end());
  await f.live.start("zh-CN", "");
  f.live.type("看一下排期");
  await wait(8);
  f.signal("interrupt");
  f.signal("pause");
  f.signal("resume");
  await wait(20);
  assert.equal(f.calls.filter((c) => c.type === "visual").length, 1);
});
