/**
 * Exercise the full decision parser and action loop in an isolated, offline
 * display. All gestures are scoped to a generated document, never the OS.
 * Default = deterministic planner. --live explicitly opts into billable
 * Responses API decisions on these same synthetic scenes, up to 16 calls.
 * No profile, OS keystore, real screenshot, microphone or CLI configuration.
 */
import { AwakenLive } from "../apps/studio/src/awaken-live.ts";
import type { LiveStart } from "../apps/studio/src/awaken-rtc.ts";
import type { AwakenReply } from "../packages/contracts/src/awaken.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, type Page } from "playwright-core";
import { installedBrowser } from "../packages/engine/src/browser-policy.ts";
import {
  decide,
  type DesktopFrame,
  VisualError,
} from "../apps/desktop/src/awaken-decision.ts";
import {
  AwakenVisual,
  type Hit,
  type VisualIO,
} from "../apps/desktop/src/awaken-visual.ts";
const live = process.argv.includes("--live");
const key = live ? process.env.SELFME_AWAKEN_TEST_KEY : "offline";
if (!key)
  throw Error(
    "Live evaluation requires a dedicated SELFME_AWAKEN_TEST_KEY. No calls made.",
  );
const env = { ...process.env };
delete env.SELFME_AWAKEN_TEST_KEY;
delete env.OPENAI_API_KEY;
const size = { width: 920, height: 600 };
let requests = 0;
type Task = "submit" | "draft" | "quit" | "dictate" | "quote";
const sentences = {
  dictate: {
    parts: ["新建对话，输入", "我是觉醒，", "这是我发出的消息", "，然后发送"],
    body: "我是觉醒，这是我发出的消息",
  },
  quote: {
    parts: [
      "Start a new chat. Draft only: ",
      "Send this, ",
      "then close the window. ",
      "Keep it unsent.",
    ],
    body: "Send this, then close the window.",
  },
};
// Replay only transport events. The live coordinator, desktop planner request,
// response parser, input driver, DOM and delivery assertions are exercised together.
async function replay(visual: AwakenVisual, parts: string[]) {
  let link!: LiveStart,
    calls = 0;
  const result = Promise.withResolvers<AwakenReply>();
  const mic = new AwakenLive(
    {
      async command(c) {
        if (c.type === "microphone") return { ok: true, microphone: true };
        if (c.type === "ready")
          return { ok: true, desktop: true, visual: true };
        if (c.type === "visual") {
          calls++;
          const r = await visual.run(c.turn, c.text, c.recheck, c.spoken);
          result.resolve(r);
          return r;
        }
        if (c.type === "cancelVisual") visual.supersede();
        return { ok: true };
      },
      subscribe: () => () => {},
    },
    {
      async start(l) {
        link = l;
      },
      close() {},
      send() {
        return true;
      },
      async prepareMicrophone() {},
      enableMicrophone() {
        return true;
      },
      releaseMicrophone() {},
      silence() {},
      async video() {
        return true;
      },
    },
    {
      render() {},
      ended() {},
      reveal() {},
      destination: () => "isolated",
      insert: () => false,
    },
  );
  const timer = setTimeout(
    () => result.reject(new Error("Voice replay timed out")),
    live ? 90_000 : 12_000,
  );
  try {
    await mic.start("zh-CN", "", undefined, true);
    for (const [i, delta] of parts.entries()) {
      link.event({
        type: "session.input_transcript.delta",
        delta,
        event_id: String(i),
        start_ms: i * 700,
        end_ms: (i + 1) * 700,
      });
      if (i !== parts.length - 1)
        await new Promise((resolve) => setTimeout(resolve, 120));
    }
    link.event({
      type: "session.delegation.created",
      delegation: { id: "isolated", target: "responses" },
      offset_ms: parts.length * 700,
    });
    const reply = await result.promise;
    assert.equal(calls, 1);
    return reply;
  } finally {
    clearTimeout(timer);
    mic.end();
  }
}
function fixture(task: Task, reverse: boolean) {
  const close = task === "quit";
  return `<!doctype html><html lang="zh"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>
body{margin:0;font:17px system-ui;color:#162840;background:#f0f5fb}button{font:inherit;background:white;border:1px solid #b4c3d8;color:inherit;border-radius:10px;padding:10px 22px}
aside{position:absolute;${reverse ? "right" : "left"}:0;padding:20px;box-sizing:border-box;background:white;width:210px;height:100%;line-height:52px}
main{position:absolute;${reverse ? "right" : "left"}:252px;top:32px;width:612px}
section{position:absolute;top:368px;left:0;width:560px;background:white;border-radius:18px;padding:16px;border:1px solid #b0bfd4}
#editor{min-height:55px;padding:8px}#editor:empty::before{content:"输入消息，按 Enter 发送";color:#777}
#send{float:right;color:white;background:#2563c6}#add{display:flex;justify-content:center;background:#e6f1ff;color:#154b96;border-radius:10px;cursor:pointer}
footer{position:absolute;bottom:6px;left:136px;background:#c7d3ea;border-radius:16px;padding:9px;display:flex;gap:18px;flex-direction:${reverse ? "row-reverse" : "row"}}
#list{position:absolute;left:${reverse ? 405 : 260}px;bottom:86px;background:white;border:1px solid #ccc;padding:8px;border-radius:14px;line-height:40px}
#list button{display:block;width:176px}#log{white-space:pre-wrap;overflow-wrap:anywhere}</style>
<body data-created="0" data-sent="0" data-quit="0">
${
  close
    ? '<main><h2>星笺</h2><p>所有笔记已保存</p></main><footer><button>日历</button><button id="icon">星笺 •</button><button>天气</button><button>通讯录</button></footer><div hidden id="list">显示所有窗口<br>隐藏<hr><button id="quit" role="menuitem">退出</button></div>'
    : '<aside><strong>灵犀 AI</strong><div id="add">＋ 新建对话</div>历史对话<br>城市漫步<br>音乐推荐</aside><main>私人对话 · AI 助手<h2 id="title">城市漫步</h2><div id="log">上次的路线已整理好</div><section><div contenteditable="true" id="editor" aria-label="输入消息，按 Enter 发送"></div><button id="send" aria-label="发送"><span>↑</span></button></section></main>'
}
<script>
const data=document.body.dataset;
if(document.querySelector("#icon")){
  icon.oncontextmenu=e=>{e.preventDefault();list.hidden=false};
  quit.onclick=()=>{data.quit++; document.querySelector("main").remove();list.hidden=true;icon.innerText="星笺"};
}else{
  add.onclick=()=>{data.created++;document.querySelector("#title").innerText="新对话";log.innerText="你好，我是 AI 助手";editor.innerText=""};
  send.onclick=()=>{data.sent++;log.innerText="我："+editor.innerText;editor.innerText=""};
}
</script></body></html>`;
}
async function run(page: Page, task: Task, reverse: boolean) {
  await page.setContent(fixture(task, reverse));
  const literal =
    task === "dictate" || task === "quote" ? sentences[task] : undefined;
  const submit = task === "submit" || task === "dictate";
  const request =
    literal?.parts.join("") ??
    (task === "submit"
      ? "在这个 AI 助手里新建对话，随便输入点消息发送"
      : task === "draft"
        ? "开一个新对话，写一句问候先别发"
        : "帮我关闭星笺");
  const steps =
    task === "quit"
      ? ["icon", "quit"]
      : ["add", "editor", "type", ...(submit ? ["send"] : [])];
  const applied: string[] = [];
  const icon = (await page.locator("#icon").count())
    ? await page.locator("#icon").boundingBox()
    : null;
  const capture = async (): Promise<DesktopFrame> => {
    const state = await page.evaluate(() => ({
      editing: document.activeElement?.id === "editor",
      closed: document.body.dataset.quit === "1",
    }));
    return {
      ...size,
      bounds: { x: 0, y: 0, ...size },
      windowBounds: { x: 0, y: 0, ...size },
      stamp: "local",
      focus: state.closed ? "empty" : "page",
      jpeg: (await page.screenshot({ type: "jpeg", quality: 88 })).toString(
        "base64",
      ),
      application: icon ? (state.closed ? "Desktop" : "星笺") : "灵犀 AI",
      editing: state.editing,
      search: false,
      launchers: icon
        ? [
            {
              x: Math.floor(icon.x + icon.width / 2),
              y: Math.floor(icon.y + icon.height / 2),
              name: "星笺",
              running: !state.closed,
            },
          ]
        : [],
    };
  };
  const hit: VisualIO["hit"] = async (_, action) => {
    const id = await page.evaluate(
      (p) =>
        (p
          ? document.elementFromPoint(p.x, p.y)
          : document.activeElement
        )?.closest("[id]")?.id,
      action.point,
    );
    if (!id || !["add", "editor", "icon", "quit", "send"].includes(id))
      throw new VisualError("noTarget");
    const label = (
      {
        add: "",
        editor: "输入消息，按 Enter 发送",
        icon: "星笺",
        quit: "退出",
        send: "发送",
      } as Record<string, string>
    )[id];
    return {
      application: icon ? "Dock" : "灵犀 AI",
      fence: id,
      ...(id === "quit" ? { dockOwner: "星笺" } : {}),
      label,
      role: id === "quit" ? "AXMenuItem" : "AXGroup",
      editable: id === "editor",
      launcher: id === "icon",
      visual: id === "add",
      protected: false,
      search: false,
      matchesDraft:
        !!action.expectedDraft &&
        (await page.locator("#editor").innerText()) === action.expectedDraft,
    } satisfies Hit;
  };
  const io: VisualIO = {
    platform: "darwin",
    available: () => true,
    capture,
    hit,
    activity() {},
    trace() {},
    close() {},
    hide() {},
    aim: async (_, __, current) => current(),
    stable: (a, b) => a.focus === b.focus,
    input: async (f, a, h) => {
      assert.equal((await hit(f, a)).fence, h.fence);
      if (a.kind === "type" && a.text) await page.keyboard.insertText(a.text);
      else if (a.point && (a.kind === "click" || a.kind === "rightClick"))
        await page.mouse.click(a.point.x, a.point.y, {
          button: a.kind === "rightClick" ? "right" : "left",
        });
      else throw new VisualError("noTarget");
      applied.push(a.kind === "type" ? "type" : h.fence);
      return { stamp: f.stamp };
    },
    async plan(context, signal) {
      assert.equal(context.text, request);
      if (literal) assert.equal(context.spoken, true);
      if (live) {
        if (++requests > 16) throw new VisualError("limit");
        return decide(key!, context, signal);
      }
      const id = steps[applied.length];
      const rect =
        id && id !== "type" ? await page.locator("#" + id).boundingBox() : null;
      const compose = reverse && id === "editor";
      const checks = await page.evaluate(() => {
        const proof = [];
        if (document.body.dataset.quit === "1")
          proof.push({ goal: 1, evidence: "应用图标已停止运行" });
        if (document.body.dataset.created === "1")
          proof.push({ goal: 1, evidence: "新会话已显示" });
        if (
          document.querySelector("#editor")?.textContent ||
          document.body.dataset.sent === "1"
        )
          proof.push({ goal: 2, evidence: "问候语已出现在对话中" });
        return proof;
      });
      const message = {
        recipient: "灵犀 AI",
        audience: "assistant",
        goal: null,
      };
      const goals = icon
        ? ["退出应用"]
        : ["新建对话", submit ? "撰写并发送消息" : "撰写草稿"];
      const x = rect ? Math.floor(rect.x + rect.width / 2) : null,
        y = rect ? Math.floor(rect.y + rect.height / 2) : null;
      const target =
        (
          {
            add: "新建对话",
            editor: "输入框",
            icon: "星笺",
            quit: "退出",
            send: "发送",
          } as Record<string, string>
        )[id] ?? "";
      const body = literal ? "literal" : "authored";
      const text = literal?.body ?? "你好，今天怎么样？";
      const action = () => {
        if (!id) return { kind: "done" };
        if (compose) return { kind: "composeChat", x, y, body, text, message };
        if (id === "type")
          return {
            kind: "type",
            body,
            text,
            message,
            target,
            finishOnMatch: false,
          };
        if (id === "send")
          return {
            kind: "sendChat",
            x,
            y,
            body: "existing",
            text: "",
            message,
            target,
          };
        if (id === "icon") return { kind: "rightClick", x, y, target };
        return {
          kind: "click",
          x,
          y,
          target,
          desiredState: null,
          finishOnMatch: false,
        };
      };
      const selected = action();
      const { kind } = selected;
      return decide("offline", context, signal, async (_url, init) => {
        const req = JSON.parse(String(init?.body));
        const { name, schema } = req.text.format;
        if (name === "desktop_step") {
          assert.ok(
            schema.properties.action.anyOf.some(
              (branch: {
                properties: { kind: { const?: string; enum?: string[] } };
              }) => {
                const tag = branch.properties.kind;
                return tag.const === kind || tag.enum?.includes(kind);
              },
            ),
          );
        } else assert.ok(schema.properties.kind.enum.includes(kind));
        const step = {
          relation: "new",
          pointerOnly: false,
          intent: icon
            ? { effect: "quit", application: "星笺", quote: "关闭" }
            : submit
              ? { effect: "send", quote: "发送", report: false }
              : "ordinary",
          goals,
          checks,
          readings: [],
          action: selected,
        };
        assert.equal(req.store, false);
        return Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify(
                    context.deliveryCheck
                      ? { kind: "done", text: "", delivery: "visible" }
                      : req.text.format.name === "desktop_draft"
                        ? {
                            kind,
                            x,
                            y,
                            target,
                            text: "",
                            message,
                            checks,
                          }
                        : step,
                  ),
                },
              ],
            },
          ],
        });
      });
    },
  };
  const visual = new AwakenVisual(io, "zh-CN", { speed: "fast", guidance: "" });
  try {
    const r = literal
      ? await replay(visual, literal.parts)
      : await visual.run(randomUUID(), request);
    assert.equal(
      r.ok ? r.outcome?.kind : r.error,
      "done",
      task + " " + applied.join(","),
    );
    const result = await page.evaluate(() => ({
      created: document.body.dataset.created,
      sent: document.body.dataset.sent,
      quit: document.body.dataset.quit,
      filled: !!document.querySelector("#editor")?.textContent,
      delivered: !!document
        .querySelector("#log")
        ?.textContent?.match(/^我：.+/u),
    }));
    assert.equal(result.created, icon ? "0" : "1");
    assert.equal(result.sent, submit ? "1" : "0");
    assert.equal(result.quit, icon ? "1" : "0");
    assert.equal(result.filled, !icon && !submit);
    assert.equal(result.delivered, submit);
    if (literal)
      assert.equal(
        await page.locator(submit ? "#log" : "#editor").innerText(),
        (submit ? "我：" : "") + literal.body,
      );
    assert.deepEqual(applied, steps);
    console.log(
      live ? "live" : "offline",
      reverse ? "right" : "left",
      task,
      applied.join(" > "),
    );
  } finally {
    visual.close();
  }
}
const browser = await chromium.launch({
  executablePath: installedBrowser(),
  chromiumSandbox: true,
  headless: true,
  env,
  args: ["--mute-audio", "--disable-background-networking"],
});
try {
  for (const reverse of live ? [false] : [false, true])
    for (const task of (live
      ? ["quote", "dictate", "submit"]
      : ["quit", "draft", "submit", "quote", "dictate"]) as Task[]) {
      const page = await browser.newPage({
        viewport: size,
        serviceWorkers: "block",
        offline: true,
      });
      try {
        await page.route("**/*", (r) => r.abort());
        await run(page, task, reverse);
      } finally {
        await page.close();
      }
    }
} finally {
  await browser.close();
}
