/** Exercises the installed CLI through the normal conversation entry, using a fresh empty project. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isAgentToolId } from "../packages/contracts/src/ui-services.ts";
import {
  isPublicBrowserRead,
  publicReadPrompt,
} from "./public-research-approval.ts";
import { ownedToolName } from "../packages/contracts/src/tool-identity.ts";
import { webResearchSchema } from "../packages/contracts/src/web-research.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

const tool =
  process.argv.find((v) => v.startsWith("--tool="))?.slice(7) ?? "codex";
assert.ok(isAgentToolId(tool));
const mode =
  process.argv.find((v) => v.startsWith("--case="))?.slice(7) ?? "discover";
assert.ok(["known", "discover", "topic"].includes(mode));
const known = mode === "known";
const host = process.argv.includes("--host-browser");
const topic = mode === "topic";
const site = known
  ? "iana.org"
  : topic
    ? "rfc-editor.org"
    : "nationalgallery.org.uk";
const domains = topic ? [site, "datatracker.ietf.org"] : [site];
const hasSite = (text: string) =>
  domains.some((domain) => text.includes(domain));
const publicIssuer = (hostname: string) =>
  domains.some((domain) => hostname === domain || hostname === "www." + domain);
const request = known
  ? "请读 https://www.iana.org/help/example-domains 的原文，告诉我能否注册或转让 example.org，附上原文短句和链接。"
  : topic
    ? "想用 RFC 3339 存时间戳。秒后的小数部分必须写吗？请找到规范原文核对，给我一句依据和发布方链接。"
    : "我周三傍晚想去伦敦国家美术馆。帮我找到馆方自己的参观说明，普通周三最后几点能进？请实际读原文，给我链接和原文短句。";
const root = await realpath(
  await mkdtemp(path.join(tmpdir(), "selfme-public-research-")),
);
const project = path.join(root, "project");
await mkdir(project);
const store = new Store(path.join(root, "state.sqlite"));
const runtime = new Runtime(store, {
  capabilityRoot: path.resolve("resources/capabilities"),
  automaticOutlines: false,
});
// Some ACP clients expose only the name of a pending tool. In this isolated fixture, constrain
// the actual host dispatch before allowing such a prompt. Native commands never pass this gate.
{
  const lookup = runtime.publicResearch.call.bind(runtime.publicResearch);
  runtime.publicResearch.call = async (scope, active, args) => {
    webResearchSchema.parse(args);
    return lookup(scope, active, args);
  };
  const read = runtime.browser.call.bind(runtime.browser);
  runtime.browser.call = async (scope, callId, args) => {
    assert.ok(
      isPublicBrowserRead(args),
      "Only public, background reads are allowed in this fixture",
    );
    return read(
      { ...scope, observation: { allowNavigation: true } },
      callId,
      args,
    );
  };
}
let id: string | undefined;
try {
  await runtime.connect(tool);
  const { projectId } = await runtime.command({
    type: "project.add",
    path: project,
  });
  let started = await runtime.command({
    type: "conversation.start",
    projectId,
    toolId: tool,
    commandId: randomUUID(),
    text:
      request +
      (host
        ? " 请用 SelfMe 后台浏览器，从机构目录（searchVia=directory）按机构名称查找官网，再打开官网的参观说明，以实际页面为据。"
        : "") +
      " 只读公开网页，无需登录、填表、写文件或执行命令。",
  });
  if (started.workspaceTrust) {
    assert.equal(started.workspaceTrust.cwd, project);
    assert.deepEqual(started.workspaceTrust.directories, [project]);
    started = await runtime.command({
      type: "workspace.trust.respond",
      requestId: started.workspaceTrust.id,
      accept: true,
    });
  }
  id = started.runId;
  assert.ok(id);
  const deadline = Date.now() + (host ? 240000 : 195000);
  const answered = new Set<string>();
  for (;;) {
    const run = store.run(id);
    if (
      !["starting", "running", "awaiting_approval", "awaiting_input"].includes(
        run.status,
      )
    )
      break;
    if (run.question || Date.now() > deadline) {
      console.log(
        JSON.stringify({
          tool,
          mode,
          status: run.status,
          researchCalls: store
            .items(id, true)
            .filter((i) => JSON.parse(i.details).source === "selfme.web")
            .length,
          activities: store
            .items(id, true)
            .filter((i) => !["agentMessage", "reasoning"].includes(i.type))
            .slice(-12)
            .map((i) => JSON.parse(i.details).tool ?? i.type),
        }),
      );
      throw Error(run.question ? "asked instead of reading" : "timeout");
    }
    for (const p of run.prompts) {
      if (answered.has(p.id)) continue;
      if (
        !publicReadPrompt(p, store.items(id, true)) &&
        !(
          !p.command &&
          p.operation?.kind === "tool" &&
          ["selfme_browser", "selfme_web"].includes(
            ownedToolName(p.operation.name) ?? "",
          )
        )
      ) {
        if (
          p.operation?.name === "selfme_browser" ||
          p.summary?.includes("selfme_browser")
        ) {
          try {
            const raw = JSON.parse(p.detail.slice(p.detail.indexOf("{")));
            console.log(
              "browser permission shape",
              Object.keys(raw),
              Object.keys(raw.rawInput ?? {}),
              raw.operation ??
                raw.rawInput?.operation ??
                raw.rawInput?.tool_input?.operation ??
                "",
            );
          } catch {
            console.log(
              "browser permission is text",
              p.detail.slice(0, 100).replace(/https?:[^\s]+/g, "[url]"),
            );
          }
        }
        throw Error(
          "unapproved operation: " +
            (p.operation?.name ?? p.summary ?? p.kind).slice(0, 90),
        );
      }
      answered.add(p.id);
      if (answered.size > 30)
        throw Error("more than 30 separate permission requests");
      const once = p.choices?.find((c) => c.kind === "once");
      if (p.choices?.length && !once) throw Error("no one-time permission");
      await runtime.command({
        type: "prompt.answer",
        runId: id,
        promptId: p.id,
        ...(once ? { decisionKey: once.key } : { decision: "accept" as const }),
        commandId: randomUUID(),
      });
    }
    await wait(500);
  }
  const run = store.run(id);
  const items = store.items(id, true);
  if (process.argv.includes("--trace")) {
    for (const item of items) {
      const raw = JSON.parse(item.details);
      if (raw.source !== "selfme.web" || item.status === "inProgress") continue;
      let page;
      try {
        page = JSON.parse(raw.contentItems?.[0]?.text ?? "null");
      } catch {
        /* A failed call may have only a local error. */
      }
      const uri = URL.parse(page?.url ?? raw.arguments?.url ?? "");
      console.log(
        "public receipt",
        JSON.stringify({
          operation: raw.arguments?.operation,
          status: page?.status ?? item.status,
          location: uri ? uri.hostname + uri.pathname : undefined,
          matchFound: page?.matchFound,
          candidates: page?.outboundLinks?.length,
          transport: page?.transport,
          httpStatus: page?.httpStatus,
          blocked: page?.sourceKind === "unavailable",
        }),
      );
    }
  }
  const response =
    items.filter((i) => i.type === "agentMessage").at(-1)?.text ?? "";
  const fact = known
    ? /不能|不可|无法|not available|cannot/i
    : topic
      ? /可选|可以省略|不(?:是必需|必|需要)|optional/i
      : /(?:17|5)\s*[.:：点时時]\s*45|五点四十五/i;
  const primary = items.filter(
    (i) =>
      i.status === "completed" &&
      [
        "dynamicToolCall",
        "mcpToolCall",
        "webSearch",
        "commandExecution",
      ].includes(i.type),
  );
  const trail = primary.map((i) => {
    const d = JSON.parse(i.details),
      key = d.tool ?? d.name ?? d.action?.type ?? i.type;
    const result = [
      i.text,
      d.result,
      d.contentItems,
      d.aggregatedOutput,
      d.rawOutput,
      d.content,
      d.native?.rawOutput,
      d.native?.content,
    ]
      .map((v) => (typeof v === "string" ? v : JSON.stringify(v ?? "")))
      .join(" ");
    const access = JSON.stringify([
      d.action,
      d.arguments,
      d.native?.rawInput,
      i.command,
      d.summary,
      key,
    ]);
    if (process.argv.includes("--trace") && i.type === "webSearch")
      console.log("public operation", JSON.stringify(d.action).slice(0, 800));
    const nativePage =
      d.action?.type === "openPage" ||
      d.action?.type === "findInPage" ||
      /fetch|reading|读取|抓取/i.test(key);
    const browserPage =
      ["selfme.browser", "selfme.web"].includes(d.source) &&
      d.contentItems?.some((c: { text?: string }) => {
        try {
          const page = JSON.parse(c.text ?? "");
          return (
            page.sourceKind === "page" &&
            page.httpStatus < 400 &&
            hasSite(String(page.url))
          );
        } catch {
          return false;
        }
      });
    return {
      key,
      result,
      access,
      opened:
        !!browserPage ||
        (nativePage &&
          hasSite(access) &&
          !/403 Forbidden|captcha|access denied/i.test(result.slice(0, 700))),
    };
  });
  const original = known
    ? /registration or transfer/i
    : topic
      ? /\[\s*time-secfrac\s*\]/i
      : /last (?:entry|admission)[^\n]{0,100}(?:5[.:]45|17:45)|(?:5[.:]45|17:45)[^\n]{0,30}(?:last|入馆|入场)/i;
  const observed = trail.some(
    (r) => hasSite(r.result + r.access) && original.test(r.result),
  );
  const opened = trail.some((r) => r.opened);
  const success =
    run.status === "completed" && fact.test(response) && hasSite(response);
  const quoted = original.test(response);
  let independentURL: string | undefined;
  if (success && !observed && quoted) {
    const links = response.match(/https?:\/\/[^\s)>\]，。】]+/g) ?? [];
    for (const link of new Set(links)) {
      const url = URL.parse(link);
      if (
        !url ||
        url.protocol !== "https:" ||
        !publicIssuer(url.hostname) ||
        url.username ||
        url.password
      )
        continue;
      const page = await runtime.publicResearch.call("audit", () => true, {
        operation: "read",
        url: url.href,
        findText: known
          ? "registration"
          : topic
            ? "[time-secfrac]"
            : "last entry",
      });
      const final = URL.parse(String(page.url));
      if (
        final &&
        publicIssuer(final.hostname) &&
        page.sourceKind === "page" &&
        Number(page.httpStatus) === 200 &&
        original.test(String(page.snapshot))
      ) {
        independentURL = final.href;
        break;
      }
    }
  }
  console.log(
    JSON.stringify({
      tool,
      mode,
      host,
      independentURL,
      status: run.status,
      answerWithSource: success,
      researchCalls: primary.filter(
        (i) => JSON.parse(i.details).source === "selfme.web",
      ).length,
      browserCalls: primary.filter(
        (i) => JSON.parse(i.details).source === "selfme.browser",
      ).length,
      browserOperations: primary.flatMap((i) => {
        const data = JSON.parse(i.details);
        return data.source === "selfme.browser"
          ? [data.arguments?.operation]
          : [];
      }),
      ...(process.argv.includes("--trace") && {
        publicAnswer: response.slice(-1100),
      }),
      originalTextInReceipt: observed,
      primaryOpenRecorded: opened,
      quoteInAnswer: quoted,
      actions: trail.map((row) => row.key).slice(0, 32),
      ...(run.error ? { error: run.error.slice(0, 145) } : {}),
    }),
  );
  if (
    !success ||
    !(
      observed ||
      (independentURL &&
        (opened || primary.some((i) => i.type === "webSearch")))
    )
  )
    process.exitCode = 1;
} catch (e) {
  console.log(JSON.stringify({ tool, mode, error: String(e).slice(0, 200) }));
  process.exitCode = 1;
} finally {
  if (
    id &&
    ["starting", "running", "awaiting_input", "awaiting_approval"].includes(
      store.run(id).status,
    )
  )
    await runtime
      .command({ type: "run.end", runId: id, commandId: randomUUID() })
      .catch(() => {});
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
