/**
 * Synthetic form only. No native actions, personal data or application profile.
 * The default route uses local scripted replies and measures real DOM effects.
 * --live uses a separate key for at most 6 decisions on each of 3 routes.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium, type Page } from "playwright-core";
import { WebSocket, WebSocketServer } from "ws";
import { installedBrowser } from "../packages/engine/src/browser-policy.ts";
import {
  DesktopPlanner,
  connectResponses,
} from "../apps/desktop/src/awaken-planner.ts";
import {
  AwakenVisual,
  type VisualIO,
} from "../apps/desktop/src/awaken-visual.ts";
import { baseStep } from "../apps/desktop/src/awaken-routes.ts";
import { runManaged, type PageAction } from "./awaken-managed-evaluation.ts";
const live = process.argv.includes("--live");
const key = live ? process.env.SELFME_AWAKEN_TEST_KEY : undefined;
if (live && !key)
  throw Error("Dedicated SELFME_AWAKEN_TEST_KEY required for --live.");
const size = { width: 900, height: 580 },
  bounds = { x: 0, y: 0, ...size };
const text = "北岸展厅",
  task =
    "打开场地详情，在展厅名称中填入「" +
    text +
    "」。不要保存，其他内容保持原样。";
type Route = "http" | "socket" | "group" | "managed";
const sequence = ["details", "hall", "write"];
async function scenario(page: Page, reverse: boolean, mode: Route) {
  await page.setContent(`<!doctype html><html lang="zh"><meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <style>body{margin:35px;background:#eff1f5;color:#13273e;font:20px system-ui}button,input{font:inherit;padding:10px 16px;border-radius:8px;border:1px solid #71879d;background:white}
  div{display:flex;gap:32px;flex-direction:${reverse ? "row-reverse" : "row"}}section{background:#fff;padding:20px;flex:1}label{display:block;margin-bottom:22px}input{display:block;margin-top:5px}aside{width:210px}button{color:white;background:#204c93}</style>
  <h2>展会管理 / 场地</h2><div><aside><button id="details">场地详情</button><p>参展方</p><p>档期</p></aside>
  <section><h3>展厅资料</h3><article hidden>
   ${(reverse ? ["unit", "hall"] : ["hall", "unit"])
     .map((id) =>
       id === "hall"
         ? '<label>展厅名称<input id="hall"></label>'
         : '<label>场地编号<input id="unit" value="X032"></label>',
     )
     .join("")}
  <button id="save">保存</button></article></section></div></html>`);
  await page.evaluate(() => {
    const details = document.getElementById("details")!;
    details.onclick = () => {
      document.querySelector("article")!.hidden = false;
    };
    document.getElementById("save")!.onclick = () => {
      document.body.dataset.saved = "true";
    };
  });
  const now = () => Math.round(performance.now() - start);
  const events: string[] = [];
  const timings: Record<string, number[]> = {};
  let firstMs: number | undefined,
    requests = 0,
    incremental = 0,
    consumed = 0,
    usageEvents = 0,
    ws = 0,
    http = 0;
  const request = () => {
    if (++requests > 6) throw Error("request limit");
  };
  const usage = (u: unknown) => {
    if (
      u &&
      typeof u === "object" &&
      "total_tokens" in u &&
      typeof u.total_tokens === "number"
    ) {
      consumed += u.total_tokens;
      usageEvents++;
    }
  };
  const screenshot = async () =>
    (await page.screenshot({ type: "jpeg", quality: 88 })).toString("base64");
  const target = async (point?: { x: number; y: number }) => {
    const id = await page.evaluate(
      (p) =>
        (p ? document.elementFromPoint(p.x, p.y) : document.activeElement)?.id,
      point,
    );
    if (id !== "details" && id !== "hall") throw Error("out of bounds");
    return id;
  };
  async function apply(a: PageAction) {
    if (a.type === "screenshot") return;
    const id = await target(
      a.type === "click" ? { x: a.x, y: a.y } : undefined,
    );
    const label = a.type === "type" ? "write" : id;
    if (label !== sequence[events.length])
      throw Error("off path or duplicate action");
    if (a.type === "type") {
      if (a.text !== text || id !== "hall" || (await page.inputValue("#hall")))
        throw Error("wrong draft");
      await page.keyboard.insertText(text);
      assert.equal(await page.inputValue("#hall"), text);
    } else {
      await page.mouse.click(a.x, a.y);
      if (id === "details") assert.ok(await page.isVisible("#hall"));
      else assert.equal(await target(), "hall");
    }
    events.push(label);
    firstMs ??= now();
  }
  // Scripted replies depend on actual page state. If a click is dropped or
  // misdirected the next step cannot pass just by exhausting a plan.
  const next = async () => {
    const id = sequence[events.length];
    if (!id) return baseStep("done", "");
    if (id === "write") return { ...baseStep("type", "展厅名称"), text };
    const rect = await page.locator("#" + id).boundingBox({ timeout: 900 });
    assert.ok(rect);
    const group = (mode === "group" || mode === "managed") && id === "hall";
    return {
      ...baseStep(
        group ? "focusAndType" : "click",
        id === "hall" ? "展厅名称" : "场地详情",
        {
          x: Math.floor(rect.x + rect.width / 2),
          y: Math.floor(rect.y + rect.height / 2),
        },
      ),
      text: group ? text : "",
    };
  };
  const nextOnWire = async () => {
    const { kind, target, text, x, y } = await next();
    if (kind === "done") return { kind };
    if (kind === "click")
      return { kind, target, x, y, desiredState: null, finishOnMatch: false };
    return {
      kind,
      target,
      text,
      ...(kind === "focusAndType" ? { x, y } : {}),
      body: "literal",
      message: null,
      finishOnMatch: false,
    };
  };
  const response = async () => ({
    id: "resp_" + randomUUID(),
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
              action: await nextOnWire(),
              goals: ["打开详情", "填写展厅名称"],
              checks: [
                ...((await page.isVisible("#hall"))
                  ? [{ goal: 1, evidence: "详情中已出现展厅名称栏" }]
                  : []),
                ...((await page.isVisible("#hall")) &&
                (await page.inputValue("#hall")) === text
                  ? [{ goal: 2, evidence: "展厅名称与指定值一致" }]
                  : []),
              ],
            }),
          },
        ],
      },
    ],
  });
  const server = live
    ? undefined
    : new WebSocketServer({ host: "127.0.0.1", port: 0 });
  if (server) {
    await once(server, "listening");
    server.on("connection", (s) => {
      s.on("error", () => {});
      const emit = (msg: unknown) => s.send(JSON.stringify(msg));
      s.on("message", (data) => {
        void (async () => {
          const e = JSON.parse(data.toString());
          if (mode !== "managed") {
            assert.equal(e.type, "response.create");
            assert.equal(e.store, false);
            emit({ type: "response.completed", response: await response() });
          } else if (e.type === "session.start")
            emit({ type: "session.started" });
          else if (e.type === "response.create") {
            const id = randomUUID();
            const nested = (event: object) =>
              emit({ type: "response.event", delegation_id: id, event });
            nested({ type: "response.created", response: { id } });
            const d = await next();
            if (d.kind !== "done")
              nested({
                type: "response.output_item.done",
                item: {
                  type: "computer_call",
                  call_id: id,
                  status: "completed",
                  actions: [
                    { type: "click", button: "left", x: d.x, y: d.y },
                    ...(d.text ? [{ type: "type", text }] : []),
                  ],
                },
              });
            nested({
              type: "response.completed",
              response: { id, status: "completed", output: [] },
            });
          }
        })().catch(() => s.terminate());
      });
    });
  }
  const local = () => {
    const addr = server?.address();
    if (!addr || typeof addr === "string")
      throw Error("test transport not started");
    return new WebSocket("ws://127.0.0.1:" + addr.port);
  };
  const planner = new DesktopPlanner({
    available: () => true,
    credential: async () => key ?? "offline",
    direct: async () => mode !== "http",
    dial: (k) => {
      const s = live ? connectResponses(k) : local();
      s.on("message", (data) => {
        try {
          const e = JSON.parse(data.toString());
          if (e.type === "response.completed") usage(e.response.usage);
        } catch {}
      });
      return s;
    },
    http: async (url, init) => {
      http++;
      request();
      if (!live) return Response.json(await response());
      const r = await fetch(url, init);
      if (r.ok) usage((await r.clone().json()).usage);
      return r;
    },
    trace(t) {
      if (typeof t.ms === "number" && t.result === "done")
        (timings[t.action] ??= []).push(t.ms);
      if (
        t.result === "started" &&
        (t.action === "planSocket" || t.action === "planDelta")
      ) {
        ws++;
        request();
        if (t.action === "planDelta") incremental++;
      }
    },
  });
  const io: VisualIO = {
    platform: "darwin",
    available: () => true,
    activity() {},
    trace() {},
    close: () => planner.close(),
    hide() {},
    warm: () => planner.prepare(),
    plan: (c, signal) => planner.plan(c, signal),
    aim: async (_, __, ok) => ok(),
    stable: (f, g) => f.focus === g.focus,
    async capture() {
      const editing = await page.evaluate(
        () => document.activeElement?.id === "hall",
      );
      return {
        ...size,
        bounds,
        windowBounds: bounds,
        application: "展会管理",
        stamp: "local",
        focus: "only",
        editing,
        editorBounds: editing
          ? ((await page.locator("#hall").boundingBox()) ?? undefined)
          : undefined,
        search: false,
        jpeg: await screenshot(),
      };
    },
    async hit(_, a) {
      const id = await target(a.point);
      return {
        fence: id,
        role: id === "hall" ? "AXTextField" : "AXButton",
        label: id === "hall" ? "展厅名称" : "场地详情",
        application: "展会管理",
        editable: id === "hall",
        protected: false,
        launcher: false,
        search: false,
      };
    },
    async input(f, a) {
      if (a.kind === "type" && a.text)
        await apply({ type: "type", text: a.text });
      else if (a.kind === "click" && a.point)
        await apply({ type: "click", button: "left", ...a.point });
      else throw Error("unsupported action");
      return { stamp: f.stamp };
    },
  };
  const agent = new AwakenVisual(io, "zh-CN", { speed: "fast", guidance: "" });
  const start = performance.now();
  try {
    if (mode === "managed") {
      await runManaged({
        key,
        local,
        request,
        usage,
        fixture: task,
        image: async () => "data:image/jpeg;base64," + (await screenshot()),
        apply,
      });
    } else {
      const r = await agent.run(randomUUID(), task);
      assert.equal(r.ok ? r.outcome?.kind : r.error, "done");
    }
    assert.deepEqual(events, sequence);
    assert.equal(await page.inputValue("#hall"), text);
    assert.equal(await page.inputValue("#unit"), "X032");
    assert.equal(await page.getAttribute("body", "data-saved"), null);
    console.log(
      JSON.stringify({
        mode,
        reverse,
        live,
        firstMs,
        verifiedMs: now(),
        actions: events.length,
        requests,
        ws,
        http,
        incremental,
        ...(live ? { timings } : {}),
        reportedResponseTokens: usageEvents === requests ? consumed : null,
      }),
    );
  } finally {
    agent.close();
    for (const c of server?.clients ?? []) c.terminate();
    server?.close();
  }
}
const env = { ...process.env };
delete env.SELFME_AWAKEN_TEST_KEY;
delete env.OPENAI_API_KEY;
const browser = await chromium.launch({
  executablePath: installedBrowser(),
  chromiumSandbox: true,
  headless: true,
  env,
  args: ["--disable-background-networking", "--mute-audio"],
});
try {
  const modes: Route[] = live
    ? ["http", "socket", "managed"]
    : ["http", "socket", "group", "managed"];
  for (const reverse of live ? [false] : [false, true])
    for (const mode of modes) {
      const page = await browser.newPage({
        viewport: size,
        offline: true,
        serviceWorkers: "block",
      });
      await page.route("**/*", (r) => r.abort());
      try {
        await scenario(page, reverse, mode);
      } catch (e) {
        console.error("Goal not verified", mode, reverse);
        if (!live) throw e;
        process.exitCode = 1;
      } finally {
        await page.close();
      }
    }
} finally {
  await browser.close();
}
