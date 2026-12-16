import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  realpath,
  chmod,
  readdir,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { DevTools } from "./ui-devtools.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import type {
  Snapshot,
  RunView,
  CoreCommand,
  CommandResult,
  Reply,
} from "../packages/contracts/src/contracts.ts";

/** Real product workflow through the production renderer, preload and core.
 * All files, browser windows and application data belong to this isolated review.
 * A checkpoint permits investigating a failure without regenerating the project.
 */
interface State {
  schema: 1;
  directory: string;
  project: string;
  data: string;
  stage: string;
  projectId?: string;
  conversationId?: string;
  runId?: string;
  discussionId?: string;
  browserMcpId?: string;
  browserSockets?: string;
  checks: string[];
  observations: Array<{ at: string; label: string; detail: unknown }>;
}
const root = fileURLToPath(new URL("../", import.meta.url)),
  args = process.argv.slice(2),
  resume = args.indexOf("--resume"),
  stage = args.indexOf("--stage"),
  mode = stage >= 0 ? args[stage + 1] : "plan";
const directory =
  resume >= 0
    ? await realpath(args[resume + 1])
    : await realpath(
        await mkdtemp(path.join(os.tmpdir(), "selfme-real-workflow-")),
      );
let state: State =
  resume >= 0
    ? JSON.parse(
        await readFile(path.join(directory, "checkpoint.json"), "utf8"),
      )
    : {
        schema: 1,
        directory,
        project: path.join(directory, "classroom-desk"),
        data: path.join(directory, "application-data"),
        stage: "created",
        checks: [],
        observations: [],
      };
assert.equal(state.directory, directory);
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  started = Date.now();
let child: ChildProcess | null = null,
  previewProcess: ChildProcess | null = null,
  bridge: DevTools | null = null,
  debugPort = 0,
  errors = "";
const log = (label: string, detail: unknown = {}) => {
  const json = JSON.stringify(detail);
  console.log(
    JSON.stringify({
      label,
      elapsedMs: Date.now() - started,
      detail:
        json.length > 12000
          ? { retainedInCheckpoint: true, preview: json.slice(0, 1800) }
          : detail,
    }),
  );
};
const save = async () =>
  writeFile(
    path.join(directory, "checkpoint.json"),
    JSON.stringify(state, null, 2) + "\n",
  );
async function observe(label: string, detail: unknown) {
  state.observations.push({ at: new Date().toISOString(), label, detail });
  await save();
  log(label, detail);
}
async function checked(label: string, detail: unknown = {}) {
  state.checks.push(label);
  await observe(label, detail);
}
const evaluate = <T>(code: string): Promise<T> => {
  assert.ok(bridge);
  return bridge.evaluate<T>(code);
};
async function command(value: CoreCommand): Promise<CommandResult> {
  const reply = await evaluate<Reply<CommandResult>>(
    `window.selfme.send(${JSON.stringify(value)})`,
  );
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}
const snapshot = async (): Promise<Snapshot> =>
  (await command({ type: "snapshot" })).snapshot;
async function waitDOM(expression: string, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await evaluate(expression)) return;
    await delay(60);
  }
  throw new Error("UI did not reach: " + expression);
}
async function click(selector: string) {
  await waitDOM(`!!document.querySelector(${JSON.stringify(selector)})`);
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await delay(80);
}
async function capture(name: string) {
  if (bridge) await bridge.capture(path.join(directory, name + ".png"));
}
async function selectConversation(id: string) {
  await click('.activity-rail [data-sidebar-view="projects"]');
  const selector = `[data-conversation-id="${id}"]`;
  if (
    !(await evaluate(
      `!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`,
    ))
  )
    await evaluate(
      `(()=>{const e=document.querySelector('[data-project-id="${state.projectId}"]');if(e?.getAttribute('aria-expanded')==='false')e.click()})()`,
    );
  await click(selector);
}
async function launch() {
  await mkdir(state.project, { recursive: true });
  await mkdir(state.data, { recursive: true });
  const actual = await findCodex(),
    wrapper = path.join(directory, "codex"),
    entry = path.join(directory, "review-main.cjs");
  const quoted = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
  await writeFile(
    wrapper,
    `#!/bin/sh\nexec ${quoted(actual.path)} -c 'model_reasoning_effort="medium"' "$@"\n`,
  );
  await chmod(wrapper, 0o700);
  await writeFile(
    entry,
    `const{app,BrowserWindow}=require('electron');if(!process.env.SELFME_REVIEW_VISIBLE){BrowserWindow.prototype.show=function(){};app.whenReady().then(()=>app.dock?.hide());}require(${JSON.stringify(path.join(root, "dist/desktop/main.cjs"))});\n`,
  );
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  debugPort = address.port;
  await new Promise<void>((r) => server.close(() => r()));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: state.data,
    SELFME_CODEX_PATH: wrapper,
    SELFME_WINDOW_TITLE: "SelfMe · 独立真实项目实战",
    npm_config_cache: path.join(state.project, ".npm-cache"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SELFME_RENDERER_URL;
  child = spawn(
    path.join(
      root,
      "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
    ),
    [
      entry,
      `--remote-debugging-port=${address.port}`,
      "--remote-debugging-address=127.0.0.1",
    ],
    { cwd: root, env, detached: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr?.on("data", (v) => {
    errors = (errors + String(v)).slice(-16000);
  });
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    assert.equal(child.exitCode, null, errors);
    try {
      const targets = (await (
        await fetch(`http://127.0.0.1:${address.port}/json/list`)
      ).json()) as Array<{
        type: string;
        url: string;
        webSocketDebuggerUrl: string;
      }>;
      const target = targets.find(
        (t) => t.type === "page" && t.url.startsWith("file:"),
      );
      if (target) {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        await once(ws, "open");
        bridge = new DevTools(ws);
        break;
      }
    } catch {}
    await delay(100);
  }
  assert.ok(bridge, errors);
  await waitDOM(
    "!!window.selfme&&!!document.querySelector('.composer textarea')",
  );
  await waitDOM(
    "window.selfme.send({type:'snapshot'}).then(r=>r.ok&&r.value.snapshot.tool.status==='ready')",
    45000,
  );
  await observe("production-ready", {
    version: (await snapshot()).tool.version,
    isolatedData: true,
    reasoningEffort: "medium",
    directory,
  });
}
async function stop() {
  bridge?.close();
  bridge = null;
  const p = child;
  child = null;
  if (p && p.exitCode === null && p.signalCode === null) {
    const exited = once(p, "exit");
    p.kill("SIGTERM");
    let timer: NodeJS.Timeout | undefined;
    try {
      const done = await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((r) => {
          timer = setTimeout(() => r(false), 20000);
        }),
      ]);
      if (!done && p.pid) {
        try {
          process.kill(-p.pid, "SIGKILL");
        } catch {}
      }
    } finally {
      clearTimeout(timer);
    }
  }
  if (previewProcess && previewProcess.exitCode === null) {
    previewProcess.kill("SIGINT");
    await Promise.race([once(previewProcess, "exit"), delay(3000)]);
    if (previewProcess.exitCode === null && previewProcess.signalCode === null)
      previewProcess.kill("SIGKILL");
  }
}
async function prepareBrowserVerification() {
  // This QA owns a dedicated copy of the generated app and a separate database;
  // it does not restart a user's service or write the project's real data.
  const port = 8765;
  const probe = createServer();
  probe.listen(port, "127.0.0.1");
  await once(probe, "listening");
  await new Promise<void>((r) => probe.close(() => r()));
  previewProcess = spawn(
    "python3",
    [
      "-B",
      "server.py",
      "--port",
      String(port),
      "--db",
      path.join(directory, "browser-verification.sqlite"),
    ],
    { cwd: state.project, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  previewProcess.stderr?.on(
    "data",
    (b) => (output = (output + String(b)).slice(-4000)),
  );
  for (let n = 0; n < 100; n++) {
    assert.equal(previewProcess.exitCode, null, output);
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/state`)).ok) {
        await observe("owned-browser-verification-service", {
          port,
          isolatedDatabase: true,
        });
        return;
      }
    } catch {}
    await delay(100);
  }
  throw new Error("The isolated generated project did not become reachable");
}
async function connectBrowserVerificationMcp() {
  const workspace = path.join(directory, "browser-workspace");
  const wrapper = path.join(directory, "browser-verification-mcp");
  await mkdir(path.join(workspace, "tmp"), { recursive: true });
  state.browserSockets ??= await realpath(await mkdtemp("/tmp/selfme-pw-"));
  await save();
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  await writeFile(
    wrapper,
    `#!/bin/sh\nexport npm_config_cache=${quote(path.join(directory, "mcp-npm-cache"))}\nexport TMPDIR=${quote(path.join(workspace, "tmp"))}\nexport PWTEST_SOCKETS_DIR=${quote(state.browserSockets)}\ncd ${quote(workspace)} || exit 1\nexec /usr/bin/env npx --yes @playwright/mcp@0.0.84 --headless --sandbox --browser chrome --isolated --ignore-roots --output-dir ${quote(workspace)} --allowed-origins 'http://127.0.0.1:8765' --codegen none\n`,
  );
  await chmod(wrapper, 0o700);
  // Warm the exact registry package before the MCP startup deadline. Nothing is
  // installed in the application, user's CLI config or their browser profile.
  const warm = spawn("npx", ["--yes", "@playwright/mcp@0.0.84", "--help"], {
    env: {
      ...process.env,
      npm_config_cache: path.join(directory, "mcp-npm-cache"),
    },
    stdio: "ignore",
  });
  const [code] = await once(warm, "exit");
  assert.equal(code, 0, "Official browser MCP package did not prepare");
  let s = await snapshot();
  if (
    !state.browserMcpId ||
    !s.capabilities?.entries.some((e) => e.id === state.browserMcpId)
  ) {
    const added = await command({
      type: "capabilities.add",
      input: {
        section: "mcp",
        name: "独立课程验收浏览器",
        summary:
          "只操作隔离课程项目；浏览器、状态与输出独立，不连接用户 Chrome。",
        source: { kind: "command", location: wrapper },
      },
      expectedRevision: s.capabilities!.revision,
    });
    state.browserMcpId = added.snapshot.capabilities!.entries.find(
      (e) => e.source?.location === wrapper,
    )!.id;
    await save();
    s = added.snapshot;
  }
  const connected = await command({
    type: "capabilities.change",
    id: state.browserMcpId,
    action: "connect",
    expectedRevision: s.capabilities!.revision,
  });
  assert.equal(
    connected.snapshot.capabilities!.entries.find(
      (e) => e.id === state.browserMcpId,
    )?.availability.available,
    true,
  );
  await checked("custom-browser-mcp-connected", {
    version: "0.0.84",
    id: state.browserMcpId,
    globalConfigurationChanged: false,
    existingBrowserProfileUsed: false,
  });
}
async function waitRun(
  id: string,
  done: (r: RunView) => boolean | Promise<boolean>,
  timeout = 20 * 60000,
): Promise<RunView> {
  let previous = "";
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const r = (await snapshot()).runs.find((r) => r.id === id);
    assert.ok(r);
    const signature = JSON.stringify([
      r.status,
      r.experience?.phase,
      r.experience?.status,
      r.itemCount,
      r.activity.label,
    ]);
    if (signature !== previous) {
      previous = signature;
      log("progress", {
        id,
        status: r.status,
        phase: r.experience?.phase,
        experience: r.experience?.status,
        items: r.itemCount,
        activity: r.activity.label,
      });
    }
    if (await done(r)) return r;
    if (r.prompts.length) {
      const server = state.browserMcpId
        ? "selfme_" + state.browserMcpId.replaceAll("-", "_")
        : "";
      const permitted = new Set([
        "browser_navigate",
        "browser_snapshot",
        "browser_click",
        "browser_type",
        "browser_fill_form",
        "browser_select_option",
        "browser_press_key",
        "browser_wait_for",
        "browser_take_screenshot",
        "browser_evaluate",
        "browser_run_code",
        "browser_run_code_unsafe",
        "browser_handle_dialog",
        "browser_file_upload",
        "browser_close",
        "browser_console_messages",
        "browser_network_requests",
        "browser_tabs",
      ]);
      let answered = false;
      for (const prompt of r.prompts) {
        const summary = prompt.summary ?? "";
        const tool = summary.match(/run tool "([^"]+)"/)?.[1];
        if (
          prompt.kind !== "elicitation" ||
          !server ||
          !summary.includes(server) ||
          !tool ||
          !permitted.has(tool)
        )
          continue;
        const native = r.items
          .filter((i) => i.type === "mcpToolCall")
          .map((i) => JSON.parse(i.details || "{}"))
          .findLast(
            (i) =>
              i.server === server &&
              i.tool === tool &&
              i.status === "inProgress",
          );
        if (!native) continue;
        const a = native.arguments ?? {};
        if (
          tool === "browser_navigate" &&
          !String(a.url ?? "").startsWith("http://127.0.0.1:8765/")
        )
          continue;
        if (
          tool === "browser_file_upload" &&
          (!Array.isArray(a.paths) ||
            a.paths.some(
              (p: unknown) =>
                typeof p !== "string" ||
                !p.startsWith(
                  path.join(directory, "browser-workspace") + path.sep,
                ),
            ))
        )
          continue;
        if (
          [
            "browser_evaluate",
            "browser_run_code",
            "browser_run_code_unsafe",
          ].includes(tool) &&
          /\b(?:require|import|process|child_process)\b/.test(
            String(a.function ?? a.code ?? ""),
          )
        )
          continue;
        await command({
          type: "prompt.answer",
          runId: r.id,
          promptId: prompt.id,
          decision: "accept",
          content: {},
          commandId: randomUUID(),
        });
        await observe("owned-browser-operation-approved", {
          tool,
          purpose: "Explicit isolated project verification",
          persistentPermission: false,
        });
        answered = true;
      }
      if (answered) {
        await delay(100);
        continue;
      }
      await observe("needs-review", r.prompts);
      await capture("request-review");
      throw new Error(
        "A native request needs an explicit scoped review; no permission was assumed.",
      );
    }
    if (["failed", "paused", "recoverable"].includes(r.status)) {
      await observe("work-stopped", r);
      throw new Error(r.error ?? r.summary ?? r.status);
    }
    if (r.status === "completed" && !r.experience) {
      await observe("plain-result", r);
      throw new Error("This stage did not produce a structured proposal.");
    }
    await delay(500);
  }
  throw new Error(
    "Bounded workflow stage timed out; existing progress has been retained.",
  );
}
async function begin() {
  if (state.projectId) return;
  await writeFile(
    path.join(state.project, "brief.md"),
    "# 课程工作台\n\n用于一个小型线下培训工作室。课程、学员、课后作业现在靠零散表格和聊天记录管理，容易看不清学员属于哪门课、作业是谁交的、是否已经评阅。\n\n初版希望这些事情能连起来：建立课程和学员，安排作业，登记提交与评阅，在本机正常使用，刷新后资料仍保留。首版完全本地使用，不做账号、收费、云同步或线上发布。技术细节自行选择，界面清楚就好。先确定一个小而完整的初版范围，明确采纳后再开发。\n",
  );
  const p = await command({
    type: "project.create",
    name: "Classroom Desk",
    directories: [state.project],
    commandId: randomUUID(),
  });
  state.projectId = p.projectId;
  await save();
  await waitDOM(
    `!!document.querySelector('[data-project-id="${state.projectId}"]')`,
  );
  await click('[aria-label="在Classroom Desk中新建对话"]');
  const text =
    "我想做一个给小型培训工作室使用的课程工具。项目里的 brief.md 写了目前的困扰：课程、学员和作业散在各处，看不清关联。首版只在本机用，不需要账号或云同步。请先研究一个小而完整的首版，给我一条有依据、可以采纳或暂缓的方案，确认后再开发；技术选择你来判断。";
  await evaluate(
    `(()=>{const e=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await click('.composer [aria-label="发送"]');
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const s = await snapshot(),
      r = s.runs.find((r) => r.goal === text);
    if (r) {
      state.runId = r.id;
      state.conversationId = r.conversationId;
      state.stage = "planning";
      await save();
      return;
    }
    await delay(100);
  }
  throw new Error("Sent goal did not acquire a durable run.");
}
async function plan() {
  await begin();
  const r = await waitRun(
    state.runId!,
    (r) => r.experience?.status === "review",
  );
  await selectConversation(state.conversationId!);
  await capture("01-plan");
  state.stage = "review";
  await checked("initial-proposal", {
    findings: r.experience!.findings,
    capabilities: r.capabilityUses,
    context: (await snapshot()).projectContexts.filter(
      (c) => c.conversationId === state.conversationId,
    ),
  });
}
async function adopt() {
  let r = (await snapshot()).runs.find((r) => r.id === state.runId)!;
  if (r.experience?.status !== "review") return;
  const f = r.experience.findings.find(
    (f) => f.kind === "inferred" && f.status === "candidate",
  );
  assert.ok(f, "No current adoptable proposal.");
  await selectConversation(state.conversationId!);
  const selector = `[data-experience-run="${r.id}"] [data-finding-id="${f.id}"] .discovery-proposal-actions button`;
  await waitDOM(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].some(e=>e.textContent.trim()==='采纳建议')`,
  );
  await evaluate(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()==='采纳建议').click()`,
  );
  state.stage = "building";
  await save();
  await observe("proposal-adopted", { findingId: f.id, title: f.title });
}
async function pauseDuringWork() {
  await adopt();
  const r = await waitRun(
    state.runId!,
    async (r) =>
      r.experience?.phase === "repair" &&
      (r.items.some(
        (i) => i.type === "fileChange" && i.status === "completed",
      ) ||
        (await readdir(state.project, { recursive: true })).some((p) =>
          /\.(?:py|mjs|js|ts|html)$/.test(p),
        )),
  );
  await capture("02-working-before-pause");
  await command({ type: "run.pause", runId: r.id, commandId: randomUUID() });
  const paused = await waitRun(
    r.id,
    (r) => r.status === "paused" || r.status === "recoverable",
    60000,
  );
  state.stage = "paused";
  await checked("pause-with-real-changes", {
    phase: paused.experience?.phase,
    items: paused.itemCount,
    summary: paused.experience?.summary,
  });
  await capture("03-paused");
}
async function checkConversationContinuity() {
  assert.ok(state.projectId);
  const before = await readdir(state.project, { recursive: true });
  const result = await command({
    type: "conversation.start",
    projectId: state.projectId,
    text: "我换个对话来确认一下：请用三句话说清楚这个课程工具已经确定的约束、当前建议的范围，以及哪些尚未获得实施确认。不执行项目命令、不修改文件，也不用让我重新描述。",
    commandId: randomUUID(),
  });
  const done = await waitRun(result.runId!, (r) => r.status === "completed");
  state.discussionId = done.conversationId;
  const context = (await snapshot()).projectContexts.find(
    (c) => c.conversationId === state.discussionId,
  )!;
  assert.ok(
    context.bundles.some(
      (b) =>
        b.state === "delivered" &&
        b.snapshots.some(
          (r) =>
            r.kind === "decision" &&
            r.scope === "project" &&
            r.source.type === "input",
        ),
    ),
    "The second conversation did not receive the original sourced decisions",
  );
  assert.deepEqual(
    await readdir(state.project, { recursive: true }),
    before,
    "An explanation changed the project files",
  );
  assert.equal(done.experience, undefined);
  await selectConversation(state.discussionId!);
  await capture("05-context-in-second-conversation");
  await checked("second-conversation-retained-confirmed-scope", {
    reply: done.items
      .filter((i) => i.type === "agentMessage")
      .map((i) => i.text),
    delivered: context.bundles
      .filter((b) => b.state === "delivered")
      .flatMap((b) => b.refs),
    runId: done.id,
  });
}
async function inspectRealDelivery() {
  const r = (await snapshot()).runs.find((r) => r.id === state.runId)!;
  assert.equal(
    r.experience?.status,
    "completed",
    "Delivery inspection requires a verified result",
  );
  await selectConversation(state.conversationId!);
  await waitDOM(
    "!!document.querySelector('.activity-delivery-files > summary')",
  );
  await evaluate(
    "(()=>{const e=[...document.querySelectorAll('.activity-delivery-files')].at(-1);if(!e.open)e.querySelector('summary').click()})()",
  );
  const source = await evaluate<string>(
    "[...document.querySelectorAll('.activity-delivery-files button.activity-file')].find(e=>(e.getAttribute('aria-label')||'').includes('test_workflow.py'))?.getAttribute('aria-label')||''",
  );
  assert.ok(
    source,
    "The completed workflow has no application source in its change list",
  );
  await click(
    `.activity-delivery-files [aria-label=${JSON.stringify(source)}]`,
  );
  await waitDOM(
    "!!document.querySelector('.code-preview[data-code-preview=file] .code-preview-code')",
  );
  const actualCode = await readFile(
    path.join(state.project, "tests/test_workflow.py"),
    "utf8",
  );
  const shown = await evaluate<string>(
    "[...document.querySelectorAll('.code-preview-code')].map(e=>e.textContent).join('\\n')",
  );
  assert.equal(
    shown.trimEnd(),
    actualCode.trimEnd(),
    "The final created-file preview kept a pre-repair source version",
  );
  assert.ok(
    await evaluate("!!document.querySelector('.code-preview .hljs-keyword')"),
  );
  await checked("delivery-source-matches-current-repaired-file", {
    file: "tests/test_workflow.py",
    highlighted: true,
  });
  await capture("06-real-source");
  const modifiedSource = await evaluate<string>(
    "[...document.querySelectorAll('.activity-delivery-files button.activity-file')].find(e=>(e.getAttribute('aria-label')||'').includes('web/app.js'))?.getAttribute('aria-label')||''",
  );
  assert.ok(modifiedSource, "The repaired route has no source change entry");
  await click(
    `.activity-delivery-files [aria-label=${JSON.stringify(modifiedSource)}]`,
  );
  await waitDOM(
    "!!document.querySelector('.code-preview[data-code-preview=diff] .code-preview-code')",
  );
  const additions = await evaluate<string[]>(
    "[...document.querySelectorAll('.code-preview-line[data-kind=addition] .code-preview-code')].map(e=>e.textContent)",
  );
  const fixedSource = await readFile(
    path.join(state.project, "web/app.js"),
    "utf8",
  );
  assert.ok(
    additions.some(
      (line) => line.includes("|| 'courses'") && fixedSource.includes(line),
    ),
    "The delivered diff does not contain the actual repaired default route",
  );
  await checked("delivery-diff-matches-native-repair", { file: "web/app.js" });
  await capture("06b-real-repair-diff");
  while (await evaluate("!!document.querySelector('.preview-tab-close')"))
    await click(".preview-tab-close");
  await click(".activity-delivery-primary");
  await waitDOM(
    "document.querySelector('.content-web-preview')?.dataset.webState==='ready'",
    30000,
  );
  const targets = (await (
    await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  ).json()) as Array<{
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }>;
  const target = targets.find(
    (t) => t.type === "page" && t.url.startsWith("http://127.0.0.1:8765/"),
  );
  assert.ok(target);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  const guest = new DevTools(socket);
  try {
    assert.equal(await guest.evaluate("typeof window.selfme"), "undefined");
    const until = Date.now() + 10000;
    let content = "";
    while (Date.now() < until) {
      content = await guest.evaluate<string>("document.body?.innerText||''");
      if (content.includes("课程") && !content.includes("未找到这条记录"))
        break;
      await delay(100);
    }
    assert.ok(
      content.includes("课程") && !content.includes("未找到这条记录"),
      content.slice(0, 1000),
    );
    await guest.capture(path.join(directory, "07-real-generated-app.png"));
    await checked("delivery-opens-generated-app-in-isolated-native-preview", {
      realRootPage: true,
      applicationIpcExposed: false,
    });
  } finally {
    guest.close();
  }
  await delay(500);
  // The native WebContentsView is a separate compositor surface; its actual
  // pixels are checked in 07-real-generated-app, apart from this renderer view.
  await capture("08-complete-delivery-ui");
}
try {
  if (["verify", "repair", "delivery-ui"].includes(mode))
    await prepareBrowserVerification();
  await launch();
  if (["verify", "repair"].includes(mode))
    await connectBrowserVerificationMcp();
  if (mode === "plan") await plan();
  else if (mode === "pause") {
    if (!state.runId) await plan();
    await pauseDuringWork();
  } else if (mode === "inspect") {
    if (state.conversationId) await selectConversation(state.conversationId);
    await capture("current");
    await observe("current-state", await snapshot());
  } else if (["resume", "verify", "repair"].includes(mode)) {
    if (mode === "verify")
      await command({
        type: "run.message",
        runId: state.runId!,
        text: "本次验收已通过 SelfMe 的自定义 MCP 接入“独立课程验收浏览器”，可以直接使用它的 browser_* 工具实际操作页面。请使用这个已连接的 MCP，不在命令沙箱里再次启动浏览器或改用不可用的 cua。只用本项目本机地址，不读取我现有 Chrome 页面、账户或资料；浏览器与输出使用独立状态，当前课程服务也使用独立测试数据库，不改项目正式资料。实际核对空数据、课程/学员/作业关联、提交评阅、筛选、刷新及备份恢复，最后关闭自建浏览器；后端行为测试与界面交互分别记录。保持已采纳的业务范围，若路径失败如实记录，不为通过验收修改代码。",
        commandId: randomUUID(),
      });
    const r = (await snapshot()).runs.find((r) => r.id === state.runId)!;
    assert.ok(r.experience);
    await selectConversation(state.conversationId!);
    if (mode === "repair") {
      const selector = `[data-experience-run="${r.id}"] button`;
      const label =
        r.experience.status === "paused" ? "继续" : "继续修复并复验";
      await waitDOM(
        `[...document.querySelectorAll(${JSON.stringify(selector)})].some(e=>!e.disabled&&e.textContent.trim()===${JSON.stringify(label)})`,
      );
      await evaluate(
        `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>!e.disabled&&e.textContent.trim()===${JSON.stringify(label)}).click()`,
      );
      await observe("continued-from-real-failure-action", {
        runId: r.id,
        selectedFindingIds: r.experience.selectedFindingIds,
      });
      await waitDOM(
        `window.selfme.send({type:'snapshot'}).then(reply=>reply.ok&&reply.value.snapshot.runs.some(v=>v.id===${JSON.stringify(r.id)}&&v.experience?.revision>${r.experience.revision}))`,
        30000,
      );
    } else
      await command({
        type: "experience.resume",
        runId: r.id,
        expectedRevision: r.experience.revision,
        commandId: randomUUID(),
      });
    const done = await waitRun(
      r.id,
      (r) => r.experience?.status === "completed",
    );
    state.stage = "delivered";
    await checked("resumed-delivery", done);
    await capture("04-delivered");
  } else if (mode === "context") {
    await checkConversationContinuity();
  } else if (mode === "delivery-ui") {
    await inspectRealDelivery();
  } else throw new Error("Unknown review stage " + mode);
  await observe("stage-complete", { mode, stage: state.stage, directory });
} catch (error) {
  await capture("failure").catch(() => {});
  await observe("stage-failed", {
    mode,
    error: error instanceof Error ? error.message : String(error),
    directory,
  });
  throw error;
} finally {
  await stop();
}
