import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalCard } from "../apps/studio/src/ApprovalCard.tsx";
import { ApprovalRequests } from "../apps/studio/src/ApprovalRequests.tsx";
import type { PendingPrompt } from "../packages/contracts/src/contracts.ts";
import type { DesktopAPI } from "../packages/contracts/src/contracts.ts";
import { LanguageProvider } from "../apps/studio/src/localization.tsx";
import { createAppPreferencesClient } from "../packages/contracts/src/app-preferences-client.ts";

const once = {
  key: "accept",
  kind: "once" as const,
  label: "仅本次",
  detail: "仅允许这一次操作。",
};
const decline = {
  key: "decline",
  kind: "decline" as const,
  label: "不允许",
  detail: "拒绝当前请求。",
};
const session = {
  key: "session",
  kind: "session" as const,
  label: "本会话",
  detail: "允许本次会话中的同类操作。",
};
const prompt: PendingPrompt = {
  id: "permission",
  kind: "command",
  title: "允许修改项目文件？",
  detail: "运行修改脚本。",
  revision: 1,
  turnId: "turn",
  summary: "补齐导出模块。",
  command: "node scripts/update.mjs",
  cwd: "/project",
  choices: [once, session, decline],
};
const render = (value: PendingPrompt) =>
  renderToStaticMarkup(
    createElement(ApprovalCard, { prompt: value, busy: false, onAnswer() {} }),
  );

test("installing a release analysis component has one specific decision in the chat", () => {
  const html = render({
    id: "install",
    kind: "command",
    releaseSetup: "engine",
    turnId: "turn",
    revision: 1,
    title: "安装反编译引擎",
    detail: "",
    summary: "补齐 Ghidra 后继续分析。首次完整下载约 570 MB。",
    source: "SelfMe",
  });
  assert.match(html, /Ghidra/);
  assert.match(html, />安装并继续<\/button>/);
  assert.match(html, />暂不安装<\/button>/);
  assert.doesNotMatch(html, /许可范围|type="radio"/);
});

test("approval scopes are immediately visible before collapsed technical command details", () => {
  const markup = render(prompt);
  assert.match(markup, /<fieldset class="activity-approval-scopes">/);
  assert.match(markup, /type="radio"[^>]*checked=""/);
  assert.match(markup, /许可范围/);
  assert.match(markup, /本会话/);
  assert.ok(markup.indexOf("<fieldset") < markup.indexOf("<details"));
  assert.match(
    markup,
    /<details class="activity-approval-disclosure"><summary>/,
  );
  assert.doesNotMatch(markup, /许可范围 ·/);
});

test("single once permission has a compact fixed scope without redundant radio controls", () => {
  const markup = render({ ...prompt, choices: [once, decline] });
  assert.match(markup, /activity-approval-fixed-scope/);
  assert.match(markup, /仅本次/);
  assert.doesNotMatch(markup, /type="radio"|<fieldset/);
  assert.match(markup, />允许<\/button>/);
  const legacy = render({ ...prompt, choices: undefined });
  assert.match(legacy, /activity-approval-fixed-scope/);
  assert.match(legacy, /仅允许当前请求列出的操作范围。/);
});

test("a request without once permission never silently preselects a broader scope", () => {
  const markup = render({ ...prompt, choices: [session, decline] });
  assert.match(markup, /请选择/);
  assert.doesNotMatch(markup, /checked=""/);
  assert.match(
    markup,
    /class="ui-button ui-button--primary ui-button--small" disabled="">允许/,
  );
});

test("an extra permission grant states the real native turn scope, and a native cancel keeps its meaning", () => {
  const granted = render({
    ...prompt,
    kind: "permissions",
    choices: undefined,
  });
  assert.match(granted, /当前执行回合/);
  assert.doesNotMatch(granted, /<strong>仅本次<\/strong>/);
  assert.match(
    render({
      ...prompt,
      choices: [once, { ...decline, kind: "cancel", label: "结束这项执行" }],
    }),
    />结束这项执行<\/button>/,
  );
});

test("pending native web reads expose exact targets and one finite batch, while other operations stay separate", () => {
  const web = {
    ...prompt,
    source: "Qwen Code",
    operation: {
      kind: "web-read" as const,
      name: "WebFetch",
      targets: ["https://example.org/path?token=visible"],
    },
  };
  const markup = renderToStaticMarkup(
    createElement(ApprovalRequests, {
      prompts: [web, { ...web, id: "web-2" }, { ...prompt, id: "command" }],
      busy: false,
      onAnswer() {},
    }),
  );
  assert.match(markup, /允许本次 2 项/);
  assert.match(markup, /逐项处理/);
  assert.match(markup, /https:\/\/example.org\/path\?token=visible/);
  assert.equal((markup.match(/activity-approval-batch"/g) ?? []).length, 1);
  assert.match(markup, /Qwen Code/);
  assert.match(markup, /node scripts\/update.mjs/);
  assert.doesNotMatch(markup, /以后自动允许所有网页/);
});

test("English approvals translate the application heading while preserving native text and exact addresses", () => {
  const preferences = createAppPreferencesClient(
    async () => {
      throw Error("no IPC");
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
  const value = {
    ...prompt,
    title: "允许读取这个网页？",
    summary: "来源给出的原始说明。",
    operation: {
      kind: "web-read" as const,
      name: "WebFetch",
      targets: ["https://example.org/路径?q=原样"],
    },
  };
  const markup = renderToStaticMarkup(
    createElement(LanguageProvider, {
      client: { preferences } as DesktopAPI,
      children: createElement(ApprovalCard, {
        prompt: value,
        busy: false,
        onAnswer() {},
      }),
    }),
  );
  assert.match(markup, /Allow reading this page\?/);
  assert.match(markup, /来源给出的原始说明。/);
  assert.match(markup, /https:\/\/example.org\/路径\?q=原样/);
});
