import { intent } from "./awaken-fixture.ts";
import Ajv from "ajv";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";
import { DesktopPlanner } from "../apps/desktop/src/awaken-planner.ts";
import {
  type Context,
  type Decision,
  VisualError,
  decisionRequest,
  decide,
  readDecision,
} from "../apps/desktop/src/awaken-decision.ts";

const task = (n = 0): Context => ({
  platform: "darwin",
  locale: "zh-CN",
  text: "打开文件并向下滚动",
  recent: ["past"],
  recheck: false,
  steps: Array.from({ length: n }, (_, i) => "step-" + i),
  frame: {
    width: 100,
    height: 150,
    bounds: { x: 0, y: 0, width: 100, height: 150 },
    focus: "local-focus",
    stamp: "local-stamp",
    application: "Desk",
    jpeg: "frame-" + n,
    search: false,
  },
});
const output = (id: string) => ({
  id,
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
            goals: ["Open"],
            checks: [],
            action: {
              kind: "click",
              target: "Open",
              x: 3,
              y: 10,
              desiredState: null,
              finishOnMatch: false,
            },
          }),
        },
      ],
    },
  ],
});
type Req = {
  previous_response_id?: string;
  input: Array<{ content: Array<{ text?: string }> }>;
  store: boolean;
  type: string;
};
async function setup(
  t: TestContext,
  respond: (s: WebSocket, n: number) => void,
  direct = true,
  refuse = false,
) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const addr = server.address();
  if (refuse)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!addr || typeof addr === "string") throw Error();
  let connects = 0,
    credentials = 0;
  const sent: Req[] = [],
    http: Req[] = [],
    log: string[] = [];
  server.on("connection", (s) => {
    connects++;
    s.on("error", () => {});
    s.on("message", (data) => {
      sent.push(JSON.parse(data.toString()));
      respond(s, sent.length);
    });
  });
  const p = new DesktopPlanner({
    available: () => true,
    direct: async () => direct,
    dial: () => new WebSocket("ws://127.0.0.1:" + addr.port),
    credential: async () => {
      credentials++;
      return "never-put-in-body";
    },
    http: async (_url, req) => {
      http.push(JSON.parse(String(req?.body)));
      return Response.json(output("http"));
    },
    trace: (v) => log.push(v.action + "=" + v.result),
  });
  t.after(() => {
    p.close();
    for (const s of server.clients) s.terminate();
    if (!refuse) server.close();
  });
  return {
    p,
    sent,
    http,
    log,
    get connects() {
      return connects;
    },
    get credentials() {
      return credentials;
    },
  };
}
function answer(s: WebSocket, n: number) {
  const response = output("resp_" + n);
  s.send(
    JSON.stringify({ type: "response.created", response: { id: response.id } }),
  );
  s.send(
    JSON.stringify({
      type: "response.output_text.delta",
      delta: '{"kind":"type"}',
    }),
  );
  s.send(JSON.stringify({ type: "response.completed", response }));
}
test("A refused socket enters cooldown once, including when close follows error immediately", async (t) => {
  const r = await setup(t, answer, true, true);
  const signal = new AbortController().signal;
  for (let n = 0; n < 3; n++) {
    r.p.prepare();
    assert.equal((await r.p.plan(task(n), signal)).kind, "click");
  }
  assert.equal(r.http.length, 3);
  assert.equal(r.log.filter((l) => l === "plannerLink=unavailable").length, 1);
  assert.equal(r.credentials, 4); // one handshake and three HTTP requests
});

test("A real loopback socket warms without sending input, then reuses one handshake. An incremental pair never outlives its task or focus", async (t) => {
  const r = await setup(t, answer);
  r.p.prepare();
  r.p.prepare();
  for (let i = 0; i < 100 && !r.log.length; i++) await wait(10);
  assert.equal(r.connects, 1);
  assert.equal(r.sent.length, 0);
  const signal = new AbortController().signal;
  for (const n of [0, 1, 2]) {
    const d = await r.p.plan(task(n), signal);
    assert.equal(d.kind, "click");
  }
  assert.deepEqual(
    r.log.filter(
      (l) =>
        l.startsWith("planAccepted") ||
        l.startsWith("planFirst") ||
        l.startsWith("planDecode"),
    ),
    Array.from({ length: 3 }, () => [
      "planAccepted=done",
      "planFirst=done",
      "planDecode=done",
    ]).flat(),
  );
  const changed = task(3);
  changed.frame!.focus = "other";
  await r.p.plan(changed, signal);
  await r.p.plan(task(4), new AbortController().signal);
  assert.equal(r.http.length, 0);
  assert.equal(r.connects, 1);
  assert.equal(r.credentials, 1);
  assert.deepEqual(
    r.sent.map((v) => v.previous_response_id),
    [undefined, "resp_1", undefined, undefined, undefined],
  );
  for (const [n, v] of r.sent.entries()) {
    assert.equal(v.type, "response.create");
    assert.equal(v.store, false);
    assert.ok(JSON.stringify(v).includes("frame-" + n));
    assert.doesNotMatch(
      JSON.stringify(v),
      /local-focus|local-stamp|never-put-in-body/,
    );
    const c = JSON.parse(v.input[0].content[0].text!);
    assert.equal(!!c.recent, n !== 1);
  }
});
test("An explicitly evicted parent gets exactly one complete HTTP decision, then stays on HTTP for this backoff", async (t) => {
  const r = await setup(t, (s, n) =>
    n === 1
      ? answer(s, n)
      : s.send(
          JSON.stringify({
            type: "error",
            status: 400,
            error: { code: "previous_response_not_found" },
          }),
        ),
  );
  const signal = new AbortController().signal;
  await r.p.plan(task(0), signal);
  await r.p.plan(task(1), signal);
  await r.p.plan(task(2), signal);
  assert.equal(r.sent.length, 2);
  assert.equal(r.http.length, 2);
  assert.equal(r.http[0].previous_response_id, undefined);
  assert.ok(JSON.stringify(r.http[0]).includes("past"));
});
test("A corporate proxy keeps all requests on the Electron HTTP transport", async (t) => {
  const r = await setup(t, answer, false);
  const d = await r.p.plan(task(), new AbortController().signal);
  assert.equal(d.kind, "click");
  assert.equal(r.connects, 0);
  assert.equal(r.http.length, 1);
});
test("Overlapping speech can warm only one empty connection. It is used only after the active decision is cancelled", async (t) => {
  const arrived = Promise.withResolvers<void>();
  const r = await setup(t, (s, n) => {
    if (n === 1) return arrived.resolve();
    answer(s, n);
  });
  const a = new AbortController();
  const first = r.p.plan(task(), a.signal);
  await arrived.promise;
  r.p.prepare(true);
  r.p.prepare(true);
  for (let i = 0; i < 100 && r.connects < 2; i++) await wait(10);
  assert.equal(r.connects, 2);
  assert.equal(r.sent.length, 1);
  assert.equal(r.http.length, 0);
  a.abort();
  await assert.rejects(first, { code: "cancelled" });
  const next = await r.p.plan(task(1), new AbortController().signal);
  assert.equal(next.kind, "click");
  assert.equal(r.sent[1].previous_response_id, undefined);
  assert.equal(r.connects, 2);
  assert.equal(r.http.length, 0);
});
test("Unconfirmed sound, pause and close cannot send an extra decision or revive the waiting socket", async (t) => {
  const arrived = Promise.withResolvers<WebSocket>();
  const r = await setup(t, (s, n) => {
    if (n === 1) arrived.resolve(s);
    else answer(s, n);
  });
  const a = new AbortController();
  const first = r.p.plan(task(), a.signal);
  const s = await arrived.promise;
  r.p.prepare(true);
  for (let i = 0; i < 100 && r.connects < 2; i++) await wait(10);
  answer(s, 1);
  assert.equal((await first).kind, "click");
  assert.equal(r.sent.length, 1);
  r.p.pause();
  await r.p.plan(task(1), new AbortController().signal);
  assert.equal(r.connects, 3);
  assert.equal(r.sent.length, 2);
  assert.equal(r.http.length, 0);
  r.p.close();
  r.p.prepare(true);
  await assert.rejects(r.p.plan(task(), a.signal), { code: "cancelled" });
  assert.equal(r.connects, 3);
});
test("Cancelling an in-flight decision retires its connection and late result. A new turn starts without a parent", async (t) => {
  const arrived = Promise.withResolvers<void>();
  const r = await setup(t, (s, n) => {
    if (n === 1) {
      arrived.resolve();
      return;
    }
    answer(s, n);
  });
  const a = new AbortController();
  const pending = r.p.plan(task(), a.signal);
  await arrived.promise;
  a.abort();
  await assert.rejects(pending, { code: "cancelled" });
  const next = await r.p.plan(task(), new AbortController().signal);
  assert.equal(next.kind, "click");
  assert.equal(r.connects, 2);
  assert.equal(r.http.length, 0);
  assert.equal(r.sent[1].previous_response_id, undefined);
});
for (const fault of ["lost", "quota", "partial", "mixed", "wrong-id"])
  test("No HTTP replay or partial action after " + fault, async (t) => {
    const r = await setup(t, (s) => {
      if (fault === "lost") return s.terminate();
      if (fault === "quota")
        return s.send(
          JSON.stringify({
            type: "error",
            status: 429,
            error: { code: "insufficient_quota" },
          }),
        );
      const response = output("one");
      if (fault === "partial") response.status = "incomplete";
      if (fault === "mixed")
        response.output.push({ type: "function_call", content: [] });
      if (fault === "wrong-id")
        s.send(
          JSON.stringify({ type: "response.created", response: { id: "two" } }),
        );
      s.send(JSON.stringify({ type: "response.completed", response }));
    });
    await assert.rejects(r.p.plan(task(), new AbortController().signal), {
      code:
        fault === "lost" ? "network" : fault === "quota" ? "quota" : "protocol",
    });
    assert.equal(r.http.length, 0);
  });

test("The receipt step on both transports is read-only, even after a streamed click proposal", async (t) => {
  const c = {
    ...task(1),
    deliveryCheck: { sentText: "Good morning", retry: false },
  };
  const r = await setup(t, (s, n) => {
    if (n > 1) {
      answer(s, n);
      return;
    }
    const response = output("resp_" + n);
    response.output[0].content[0].text = JSON.stringify({
      kind: "done",
      delivery: "visible",
      text: "",
    });
    s.send(
      JSON.stringify({
        type: "response.created",
        response: { id: response.id },
      }),
    );
    s.send(JSON.stringify({ type: "response.completed", response }));
  });
  const signal = new AbortController().signal;
  const d = await r.p.plan(c, signal);
  assert.equal(d.delivery, "visible");
  assert.equal(d.kind, "done");
  await assert.rejects(r.p.plan(c, signal), { code: "protocol" });
  assert.equal(r.sent.length, 2);
  assert.equal(r.http.length, 0);
  const h = await setup(t, answer, false);
  await assert.rejects(h.p.plan(c, signal), { code: "protocol" });
  assert.equal(h.http.length, 1);
  for (const msg of [...r.sent, ...h.http]) {
    assert.ok(JSON.stringify(msg).includes("desktop_delivery"));
    assert.ok(!JSON.stringify(msg).includes("sendChat"));
    assert.ok(!JSON.stringify(msg).includes("never-put-in-body"));
  }
});

const checkChat = {
  kind: "sendChat",
  target: "发送",
  message: { recipient: "设计组", audience: "group", goal: null },
  text: "周五见",
  x: 51,
  y: 75,
  checks: [],
};
const envelope = (o: object) => {
  const response = output("resp_2");
  response.output[0].content[0].text = JSON.stringify(o);
  return response;
};
test("A focused draft gets an independent short review on both transports", async (t) => {
  const r = await setup(t, (s, n) =>
    n === 1
      ? answer(s, n)
      : s.send(
          JSON.stringify({
            type: "response.completed",
            response: envelope(checkChat),
          }),
        ),
  );
  const signal = new AbortController().signal;
  await r.p.plan(task(), signal);
  const check = {
    ...task(1),
    text: "发吧",
    draftReady: true,
    intent: intent("send", { quote: "发", relation: "continue" }),
    interrupted: {
      utterances: ["上一个被打断的片段"],
      inputs: ["private-step"],
    },
    checkVisibleDraft: true,
    recent: ["never-pass-the-answer"],
    guidance: "old-guidance",
  };
  const d = await r.p.plan(check, signal);
  assert.equal(d.kind, "sendChat");
  assert.equal(d.message?.recipient, "设计组");
  const request = r.sent[1] as Req & { text: { format: { name: string } } };
  assert.equal(request.previous_response_id, undefined);
  assert.equal(request.text.format.name, "desktop_draft");
  assert.match(JSON.stringify(request.input), /上一个被打断的片段/);
  assert.doesNotMatch(JSON.stringify(request.input), /private-step/);
  assert.doesNotMatch(
    JSON.stringify(request),
    /never-pass-the-answer|old-guidance|resp_1|设计组/,
  );
  const fallback = await decide("synthetic", check, signal, async (_, init) => {
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.text, request.text);
    return Response.json(envelope(checkChat));
  });
  assert.deepEqual(d, fallback);
  assert.equal(r.http.length, 0);
});
test("Draft review rejects arbitrary actions, missing fields, generic handoffs and ambiguous readbacks", () => {
  const unknown = {
    ...checkChat,
    message: null,
    x: null,
    y: null,
    kind: "unverified",
  };
  for (const invalid of [
    { ...checkChat, kind: "click" },
    { ...checkChat, kind: "handoff" },
    { ...checkChat, key: "Return" },
    { ...checkChat, x: null },
    { ...checkChat, message: null },
    { ...checkChat, checks: undefined },
  ])
    assert.throws(
      () => readDecision(envelope(invalid), 200, false, true),
      /protocol/,
    );
  for (const invalid of [
    unknown,
    { ...unknown, kind: "ask", target: "authorization" },
  ])
    assert.throws(
      () => readDecision(envelope(invalid), 200, false, true),
      /unverifiedDraft/,
    );
  const question = readDecision(
    envelope({
      ...unknown,
      kind: "ask",
      target: "recipient",
      text: "发给谁？",
    }),
    200,
    false,
    true,
  );
  assert.equal(question.kind, "ask");
});

test("Every desktop action has one strict wire shape shared by the API and the local parser", () => {
  const format = decisionRequest(task()).text.format;
  assert.equal(format.name, "desktop_step");
  assert.equal(format.strict, true);
  const valid = new Ajv().compile(format.schema);
  const target = { target: "pane" },
    point = { ...target, x: 13, y: 16 },
    drag = { ...point, x2: 28, y2: 32 },
    box = { ...drag, text: "caption" },
    windowMove = { ...drag, placement: "center" },
    text = { text: "note" },
    editor = { ...text, body: "literal", message: null, finishOnMatch: true },
    message = { recipient: "room", audience: "group", goal: 1 };
  // A new executor operation also needs a positive wire example here.
  const examples = {
    done: {},
    wait: {},
    clearGuide: {},
    endAwaken: {},
    quitStudio: {},
    hideStudio: {},
    showStudio: { finishOnMatch: true },
    answer: text,
    read: text,
    draft: text,
    insertDraft: text,
    search: text,
    ask: { ...target, ...text },
    handoff: { target: "access" },
    openApp: target,
    selectTab: { slots: [2], finishOnMatch: false },
    closeTabs: { slots: [1, 2], finishOnMatch: true },
    returnWindow: { slots: [1] },
    visitSite: { target: "preferred", text: "https://example.org/" },
    activateApp: target,
    quitApp: target,
    minimizeWindow: target,
    maximizeWindow: target,
    restoreWindow: target,
    closeWindow: { ...target, placement: null },
    moveWindow: windowMove,
    resizeWindow: windowMove,
    click: { ...point, desiredState: null, finishOnMatch: false },
    rightClick: point,
    doubleClick: point,
    enterApp: point,
    move: point,
    hold: point,
    scroll: { ...point, deltaY: 10 },
    drag,
    box,
    circle: box,
    arrow: box,
    key: { key: "Tab", x: null, y: null, text: "", body: null },
    type: { ...target, ...editor },
    focusAndType: { ...point, ...editor },
    composeChat: { x: 17, y: 23, ...text, body: "literal", message },
    sendChat: { ...point, text: "", body: "existing", message },
    fillFields: {
      finishOnMatch: true,
      fields: [
        { x: 4, y: 6, value: "one" },
        { x: 8, y: 10, value: "two" },
      ],
    },
    pressSeries: {
      buttons: [
        { x: 4, y: 6, label: "1" },
        { x: 8, y: 10, label: "2" },
      ],
    },
  } satisfies Record<Decision["kind"], object>;
  for (const [kind, params] of Object.entries(examples)) {
    const action = { kind, ...params };
    const packet = {
      relation: "new",
      intent: "ordinary",
      pointerOnly: false,
      readings: [],
      goals: ["result"],
      checks: [],
      action,
    };
    assert.ok(valid(packet), kind);
    assert.equal(readDecision(envelope(packet)).kind, kind);
    for (const field of [...Object.keys(action), "unexpected"]) {
      const bad = {
        ...packet,
        action: {
          ...action,
          [field]: field === "unexpected" ? true : undefined,
        },
      };
      assert.equal(valid(bad), false, kind + " " + field);
      assert.throws(() => readDecision(envelope(bad)), VisualError);
    }
  }
});
