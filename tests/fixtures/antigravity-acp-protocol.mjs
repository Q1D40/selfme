import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
const modes = (s) => ({
  currentModeId: s.mode,
  availableModes: (process.argv.includes("--fixture-limited-modes")
    ? ["default", "accept-edits", "plan"]
    : ["default", "accept-edits", "plan", "auto", "yolo"]
  ).map((id) => ({
    id,
    name: id,
  })),
});
const models = (s) => ({
  currentModelId: s.model,
  availableModels: [
    { modelId: "antigravity-fixture-pro", name: "Antigravity Fixture Pro" },
    ...(process.argv.includes("--fixture-model-metadata")
      ? [
          {
            modelId: "unavailable",
            name: "Unavailable",
            _meta: {
              supportsReasoningEffort: false,
              reasoningEfforts: ["low"],
            },
          },
          { modelId: "plain", name: "Plain" },
          { modelId: "plain-high", name: "Plain High" },
        ]
      : []),
    {
      modelId: "antigravity-fixture-flash",
      name: "Antigravity Fixture Flash",
      ...(process.argv.includes("--fixture-model-metadata")
        ? {
            _meta: {
              supportsReasoningEffort: true,
              reasoningEfforts: ["low", "medium", "high"].map((id) => ({ id })),
            },
          }
        : {}),
    },
  ],
});
const configOptions = (s) => [
  {
    type: "select",
    category: "model",
    id: "model",
    name: "Model",
    currentValue: s.model,
    options: models(s).availableModels.map((m) => ({
      value: m.modelId,
      name: m.name,
    })),
  },
  ...(process.argv.includes("--fixture-model-metadata") &&
  s.model.endsWith("-pro")
    ? [
        {
          type: "select",
          category: "speed",
          id: "speed",
          currentValue: s.speed || "standard",
          options: ["standard", "fast"].map((value) => ({
            value,
            name: value,
          })),
        },
      ]
    : []),
  ...(s.model.startsWith("plain")
    ? []
    : [
        {
          type: "select",
          category: "thought_level",
          id: "thought_level",
          name: "Thinking level",
          currentValue: s.effort,
          options: (s.model.endsWith("-flash")
            ? ["low", "medium", "high"]
            : ["low", "high"]
          ).map((value) => ({ value, name: value })),
        },
      ]),
  {
    type: "select",
    category: "mode",
    id: "mode",
    name: "Mode",
    currentValue: s.mode,
    options: modes(s).availableModes.map((m) => ({
      value: m.id,
      name: m.name,
    })),
  },
];
async function tool(s, name, args) {
  const server = s.mcp.find((m) => /^selfme_[a-f0-9]{16}$/.test(m.name));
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
  const marker = "继续处理用户当前交流与已授权工作。\n";
  const context = text.lastIndexOf(marker);
  if (context >= 0) {
    const work = JSON.parse(text.slice(context + marker.length));
    currentText = work.userInputs?.at(-1)?.text || work.goal || "";
  }
  s.lastPrompt = text;
  s.promptCount = (s.promptCount || 0) + 1;
  await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
  if (currentText.startsWith("[DIAGNOSTIC]")) {
    notify(s, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: currentText.slice("[DIAGNOSTIC]".length) },
    });
    return { stopReason: "end_turn" };
  }
  notify(s, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "先读取当前项目。" },
  });
  const gatewayTimeout = currentText.includes("[EXECUTOR_TIMEOUT]");
  if (gatewayTimeout || currentText.includes("[EXECUTOR_WARNING]")) {
    const diagnostic = gatewayTimeout
      ? "Error 524, Message: error code: 524\n, Status: 524 , Details: []"
      : "Error 500, Message: Upstream gateway error, Status: INTERNAL, Details: []";
    notify(s, {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text:
          "\n⚠ agent executor error: generating and executing: " +
          diagnostic +
          "\n",
      },
    });
    return { stopReason: "end_turn" };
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
  if (currentText.includes("[NATIVE_QUESTION]")) {
    const toolCallId = "native-question";
    notify(s, {
      sessionUpdate: "tool_call",
      toolCallId,
      name: "ask_question",
      kind: "other",
      status: "pending",
    });
    const reply = await ask("elicitation/create", {
      sessionId: s.id,
      toolCallId,
      mode: "form",
      message: "The agent has a question.",
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "请选择交付范围",
            oneOf: [
              { const: "1", title: "本地验证" },
              { const: "2", title: "打包验证" },
            ],
          },
        },
      },
    });
    await writeFile(
      path.join(root, "native-question.json"),
      JSON.stringify(reply),
    );
    notify(s, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
    });
  }
  if (currentText.includes("[WRAPPED_MCP]")) {
    const server = s.mcp.find((m) => /^selfme_[a-f0-9]{16}$/.test(m.name));
    const args = {
      items: [{ kind: "file", path: "course.js", title: "Course" }],
    };
    const envelope = {
      ServerName: server.name,
      ToolName: "selfme_present",
      Arguments: args,
    };
    const call = {
      sessionUpdate: "tool_call",
      toolCallId: "wrapped",
      name: "call_mcp_tool",
      args: envelope,
      rawInput: envelope,
      kind: "execute",
      status: "pending",
      title: "MCP Tool selfme_present",
    };
    const options = [
      { optionId: "once", name: "Allow once", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ];
    const request = (toolCall) =>
      ask("session/request_permission", { sessionId: s.id, toolCall, options });
    for (const [id, input, supplied, serverName] of [
      ["foreign", { ...envelope, ServerName: "unrelated" }],
      ["conflict", envelope, { ...envelope, ServerName: "unrelated" }],
      ["foreign-meta", envelope, envelope, "unrelated"],
      [
        "stale-meta",
        { ...envelope, ServerName: "unrelated" },
        undefined,
        server.name,
      ],
      ["unregistered", { ...envelope, ToolName: "selfme_unlisted" }],
    ]) {
      const _meta = serverName
        ? { antigravity: { mcp: { serverName, toolName: "selfme_present" } } }
        : undefined;
      const answer = await request({
        ...call,
        toolCallId: id,
        rawInput: input,
        args: supplied ?? input,
        _meta,
      });
      if (answer.outcome.optionId !== "deny")
        throw Error("Unexpected wrapped permission");
    }
    notify(s, call);
    const answer = await request(call);
    if (answer.outcome.optionId !== "once")
      throw Error("Missing bridge response");
    await tool(s, "selfme_present", args);
    notify(s, {
      sessionUpdate: "tool_call_update",
      toolCallId: call.toolCallId,
      status: "completed",
    });
  }
  if (currentText.includes("[APPROVE]")) {
    const choice = await ask("session/request_permission", {
      sessionId: s.id,
      toolCall: {
        toolCallId: "approval-native",
        title: "运行本机检查",
        kind: "execute",
        rawInput: { CommandLine: "node --test" },
        status: "pending",
      },
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        {
          optionId: "tool-session",
          name: 'Allow tool "fixture_tool" for this session',
          kind: "allow_always",
        },
        {
          optionId: "server-session",
          name: 'Allow all "fixture_server" server tools for this session',
          kind: "allow_always",
        },
        {
          optionId: "proceed_always_and_save",
          name: 'Allow tool "fixture_tool" for all future sessions',
          kind: "allow_always",
          _meta: { persistent: true },
        },
        { optionId: "deny", name: "Reject", kind: "reject_once" },
      ],
    });
    await writeFile(path.join(root, "permission.json"), JSON.stringify(choice));
    notify(s, {
      sessionUpdate: "tool_call_update",
      toolCallId: "approval-native",
      status: choice.outcome?.optionId === "deny" ? "failed" : "completed",
      kind: "execute",
      rawInput: { CommandLine: "node --test" },
      rawOutput: { exit_code: 0, output: "fixture version output" },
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
        content: [{ type: "diff", path: filename, newText: content }],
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
      if (s.mcp.some((m) => /^selfme_[a-f0-9]{16}$/.test(m.name)))
        await tool(s, "selfme_present", {
          items: [
            { title: "课程源码", path: filename, kind: "file", url: null },
          ],
        });
    }
  }
  if (currentText.includes("[HOLD]"))
    await new Promise((resolve) => {
      s.releaseFirst = resolve;
    });
  if (s.steered) {
    s.steered = false;
    return { stopReason: "end_turn" };
  }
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
      agentInfo: { name: "Antigravity ACP Server", version: "1.5.17" },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: {
          resume: {},
          load: {},
          close: {},
          additionalDirectories: {},
        },
        promptCapabilities: { image: true, embeddedContext: true },
      },
      authMethods: [{ id: "gemini-api-key", name: "Gemini API key" }],
    };
  if (method === "authenticate") {
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "unexpected-authenticate"), "called");
    throw new Error("Authentication belongs to the native CLI.");
  }
  if (["session/new", "session/load", "session/resume"].includes(method)) {
    if (process.argv.includes("--fixture-auth-required"))
      throw Object.assign(new Error("Authentication required"), {
        code: -32000,
      });
    await mkdir(root, { recursive: true });
    const id = p.sessionId || randomUUID(),
      savedFile = path.join(root, id + ".json");
    let previous = {};
    if (method !== "session/new") {
      try {
        previous = JSON.parse(await readFile(savedFile, "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        if (method === "session/resume")
          throw new Error(
            `Failed to read session ${id}; retry, or load it with session/load`,
          );
        throw Object.assign(new Error(`Session not found: ${id}`), {
          code: -32002,
        });
      }
    }
    const s = {
      id,
      cwd: p.cwd,
      mcp: p.mcpServers || [],
      model: previous.model || "antigravity-fixture-pro",
      mode: previous.mode || "default",
      effort: previous.effort || "low",
      flags: process.argv.slice(2),
      promptCount: previous.promptCount || 0,
    };
    sessions.set(id, s);
    for (const server of s.mcp.filter((m) =>
      /^selfme_[a-f0-9]{16}$/.test(m.name),
    )) {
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
      sessionId: id,
      models: models(s),
      modes: modes(s),
      configOptions: configOptions(s),
    };
  }
  const s = sessions.get(p.sessionId);
  if (!s) throw new Error("Unknown session");
  if (method === "session/set_config_option") {
    const option = configOptions(s).find((o) => o.id === p.configId);
    if (!option?.options.some((o) => o.value === p.value))
      throw new Error("Option unavailable");
    if (process.argv.includes("--fixture-model-metadata"))
      await writeFile(path.join(root, "config-write"), p.configId);
    if (p.configId === "speed") s.speed = p.value;
    if (p.configId === "model") s.model = p.value;
    if (p.configId === "mode") s.mode = p.value;
    if (p.configId === "thought_level") s.effort = p.value;
    await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
    return { configOptions: configOptions(s) };
  }
  if (method === "session/set_model") {
    s.model = p.modelId;
    await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
    return {};
  }
  if (method === "session/set_mode") {
    s.mode = p.modeId;
    return {};
  }
  if (method === "session/cancel") {
    s.cancelled = true;
    s.releaseFirst?.();
    return {};
  }
  if (method === "session/prompt") {
    if (s.releaseFirst) {
      s.steered = true;
      s.releaseFirst();
      delete s.releaseFirst;
      await new Promise((resolve) => setTimeout(resolve, 75));
      notify(s, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: p.prompt[0].text },
      });
      return { stopReason: "end_turn" };
    }
    return prompt(s, p);
  }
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
            code: error.code ?? -32603,
            message: error.message,
            ...(error.data ? { data: error.data } : {}),
          },
        });
    },
  );
});
