import test from "node:test";
import assert from "node:assert/strict";
import type {
  Context,
  Decision,
  DesktopFrame,
} from "../apps/desktop/src/awaken-decision.ts";
import {
  websiteRequest,
  parseWebLink,
} from "../apps/desktop/src/awaken-web.ts";
import { foregroundWeb } from "../apps/desktop/src/foreground-web.ts";
import { awakenTrace } from "../packages/contracts/src/awaken.ts";
import { intent } from "./awaken-fixture.ts";

const request = (
  quote: string,
  text: string,
  fields: Partial<Decision> = {},
  over: Partial<Context> = {},
) => {
  const c: Context = {
    locale: "en",
    platform: "darwin",
    text: "Please visit " + quote,
    recheck: false,
    webNavigation: true,
    recent: [],
    steps: [],
    ...over,
  };
  const d: Decision = {
    kind: "visitSite",
    target: "preferred",
    text,
    x: null,
    y: null,
    x2: null,
    y2: null,
    key: null,
    deltaY: null,
    intent: intent("website", { quote }),
    ...fields,
  };
  return websiteRequest(c, d);
};

test("The only web capability is an explicit intent grounded in current words, never a dictation or screen URL", () => {
  const page = "https://www.mozilla.org/";
  assert.deepEqual(request("Mozilla", page), {
    browser: "preferred",
    href: page,
  });
  assert.equal(
    request(
      "Mozilla",
      page,
      {},
      { text: "just read this tab", recent: [page] },
    ),
    undefined,
  );
  for (const fields of [
    { kind: "type" as const },
    { intent: undefined },
    { intent: intent("ordinary") },
    { target: "/bin/sh" },
    { intent: intent("website", { quote: "Mozilla", pointerOnly: true }) },
  ])
    assert.equal(request("Mozilla", page, fields), undefined);
  for (const ctx of [
    { draftReady: true },
    { recheck: true },
    { webNavigation: false },
  ])
    assert.equal(request("Mozilla", page, {}, ctx), undefined);
});
test("Spoken site names allow a public homepage only. Paths, query strings, and nonstandard ports need the exact user-supplied address", () => {
  const link = "https://developer.mozilla.org/en-US/docs/?a=b#top";
  assert.equal(request(link, link)?.href, link);
  assert.equal(request(link.slice(8), link)?.href, link);
  assert.equal(request("Mozilla", link), undefined);
  assert.equal(request(link, link.slice(0, -1)), undefined);
  assert.equal(
    request("https://docs.example.com/", "https://example.com/"),
    undefined,
  );
  assert.equal(
    request("docs.example.com", "https://docs.example.com.evil.com/"),
    undefined,
  );
  for (const v of [
    "file:///tmp/x",
    "javascript:alert(1)",
    "data:text/plain,hello",
    "chrome://settings/",
    "https://u:p@host.net/",
    "https://@example.org",
    "https:///example.org",
    "https://example.org/%0A",
    "https://example.org/line\nbreak",
    "https://example.org/\\evil",
  ]) {
    assert.equal(parseWebLink(v), undefined);
    assert.equal(request(v, v), undefined);
  }
  for (const v of [
    "https://127.0.0.1/",
    "https://0x7f000001",
    "https://[::1]",
    "http://www.mozilla.org/",
    "https://printer.local/",
    "https://www.mozilla.org/?q=something",
    "https://www.mozilla.org/#tag",
    "https://localhost:9050/",
    "https://www.mozilla.org:8081/",
  ])
    assert.equal(request("Mozilla", v), undefined);
});
test("Foreground launch honors preferences, explicit override, absence, and OS fallback without inheriting page text or browser flags", async () => {
  const called: string[][] = [],
    href = "https://example.org/";
  const profiles: Record<string, string> = {
    edge: "edge.exe",
    chrome: "chrome.exe",
  };
  const web = foregroundWeb(
    () => "edge",
    () => "Example Browser",
    async (link) => {
      called.push(["system", link]);
    },
    (key) => profiles[key ?? ""],
    async (exe, link) => {
      called.push([exe, link]);
    },
  );
  const f = {
    application: "msedge.exe",
    windowBounds: { x: 0, y: 0, width: 800, height: 480 },
  } as DesktopFrame;
  const nav = web({ browser: "preferred", href })!;
  assert.ok(nav.visible(f));
  assert.ok(!nav.visible({ ...f, held: true }));
  assert.ok(!nav.visible({ ...f, application: "Chrome" }));
  assert.ok(!nav.visible({ ...f, windowBounds: undefined }));
  await nav.open();
  const ch = web({ browser: "chrome", href })!;
  assert.ok(ch.visible({ ...f, application: "Google Chrome" }));
  await ch.open();
  delete profiles.edge;
  assert.equal(web({ browser: "preferred", href }), undefined);
  assert.equal(web({ browser: "system", href: "file:///tmp/x" }), undefined);
  const fallback = foregroundWeb(
    () => "auto",
    () => "Example Browser",
    async (link) => {
      called.push(["system", link]);
    },
    () => undefined,
  );
  const sys = fallback({ browser: "preferred", href })!;
  assert.ok(sys.visible({ ...f, application: "Example Browser" }));
  await sys.open();
  assert.deepEqual(called, [
    ["edge.exe", href],
    ["chrome.exe", href],
    ["system", href],
  ]);
});
test("Web traces contain only fixed results and reject a URL, title or speech", () => {
  const schema = awakenTrace.omit({ type: true, id: true });
  for (const result of [
    "started",
    "uncertain",
    "observed",
    "webLaunch",
    "browserUnavailable",
    "webAddress",
    "webUnconfirmed",
    "launcherAmbiguous",
  ]) {
    const e = { action: "visitSite", result };
    assert.ok(schema.safeParse(e).success);
    assert.equal(
      schema.safeParse({ ...e, href: "https://example.org/" }).success,
      false,
    );
  }
});
