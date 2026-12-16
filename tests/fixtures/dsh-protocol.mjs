import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const launchPatch = JSON.parse(await readFile(arg("--patch"), "utf8"));
if (arg("--profile") !== "web")
  throw new Error(
    "Native SDK/ACP profiles do not share the configured Web route",
  );
const sdk = launchPatch.some((p) =>
    p.insert?.some((e) => e.id === "sdk-jsonrpc-server"),
  ),
  root = arg("--fixture-store");
const send = (value) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
let next = 10000,
  settings = {},
  session = null,
  seq = 0,
  work = Promise.resolve(),
  release = null,
  closing = false;
const waiting = new Map();
const models = [
  {
    id: JSON.stringify(["fixture-relay", "fixture-flash"]),
    name: "DeepSeek Fixture Flash",
  },
  {
    id: JSON.stringify(["fixture-relay", "fixture-pro"]),
    name: "DeepSeek Fixture Pro",
  },
];
let model = models[0].id,
  effort = "high";
const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: model,
    options: [
      {
        group: "fixture-relay",
        name: "DeepSeek",
        options: models.map((m) => ({ value: m.id, name: m.name })),
      },
    ],
  },
  {
    id: "reasoning_effort",
    name: "Reasoning effort",
    category: "thought_level",
    type: "select",
    currentValue: effort,
    options: (model === models[0].id
      ? ["off", "low", "high", "max"]
      : ["high", "max"]
    ).map((value) => ({ value, name: value })),
  },
];
const emit = (method, params) => send({ method, params });
const event = (type, data, id = session.id) =>
  emit("session.event", {
    sessionId: id,
    event: { type, data, seq: seq++, time: Date.now() },
  });
function ask(method, params) {
  const id = next++;
  send({ id, method, params });
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}
async function persist() {
  if (session) session.seq = seq;
  if (session)
    await writeFile(
      path.join(root, session.id + ".json"),
      JSON.stringify(session),
    );
}
async function policy() {
  const config = settings.status.config;
  const value = {
    sessionId: session.id,
    preset: session.preset,
    sandbox: session.preset,
    approval: session.preset === "danger-full-access" ? "never" : "ask",
    roots: [],
    options: ["read-only", "workspace-write", "danger-full-access"].map(
      (value) => ({ value, name: value }),
    ),
  };
  const r = await fetch(config.endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + config.token,
      "content-type": "application/json",
    },
    body: JSON.stringify(value),
  });
  if (!r.ok) throw new Error("Native status callback failed");
}
async function mcp(server, method, params) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: { ...server.headers, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: next++, method, params }),
  });
  const r = await response.json();
  if (r.error) throw new Error(r.error.message);
  return r.result;
}
async function initializeMcp() {
  for (const server of settings.mcp) {
    await mcp(server, "initialize", {});
    server.tools = (await mcp(server, "tools/list", {})).tools;
  }
}
async function tool(
  name,
  args,
  fn,
  id = randomUUID(),
  owner = session.id,
  metadata,
) {
  event(
    "tool/call",
    { turn: 1, step: 1, callId: id, name, arguments: JSON.stringify(args) },
    owner,
  );
  const result = await fn();
  event(
    "tool/result",
    {
      turn: 1,
      step: 1,
      message: {
        role: "tool",
        toolCallId: id,
        content: [
          {
            type: "text",
            text: typeof result === "string" ? result : JSON.stringify(result),
          },
        ],
      },
      ...(metadata
        ? { meta: metadata }
        : typeof result === "object"
          ? { meta: { result } }
          : {}),
    },
    owner,
  );
  return result;
}
async function run(input) {
  const prompt = input.contentBlocks.map((b) => b.text || "").join("\n");
  session.prompts.push(prompt);
  // Follow-up turns contain prior messages. Only replay the current scenario.
  const prefix = "继续处理用户当前交流与已授权工作。\n";
  const context = prompt.lastIndexOf(prefix);
  const frame =
    context < 0 ? undefined : JSON.parse(prompt.slice(context + prefix.length));
  const text = frame
    ? frame.userInputs?.at(-1)?.text || frame.goal || ""
    : prompt;
  await persist();
  event("turn/start", { turn: 1 });
  if (text.includes("[COMPACTION]")) {
    event("compaction/start", { turn: 8, compactionId: "different-turn" });
    event(
      "compaction/start",
      { turn: 1, compactionId: "foreign" },
      "foreign-session",
    );
    event("compaction/start", { turn: 1, compactionId: "work" });
    event("compaction/summary", {
      turn: 1,
      compactionId: "work",
      rawOutput: ["PRIVATE"],
    });
    event("compaction/end", { turn: 1, compactionId: "work" });
    event("compaction/end", { turn: 1, compactionId: "work" });
    event("compaction/end", {
      turn: 1,
      compactionId: "failed",
      error: "failed",
    });
    event("compaction/end", { turn: 0, compactionId: "different-turn" });
    event("compaction/end", { turn: null, compactionId: "standalone" });
    event("turn/end", { turn: 1, reason: { kind: "completed" } });
    await persist();
    return;
  }
  // Recovery deliberately operates on the earlier request on the second turn.
  if (prompt.includes("[REPLY_RECOVERY]")) {
    const filename = path.join(session.cwd, "index.html");
    const progress = "已写入记事本，接下来核对页面。";
    const reply = (text) =>
      event("assistant/message", {
        turn: 1,
        step: 1,
        message: { role: "assistant", content: [{ type: "text", text }] },
      });
    if (
      !frame.priorWork?.usingRecoveredSession &&
      session.prompts.length === 1
    ) {
      await writeFile(filename, "<!doctype html><h1>Local notebook</h1>", {
        flag: "wx",
      });
      reply(progress);
    }
    if (
      frame.priorWork?.usingRecoveredSession &&
      !prompt.includes("[SUMMARY_ONLY]")
    ) {
      if (
        frame.priorWork.lastPublicReply?.text !== progress ||
        frame.priorWork.lastPublicReply?.source?.runId !==
          frame.execution.runId ||
        frame.priorWork.evidenceReadWith !== "selfme_context_read" ||
        !frame.priorWork.observedActions?.some(
          (e) => e.type === "fileChange",
        ) ||
        frame.priorWork.registeredArtifacts?.length !== 0 ||
        prompt.includes("PRIVATE_TASK_SUMMARY")
      )
        throw new Error(
          "The new session did not receive the prior public work",
        );
      if (!(await readFile(filename, "utf8")).includes("Local notebook"))
        throw new Error("The existing app was not available for verification");
      const service = settings.mcp.find((server) =>
        server.tools.some((entry) => entry.name === "selfme_present"),
      );
      reply("<final>PRIVATE_CONTRAST_DRAFT. Let's inspect the resulting page.");
      const result = await tool("selfme_present", {}, () =>
        mcp(service, "tools/call", {
          name: "selfme_present",
          arguments: {
            items: [
              {
                title: "本机记事本",
                path: "index.html",
                kind: "preview",
                url: null,
              },
            ],
          },
        }),
      );
      if (result.isError) throw new Error("The preview was not registered");
      reply("<final>本机记事本已核对，可打开预览。</final>");
    } else
      reply(
        "<current_task>PRIVATE_TASK_SUMMARY: Verify the notebook and present it.</current_task>",
      );
    event("turn/end", { turn: 1, reason: { kind: "completed" } });
    await persist();
    return;
  }
  let allowed = true;
  if (text.includes("[COMPUTER_CONSENT]")) {
    const intro = {
      id: "cua-first-use",
      question: "New feature: computer use",
      detail:
        "Computer use needs the Accessibility and Screen Recording permissions. ".repeat(
          8,
        ),
      options: [{ label: "Got it" }],
    };
    const application = {
      id: "cua-app-access",
      question: "Allow computer use to control Example?",
      detail: "Once allowed, the agent can view and operate this app.",
      options: [
        "Allow for this session",
        "Deny",
        "Always allow",
        "Always deny",
      ].map((label) => ({ label })),
      intent: {
        kind: "approval",
        approve: "Allow for this session",
        reject: "Deny",
        remember: { approve: "Always allow", reject: "Always deny" },
        subject: { name: "Example" },
      },
    };
    const input = {
      id: "cua-system-input",
      question: "Use the system mouse and keyboard?",
      detail: "Input is sent to your foreground window.",
      options: [{ label: "Allow once" }, { label: "Deny" }],
      intent: { kind: "approval", approve: "Allow once", reject: "Deny" },
    };
    const choices = [];
    for (const item of [intro, application, input]) {
      choices.push(
        await ask("user-question/ask", {
          sessionId: session.id,
          requestId: item.id,
          questions: [item],
        }),
      );
    }
    await writeFile(path.join(root, "consent.json"), JSON.stringify(choices));
  }
  if (text.includes("[QUESTION]")) {
    const result = await ask("user-question/ask", {
      sessionId: session.id,
      requestId: "question-one",
      questions: [
        {
          id: "scope",
          header: "使用场景",
          question: "先做哪部分？",
          options: [{ label: "课程" }, { label: "作业" }],
        },
      ],
    });
    await writeFile(path.join(root, "question.json"), JSON.stringify(result));
  }
  if (text.includes("[MULTI]")) {
    const result = await ask("user-question/ask", {
      sessionId: session.id,
      requestId: "question-multi",
      questions: [
        {
          id: "features",
          question: "选择功能",
          detail: "保留实际选择和补充文字。",
          multiSelect: true,
          options: [{ label: "Courses" }, { label: "Tasks" }],
        },
        { id: "note", question: "补充说明" },
      ],
    });
    await writeFile(path.join(root, "multi.json"), JSON.stringify(result));
  }
  if (text.includes("[PLAN]")) {
    const result = await ask("user-question/ask", {
      sessionId: session.id,
      requestId: "plan-one",
      questions: [
        {
          id: "plan",
          question: "确认实施？",
          detail: "## 实施计划\n\n先实现课程，再运行测试。",
          options: [{ label: "批准" }, { label: "修改" }],
          intent: { kind: "plan-review", approve: "批准" },
        },
      ],
    });
    await writeFile(path.join(root, "plan.json"), JSON.stringify(result));
  }
  if (text.includes("[APPROVE]")) {
    const result = await ask("approval/request", {
      sessionId: session.id,
      callId: "permission-call",
      toolName: "bash",
      reason: "运行本机检查",
    });
    allowed = result.outcome === "allowed-once";
    await writeFile(path.join(root, "approval.json"), JSON.stringify(result));
  }
  if (text.includes("[CANCEL_ONE]")) {
    const first = ask("user-question/ask", {
      sessionId: session.id,
      requestId: "cancel-first",
      questions: [
        { id: "first", question: "取消此项", options: [{ label: "A" }] },
      ],
    }).catch(() => {});
    const second = ask("user-question/ask", {
      sessionId: session.id,
      requestId: "keep-second",
      questions: [
        { id: "second", question: "保留此项", options: [{ label: "B" }] },
      ],
    });
    await new Promise((r) => setTimeout(r, 80));
    emit("user-question.cancelled", {
      sessionId: session.id,
      requestId: "cancel-first",
    });
    await first;
    await second;
  }
  if (text.includes("[FOREIGN]")) {
    event(
      "assistant/message",
      { message: { content: [{ type: "text", text: "FOREIGN_SECRET" }] } },
      "foreign",
    );
    await ask("approval/request", {
      sessionId: "foreign",
      toolName: "bash",
    }).catch(() => {});
    emit("subagent.started", {
      parentSessionId: session.id,
      childSessionId: "child",
    });
    emit("subagent.started", {
      parentSessionId: "child",
      childSessionId: "grandchild",
    });
    event(
      "assistant/message",
      { message: { content: [{ type: "text", text: "CHILD_TEXT" }] } },
      "child",
    );
    await tool(
      "read",
      { path: "seed.txt" },
      async () => "child read",
      "child-call",
      "grandchild",
    );
  }
  if (text.includes("[DEVELOP]") && allowed && session.preset !== "read-only") {
    await tool(
      "write",
      { filePath: "course.js", content: "export const course = 'Learning';\n" },
      async () => {
        await writeFile(
          path.join(session.cwd, "course.js"),
          "export const course = 'Learning';\n",
        );
        return "File written";
      },
      "create",
      session.id,
      {
        operation: "create",
        path: path.join(session.cwd, "course.js"),
        diffs: [],
      },
    );
    await tool(
      "edit",
      { filePath: "course.js", old_string: "Learning", new_string: "Courses" },
      async () => {
        await writeFile(
          path.join(session.cwd, "course.js"),
          "export const course = 'Courses';\n",
        );
        return "File edited";
      },
      "edit",
      session.id,
      {
        operation: "edit",
        path: path.join(session.cwd, "course.js"),
        diffs: [
          {
            path: path.join(session.cwd, "course.js"),
            oldText: "export const course = 'Learning';\n",
            newText: "export const course = 'Courses';\n",
          },
        ],
      },
    );
    await tool(
      "bash",
      { command: "node --test", description: "运行本机检查" },
      async () => ({
        stdout: { text: "tests passed" },
        stderr: { text: "" },
        exitCode: 0,
      }),
      "command",
    );
    const server = settings.mcp.find((s) =>
      s.tools?.some(
        (t) => t.name === "selfme_native_check" || t.name === "selfme_present",
      ),
    );
    if (server) {
      const name = server.tools.some((t) => t.name === "selfme_native_check")
        ? "selfme_native_check"
        : "selfme_present";
      await tool(
        "mcp__selfme__" + name,
        {},
        () =>
          mcp(server, "tools/call", {
            name,
            arguments:
              name === "selfme_native_check"
                ? { result: "done" }
                : {
                    items: [
                      {
                        title: "课程源码",
                        path: path.join(session.cwd, "course.js"),
                        kind: "file",
                        url: null,
                      },
                    ],
                  },
          }),
        "deliver",
      );
    }
  }
  if (text.includes("[HOLD]"))
    await new Promise((r) => {
      release = r;
    });
  if (closing) {
    event("turn/end", { turn: 1, reason: { kind: "aborted" } });
    return;
  }
  event("assistant/message", {
    turn: 1,
    step: 1,
    message: {
      role: "assistant",
      content: [
        { type: "thinking", text: "HIDDEN_REASONING" },
        {
          type: "text",
          text: text.includes("[RESUME]")
            ? "SELFME_DSH_RESUMED"
            : "本轮完成。 SELFME_DSH_READY",
        },
      ],
    },
    usage: { inputTokens: 10, outputTokens: 5 },
  });
  event("turn/end", { turn: 1, reason: { kind: "completed" } });
  await persist();
}
async function handle(method, p) {
  if (method === "initialize") {
    if (sdk) {
      if (p.provider !== "fixture-relay")
        throw new Error("The configured native Web provider was not preserved");
      if (process.argv.includes("--fixture-auth-failure"))
        throw new Error("No API key for provider route deepseek-official");
      const patch = JSON.parse(await readFile(arg("--patch"), "utf8")).flatMap(
        (p) => p.insert || [],
      );
      settings = {
        init: p,
        status: patch.find((e) => e.config?.endpoint),
        mcp: patch
          .filter((e) => e.name === "@deepseek-ai/dsh-mcp-client")
          .map((e) => e.config),
      };
      await initializeMcp();
      return {
        serverInfo: { name: "deepseek-harness-sdk-runtime", version: "0.0.1" },
      };
    }
    return {
      protocolVersion: 1,
      agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" },
      agentCapabilities: {
        mcpCapabilities: { http: true },
        sessionCapabilities: { resume: {}, close: {} },
      },
    };
  }
  if (!sdk) {
    if (method === "session/new")
      return { sessionId: randomUUID(), configOptions: configOptions() };
    if (method === "session/set_config_option") {
      if (p.configId === "model") {
        if (!models.some((m) => m.id === p.value))
          throw new Error("unknown model option");
        model = p.value;
        effort = "high";
      } else effort = p.value;
      return { configOptions: configOptions() };
    }
    if (method === "session/close") return {};
  } else {
    await mkdir(root, { recursive: true });
    if (method === "session/resume") {
      try {
        session = JSON.parse(
          await readFile(path.join(root, p.sessionId + ".json"), "utf8"),
        );
      } catch {
        throw new Error("Session " + p.sessionId + " not found");
      }
      seq = session.seq ?? 0;
      return {};
    }
    if (method === "session/working-directory/get") {
      session ??= {
        id: p.sessionId,
        cwd: settings.init.cwd,
        preset: "workspace-write",
        prompts: [],
      };
      await persist();
      await policy();
      return { cwd: session.cwd };
    }
    if (method === "session/query") {
      const value = p.contentBlocks[0].text.slice("/permission ".length);
      if (
        !["read-only", "workspace-write", "danger-full-access"].includes(value)
      )
        return {
          kind: "command",
          execution: {
            commandId: randomUUID(),
            result: { kind: "error", text: "Unknown preset" },
          },
        };
      session.preset = value;
      await persist();
      await policy();
      return {
        kind: "command",
        execution: {
          commandId: randomUUID(),
          result: { kind: "success", text: "preset " + value },
        },
      };
    }
    if (method === "session/prompt") {
      const messageId = randomUUID();
      if (release) {
        release();
        release = null;
        session.prompts.push(p.contentBlocks[0].text);
        await persist();
      } else work = work.then(() => run(p));
      return { messageId };
    }
    if (method === "session/wait") {
      await work;
      return {};
    }
    if (method === "shutdown") {
      closing = true;
      release?.();
      for (const r of waiting.values()) r.reject(new Error("closed"));
      waiting.clear();
      await work.catch(() => {});
      setTimeout(() => process.exit(0), 30);
      return {};
    }
  }
  throw new Error("Unsupported fixture method: " + method);
}
for await (const line of readline.createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (!m.method) {
    const p = waiting.get(m.id);
    if (p) {
      waiting.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    }
    continue;
  }
  void handle(m.method, m.params || {}).then(
    (result) => send({ id: m.id, result }),
    (error) =>
      send({ id: m.id, error: { code: -32000, message: error.message } }),
  );
}
