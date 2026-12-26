import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  browserURL,
  displayBrowserURL,
  installedBrowser,
} from "../packages/engine/src/browser-policy.ts";
import {
  browserCallSchema,
  BROWSER_TOOLS,
} from "../packages/contracts/src/browser.ts";
import { rendererCommandSchema } from "../packages/contracts/src/contracts.ts";
import {
  mcpToolContent,
  mcpToolResult,
} from "../packages/engine/src/tool-content.ts";
import {
  BrowserService,
  BrowserTaskError,
  type BrowserScope,
} from "../packages/engine/src/browser.ts";
import { Store } from "../packages/engine/src/store.ts";
import { prototypeCasesSchema } from "../packages/contracts/src/prototype-workflow.ts";
import { prepareAppCheck } from "../packages/engine/src/app-check.ts";

const scope = (): BrowserScope => ({
  runId: randomUUID(),
  conversationId: randomUUID(),
  executionEpoch: 0,
  instructionId: randomUUID(),
  active: () => true,
});

test("malformed hover requests return usable repair instructions without echoing user content", async (t) => {
  const db = new Store(":memory:");
  const service = new BrowserService(db, () => {});
  t.after(async () => {
    await service.close();
    db.close();
  });
  for (const payload of [
    {},
    { action: "hover", selector: "#private" },
    { operation: "hover", target: { ref: "e1" } },
  ]) {
    await assert.rejects(
      service.call(scope(), randomUUID(), payload),
      (error) => {
        assert.ok(error instanceof BrowserTaskError);
        assert.equal(error.code, "invalid_browser_request");
        assert.equal(error.details.action, "not_started");
        assert.equal(error.result().retryable, true);
        assert.match(error.result().guidance, /operation.+pageId.+revision/i);
        assert.doesNotMatch(
          JSON.stringify(error.result()),
          /private|Invalid option|Unrecognized keys/,
        );
        return true;
      },
    );
  }
  assert.equal(service.view().pages.length, 0);
});

test("continuous hover is distinct from repeating actions and retains page identity", () => {
  const command = {
    operation: "hover",
    pageId: randomUUID(),
    revision: 1,
    target: { ref: "e3" },
    durationMs: 300000,
  };
  assert.ok(browserCallSchema.safeParse(command).success);
  for (const patch of [
    { operation: "click" },
    { durationMs: 0 },
    { durationMs: 600001 },
    { target: undefined },
    { pageId: undefined },
    { delayMs: 500 },
    { repeat: { count: 3, intervalMs: 1000 } },
  ])
    assert.equal(
      browserCallSchema.safeParse({ ...command, ...patch }).success,
      false,
    );
});

test("timed page hover verifies the same node without repeated input, cancels on pause and leaves other tasks free", async (t) => {
  if (!installedBrowser()) return t.skip("No local Chromium browser");
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<button id="hold" onmouseenter="this.textContent='Entered '+(++window.entries)" onclick="this.textContent='Clicked'">Start</button>
      <button id="replace" onmouseenter="setTimeout(()=>this.replaceWith(this.cloneNode(true)),160)">Replace</button>
      <script>window.entries=0</script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const store = new Store(":memory:");
  const browser = new BrowserService(store, () => {});
  t.after(async () => {
    await browser.close();
    store.close();
    server.close();
  });
  const s = scope();
  const call = async (args: object) =>
    (await browser.call(s, randomUUID(), args)).value;
  const opened = await call({ operation: "open", url, display: "background" });
  const pageId = opened.pageId;
  const hover = (revision: unknown, id: string, durationMs: number) =>
    call({ operation: "hover", pageId, revision, target: { id }, durationMs });
  const start = performance.now();
  const held = await hover(opened.revision, "hold", 300);
  assert.deepEqual(held.hover, {
    completed: true,
    elapsedMs: 300,
    durationMs: 300,
  });
  assert.ok(performance.now() - start >= 300);
  assert.match(String(held.snapshot), /Entered 1/);
  await assert.rejects(hover(held.revision, "replace", 1300), {
    code: "hover_interrupted",
  });
  const current = await call({ operation: "read", pageId });
  const ready = Promise.withResolvers<void>();
  s.progress = () => ready.resolve();
  let active = true;
  s.active = () => active;
  const pending = assert.rejects(hover(current.revision, "hold", 5000), {
    code: "work_stopped",
  });
  await Promise.race([
    ready.promise,
    pending.then(() => assert.fail("no hover progress")),
  ]);
  try {
    await browser.call(scope(), randomUUID(), { operation: "status" });
  } finally {
    active = false;
  }
  await pending;
});

test("page hover ignores observation, restarts after a blank click, and yields to input", async (t) => {
  if (!installedBrowser()) return t.skip("No local Chromium browser");
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<button style="width:180px;height:60px" id="hold" onclick="this.textContent='Clicked'">Hold</button>
      <button id="other">Take over</button><input id="text"> `);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const store = new Store(":memory:");
  const browser = new BrowserService(store, () => {});
  t.after(async () => {
    await browser.close();
    store.close();
    server.close();
  });
  const s = scope();
  const call = async (args: object) =>
    (await browser.call(s, randomUUID(), args)).value;
  const { pageId } = await call({
    operation: "open",
    display: "background",
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`,
  });
  const page = (
    browser as unknown as {
      pages: Map<string, { page: import("playwright-core").Page }>;
    }
  ).pages.get(String(pageId))!.page;
  const hold = async (durationMs: number, disturb: () => Promise<void>) => {
    const { revision } = await call({ operation: "read", pageId });
    const ready = Promise.withResolvers<void>();
    s.progress = () => ready.resolve();
    const pending = call({
      operation: "hover",
      pageId,
      revision,
      durationMs,
      target: { id: "hold" },
    });
    await Promise.race([
      ready.promise,
      pending.then(() => assert.fail("no hover")),
    ]);
    await disturb();
    return pending;
  };
  const passive = await hold(350, async () => {
    await page.mouse.move(22, 32);
    await page.keyboard.press("Shift");
  });
  assert.deepEqual(passive.hover, {
    durationMs: 350,
    elapsedMs: 350,
    completed: true,
  });
  const started = performance.now();
  const restored = await hold(480, async () => {
    await page.mouse.click(480, 250);
    await assert.rejects(
      call({ operation: "click", pageId, revision: 1, target: { id: "hold" } }),
      { code: "hover_in_progress" },
    );
  });
  assert.ok(performance.now() - started >= 830);
  assert.deepEqual(restored.hover, {
    durationMs: 480,
    elapsedMs: 480,
    completed: true,
    restarts: 1,
  });
  assert.equal(await page.textContent("#hold"), "Hold");
  const focused = await hold(480, async () => {
    await page.locator("#text").click();
  });
  assert.equal((focused.hover as { completed: boolean }).completed, true);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "text");
  await assert.rejects(
    hold(1900, async () => {
      await page.locator("#text").click();
      await page.keyboard.type("hello");
    }),
    { code: "user_operating" },
  );
  await assert.rejects(
    hold(1500, () => page.locator("#other").click()),
    { code: "user_operating" },
  );
  await assert.rejects(
    hold(1500, async () => {
      await page.locator("#text").focus();
      await page.keyboard.type("x");
    }),
    { code: "user_operating" },
  );
  const repeated = async () =>
    call({
      operation: "click",
      pageId,
      revision: (await call({ operation: "read", pageId })).revision,
      target: { id: "other" },
      repeat: { count: 2, intervalMs: 650 },
    });
  const readyForBlank = Promise.withResolvers<void>();
  s.progress = () => readyForBlank.resolve();
  const continueClicking = repeated();
  await Promise.race([
    readyForBlank.promise,
    continueClicking.then(() => assert.fail("no clicks")),
  ]);
  await page.mouse.click(700, 450);
  assert.equal(
    ((await continueClicking).repeat as { completed: number }).completed,
    2,
  );
  const readyForInput = Promise.withResolvers<void>();
  s.progress = () => readyForInput.resolve();
  const interrupted = assert.rejects(
    repeated(),
    (error) =>
      error instanceof BrowserTaskError &&
      error.code === "user_operating" &&
      (error.details.repeat as { completed: number }).completed === 1,
  );
  await Promise.race([
    readyForInput.promise,
    interrupted.then(() => assert.fail("no clicks")),
  ]);
  await page.locator("#text").click();
  await interrupted;
  await assert.rejects(
    hold(1500, async () => {
      await page.mouse.move(400, 250);
      await page.locator("#hold").evaluate((node) => {
        (node as HTMLElement).style.visibility = "hidden";
      });
    }),
    { code: "hover_interrupted" },
  );
});

test("delivered app starts from a private source copy and keeps the same result through restart", async (t) => {
  if (!installedBrowser()) return t.skip("No local Chromium browser");
  const cwd = await mkdtemp(path.join(tmpdir(), "selfme-app-workflow-test-"));
  const store = new Store(":memory:");
  const browser = new BrowserService(store, () => {});
  let check: Awaited<ReturnType<typeof prepareAppCheck>> | undefined;
  let command: Promise<unknown> | undefined;
  let outsideRequests = 0;
  const outside = createServer((_request, response) => {
    outsideRequests++;
    response.end("another service");
  });
  try {
    outside.listen(0, "127.0.0.1");
    await once(outside, "listening");
    const address = outside.address();
    assert.ok(address && typeof address !== "string");
    const delivered = path.join(cwd, "release");
    await mkdir(delivered);
    await writeFile(
      path.join(delivered, "README.md"),
      "# Desk log\n\nStart: node entry.mjs\n",
    );
    await writeFile(
      path.join(delivered, "entry.mjs"),
      `
      import { createServer } from "node:http";
      import { readFile, writeFile } from "node:fs/promises";
      import path from "node:path";
      const record = path.join(process.env.DATA_DIR, "visit");
      createServer(async (req, res) => {
        if (req.url === "/visit" && req.method === "POST") {
          await writeFile(record, "Desk 42 returned");
          return res.end("Desk 42 returned");
        }
        const current = await readFile(record, "utf8").catch(() => "Desk 42 available");
        res.setHeader("Content-Type", "text/html");
        res.end('<meta name="viewport" content="width=device-width"><button id="return">Return desk key</button><button id="side">Outside</button>' +
          '<output id="status">' + current + '</output><script>' +
          'document.querySelector("#return").onclick=async()=>document.querySelector("#status").textContent=await (await fetch("/visit",{method:"POST"})).text();' +
          'document.querySelector("#side").onclick=()=>{fetch("http://127.0.0.1:${address.port}/unrelated",{method:"POST"}).catch(()=>{});};</script>');
      }).listen(Number(process.env.PORT ?? 4173), process.env.HOST ?? "127.0.0.1");
    `,
    );
    const manifest = {
      target: "Phone browser",
      root: "release",
      entry: "entry.mjs",
      guide: "README.md",
      files: ["entry.mjs"],
      scenario: {
        title: "Return a desk key",
        viewport: "phone",
        steps: [
          { action: "expect_text", text: "Desk 42 available" },
          {
            action: "click",
            target: { role: "button", name: "Return desk key" },
          },
          { action: "expect_text", text: "Desk 42 returned" },
        ],
      },
      afterRestart: {
        title: "Recorded return",
        steps: [{ action: "expect_text", text: "Desk 42 returned" }],
      },
    };
    const prepare = async (value: unknown) => {
      await writeFile(path.join(cwd, "acceptance.json"), JSON.stringify(value));
      return prepareAppCheck({
        cwd,
        manifest: "acceptance.json",
        english: true,
        test: (input) => browser.testLocalApp(input),
        active: () => true,
      });
    };
    const execute = promisify(execFile);
    await assert.rejects(
      prepare({ ...manifest, files: ["entry.mjs", "../secret"] }),
      /same delivered folder/,
    );
    check = await prepare(manifest);
    const runCheck = async () => {
      const prepared = check!;
      command = execute(process.execPath, prepared.argv.slice(1), {
        timeout: 30000,
      });
      void command.catch(() => {});
      const result = await prepared.observe();
      await prepared.dispose();
      await command;
      check = undefined;
      return result;
    };
    const result = await runCheck();
    assert.equal(result.verificationError, undefined);
    assert.equal(result.receipt.restart, "observed");
    assert.deepEqual(
      result.receipt.cases.map((item) => [
        item.result,
        item.steps.at(-1)?.observed,
      ]),
      [
        ["passed", "Desk 42 returned"],
        ["passed", "Desk 42 returned"],
      ],
    );
    assert.deepEqual(result.receipt.cases[1].viewport, {
      width: 390,
      height: 844,
    });
    assert.deepEqual(
      result.files.map((file) => file.path),
      ["acceptance.json", "release/README.md", "release/entry.mjs"],
    );
    await assert.rejects(access(path.join(delivered, "visit")));
    check = await prepare({
      ...manifest,
      afterRestart: {
        ...manifest.afterRestart,
        steps: [...manifest.scenario.steps.slice(1)],
      },
    });
    const repeatedWrite = await runCheck();
    assert.equal(repeatedWrite.receipt.cases[1].result, "unrun");
    assert.match(
      repeatedWrite.receipt.cases[1].reason ?? "",
      /attempted a new write/,
    );
    check = await prepare({
      ...manifest,
      scenario: {
        ...manifest.scenario,
        steps: [
          ...manifest.scenario.steps.slice(0, -1),
          { action: "click", target: { id: "side" } },
          manifest.scenario.steps.at(-1),
        ],
      },
    });
    const restricted = await runCheck();
    assert.equal(restricted.receipt.cases[0].result, "unrun");
    assert.equal(restricted.receipt.restart, "unrun");
    assert.equal(outsideRequests, 0);
  } finally {
    await check?.dispose();
    await command?.catch(() => {});
    outside.close();
    await browser.close();
    store.close();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("API workbench verifies HTTP 200, 404 and cancellation before a successful retry", async (t) => {
  if (!installedBrowser()) return t.skip("No local Chromium browser");
  const cwd = await mkdtemp(path.join(tmpdir(), "selfme-api-workflow-test-"));
  const store = new Store(":memory:");
  const browser = new BrowserService(store, () => {});
  let check: Awaited<ReturnType<typeof prepareAppCheck>> | undefined;
  let command: Promise<unknown> | undefined;
  try {
    const fixture = "物流联调用例.json";
    const contract = "物流接口说明.md";
    for (const name of [fixture, contract])
      await copyFile(
        path.resolve(
          "resources/capabilities/workbench-samples/api-integration",
          name,
        ),
        path.join(cwd, name),
      );
    await writeFile(
      path.join(cwd, "README.md"),
      "# Run it\n\nnode entry.mjs\n",
    );
    await writeFile(
      path.join(cwd, "entry.mjs"),
      `
      import { createServer } from "node:http";
      createServer(async (request, response) => {
        const url = new URL(request.url, "http://127.0.0.1");
        if (url.pathname === "/track") {
          if (url.searchParams.has("fake")) return response.end("in_transit");
          try {
            const number = url.searchParams.get("number");
            const upstream = await fetch(process.env.SELFME_TEST_API_URL + "/v1/shipments/" + encodeURIComponent(number), {
              signal: AbortSignal.timeout(450),
            });
            return response.end(upstream.ok ? (await upstream.json()).status : "not found");
          } catch {
            return response.end("timed out");
          }
        }
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end('<label>Tracking number<input></label><button id="search">Look up</button><button id="retry">Retry</button><output></output><script>' +
          'const search=async()=>{const number=document.querySelector("input").value;const query=new URLSearchParams({number});' +
          'if(location.search.includes("fake"))query.set("fake","1");' +
          'document.querySelector("output").textContent=await(await fetch("/track?"+query)).text();};' +
          'document.querySelector("#search").onclick=search;document.querySelector("#retry").onclick=search;</script>');
      }).listen(Number(process.env.PORT), process.env.HOST);
    `,
    );
    const fill = (value: string) => ({
      action: "fill",
      target: { label: "Tracking number" },
      value,
    });
    const click = (id: string) => ({ action: "click", target: { id } });
    const text = (value: string) => ({ action: "expect_text", text: value });
    const cases = [
      {
        fixtureCase: "found",
        scenario: {
          title: "Known shipment",
          steps: [fill("PK-240801"), click("search"), text("in_transit")],
        },
      },
      {
        fixtureCase: "missing",
        scenario: {
          title: "Unknown number",
          steps: [fill("PK-000000"), click("search"), text("not found")],
        },
      },
      {
        fixtureCase: "retry",
        scenario: {
          title: "Deadline and retry",
          steps: [
            fill("PK-240809"),
            click("search"),
            text("timed out"),
            {
              action: "expect_value",
              target: { label: "Tracking number" },
              value: "PK-240809",
            },
            click("retry"),
            text("delivered"),
          ],
        },
      },
    ];
    const runCheck = async (pathname: string, selected: typeof cases) => {
      const manifest = {
        root: ".",
        entry: "entry.mjs",
        guide: "README.md",
        files: ["entry.mjs"],
        path: pathname,
        target: "Order page",
        contract,
        fixture,
        cases: selected,
      };
      await writeFile(path.join(cwd, "check.json"), JSON.stringify(manifest));
      check = await prepareAppCheck({
        cwd,
        manifest: "check.json",
        integration: true,
        english: true,
        test: (input) => browser.testLocalApp(input),
        active: () => true,
      });
      command = promisify(execFile)(process.execPath, check.argv.slice(1), {
        timeout: 30_000,
      });
      void command.catch(() => {});
      const result = await check.observe();
      await check.dispose();
      await command;
      check = undefined;
      return result;
    };
    const real = await runCheck("/", cases);
    assert.equal(real.verificationError, undefined);
    assert.deepEqual(
      real.receipt.cases.map((item) => item.result),
      ["passed", "passed", "passed"],
    );
    assert.equal(real.receipt.api!.version, "1.0.0");
    assert.deepEqual(
      real.receipt.api!.cases.map((item) =>
        item.requests.map((wire) => wire.status ?? wire.result),
      ),
      [[200], [404], ["cancelled", 200]],
    );
    assert.ok(
      real.files.some((file) => file.path === fixture) &&
        real.files.some((file) => file.path === contract),
    );
    const fake = await runCheck("/?fake=1", [cases[0]]);
    assert.equal(fake.receipt.cases[0].steps.at(-1)?.observed, "in_transit");
    assert.equal(fake.receipt.cases[0].result, "failed");
    assert.deepEqual(fake.receipt.api!.cases[0].requests, []);
  } finally {
    await check?.dispose();
    await command?.catch(() => {});
    await browser.close();
    store.close();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("prototype checks use only declared build files and observe unrelated interface tasks", async (t) => {
  const store = new Store(":memory:");
  const browser = new BrowserService(store, () => {});
  const cwd = await mkdtemp(path.join(tmpdir(), "selfme-prototype-check-"));
  const cases = prototypeCasesSchema.parse([
    {
      title: "Borrow a measuring tool",
      steps: [
        { action: "fill", target: { label: "Work order" }, value: "A-145" },
        { action: "click", target: { role: "button", name: "Request tool" } },
        { action: "expect_text", text: "Request recorded" },
      ],
    },
    {
      title: "Keep the work order during a change",
      viewport: "phone",
      steps: [
        { action: "fill", target: { label: "Work order" }, value: "B-016" },
        { action: "click", target: { role: "button", name: "Switch tool" } },
        {
          action: "expect_value",
          target: { label: "Work order" },
          value: "B-016",
        },
        { action: "expect_text", text: "A different tool is available" },
      ],
    },
    {
      title: "An unimplemented result fails",
      steps: [
        { action: "click", target: { role: "button", name: "Switch tool" } },
        { action: "expect_text", text: "Tool received" },
      ],
    },
  ]);
  let outsideRequests = 0;
  const outside = createServer((_request, response) => {
    outsideRequests++;
    response.end("not part of the prototype");
  });
  try {
    const entry = "demo/loan.html";
    const active = () => true;
    const prototype = { cwd, entry, active, english: true, cases };
    assert.equal(
      prototypeCasesSchema.safeParse([
        {
          title: "A visible page is not a tested interaction",
          steps: [
            { action: "expect_text", text: "Request tool" },
            { action: "expect_text", text: "Switch tool" },
          ],
        },
      ]).success,
      false,
    );
    await mkdir(path.join(cwd, "demo"));
    await writeFile(
      path.join(cwd, "neighbor.js"),
      "throw Error('not a declared prototype file')",
    );
    await assert.rejects(
      browser.testPrototype({ ...prototype, helpers: [] }),
      /无法找到/,
    );
    await writeFile(
      path.join(cwd, entry),
      '<!doctype html><meta name="viewport" content="width=device-width"><label>Work order<input></label><button id="request">Request tool</button><button id="switch-tool">Switch tool</button><output></output><script src="./loan.js"></script>',
    );
    await assert.rejects(
      browser.testPrototype({ ...prototype, helpers: ["neighbor.js"] }),
      /预览入口所在目录/,
    );
    await writeFile(
      path.join(cwd, "demo/loan.js"),
      'const output=document.querySelector("output");document.querySelector("#request").onclick=()=>output.textContent="Request recorded";document.querySelector("#switch-tool").onclick=()=>output.textContent="A different tool is available";',
    );
    if (!installedBrowser()) {
      const unavailable = await browser.testPrototype({
        ...prototype,
        helpers: ["demo/loan.js"],
      });
      assert.ok(unavailable.cases.every((result) => result.result === "unrun"));
      t.diagnostic("No local Chromium browser available for the live paths");
      return;
    }
    const observed = await browser.testPrototype({
      ...prototype,
      helpers: ["demo/loan.js"],
    });
    assert.deepEqual(
      observed.cases.map((item) => item.result),
      ["passed", "passed", "failed"],
    );
    assert.equal(observed.cases[1].viewport.width, 390);
    assert.equal(observed.cases[1].steps[2].observed, "B-016");
    assert.equal(observed.changed, undefined);
    assert.equal(observed.files.length, 2);
    outside.listen(0, "127.0.0.1");
    await once(outside, "listening");
    const address = outside.address();
    assert.ok(address && typeof address !== "string");
    await writeFile(
      path.join(cwd, "demo/loan.js"),
      'document.querySelector("#request").onclick=()=>{void fetch("http://127.0.0.1:' +
        address.port +
        '/send",{method:"POST"}).catch(()=>{});document.querySelector("output").textContent="Request recorded";};',
    );
    const isolated = await browser.testPrototype({
      ...prototype,
      helpers: ["demo/loan.js"],
      cases: [cases[0]],
    });
    assert.equal(isolated.cases[0].result, "unrun");
    assert.match(isolated.cases[0].reason ?? "", /external requests/);
    assert.equal(outsideRequests, 0);
    assert.deepEqual(browser.view().pages, []);
  } finally {
    outside.close();
    await browser.close();
    store.close();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("browser targets accept ordinary webpages, redact credential parameters and reject executable schemes", () => {
  assert.equal(browserURL("https://example.com"), "https://example.com/");
  assert.equal(browserURL("about:blank"), "about:blank");
  assert.equal(
    displayBrowserURL("https://example.com/?filter=open#/notes"),
    "https://example.com/?filter=open#/notes",
  );
  assert.ok(
    !displayBrowserURL(
      "https://example.com/?access_token=private#/notes",
    ).includes("private"),
  );
  for (const value of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://a:b@example.com",
    "chrome://settings",
  ])
    assert.throws(() => browserURL(value));
});

test("browser contract supports background, dedicated windows and ordinary links without daily-browser routes", () => {
  assert.equal(BROWSER_TOOLS[0].name, "selfme_browser");
  for (const display of [undefined, "background", "window"])
    assert.ok(
      browserCallSchema.safeParse({
        operation: "open",
        url: "https://example.org",
        ...(display ? { display } : {}),
      }).success,
    );
  assert.ok(
    browserCallSchema.safeParse({
      operation: "open_external",
      url: "https://example.org",
    }).success,
  );
  for (const operation of ["handoff", "resume", "read", "close"]) {
    assert.ok(
      browserCallSchema.safeParse({ operation, pageId: randomUUID() }).success,
    );
    assert.equal(browserCallSchema.safeParse({ operation }).success, false);
  }
  for (const input of [
    { operation: "open", url: "https://example.org", environment: "existing" },
    { operation: "open", url: "https://example.org", group: "SelfMe" },
    { operation: "status", display: "window" },
    {
      operation: "read",
      pageId: randomUUID(),
      arbitraryJavascript: "document.cookie",
    },
    {
      operation: "click",
      pageId: randomUUID(),
      target: { name: "Delete" },
    },
  ])
    assert.equal(browserCallSchema.safeParse(input).success, false);
  for (const type of [
    "browser.configure",
    "browser.check",
    "browser.connect",
    "browser.share",
    "browser.openSetup",
    "browser.disconnect",
    "browser.authorize",
    "browser.tabs",
    "browser.release",
  ])
    assert.equal(rendererCommandSchema.safeParse({ type }).success, false);
});

test("legacy browser preferences retain only the browser choice, never attachment configuration or live grants", async () => {
  const store = new Store(":memory:");
  store.putPreference("browser.configuration.v1", {
    revision: 8,
    preference: "edge",
    provider: "chrome",
    endpoint: "http://127.0.0.1:9222",
    authorized: true,
  });
  const browser = new BrowserService(store, () => {});
  try {
    assert.deepEqual(browser.view().configuration, {
      revision: 8,
      preference: "edge",
    });
    assert.equal(store.preference("browser.configuration.v1"), null);
    assert.deepEqual(store.preference("browser.configuration.v2"), {
      revision: 8,
      preference: "edge",
    });
    assert.equal(browser.view().status, "idle");
    assert.deepEqual(browser.view().pages, []);
    assert.ok(!("authorized" in browser.view()));
    await assert.rejects(browser.prefer("chrome", 7), /变化/);
    await browser.prefer("chrome", 8);
    assert.deepEqual(browser.view().configuration, {
      revision: 9,
      preference: "chrome",
    });
    assert.equal(browser.view().status, "idle");
  } finally {
    await browser.close();
    store.close();
  }
});

test("status, settings and stopped work do not launch a browser or read an ordinary browser profile", async () => {
  const store = new Store(":memory:");
  const browser = new BrowserService(store, () => {}, {
    executablePath: "/nonexistent/selfme-owned-browser",
  });
  try {
    const active = scope();
    await browser.prefer("auto", 0);
    const status = await browser.call(active, "status", {
      operation: "status",
    });
    assert.equal(status.value.status, "idle");
    const observe = { ...active, observation: { allowNavigation: false } };
    assert.deepEqual(
      (await browser.call(observe, "inspect", { operation: "pages" })).value
        .pages,
      [],
    );
    for (const operation of [
      { operation: "open", url: "https://example.org" },
      {
        operation: "fill",
        pageId: randomUUID(),
        revision: 1,
        target: { label: "Name" },
        value: "sample",
      },
    ])
      await assert.rejects(
        browser.call(observe, "observation", operation),
        /仅允许查看网页/,
      );
    assert.deepEqual(status.value.pages, []);
    assert.deepEqual(status.value.capabilities, {
      background: true,
      dedicatedWindow: true,
      openExternal: true,
      manualHandoff: true,
      tabGroups: false,
    });
    await assert.rejects(
      browser.call({ ...active, active: () => false }, "paused", {
        operation: "open",
        url: "https://example.org",
      }),
      /暂停/,
    );
    assert.equal(browser.view().status, "idle");
    await assert.rejects(
      browser.call(active, "unsafe", {
        operation: "open_external",
        url: "file:///etc/passwd",
      }),
    );
    await assert.rejects(
      browser.call(active, "foreign", {
        operation: "read",
        pageId: randomUUID(),
      }),
      /不属于/,
    );
  } finally {
    await browser.close();
    store.close();
  }
});

test("opening a link is deduplicated without a page grant or fabricated loading evidence", async () => {
  const store = new Store(":memory:");
  const opened: string[] = [];
  const browser = new BrowserService(store, () => {}, {
    openExternal: async (url) => {
      opened.push(url);
    },
  });
  try {
    const s = scope(),
      call = { operation: "open_external", url: "https://example.org/notes" };
    const [one, two] = await Promise.all([
      browser.call(s, "open", call),
      browser.call(s, "open", call),
    ]);
    assert.deepEqual(one, two);
    assert.deepEqual(opened, ["https://example.org/notes"]);
    assert.equal(one.value.controlled, false);
    assert.equal(one.value.pageId, undefined);
    assert.match(String(one.value.source), /不证明页面已加载/);
    assert.deepEqual(browser.view().pages, []);
    assert.equal(browser.view().status, "idle");
    await assert.rejects(
      browser.call(s, "open", { ...call, url: "https://example.org/else" }),
      /同一调用身份/,
    );
    await browser.call({ ...s, instructionId: randomUUID() }, "open", call);
    assert.equal(
      opened.length,
      2,
      "a newly delivered request is distinct from a duplicate receipt",
    );
  } finally {
    await browser.close();
    store.close();
  }
});

test("all native MCP bridges preserve screenshots without fetching remote image URLs", () => {
  assert.deepEqual(
    mcpToolContent([
      { type: "inputText", text: "page state" },
      { type: "inputImage", imageUrl: "data:image/png;base64,aGVsbG8=" },
    ]),
    [
      { type: "text", text: "page state" },
      { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
    ],
  );
  assert.equal(
    mcpToolContent([
      { type: "inputImage", imageUrl: "https://example.com/image.png" },
    ])[0].type,
    "text",
  );
});

test("browser pointer operations share snapshot refs and structured MCP failures across adapters", () => {
  const pageId = randomUUID();
  for (const operation of ["hover", "move", "drag", "wait"]) {
    const input = {
      operation,
      pageId,
      target: { ref: "e2" },
      ...(operation === "drag" ? { destination: { ref: "e3" } } : {}),
      ...(operation === "wait" ? { delayMs: 5000 } : {}),
      revision: 1,
    };
    assert.ok(browserCallSchema.safeParse(input).success);
  }
  assert.equal(
    browserCallSchema.safeParse({
      operation: "hover",
      pageId,
      target: { ref: "e2", role: "button" },
    }).success,
    true,
  );
  assert.equal(
    browserCallSchema.safeParse({ operation: "wait", pageId, delayMs: 100000 })
      .success,
    false,
  );
  assert.equal(
    browserCallSchema.safeParse({
      operation: "move",
      pageId,
      point: { x: -10, y: 10 },
    }).success,
    false,
  );
  const failure = mcpToolResult(
    [{ type: "inputText", text: "页面发生变化" }],
    false,
  );
  assert.equal(failure.isError, true);
  assert.equal(failure.structuredContent?.ok, false);
  assert.doesNotThrow(() =>
    JSON.parse((failure.content[0] as { text: string }).text),
  );
  const evidence = {
    pageId,
    revision: 4,
    snapshot: '- button "Save" [ref=e2]',
  };
  const success = mcpToolResult(
    [{ type: "inputText", text: JSON.stringify(evidence) }],
    true,
  );
  assert.deepEqual(success.structuredContent, evidence);
  assert.equal(success.isError, false);
});

test("periodic browser input stays bounded and native activity correlation rejects ambiguous matches", async () => {
  const { nativeHostCallId, noteNativePermission } =
    await import("../packages/engine/src/acp/activity.ts");
  const input = {
    operation: "click",
    pageId: randomUUID(),
    revision: 3,
    target: { ref: "e2" },
    repeat: { count: 2, intervalMs: 5000 },
  };
  assert.ok(browserCallSchema.safeParse(input).success);
  for (const repeat of [
    { count: 30, intervalMs: 1000 },
    { count: 10, intervalMs: 10000 },
  ])
    assert.equal(
      browserCallSchema.safeParse({ ...input, repeat }).success,
      false,
    );
  const native = {
    toolCallId: "actual-native-id",
    status: "in_progress",
    title: "selfme_browser (selfme MCP Server)",
    rawInput: input,
  };
  const turn = {};
  noteNativePermission(turn, native);
  assert.equal(
    nativeHostCallId([], "selfme_browser", input, turn),
    "actual-native-id",
  );
  assert.equal(
    nativeHostCallId([], "selfme_browser", input, turn),
    undefined,
    "A permission envelope can only be correlated once",
  );
  assert.equal(
    nativeHostCallId([], "selfme_browser", input, {}),
    undefined,
    "A different native turn cannot reuse consent metadata",
  );
  const wrapped = {
    ...native,
    title: "selfme__selfme_browser",
    rawInput: {
      variant: "UseTool",
      tool_name: "selfme__selfme_browser",
      tool_input: input,
    },
  };
  const grokName = "selfme_1ac920fe345dc678__selfme_browser";
  const grokWrapper = {
    ...wrapped,
    title: grokName,
    rawInput: { ...wrapped.rawInput, variant: "MCPTool", tool_name: grokName },
  };
  assert.equal(
    nativeHostCallId([grokWrapper], "selfme_browser", input),
    "actual-native-id",
  );
  assert.equal(
    nativeHostCallId([wrapped], "selfme_browser", input),
    "actual-native-id",
  );
  assert.equal(
    nativeHostCallId(
      [
        {
          ...wrapped,
          rawInput: { ...wrapped.rawInput, tool_name: "selfme_context_read" },
        },
      ],
      "selfme_browser",
      input,
    ),
    undefined,
  );
  assert.equal(
    nativeHostCallId([native], "selfme_browser", input),
    "actual-native-id",
  );
  assert.equal(
    nativeHostCallId(
      [native, { ...native, toolCallId: "another" }],
      "selfme_browser",
      input,
    ),
    undefined,
  );
  assert.equal(
    nativeHostCallId(
      [{ ...native, status: "completed" }],
      "selfme_browser",
      input,
    ),
    undefined,
  );
  assert.equal(
    nativeHostCallId([native], "selfme_browser", { ...input, revision: 4 }),
    undefined,
  );
});
