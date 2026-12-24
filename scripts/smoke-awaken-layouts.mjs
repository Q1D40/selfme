// node --import tsx scripts/smoke-awaken-layouts.mjs
// No host input or screen capture. Drive only an isolated hidden renderer.
// A deterministic planner stands in for the API. Clicks must change the real
// page, not a flag in the planner. No personal profile or network is needed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { _electron } from "playwright-core";
import { AwakenVisual } from "../apps/desktop/src/awaken-visual.ts";
import { baseStep } from "../apps/desktop/src/awaken-routes.ts";

const tmp = await mkdtemp(path.join(os.tmpdir(), "selfme-awaken-layouts-"));
const main = path.join(tmp, "main.cjs");
let app;
try {
  await writeFile(
    main,
    `
const {app, BrowserWindow}=require('electron');
app.setPath('userData',__dirname);
app.setPath('sessionData',__dirname);
app.whenReady().then(async ()=>{
  const w=globalThis.fixture=new BrowserWindow({width:900,height:600,show:false,frame:false,webPreferences:{sandbox:true,nodeIntegration:false,backgroundThrottling:false}});
  w.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,cb)=>cb({cancel:true}));
  await w.loadURL('about:blank');
});
`,
  );
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [main, "--mute-audio", "--disable-audio-output"],
    timeout: 15000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(3500);
  for (const platform of ["darwin", "win32"]) {
    for (const scenario of ["complete", "relocated", "incomplete"]) {
      const appName = "Board-" + randomUUID().slice(0, 6);
      const labels =
        platform === "darwin" ? ["图层", "等高线"] : ["Tracks", "Altitude"];
      const query =
        platform === "darwin"
          ? "切换到图层，然后显示等高线"
          : "Show Tracks then display Altitude";
      await page.setContent(
        "<style>button{position:absolute; width:160px;height:65px}body{font:26px sans-serif} </style><main></main><output></output>",
      );
      await page.evaluate(
        ({ labels, scenario, reverse }) => {
          const log = (window.hits = []);
          const draw = (index) => {
            const first = reverse !== (index === 1);
            const nodes = [labels[index], "Other"].map((label, i) => {
              const b = document.createElement("button");
              b.textContent = label;
              b.style.left = (first === (i === 0) ? 113 : 565) + "px";
              b.style.top = (index === 0 ? 120 : 345) + "px";
              b.onclick = () => {
                log.push(label);
                if (i > 0) throw Error("Wrong target");
                if (index === 1 && scenario === "incomplete") {
                  b.disabled = true;
                  return;
                }
                document.querySelector("output").textContent += label + " ";
                if (!index) draw(1);
                else document.querySelector("main").replaceChildren();
              };
              return b;
            });
            document.querySelector("main").replaceChildren(...nodes);
          };
          draw(0);
        },
        { labels, scenario, reverse: platform === "win32" },
      );
      let moved = false,
        plans = 0;
      const positions = new WeakMap();
      const stamp = "isolated";
      const io = {
        platform,
        available: () => true,
        trace() {},
        activity() {},
        close() {},
        hide() {},
        clearGuide() {},
        async capture() {
          const controls = await page.locator("button").evaluateAll((nodes) =>
            nodes.map((e) => {
              const r = e.getBoundingClientRect();
              return {
                label: e.textContent,
                x: Math.round(r.x + r.width / 2),
                y: Math.round(r.y + r.height / 2),
                enabled: !e.disabled,
              };
            }),
          );
          const jpeg = (
            await page.screenshot({ type: "jpeg", scale: "css" })
          ).toString("base64");
          const f = {
            application: appName,
            width: 900,
            height: 600,
            bounds: { x: 0, y: 0, width: 900, height: 600 },
            stamp,
            focus: "canvas",
            search: false,
            jpeg,
          };
          positions.set(f, controls);
          return f;
        },
        async hit(f, a) {
          const label = await page.evaluate(
            ({ x, y }) =>
              document.elementFromPoint(x, y)?.closest("button")?.textContent,
            a.point,
          );
          assert.ok(label);
          return {
            role: platform === "darwin" ? "AXButton" : "ControlType.Button",
            label,
            application: f.application,
            protected: false,
            editable: false,
            launcher: false,
            search: false,
            fence: label,
          };
        },
        async aim(_pos, _click, valid) {
          if (!moved && scenario === "relocated") {
            moved = true;
            await page.evaluate(() => {
              const [a, b] = document.querySelectorAll("button");
              [a.style.left, b.style.left] = [b.style.left, a.style.left];
            });
          }
          return valid();
        },
        stable(a, b) {
          return (
            JSON.stringify(positions.get(a)) ===
            JSON.stringify(positions.get(b))
          );
        },
        async input(_, a, h) {
          assert.equal(a.kind, "click");
          assert.notEqual(h.label, "Other");
          await page.mouse.click(a.point.x, a.point.y);
          return { stamp };
        },
        async plan({ frame }) {
          assert.ok(++plans <= 7, "unbounded replan");
          const visible = (await page.locator("output").textContent())
            .trim()
            .split(" ");
          const checks = labels.flatMap((label, i) =>
            visible.includes(label)
              ? [{ goal: i + 1, evidence: label + " visible in output" }]
              : [],
          );
          const b = positions
            .get(frame)
            .find((b) => b.enabled && b.label === labels[checks.length]);
          return {
            ...(b
              ? { ...baseStep("click", b.label), x: b.x, y: b.y }
              : baseStep("done", "")),
            goals: labels,
            checks,
          };
        },
      };
      const agent = new AwakenVisual(io, "zh-CN", {
        speed: "fast",
        guidance: "",
      });
      try {
        const result = await agent.run(randomUUID(), query, false);
        const actual = await page.evaluate(() => window.hits);
        assert.deepEqual(
          actual,
          labels,
          JSON.stringify({ scenario, platform, result, plans, actual }),
        );
        if (scenario === "incomplete")
          assert.deepEqual(result, { ok: false, error: "uncertain" });
        else assert.deepEqual(result, { ok: true, outcome: { kind: "done" } });
        if (scenario === "relocated") assert.ok(moved && plans >= 4);
        console.log(
          "OK",
          platform,
          scenario,
          actual.length,
          "clicks",
          plans,
          "plans",
        );
      } finally {
        agent.close();
      }
    }
  }
} finally {
  await app?.close();
  await rm(tmp, { force: true, recursive: true });
}
