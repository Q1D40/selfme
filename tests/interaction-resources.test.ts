import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import {
  BrowserService,
  type BrowserScope,
} from "../packages/engine/src/browser.ts";
import { ComputerUseService } from "../packages/engine/src/computer-use.ts";
import type { NativeComputerRequest } from "../packages/engine/src/computer-driver.ts";
import { InteractiveDisplay } from "../packages/engine/src/interactive-display.ts";
import { Store } from "../packages/engine/src/store.ts";

function scope(): BrowserScope {
  return {
    runId: randomUUID(),
    conversationId: randomUUID(),
    executionEpoch: 0,
    turnId: randomUUID(),
    instructionId: randomUUID(),
    active: () => true,
  };
}

const link = {
  operation: "open_external",
  url: "https://example.invalid/demo",
};
const open = { operation: "open", application: "Fixture", access: "control" };
const owner = () => ({
  runId: randomUUID(),
  allowControl: true,
  alive: () => true,
  scopeKey: randomUUID(),
});

// Register in-memory pages at the driver boundary. No browser, native helper,
// desktop or external link is opened by this fixture.
function fixture(t: TestContext) {
  const display = new InteractiveDisplay();
  const store = new Store(":memory:");
  const links: string[] = [];
  const entered = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  const browser = new BrowserService(
    store,
    () => {},
    {
      executablePath: "/nonexistent/fixture-browser",
      openExternal: async (url) => {
        links.push(url);
        entered.resolve();
        await unblock.promise;
      },
    },
    display,
  );
  const internals = browser as unknown as {
    contexts: Map<string, unknown>;
    pages: Map<string, unknown>;
    prepareContext: () => Promise<unknown>;
    newTaskPage: () => Promise<never>;
    read: (page: { id: string }) => Promise<{ value: { pageId: string } }>;
  };
  internals.prepareContext = async () => {
    throw Error("Unexpected browser launch");
  };
  const page = (s: BrowserScope, display: "window" | "background") => {
    const id = randomUUID();
    const client = { isConnected: () => true, close: async () => {} };
    const context = { browser: () => client, close: async () => {} };
    internals.contexts.set(id, context);
    internals.pages.set(id, {
      id,
      owner: s.conversationId,
      epoch: s.executionEpoch,
      page: { isClosed: () => false, url: () => link.url },
      browser: client,
      context,
      display,
      title: "Fixture",
      revision: 1,
      console: [],
      network: [],
      cleanup() {},
    });
    return id;
  };
  const native = Promise.withResolvers<void>();
  const dispatch = Promise.withResolvers<void>();
  const driverCalls: string[] = [];
  const window = {
    id: "fixture",
    pid: 10,
    instance: "test",
    application: "Fixture",
    title: "Demo",
    bounds: { x: 0, y: 0, width: 200, height: 100 },
  };
  const computer = new ComputerUseService(
    {
      platform: "darwin",
      async call<T>(request: NativeComputerRequest) {
        driverCalls.push(request.operation);
        switch (request.operation) {
          case "permissions":
            return { screen: true, input: true } as T;
          case "list":
            return [window] as T;
          case "focus":
          case "state":
            return { focused: true } as T;
          case "observe":
            return { window, elements: [] } as T;
          case "act":
            dispatch.resolve();
            await native.promise;
            return { verified: true } as T;
          case "find":
            dispatch.resolve();
            await native.promise;
            return [
              {
                id: "test",
                name: "Fixture",
                path: "fixture",
                resolution: "test",
              },
            ] as T;
          default:
            throw Error(request.operation);
        }
      },
      close() {},
    },
    () => {},
    display,
  );
  t.after(async () => {
    unblock.resolve();
    native.resolve();
    computer.close();
    await browser.close();
    store.close();
  });
  return {
    display,
    browser,
    computer,
    links,
    entered,
    unblock,
    internals,
    page,
    native,
    dispatch,
    driverCalls,
  };
}

test("a pending foreground call retains its receipt and permits independent page inspection", async (t) => {
  const { browser, computer, links, entered, unblock, page, display } =
    fixture(t);
  const first = scope(),
    other = scope();
  const pageId = page(other, "background");
  const pending = browser.call(first, "one", link);
  await entered.promise;
  assert.ok(browser.pendingAction(first.runId));
  assert.equal(computer.reserveDisplay("shell").ok, false);
  await assert.rejects(computer.call(owner(), open), { code: "busy" });
  await assert.rejects(computer.requestPermission("screen"), { code: "busy" });
  await assert.rejects(browser.call(other, "two", link), {
    code: "display_busy",
  });
  await assert.rejects(
    browser.call(other, "new-window", {
      operation: "open",
      display: "window",
      url: link.url,
      pageId,
    }),
    { code: "display_busy" },
  );
  assert.deepEqual(
    (await browser.call(other, "log", { operation: "console", pageId })).value
      .entries,
    [],
  );
  const overflow = async () =>
    Promise.all(
      Array.from({ length: 65 }, () =>
        browser.call(other, randomUUID(), { operation: "pages" }),
      ),
    );
  await overflow();
  assert.equal(
    browser.call({ ...first, instructionId: randomUUID() }, "one", link),
    pending,
  );
  await assert.rejects(
    browser.call(first, "one", {
      ...link,
      url: "https://example.invalid/changed",
    }),
    /同一调用身份/,
  );
  unblock.resolve();
  await pending;
  assert.equal(display.busy, false);
  assert.equal(browser.pendingAction(first.runId), undefined);
  await overflow();
  await assert.rejects(browser.call(first, "one", link), {
    code: "receipt_expired",
  });
  assert.deepEqual(links, [link.url]);
  await browser.call({ ...first, turnId: randomUUID() }, "one", link);
  assert.equal(links.length, 2);
});

test("a manual handoff is bound to one run and page, including during resume and after end", async (t) => {
  const { browser, computer, page, internals, display, unblock, entered } =
    fixture(t);
  const first = scope(),
    second = { ...scope(), conversationId: first.conversationId };
  const pageId = page(first, "window");
  const resume = { operation: "resume", pageId };
  await browser.call(first, "give", { operation: "handoff", pageId });
  assert.equal(display.busy, true);
  assert.equal(browser.pendingHandoff(second, true), undefined);
  await assert.rejects(browser.call(second, "take", resume), {
    code: "display_busy",
  });
  await assert.rejects(browser.call(first, "early", resume), {
    code: "user_operating",
  });
  const reconcile = {
    ...first,
    instructionId: randomUUID(),
    observation: { allowNavigation: false },
  };
  await assert.rejects(browser.call(reconcile, "changed-input", resume), {
    code: "user_operating",
  });
  assert.equal(browser.pendingHandoff(first)?.confirmed, false);
  await assert.rejects(browser.call(first, "new", link), {
    code: "user_operating",
  });
  await assert.rejects(
    browser.call(first, "new-with-page", { ...link, pageId }),
    {
      code: "user_operating",
    },
  );
  assert.equal(browser.pendingHandoff(first, true)?.pageId, pageId);
  internals.read = async (entry) => {
    entered.resolve();
    await unblock.promise;
    return { value: { pageId: entry.id } };
  };
  const reading = browser.call(first, "resume", { operation: "read", pageId });
  await entered.promise;
  assert.equal(computer.reserveDisplay("shell").ok, false);
  unblock.resolve();
  assert.equal((await reading).value.pageId, pageId);
  assert.equal(display.busy, false);
  await browser.call(first, "give-again", { operation: "handoff", pageId });
  browser.endRun(first.runId);
  assert.equal(display.busy, false);
  await assert.rejects(browser.call(second, "take-ended", resume), {
    code: "page_unavailable",
  });
  assert.ok(computer.reserveDisplay("shell").ok);
  computer.releaseDisplay("stale");
  await assert.rejects(browser.call(second, "busy", link), {
    code: "display_busy",
  });
  computer.releaseDisplay("shell");
  await browser.call(second, "free", link);
});

test("separate background profiles proceed independently and queued work rechecks its owner", async (t) => {
  const { browser, page, internals, entered, unblock, display } = fixture(t);
  const first = scope(),
    second = {
      ...scope(),
      conversationId: first.conversationId,
      executionEpoch: 1,
    };
  const a = page(first, "background"),
    b = page(second, "background");
  const reads: string[] = [];
  internals.read = async ({ id }) => {
    reads.push(id);
    if (id === a) {
      entered.resolve();
      await unblock.promise;
    }
    return { value: { pageId: id } };
  };
  const blocked = browser.call(first, "one", { operation: "read", pageId: a });
  await entered.promise;
  let alive = true;
  const queued = browser.call({ ...first, active: () => alive }, "two", {
    operation: "read",
    pageId: a,
  });
  const other = browser.call(second, "three", { operation: "read", pageId: b });
  await nextTick();
  assert.deepEqual(reads, [a, b]);
  assert.equal(display.busy, false);
  alive = false;
  unblock.resolve();
  await Promise.all([
    blocked,
    other,
    assert.rejects(queued, { code: "work_stopped" }),
  ]);
  assert.deepEqual(reads, [a, b]);
  await assert.rejects(
    browser.call(second, "foreign", { operation: "read", pageId: a }),
    { code: "page_unavailable" },
  );
});

test("concurrent profiles reserve the last available page and reclaim it after failure", async (t) => {
  const { browser, page, internals, entered, unblock } = fixture(t);
  const first = scope(),
    second = scope();
  for (let i = 0; i < 15; i++) page(first, "background");
  let targets = 0;
  internals.prepareContext = async () => ({
    browser: () => ({ isConnected: () => true }),
  });
  internals.newTaskPage = async () => {
    if (++targets === 1) {
      entered.resolve();
      await unblock.promise;
    }
    throw Error("fixture cancelled target creation");
  };
  const operation = { operation: "open", url: link.url };
  const pending = browser.call(first, "last", operation);
  await entered.promise;
  await assert.rejects(
    browser.call(second, "overflow", operation),
    /已有较多浏览器页面/,
  );
  assert.equal(targets, 1);
  unblock.resolve();
  await assert.rejects(pending, /fixture cancelled/);
  await assert.rejects(
    browser.call(second, "available", operation),
    /fixture cancelled/,
  );
  assert.equal(targets, 2);
});

test("ending a desktop session cannot release a native click still in flight", async (t) => {
  const { computer, browser, dispatch, native, driverCalls, display, unblock } =
    fixture(t);
  const first = owner();
  const opening = computer.call(first, open);
  await nextTick();
  const session = computer.view().session!;
  await computer.control({
    type: "computer.session.control",
    action: "allow",
    revision: session.revision,
    sessionId: session.id,
    runId: first.runId,
  });
  await opening;
  const observation = await computer.call(first, {
    operation: "observe",
    sessionId: session.id,
    screenshot: false,
  });
  const action = {
    operation: "act",
    sessionId: session.id,
    observationId: observation.value.observationId,
    action: { kind: "click", point: { x: 0.5, y: 0.5 } },
  };
  const clicking = computer.call(first, action);
  await dispatch.promise;
  await assert.rejects(computer.call(first, action));
  await assert.rejects(computer.call(owner(), action));
  const settled = computer.pendingAction(first.runId);
  assert.ok(settled);
  computer.endRun(first.runId);
  assert.equal(computer.view().session, null);
  await assert.rejects(computer.call(owner(), open), { code: "busy" });
  await assert.rejects(browser.call(scope(), "early", link), {
    code: "display_busy",
  });
  const stopped = assert.rejects(clicking);
  native.resolve();
  await Promise.all([settled, stopped]);
  assert.equal(display.busy, false);
  assert.equal(driverCalls.filter((op) => op === "act").length, 1);
  unblock.resolve();
  await browser.call(scope(), "ready", link);
});

test("an asynchronous app lookup cannot grant a desktop session after a different controller starts", async (t) => {
  const { computer, driverCalls, dispatch, native, browser, entered, unblock } =
    fixture(t);
  const admission = computer.call(owner(), {
    operation: "startApplication",
    application: "Fixture",
  });
  await dispatch.promise;
  const foreground = browser.call(scope(), "link", link);
  await entered.promise;
  native.resolve();
  await assert.rejects(admission, { code: "busy" });
  assert.equal(computer.view().session, null);
  assert.deepEqual(driverCalls, ["find"]);
  unblock.resolve();
  await foreground;
});
