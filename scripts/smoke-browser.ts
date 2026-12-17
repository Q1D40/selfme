import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import type { Page, BrowserContext } from "playwright-core";
import {
  BrowserService,
  BrowserTaskError,
  type BrowserScope,
} from "../packages/engine/src/browser.ts";
import { installedBrowser } from "../packages/engine/src/browser-policy.ts";
import { Store } from "../packages/engine/src/store.ts";

const directory = await mkdtemp(
  path.join(os.tmpdir(), "selfme-browser-smoke-"),
);
const store = new Store(path.join(directory, "state.sqlite"));
const browser =
  process.argv.find((arg) => arg.startsWith("--browser="))?.slice(10) ?? "auto";
assert.ok(browser === "auto" || browser === "chrome" || browser === "edge");
const executablePath = installedBrowser(browser);
assert.ok(
  executablePath,
  "Install Chrome or Edge before the real browser check.",
);
let taps: number[] = [];
let writes = 0,
  active = true;
const server = createServer((req, res) => {
  if (req.url === "/tap") {
    taps.push(Date.now());
    res.end(String(taps.length));
    return;
  }
  if (req.url === "/save") {
    writes++;
    res.end(String(writes));
    return;
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (req.url === "/delayed") {
    res.end(
      '<button disabled>Delayed save</button><script>setTimeout(()=>document.querySelector("button").disabled=false,1800);document.querySelector("button").onclick=()=>fetch("/save",{method:"POST"});</script>',
    );
    return;
  }
  if (req.url === "/redirect-action") {
    res.end(
      `<button onclick="location.href='/after-repeat'">前往下一页</button>`,
    );
    return;
  }
  if (req.url === "/late") {
    res.end(
      '<h1>Late target</h1><script>setTimeout(()=>{const b=document.createElement("button");b.textContent="稍后出现";document.body.append(b)},250)</script>',
    );
    return;
  }
  if (req.url === "/dialog") {
    res.end("<button onclick=\"confirm('Continue?')\">Show dialog</button>");
    return;
  }
  res.end(
    `<!doctype html><title>Browser verification</title><style>body{font:20px system-ui;padding:60px;background:#14221f;color:#eef6f2}input,button{font:inherit;padding:15px;margin:15px}</style><h1>Field Notes</h1><label>笔记<input></label><button>保存笔记</button><button id="more-a">更多操作</button><button id="more-b">更多操作</button><button id="tap" onclick="fetch('/tap',{method:'POST'})">周期点击</button><div role="button" draggable="true" id="drag">拖动项</div><div role="button" id="drop" ondragover="event.preventDefault()" ondrop="event.preventDefault();this.textContent='拖动完成'">目标区域</div><output aria-live="polite">尚未保存</output><script>console.log('page-ready');window.hovered=[];document.querySelectorAll('[id^=more]').forEach(el=>el.onmouseenter=()=>window.hovered.push(el.id));document.querySelector('button').onclick=async()=>{const count=await(await fetch('/save',{method:'POST'})).text();document.querySelector('output').textContent='已保存 '+count+' 条笔记';console.log('saved',count);};</script>`,
  );
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
const port = Number(new URL(url).port);
const external: string[] = [];
let service = new BrowserService(store, () => {}, {
  executablePath,
  openExternal: async (value) => {
    external.push(value);
  },
});
const scope: BrowserScope = {
  runId: randomUUID(),
  conversationId: randomUUID(),
  instructionId: randomUUID(),
  executionEpoch: 0,
  active: () => active,
};
const call = (args: unknown, id = randomUUID(), s = scope) => {
  if (process.env.SELFME_BROWSER_TRACE)
    console.log("browser-check", (args as { operation: string }).operation);
  return service.call(s, id, args);
};
// Introspection is confined to this test-created service, never a user's browser.
const entry = (id: string) =>
  (
    service as unknown as {
      pages: Map<string, { page: Page; context: BrowserContext }>;
    }
  ).pages.get(id)!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
try {
  assert.equal(service.view().status, "idle");
  await call({ operation: "status" });
  assert.equal(service.view().status, "idle");
  const ordinary = await call({ operation: "open_external", url });
  assert.equal(ordinary.value.controlled, false);
  assert.equal(ordinary.value.pageId, undefined);
  assert.deepEqual(external, [url]);
  assert.equal(service.view().status, "idle");
  let current = await call({ operation: "open", url });
  const pageId = String(current.value.pageId);
  assert.equal(current.value.display, "background");
  assert.match(String(current.value.snapshot), /Field Notes/);
  const located = await call({
    operation: "read",
    pageId,
    findText: "field notes",
  });
  assert.equal(located.value.matchFound, true);
  assert.equal(located.value.sourceKind, "page");
  assert.equal(located.value.httpStatus, 200);
  assert.ok(Date.parse(String(located.value.readAt)));
  assert.equal(
    (await call({ operation: "read", pageId, findText: "never appears here" }))
      .value.matchFound,
    false,
  );
  await assert.rejects(
    call({ operation: "read", pageId, display: "window" }),
    /显示方式不能改变/,
  );
  assert.equal(
    (await call({ operation: "read", pageId, display: "background" })).value
      .display,
    "background",
  );
  const background = entry(pageId);
  await background.page.evaluate(() =>
    localStorage.setItem("selfme_fixture", "own-session"),
  );
  current = await call({
    operation: "fill",
    pageId,
    revision: current.value.revision,
    target: { label: "笔记" },
    value: "真实浏览器测试",
  });
  const id = randomUUID(),
    mutation = {
      operation: "click",
      pageId,
      revision: current.value.revision,
      target: { role: "button", name: "保存笔记" },
    };
  await call(mutation, id);
  await call(mutation, id);
  await background.page.getByText("已保存 1 条笔记").waitFor();
  assert.equal(writes, 1, "duplicate calls repeated a submission");
  await assert.rejects(call(mutation), (error: unknown) => {
    const failure = error as { result(): Record<string, any> };
    const value = failure.result();
    assert.equal(value.error.code, "page_changed");
    assert.equal(value.action, "not_started");
    assert.ok(value.page.revision > Number(mutation.revision));
    assert.equal(writes, 1);
    return true;
  });
  await assert.rejects(
    call({ operation: "read", pageId }, randomUUID(), {
      ...scope,
      conversationId: randomUUID(),
    }),
    /不属于/,
  );
  await assert.rejects(
    call({ operation: "read", pageId }, randomUUID(), {
      ...scope,
      executionEpoch: 1,
    }),
    /不属于/,
  );
  const screenshot = await call({ operation: "screenshot", pageId });
  assert.ok(screenshot.image?.imageUrl.startsWith("data:image/png;base64,"));
  assert.ok((await readFile(String(screenshot.value.screenshot))).length > 100);
  assert.ok((await call({ operation: "console", pageId })).value.entries);
  assert.ok((await call({ operation: "network", pageId })).value.entries);
  await service.prefer("auto", service.view().configuration.revision);
  assert.equal(service.view().pages[0].id, pageId);
  await call({ operation: "close", pageId });
  assert.deepEqual(service.view().pages, []);
  await service.close();
  service = new BrowserService(store, () => {}, {
    executablePath,
    openExternal: async (value) => {
      external.push(value);
    },
  });
  assert.deepEqual((await call({ operation: "pages" })).value.pages, []);
  await assert.rejects(call(mutation), (error: unknown) => {
    assert.ok(error instanceof BrowserTaskError);
    assert.equal(error.result().code, "page_unavailable");
    assert.equal(error.details.action, "not_started");
    assert.equal(writes, 1);
    return true;
  });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const resumeURL = url + "notes?filter=pinned";
  let failedPage = "";
  await assert.rejects(
    call({ operation: "open", url: resumeURL }),
    (error: unknown) => {
      assert.ok(error instanceof BrowserTaskError);
      const failure: Record<string, unknown> = error.result();
      assert.equal(failure.code, "page_load_failed");
      assert.equal(failure.ok, false);
      assert.equal(failure.snapshot, undefined);
      assert.equal(failure.url, resumeURL);
      failedPage = String(failure.pageId);
      return true;
    },
  );
  const initialFailure = service.taskPages(scope)[0];
  await assert.rejects(
    call({
      operation: "reload",
      pageId: failedPage,
      revision: initialFailure.revision,
    }),
    (error: unknown) =>
      error instanceof BrowserTaskError &&
      error.code === "page_load_failed" &&
      error.details.pageId === failedPage,
  );
  const failed = service.taskPages(scope)[0];
  assert.ok(failed.revision > initialFailure.revision);
  assert.equal(failed.id, failedPage);
  assert.equal(failed.loadFailed, true);
  assert.equal(failed.url, resumeURL);
  assert.match(
    entry(failedPage).page.url(),
    /^(?:chrome|edge)-error:/,
    "The error document must settle before an immediate reload",
  );
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  assert.equal((await fetch(resumeURL)).status, 200);
  await assert.rejects(
    call({ operation: "read", pageId: failedPage }),
    (error: unknown) => {
      assert.ok(error instanceof BrowserTaskError);
      assert.equal(error.result().code, "page_load_failed");
      assert.equal(error.details.revision, failed.revision);
      return true;
    },
  );
  current = await call({
    operation: "reload",
    pageId: failedPage,
    revision: failed.revision,
  });
  assert.equal(current.value.pageId, failedPage);
  assert.equal(current.value.url, resumeURL);
  assert.match(String(current.value.snapshot), /Field Notes/);
  assert.equal(service.taskPages(scope)[0].loadFailed, undefined);
  assert.equal(writes, 1, "recovering a page must not replay an earlier input");
  assert.equal(
    await entry(String(current.value.pageId)).page.evaluate(() =>
      localStorage.getItem("selfme_fixture"),
    ),
    "own-session",
    "owned profile lost its session after restart",
  );
  await call({ operation: "close", pageId: current.value.pageId });

  const late = await call({ operation: "open", url: url + "late" });
  const ready = await call({
    operation: "wait",
    pageId: late.value.pageId,
    target: { role: "button", name: "稍后出现" },
    delayMs: 3000,
  });
  assert.match(String(ready.value.snapshot), /稍后出现/);
  await call({ operation: "close", pageId: late.value.pageId });
  const missingTarget = await call({ operation: "open", url });
  const noWaitStart = Date.now();
  await assert.rejects(
    call({
      operation: "wait",
      pageId: missingTarget.value.pageId,
      target: { role: "button", name: "不存在的按钮" },
      delayMs: 0,
    }),
    /核对/,
  );
  assert.ok(
    Date.now() - noWaitStart < 1000,
    "Zero wait must not disable the operation timeout",
  );
  await call({ operation: "close", pageId: missingTarget.value.pageId });

  const redirects = await call({
    operation: "open",
    url: url + "redirect-action",
  });
  await assert.rejects(
    call({
      operation: "click",
      pageId: redirects.value.pageId,
      revision: redirects.value.revision,
      target: { role: "button", name: "前往下一页" },
      repeat: { count: 2, intervalMs: 300 },
    }),
    (error: unknown) => {
      const result = (error as { result(): Record<string, any> }).result();
      assert.equal(result.error.code, "page_changed");
      assert.equal(result.repeat.completed, 1);
      assert.equal(result.action, "not_started");
      return true;
    },
  );
  await call({ operation: "close", pageId: redirects.value.pageId });

  const visible = await call({ operation: "open", display: "window", url });
  const visibleId = String(visible.value.pageId),
    window = entry(visibleId);
  assert.equal(visible.value.display, "window");
  assert.equal(
    await window.page.evaluate(() => localStorage.getItem("selfme_fixture")),
    null,
    "background login silently migrated into visible window",
  );
  await window.page.bringToFront();
  const second = await call({
    operation: "open",
    display: "window",
    url: url + "second",
  });
  assert.notEqual(second.value.pageId, visibleId);
  assert.equal(
    await window.page.evaluate(() => document.visibilityState),
    "visible",
    "new task tab stole the active page",
  );
  const secondEntry = entry(String(second.value.pageId));
  const filled = await call({
    operation: "fill",
    pageId: second.value.pageId,
    revision: second.value.revision,
    target: { label: "笔记" },
    value: "inactive task tab",
  });
  assert.equal(
    await secondEntry.page.getByLabel("笔记").inputValue(),
    "inactive task tab",
  );
  assert.equal(
    await window.page.evaluate(() => document.visibilityState),
    "visible",
    "operating a task tab stole focus",
  );
  assert.equal(await window.page.getByLabel("笔记").inputValue(), "");
  let pointerState = await call({ operation: "read", pageId: visibleId });
  const refs = [
    ...String(pointerState.value.snapshot).matchAll(
      /button "更多操作" \[ref=([^\]]+)\]/g,
    ),
  ].map((match) => match[1]);
  assert.equal(
    refs.length,
    2,
    "the AI snapshot did not identify duplicate controls",
  );
  await assert.rejects(
    call({
      operation: "hover",
      pageId: visibleId,
      revision: pointerState.value.revision,
      target: { ref: refs[0], role: "link" },
    }),
    /控件不存在或不唯一/,
  );
  const hoverStarted = Date.now();
  for (const ref of refs)
    pointerState = await call({
      operation: "hover",
      pageId: visibleId,
      revision: pointerState.value.revision,
      target: { ref, role: "button", name: "更多操作" },
    });
  assert.ok(
    Date.now() - hoverStarted < 4000,
    "Pointer rendering must not add display-duration waits to input",
  );
  assert.deepEqual(
    await window.page.evaluate(
      () => (window as unknown as { hovered: string[] }).hovered,
    ),
    ["more-a", "more-b"],
  );
  pointerState = await call({
    operation: "move",
    pageId: visibleId,
    revision: pointerState.value.revision,
    point: { x: 70, y: 80 },
  });
  await assert.rejects(
    call({
      operation: "move",
      pageId: visibleId,
      revision: pointerState.value.revision,
      point: { x: 99999, y: 80 },
    }),
    /视口/,
  );
  pointerState = await call({
    operation: "drag",
    pageId: visibleId,
    revision: pointerState.value.revision,
    target: { role: "button", name: "拖动项" },
    destination: { role: "button", name: "目标区域" },
  });
  assert.match(String(pointerState.value.snapshot), /拖动完成/);
  pointerState = await call({
    operation: "click",
    pageId: visibleId,
    revision: pointerState.value.revision,
    target: { role: "button", name: "周期点击" },
    repeat: { count: 2, intervalMs: 5000 },
  });
  assert.equal(taps.length, 2);
  assert.ok(
    taps[1] - taps[0] >= 4800 && taps[1] - taps[0] < 6500,
    "Browser scheduling must keep cadence without model round-trips",
  );
  assert.equal(
    (pointerState.value.repeat as { completed: number }).completed,
    2,
  );
  const interruptedRepeat = call({
    operation: "click",
    pageId: visibleId,
    revision: pointerState.value.revision,
    target: { role: "button", name: "周期点击" },
    repeat: { count: 2, intervalMs: 1000 },
  }).then(
    () => null,
    (error) => error,
  );
  for (let n = 0; taps.length < 3; n++) {
    assert.ok(n < 100);
    await sleep(10);
  }
  active = false;
  const stopped = await interruptedRepeat;
  assert.equal(stopped.result().error.code, "work_stopped");
  assert.equal(stopped.result().repeat.completed, 1);
  await sleep(1100);
  assert.equal(taps.length, 3, "Paused repetition sent another click");
  active = true;
  const waiting = call({
    operation: "wait",
    pageId: visibleId,
    delayMs: 2000,
  }).then(
    () => null,
    (error) => error,
  );
  await sleep(70);
  active = false;
  assert.ok(await waiting, "wait ignored pause");
  active = true;
  await call({ operation: "handoff", pageId: visibleId });
  for (const operation of [
    "read",
    "screenshot",
    "console",
    "network",
    "close",
    "resume",
  ])
    await assert.rejects(call({ operation, pageId: visibleId }), {
      code: "user_operating",
    });
  await assert.rejects(
    call({ operation: "read", pageId: second.value.pageId }),
    { code: "user_operating" },
  );
  const logsBefore = (await call({ operation: "pages" })).value.pages;
  assert.ok(Array.isArray(logsBefore) && logsBefore.every((p) => p.handedOff));
  await window.page.evaluate(() => {
    console.log("private-handoff-entry");
    document.querySelector("input")!.value = "manual edit";
  });
  const fresh = { ...scope, instructionId: randomUUID() };
  const resumed = await call(
    { operation: "resume", pageId: visibleId },
    randomUUID(),
    fresh,
  );
  assert.match(String(resumed.value.snapshot), /manual edit/);
  assert.ok(
    !JSON.stringify(
      (await call({ operation: "console", pageId: visibleId })).value,
    ).includes("private-handoff-entry"),
  );
  await assert.rejects(
    call({
      operation: "click",
      pageId: second.value.pageId,
      revision: filled.value.revision,
      target: { role: "button", name: "保存笔记" },
    }),
    /版本/,
  );
  await call({ operation: "close", pageId: second.value.pageId });
  current = await call({
    operation: "navigate",
    pageId: visibleId,
    revision: resumed.value.revision,
    url: url + "delayed",
  });
  const pending = call({
    operation: "click",
    pageId: visibleId,
    revision: current.value.revision,
    target: { role: "button", name: "Delayed save" },
  }).then(
    () => null,
    (e) => e,
  );
  await sleep(100);
  active = false;
  assert.ok(await pending, "paused input unexpectedly succeeded");
  await sleep(1900);
  assert.equal(writes, 1, "input continued after pause");
  active = true;
  current = await call({ operation: "read", pageId: visibleId });
  await call({ operation: "handoff", pageId: visibleId });
  assert.equal(
    service.pendingHandoff({ ...scope, runId: randomUUID() }, true),
    undefined,
  );
  assert.equal(service.pendingHandoff(scope)?.confirmed, false);
  await assert.rejects(call({ operation: "read", pageId: visibleId }), {
    code: "user_operating",
  });
  assert.equal(service.pendingHandoff(scope, true)?.confirmed, true);
  await assert.rejects(
    call({
      operation: "click",
      pageId: visibleId,
      revision: current.value.revision,
      target: { id: "untrusted" },
    }),
    { code: "user_operating" },
  );
  const refreshed = await call({ operation: "read", pageId: visibleId });
  assert.ok(Number(refreshed.value.revision) > Number(current.value.revision));
  assert.equal(service.pendingHandoff(scope), undefined);
  await call({ operation: "close", pageId: visibleId });
  current = await call({ operation: "open", url: url + "dialog" });
  const dialogId = String(current.value.pageId);
  current = await call({
    operation: "click",
    pageId: dialogId,
    revision: current.value.revision,
    target: { role: "button", name: "Show dialog" },
  });
  assert.ok(current.value.dialog);
  await call({
    operation: "dialog",
    pageId: dialogId,
    revision: current.value.revision,
    accept: false,
  });
  await call({ operation: "close", pageId: dialogId });
  await assert.rejects(
    call({ operation: "open", url }, randomUUID(), {
      ...scope,
      active: () => false,
    }),
    /暂停/,
  );
  assert.deepEqual(service.view().pages, []);
  console.log(
    JSON.stringify({
      passed: true,
      browser: /edge/i.test(executablePath) ? "Edge" : "Chrome",
      background: true,
      window: true,
      external: true,
      ownSessionPersistence: true,
      serviceRestartRecovery: true,
      conversationAndDisplayIsolation: true,
      manualHandoff: true,
      inactiveTabPreserved: true,
      pausedInputCancelled: true,
      duplicateSaveCount: writes,
      nativeHover: true,
      duplicateRefs: true,
      move: true,
      drag: true,
      timedTaps: taps.length,
      cancellableWait: true,
      userProfileTouched: false,
    }),
  );
} finally {
  active = false;
  await service.close();
  store.close();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
