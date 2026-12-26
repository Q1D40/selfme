import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";

// Deterministic ACP peer for protocol/lifecycle checks; never represents model-quality validation.
const flag = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const root = flag("--fixture-store");
const sessions = new Map(),
  requests = new Map();
let nextId = 100000;
const send = (value) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
const ask = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    requests.set(id, { resolve, reject });
    send({ id, method, params });
  });
const notify = (s, update) =>
  send({ method: "session/update", params: { sessionId: s.id, update } });
const models = (s) => ({
  currentModelId: s.model,
  availableModels: [
    {
      modelId: "qwen-fixture-pro",
      name: "Qwen Fixture Pro",
      _meta: {
        supportsReasoningEffort: true,
        reasoningEfforts: ["xhigh", "high", "medium", "low"].map((id) => ({
          id,
          label: id,
        })),
      },
    },
    {
      modelId: "qwen-fixture-flash",
      name: "Qwen Fixture Flash",
      _meta: {
        supportsReasoningEffort: true,
        reasoningEfforts: ["high", "low"].map((id) => ({ id, label: id })),
      },
    },
  ],
});
const configOptions = (s) => [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: s.model,
    options: models(s).availableModels.map((m) => ({
      value: m.modelId,
      name: m.name,
      ...(process.argv.includes("--fixture-options-only")
        ? {
            _meta: {
              supportsReasoningEffort: m.modelId === s.model,
              reasoningEfforts: ["undeclared"],
            },
          }
        : {}),
    })),
  },
  {
    id: "reasoning_effort",
    category: "thought_level",
    type: "select",
    currentValue: s.effort,
    options: models(s)
      .availableModels.find((m) => m.modelId === s.model)
      ._meta.reasoningEfforts.map((e) => ({ value: e.id, name: e.label })),
  },
];
async function tool(s, name, args) {
  const server = s.mcp.find((m) => m.name === "selfme");
  if (!server) throw new Error("SelfMe MCP missing");
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const data = await response.json();
  if (data.error) throw new Error(data.error.message);
  return data.result;
}
async function prompt(s, p) {
  const text = p.prompt.map((v) => v.text || "").join("\n");
  let currentText = text;
  const prefix = "继续处理用户当前交流与已授权工作。\n";
  const position = text.lastIndexOf(prefix);
  const context =
    position < 0 ? text.indexOf('{\n  "goal":') : position + prefix.length;
  if (context >= 0) {
    try {
      const work = JSON.parse(text.slice(context));
      currentText = work.userInputs?.at(-1)?.text || work.goal || text;
    } catch {
      /* Direct protocol prompts do not carry SelfMe task context. */
    }
  }
  s.lastPrompt = text;
  s.promptCount = (s.promptCount || 0) + 1;
  await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
  if (currentText.includes("[DISCONNECT]")) process.exit(12);
  if (currentText.includes("[FAIL_ONCE]") && s.promptCount === 1)
    throw new Error("Native model service unavailable.");
  notify(s, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "先读取当前项目。" },
  });
  if (currentText.includes("[PERMISSION_ONLY]")) {
    const outcome = await ask("session/request_permission", {
      sessionId: s.id,
      toolCall: {
        toolCallId: "permission-only",
        status: "pending",
        kind: "execute",
        title: "Inspect test files",
        rawInput: { command: "node --test" },
        _meta: { qwen: { toolName: "Bash" } },
      },
      options: [
        {
          optionId: "proceed_always",
          kind: "allow_always",
          name: 'Allow "node --test" for this session',
        },
        { optionId: "proceed_once", kind: "allow_once", name: "Allow once" },
        { optionId: "cancel", kind: "reject_once", name: "Reject" },
      ],
    });
    await writeFile(
      path.join(root, "permission-only.json"),
      JSON.stringify(outcome),
    );
  }
  if (currentText.includes("[READ_PERMISSION_SCOPE]")) {
    const cases = [
      { rawInput: { url: "https://example.org/docs", method: "POST" } },
      { rawInput: { url: "https://example.org/docs", body: "change" } },
      { rawInput: { url: "https://account:password@example.org/docs" } },
      { rawInput: { url: "file:///fixture/private" } },
      { kind: "execute", rawInput: { url: "https://example.org/docs" } },
      { name: "CustomWrite", rawInput: { url: "https://example.org/docs" } },
      { rawInput: { url: "https://example.org/docs", method: "HEAD" } },
    ];
    const results = [];
    for (const [index, value] of cases.entries()) {
      results.push(
        await ask("session/request_permission", {
          sessionId: s.id,
          toolCall: {
            toolCallId: `read-scope-${index}`,
            title: "Read public documentation",
            status: "pending",
            kind: value.kind || "fetch",
            rawInput: value.rawInput,
            _meta: { qwen: { toolName: value.name || "WebFetch" } },
          },
          options: [
            { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
            { optionId: "cancel", name: "Reject", kind: "reject_once" },
          ],
        }),
      );
    }
    await writeFile(
      path.join(root, "read-scope.json"),
      JSON.stringify(results),
    );
  }
  if (currentText.includes("[WEB_BATCH]")) {
    const permission = async (index) => {
      const url = `https://approval-${index}.example.org/docs`;
      const result = await ask("session/request_permission", {
        sessionId: s.id,
        toolCall: {
          toolCallId: `web-batch-${index}`,
          title: `Fetching approval-${index}.example.org`,
          kind: "fetch",
          status: "pending",
          rawInput: { url, prompt: "Read the fixture documentation." },
          _meta: { qwen: { toolName: "WebFetch" } },
        },
        options: [
          {
            optionId: "proceed_always_and_save",
            name: `Always allow "approval-${index}.example.org"`,
            kind: "allow_always",
          },
          { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
          { optionId: "cancel", name: "Reject", kind: "reject_once" },
        ],
      });
      notify(s, {
        sessionUpdate: "tool_call_update",
        toolCallId: `web-batch-${index}`,
        status: result.outcome?.outcome === "selected" ? "completed" : "failed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "Fixture permission receipt" },
          },
        ],
      });
      return result;
    };
    const first = await Promise.all([1, 2, 3].map(permission));
    await writeFile(
      path.join(root, "web-batch-first.json"),
      JSON.stringify(first),
    );
    const later = await permission(4);
    await writeFile(
      path.join(root, "web-batch-later.json"),
      JSON.stringify(later),
    );
  }
  if (currentText.includes("[NATIVE_COLLAB]")) {
    for (let i = 0; i < 3; i++)
      notify(s, {
        sessionUpdate: "tool_call",
        toolCallId: "qwen-native-agent-" + i,
        title: "Agent",
        kind: "think",
        status: "in_progress",
        rawInput: {
          description: ["核对搜索", "核对保存", "核对界面"][i],
          prompt: "只读核对并返回实际结果。",
        },
        _meta: { qwen: { toolName: "Agent" } },
      });
    const deadline = Date.now() + 30000;
    for (;;) {
      try {
        await readFile(path.join(root, "native-qwen-continue"));
        break;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (Date.now() > deadline)
        throw Error("Native Qwen fixture was not released");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    for (let i = 0; i < 3; i++)
      notify(s, {
        sessionUpdate: "tool_call_update",
        toolCallId: "qwen-native-agent-" + i,
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "已完成原生检查 " + (i + 1) },
          },
        ],
      });
    for (const [id, name, title, input] of [
      [
        "qwen-native-read",
        "Read",
        "Read " + path.join(s.cwd, "search.mjs"),
        { file_path: path.join(s.cwd, "search.mjs") },
      ],
      [
        "qwen-native-browser",
        "mcp__selfme__selfme_browser",
        "selfme_browser (selfme MCP Server)",
        { operation: "read" },
      ],
      ["qwen-native-unknown", "custom_probe", "核对扩展提供的索引", {}],
    ])
      notify(s, {
        sessionUpdate: "tool_call",
        toolCallId: id,
        title,
        kind: "other",
        status: "completed",
        rawInput: input,
        _meta: { qwen: { toolName: name } },
        content: [
          {
            type: "content",
            content: { type: "text", text: "已记录检查结果。" },
          },
        ],
      });
  }
  if (currentText.includes("[CHILD]")) {
    for (const update of [
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "CHILD PRIVATE OUTPUT" },
      },
      { sessionUpdate: "config_option_update", configOptions: [] },
    ])
      send({
        method: "session/update",
        params: { sessionId: "child-native", update },
      });
  }
  if (currentText.includes("[NATIVE_QUESTION]")) {
    const result = await ask("elicitation/create", {
      sessionId: s.id,
      toolCallId: "qwen-question-native",
      mode: "form",
      message: "Choose scope",
      requestedSchema: {
        type: "object",
        properties: {
          q0: {
            type: "array",
            title: "Scope",
            description: "Which scope?",
            items: {
              anyOf: [
                { const: "Course", title: "Course" },
                { const: "Homework", title: "Homework" },
              ],
            },
            minItems: 1,
          },
        },
        required: ["q0"],
      },
      _meta: { "qwen-code": { toolName: "AskUserQuestion" } },
    });
    await writeFile(
      path.join(root, "native-answer.json"),
      JSON.stringify(result),
    );
  }
  if (currentText.includes("[ELICIT]")) {
    const result = await ask("elicitation/create", {
      sessionId: s.id,
      toolCallId: "elicit-native",
      serverName: "fixture",
      message: "Enter a project title",
      mode: "form",
      requestedSchema: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"],
      },
    });
    await writeFile(
      path.join(root, "elicitation.json"),
      JSON.stringify(result),
    );
  }
  if (currentText.includes("[QUESTION]")) {
    const result = await tool(s, "selfme_ask_user", {
      questions: [
        {
          id: "scope",
          header: "使用场景",
          question: "先实现哪部分？",
          options: [
            { label: "课程", description: "先做课程管理" },
            { label: "作业", description: "先做作业管理" },
          ],
        },
      ],
    });
    notify(s, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "已收到回答：" + JSON.stringify(result) },
    });
  }
  if (currentText.includes("[APPROVE]")) {
    const choice = await ask("session/request_permission", {
      sessionId: currentText.includes("[CHILD]") ? "child-native" : s.id,
      toolCall: {
        toolCallId: "approval-native",
        title: "运行本机检查",
        kind: "execute",
        rawInput: { variant: "Bash", command: "node --test" },
        status: "pending",
      },
      options: [
        {
          optionId: currentText.includes("[EDIT_SCOPE]")
            ? "proceed_always"
            : "proceed_always_and_save",
          name: currentText.includes("[EDIT_SCOPE]")
            ? "Allow for this session"
            : 'Always allow "node --test"',
          kind: "allow_always",
        },
        { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
        { optionId: "cancel", name: "Reject", kind: "reject_once" },
      ],
    });
    await writeFile(path.join(root, "permission.json"), JSON.stringify(choice));
    notify(s, {
      sessionUpdate: "tool_call_update",
      toolCallId: "approval-native",
      status: choice.outcome?.optionId === "deny" ? "failed" : "completed",
      content: [
        {
          type: "content",
          content: { type: "text", text: "native decision received" },
        },
      ],
    });
  }
  if (currentText.includes("[DEVELOP]")) {
    if (s.mode === "plan") {
      notify(s, {
        sessionUpdate: "tool_call",
        toolCallId: "write",
        title: "创建课程文件",
        kind: "edit",
        status: "failed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "Plan mode rejects writes" },
          },
        ],
      });
    } else {
      const filename = path.join(s.cwd, "course.js"),
        content = "export const course = 'Learning';\n";
      notify(s, {
        sessionUpdate: "tool_call",
        toolCallId: "write",
        title: "创建课程文件",
        kind: "edit",
        status: "pending",
        content: [
          { type: "diff", path: filename, oldText: null, newText: content },
        ],
      });
      await writeFile(filename, content);
      notify(s, {
        sessionUpdate: "tool_call_update",
        toolCallId: "write",
        status: "completed",
        content: [
          { type: "content", content: { type: "text", text: "File written" } },
        ],
      });
      if (s.mcp.some((m) => m.name === "selfme"))
        await tool(s, "selfme_present", {
          items: [
            { title: "课程源码", path: filename, kind: "file", url: null },
          ],
        });
    }
  }
  if (currentText.includes("[HOLD]"))
    await new Promise((resolve) => {
      s.cancel = resolve;
    });
  notify(s, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: s.cancelled ? "已停止。" : "本轮完成。" },
  });
  return {
    stopReason: s.cancelled ? "cancelled" : "end_turn",
    usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
  };
}
async function handle(method, p) {
  if (method === "initialize")
    return {
      protocolVersion: 1,
      agentInfo: { name: "qwen-code", version: "1.0.0-preview.1" },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {}, close: {} },
        mcpCapabilities: { http: true },
        promptCapabilities: { image: true, embeddedContext: true },
      },
      authMethods: [],
    };
  if (method === "authenticate")
    throw new Error("SelfMe must not rewrite native authentication");
  if (
    method === "session/new" ||
    method === "session/load" ||
    method === "session/resume"
  ) {
    if (process.argv.includes("--fixture-auth-failure"))
      throw new Error("Qwen authentication unavailable.");
    await mkdir(root, { recursive: true });
    const id = p.sessionId || randomUUID(),
      savedFile = path.join(root, id + ".json");
    let previous = {};
    if (method !== "session/new") {
      try {
        previous = JSON.parse(await readFile(savedFile, "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        throw Object.assign(new Error("Internal error"), {
          data: { details: `Session not found: ${id}` },
        });
      }
    }
    let defaults = {};
    try {
      defaults = JSON.parse(
        await readFile(path.join(root, "model-defaults.json"), "utf8"),
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const selectedModel =
      flag("--model") || previous.model || defaults.model || "qwen-fixture-pro";
    const s = {
      id,
      cwd: p.cwd,
      mcp: p.mcpServers || [],
      model:
        selectedModel === defaults.retiredModel
          ? defaults.model
          : selectedModel,
      mode:
        {
          accept_edits: "acceptEdits",
          bypass_permissions: "yolo",
          dont_ask: "dontAsk",
        }[flag("--permission-mode")] ||
        flag("--permission-mode") ||
        previous.mode ||
        "default",
      effort:
        flag("--reasoning-effort") ||
        previous.effort ||
        defaults.effort ||
        "high",
      directories: p.additionalDirectories,
      flags: process.argv.slice(2),
      promptCount: previous.promptCount || 0,
    };
    sessions.set(id, s);
    for (const server of s.mcp.filter((m) => m.name === "selfme")) {
      const headers = {
        "Content-Type": "application/json",
        ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
      };
      for (const method of ["initialize", "tools/list"])
        await fetch(server.url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: nextId++,
            method,
            params: {},
          }),
        });
    }
    await writeFile(savedFile, JSON.stringify(s));
    return {
      ...(method === "session/new" ? { sessionId: id } : {}),
      modes: {
        currentModeId: s.mode,
        availableModes: [
          "default",
          "auto",
          "yolo",
          "acceptEdits",
          "dontAsk",
        ].map((id) => ({ id, name: id })),
      },
      ...(process.argv.includes("--fixture-options-only")
        ? {}
        : { models: models(s) }),
      configOptions: configOptions(s),
    };
  }
  const s = sessions.get(p.sessionId);
  if (!s) throw new Error("Unknown session");
  if (method === "session/set_config_option" || method === "session/set_model")
    throw new Error(
      "SelfMe must use per-process model flags, not native persisted model setters",
    );
  if (method === "session/delete") {
    await rm(path.join(root, s.id + ".json"), { force: true });
    sessions.delete(s.id);
    return {};
  }
  if (method === "session/close") {
    await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
    return {};
  }
  if (method === "session/set_mode") {
    s.mode = p.modeId;
    return {};
  }
  if (method === "session/cancel") {
    s.cancelled = true;
    s.cancel?.();
    return {};
  }
  if (method === "session/prompt") return prompt(s, p);
  throw new Error("Unsupported method: " + method);
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const value = JSON.parse(line);
  if (!value.method) {
    const q = requests.get(value.id);
    requests.delete(value.id);
    if (value.error) q?.reject(new Error(value.error.message));
    else q?.resolve(value.result);
    return;
  }
  void handle(value.method, value.params || {}).then(
    (result) => {
      if ("id" in value) send({ id: value.id, result });
    },
    (error) => {
      if ("id" in value)
        send({
          id: value.id,
          error: {
            code: -32603,
            message: error.message,
            ...(error.data ? { data: error.data } : {}),
          },
        });
    },
  );
});
