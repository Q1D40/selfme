import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveAppLocale } from "../packages/contracts/src/language.ts";
import {
  translateAppText,
  formatAppText,
} from "../packages/contracts/src/localization.ts";
import { createAppPreferencesClient } from "../packages/contracts/src/app-preferences-client.ts";
import { AppPreferences } from "../apps/desktop/src/app-preferences.ts";
import { LanguageProvider, useT } from "../apps/studio/src/localization.tsx";
import { StudioProvider } from "../apps/studio/src/runtime.tsx";
import { Markdown } from "../apps/studio/src/components.tsx";
import { ErrorNotice } from "../apps/studio/src/ErrorNotice.tsx";
import { presentError } from "../packages/contracts/src/error-presentation.ts";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
} from "../packages/contracts/src/ui-services.ts";
import { activityAction } from "../apps/studio/src/conversation-activity-model.ts";
import {
  trayMenuTemplate,
  applicationMenuTemplate,
} from "../apps/desktop/src/native-menus.ts";
import type {
  DesktopAPI,
  WorkItem,
} from "../packages/contracts/src/contracts.ts";

test("system language follows the first supported preference, with explicit overrides", () => {
  assert.equal(
    resolveAppLocale("system", ["fr-FR", "zh-Hans-CN", "en-US"]),
    "zh-CN",
  );
  assert.equal(resolveAppLocale("system", ["en-GB", "zh-CN"]), "en");
  assert.equal(resolveAppLocale("system", ["zh-TW", "en"]), "zh-CN");
  assert.equal(resolveAppLocale("system", ["ja-JP"]), "en");
  assert.equal(resolveAppLocale("en", ["zh-CN"]), "en");
  assert.equal(resolveAppLocale("zh-CN", ["en-US"]), "zh-CN");
});

test("localized templates retain substituted names, paths and native text exactly", () => {
  assert.equal(
    formatAppText("在{0}中新建对话", ["设置"], "en"),
    "New conversation in 设置",
  );
  assert.equal(
    formatAppText("移除目录 {0}", ["/项目/设置/<file>"], "en"),
    "Remove directory /项目/设置/<file>",
  );
  assert.equal(
    translateAppText("对话已加入“设置”。", "en"),
    "Conversation moved to “设置”.",
  );
  assert.equal(translateAppText("设置", "zh-CN"), "设置");
  assert.equal(translateAppText("toString", "en"), "toString");
  assert.equal(
    translateAppText("unknown native status", "en"),
    "unknown native status",
  );
});

test("all eight CLI error families get actionable summaries in both languages", () => {
  const samples = {
    codex: [
      "unexpected status 401 Unauthorized, request id: test-codex",
      /认证/,
      /Authentication/,
    ],
    claude: ["Not logged in · Please run /login", /登录/, /sign-in/],
    antigravity: [
      "agent executor error: could not resolve model name for model FIXTURE_MODEL",
      /模型不可用/,
      /model is unavailable/,
    ],
    grok: [
      "Internal error\nHTTP 429: rate_limit_exceeded",
      /请求过于频繁/,
      /Too many requests/,
    ],
    qwen: [
      "Request timed out: session/prompt",
      /先确认/,
      /whether the operation took effect/,
    ],
    kimi: [
      "Kimi Code 未能加载本机认证或中转配置，请确认本机 Kimi Code 可以正常使用。\nInternal error",
      /Kimi Code 未能加载/,
      /Authentication is unavailable in Kimi Code/,
    ],
    minimax: [
      "Protocol error: read ECONNRESET",
      /连接中断/,
      /connection was interrupted/,
    ],
    dsh: [
      'llm-deepseek: no API key for provider route "deepseek-official"',
      /认证/,
      /Authentication/,
    ],
  } satisfies Record<AgentToolId, [string, RegExp, RegExp]>;
  for (const id of AGENT_TOOL_IDS) {
    const [raw, zh, en] = samples[id];
    const chinese = presentError(raw, "zh-CN");
    const english = presentError(raw, "en");
    assert.match(chinese.text, zh, id);
    assert.match(english.text, en, id);
    assert.equal(chinese.detail, raw, id);
    assert.equal(english.detail, raw, id);
  }
});

test("a confirmed upstream disconnect stays distinct from a stopped process or a timeout", () => {
  const errors = [
    "Internal error: MiniMax Code Runtime failed: BYOK provider custom_provider:example upstream error: terminated",
    "stream disconnected before completion: connection lost",
    "upstream connect error or disconnect/reset before headers",
    "Response stream was closed prematurely",
    "read: connection reset by peer",
  ];
  for (const raw of errors) {
    assert.match(presentError(raw, "zh-CN").text, /连接中断/);
    assert.match(presentError(raw, "en").text, /connection was interrupted/);
    assert.equal(presentError(raw, "zh-CN").detail, raw);
  }
  assert.doesNotMatch(
    presentError("command terminated by user", "zh-CN").text,
    /连接中断/,
  );
  assert.match(
    presentError("HTTP 504 upstream error: terminated", "zh-CN").text,
    /等待超时/,
  );
  assert.match(
    presentError("HTTP 401 upstream error: terminated", "zh-CN").text,
    /身份验证/,
  );
});

test("relayed model timeouts and incomplete usage remain identifiable", () => {
  const timeout =
    "agent executor error: generating and executing: Error 524, Message: error code: 524\n, Status: 524 , Details: []";
  assert.match(presentError(timeout, "zh-CN").text, /等待超时/);
  assert.match(presentError(timeout, "en").text, /timed out/);
  for (const field of ["input_tokens_details", "output_tokens_details"]) {
    const raw =
      "Internal error\nserialization error: missing field `" + field + "`";
    assert.match(presentError(raw, "zh-CN").text, /用量数据不完整/);
    assert.match(presentError(raw, "en").text, /incomplete usage data/);
    assert.equal(presentError(raw, "en").detail, raw);
  }
});

test("the original error is folded and displays technical details as safe text", () => {
  const raw =
    "\x1b[31mHTTP 401 Unauthorized\x1b[0m\nRequest ID: D-42\n" +
    "Authorization: Bearer fixture-access-token\n" +
    "MY_API_KEY=fixture-key-value\n" +
    "Set-Cookie: fixture_session=fixture-cookie-value\n" +
    "https://fixture-user:fixture-password@example.invalid/api?token=fixture-query\n" +
    '<script>alert("plain text")</script>';
  const issue = presentError(raw, "en");
  assert.match(issue.text, /Authentication failed/);
  assert.match(issue.detail!, /Request ID: D-42/);
  assert.doesNotMatch(
    issue.detail!,
    /fixture-(access-token|key-value|cookie-value|user|password|query)|\x1b/,
  );
  const html = renderToStaticMarkup(
    createElement(ErrorNotice, { error: raw, role: "alert" }),
  );
  assert.match(html, /<p class="error-notice-text" role="alert">认证未通过/);
  assert.match(html, /<details class="error-diagnostic"><summary>原始错误/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(
    html,
    /<details[^>]*\bopen\b|<script>|fixture-access-token/,
  );
});

test("SelfMe and native-platform errors localize without changing their source record", () => {
  const authored = "未找到这款应用，请核对名称或路径。";
  assert.equal(presentError(authored, "zh-CN").text, authored);
  assert.deepEqual(presentError(authored, "en"), {
    text: "App not found. Check its name or path.",
  });
  const native =
    "专用浏览器未能启动。browserType.launch: executable unavailable";
  assert.deepEqual(presentError(native, "en"), {
    text: "The dedicated browser could not start.",
    detail: native,
  });
  const unknown = "Internal error\nProvider diagnostic #12345";
  assert.match(presentError(unknown, "zh-CN").text, /这次操作未能完成/);
  assert.match(
    presentError(unknown, "en").text,
    /This action did not complete/,
  );
  assert.equal(presentError(unknown, "en").detail, unknown);
  assert.match(
    presentError("spawn C:\\tools\\qwen.exe ENOENT", "en").text,
    /program could not be found/,
  );
  assert.match(
    presentError("net::ERR_CONNECTION_REFUSED", "zh-CN").text,
    /地址和端口/,
  );
  assert.match(
    presentError("EACCES: permission denied, open '/tmp/result'", "en").text,
    /additional permission/,
  );
  const update = presentError("未能连接更新服务，请检查网络后重试。", "en", {
    detail: "ECONNREFUSED",
  });
  assert.match(update.text, /update service/);
  assert.equal(update.detail, "ECONNREFUSED");
});

test("language preference persists separately, updates without reloading core, and tracks OS changes", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "selfme-language-test-"));
  try {
    let languages = ["zh-CN"];
    const events: string[] = [];
    const options = {
      filename: path.join(scratch, "preferences.json"),
      systemLanguages: () => languages,
      changed: (v: { locale: string }) => events.push(v.locale),
    };
    await writeFile(
      options.filename,
      JSON.stringify({ language: "system", preventIdleSleep: true }),
    );
    const first = new AppPreferences(options);
    await first.start();
    assert.equal(first.read().locale, "zh-CN");
    assert.equal(first.read().keepDisplayAwake, false);
    assert.equal(first.read().continueTasksWhenLocked, true);
    assert.equal(first.read().completionSound, true);
    assert.equal(
      (await first.command({ type: "language", value: "en" })).result.ok,
      true,
    );
    assert.equal(first.read().locale, "en");
    const second = new AppPreferences(options);
    await second.start();
    assert.equal(second.read().language, "en");
    languages = ["zh-CN"];
    second.refreshSystem();
    assert.equal(second.read().locale, "en");
    await second.command({ type: "language", value: "system" });
    languages = ["en-US"];
    second.refreshSystem();
    assert.equal(second.read().locale, "en");
    assert.ok(events.includes("zh-CN"));
    assert.deepEqual(JSON.parse(await readFile(options.filename, "utf8")), {
      language: "system",
      keepDisplayAwake: false,
      continueTasksWhenLocked: true,
      completionSound: true,
    });
    const before = second.read();
    assert.equal(
      (await second.command({ type: "language", value: "fr", extra: true }))
        .result.ok,
      false,
    );
    assert.deepEqual(second.read(), before);
    await writeFile(options.filename, "{corrupt");
    const third = new AppPreferences(options);
    await third.start();
    assert.equal(third.read().language, "system");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("failed preference persistence leaves the active language unchanged", async () => {
  const scratch = await mkdtemp(
    path.join(tmpdir(), "selfme-language-failure-"),
  );
  try {
    const filename = path.join(scratch, "preferences.json");
    await mkdir(filename);
    const host = new AppPreferences({
      filename,
      systemLanguages: () => ["zh-CN"],
      changed: () => assert.fail("failed save emitted a change"),
    });
    await host.start();
    const before = host.read();
    assert.equal(
      (await host.command({ type: "language", value: "en" })).result.ok,
      false,
    );
    assert.deepEqual(host.read(), before);
    assert.equal(
      (await host.command({ type: "continue-tasks-when-locked", value: false }))
        .result.ok,
      false,
    );
    assert.deepEqual(host.read(), before);
    assert.equal(
      (await host.command({ type: "keep-display-awake", value: true })).result
        .ok,
      false,
    );
    assert.deepEqual(host.read(), before);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("display, lock, sound and language preferences persist independently", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "selfme-app-preferences-"));
  try {
    const options = {
      filename: path.join(scratch, "preferences.json"),
      systemLanguages: () => ["zh-CN"],
      changed: () => {},
    };
    const preferences = new AppPreferences(options);
    await preferences.start();
    assert.equal(preferences.read().keepDisplayAwake, false);
    assert.equal(preferences.read().continueTasksWhenLocked, true);
    const requests = await Promise.all([
      preferences.command({ type: "keep-display-awake", value: true }),
      preferences.command({ type: "continue-tasks-when-locked", value: false }),
      preferences.command({ type: "completion-sound", value: false }),
      preferences.command({ type: "language", value: "en" }),
    ]);
    assert.ok(requests.every(({ result }) => result.ok));
    const restored = new AppPreferences(options);
    await restored.start();
    assert.equal(restored.read().language, "en");
    assert.equal(restored.read().keepDisplayAwake, true);
    assert.equal(restored.read().continueTasksWhenLocked, false);
    assert.equal(restored.read().completionSound, false);
    const invalid = await restored.command({
      type: "keep-display-awake",
      value: "false",
    });
    assert.equal(invalid.result.ok, false);
    assert.equal(restored.read().keepDisplayAwake, true);
    assert.equal(
      (await restored.command({ type: "keep-display-awake", value: false }))
        .result.ok,
      true,
    );
    assert.deepEqual(JSON.parse(await readFile(options.filename, "utf8")), {
      language: "en",
      keepDisplayAwake: false,
      continueTasksWhenLocked: false,
      completionSound: false,
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("preload ignores out-of-order replies and isolates listener snapshots", async () => {
  const client = createAppPreferencesClient(async () => ({
    view: {
      revision: 1,
      language: "zh-CN",
      locale: "zh-CN",
      keepDisplayAwake: false,
      continueTasksWhenLocked: true,
      completionSound: true,
    },
    result: { ok: true, value: null },
  }));
  client.accept({
    revision: 2,
    language: "en",
    locale: "en",
    keepDisplayAwake: true,
    continueTasksWhenLocked: false,
    completionSound: false,
  });
  const unsubscribe = client.service.onChange((value) => {
    value.locale = "zh-CN";
  });
  await client.service.refresh();
  assert.equal(client.service.read().locale, "en");
  assert.equal(client.service.read().keepDisplayAwake, true);
  assert.equal(client.service.read().continueTasksWhenLocked, false);
  client.accept({
    revision: 3,
    language: "system",
    locale: "en",
    keepDisplayAwake: true,
    continueTasksWhenLocked: false,
    completionSound: false,
  });
  assert.equal(client.service.read().locale, "en");
  unsubscribe();
});

function Labels() {
  const tr = useT();
  return createElement(
    "section",
    { "aria-label": tr("通用设置") },
    tr("应用界面的显示语言"),
  );
}
function englishClient() {
  const preferences = createAppPreferencesClient(
    async () => {
      throw Error("no IPC during render");
    },
    {
      revision: 0,
      language: "en",
      locale: "en",
      keepDisplayAwake: false,
      continueTasksWhenLocked: true,
      completionSound: true,
    },
  ).service;
  return { preferences } as DesktopAPI;
}
test("English settings and system menus share labels; authored content remains verbatim", () => {
  const client = englishClient();
  const markup = renderToStaticMarkup(
    createElement(LanguageProvider, {
      client,
      children: createElement(StudioProvider, {
        runtime: { client },
        children: createElement(Labels),
      }),
    }),
  );
  assert.match(markup, /General settings/);
  assert.match(markup, /Display language for the app/);
  assert.doesNotMatch(markup, /应用界面的显示语言/);
  const content = renderToStaticMarkup(
    createElement(LanguageProvider, {
      client,
      children: createElement(Markdown, {
        text: "设置\n\n```txt\n软件更新\n```",
      }),
    }),
  );
  assert.match(content, /设置/);
  assert.match(content, /软件更新/);
  const actions = { open() {}, settings() {}, quit() {} };
  assert.equal(trayMenuTemplate(actions, "en")[1].label, "Settings…");
  const menus = applicationMenuTemplate({
    platform: "darwin",
    development: false,
    settings() {},
    locale: "en",
  });
  assert.ok(menus.some((menu) => menu.label === "Edit"));
  assert.ok(menus.some((menu) => menu.label === "Window"));
});

test("activity labels localize without changing CLI summaries, commands or output", () => {
  const item = {
    id: "item",
    runId: "run",
    type: "commandExecution",
    status: "completed",
    text: "设置",
    command: "echo 软件更新",
    details: JSON.stringify({ summary: "设置" }),
  } as unknown as WorkItem;
  const tr = (source: string) => translateAppText(source, "en");
  const native = activityAction(item, "completed", tr);
  assert.equal(native.label, "设置");
  assert.equal(native.output, "设置");
  assert.equal(native.command, "echo 软件更新");
  assert.equal(native.statusLabel, "Completed");
  assert.equal(
    activityAction({ ...item, details: "{}" }, "completed", tr).label,
    "Run command",
  );
});
