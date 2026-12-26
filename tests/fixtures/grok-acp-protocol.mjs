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
const models = (s) => ({
  currentModelId: s.model,
  availableModels: [
    {
      modelId: "grok-fixture-pro",
      name: "Grok Fixture Pro",
      _meta: {
        supportsReasoningEffort: true,
        reasoningEfforts: ["xhigh", "high", "medium", "low"].map((id) => ({
          id,
          label: id,
        })),
      },
    },
    {
      modelId: "grok-fixture-flash",
      name: "Grok Fixture Flash",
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
  if (currentText.includes("[INNER_PLAN]")) {
    s.mode = "plan";
    notify(s, { sessionUpdate: "current_mode_update", currentModeId: "plan" });
  }
  notify(s, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "先读取当前项目。" },
  });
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
  if (currentText.includes("[BRIDGE_APPROVAL]")) {
    const server = s.mcp.find((m) => /^selfme_[a-f0-9]{16}$/.test(m.name));
    const name = server.name + "__selfme_agents_delegate";
    const result = [];
    for (const scenario of [
      "internal",
      "duplicate",
      "wrong-source",
      "payload",
      "unobserved",
      "unregistered",
      "closed",
      "external",
      "persistent",
      "other-tool",
      "ambiguous-option",
    ]) {
      const target =
        scenario === "external"
          ? "selfme__selfme_agents_delegate"
          : scenario === "unregistered"
            ? server.name + "__selfme_agent_result"
            : name;
      const toolCallId = scenario === "duplicate" ? "internal" : scenario;
      const rawInput = { tool_name: target, tool_input: { tasks: [] } };
      const _meta = { "x.ai/tool": { name: "use_tool", kind: "use_tool" } };
      const call = {
        toolCallId,
        kind: "other",
        title: target,
        rawInput: { ...rawInput, variant: "MCPTool" },
        _meta,
      };
      if (!["duplicate", "unobserved"].includes(scenario)) {
        notify(s, {
          sessionUpdate: "tool_call",
          toolCallId,
          title: "use_tool",
          rawInput,
          _meta,
        });
        notify(s, { sessionUpdate: "tool_call_update", ...call });
      }
      if (scenario === "closed")
        notify(s, {
          sessionUpdate: "tool_call_update",
          ...call,
          status: "completed",
        });
      if (scenario === "payload") call.rawInput.tool_input = { tasks: [1] };
      if (scenario === "other-tool") call.rawInput.variant = "Bash";
      const response = await ask("session/request_permission", {
        sessionId: s.id,
        toolCall: {
          ...call,
          _meta: {
            ..._meta,
            "x.ai/requestingSessionId":
              scenario === "wrong-source" ? "another" : s.id,
          },
        },
        options: [
          {
            optionId: "always-allow",
            kind: "allow_always",
            name: "Always allow",
          },
          ...(scenario === "ambiguous-option"
            ? [{ optionId: "allow-once", kind: "allow_always" }]
            : []),
          ...(scenario === "persistent"
            ? []
            : [
                {
                  optionId: "allow-once",
                  kind: "allow_once",
                  name: "Only once",
                },
              ]),
          { optionId: "reject-once", kind: "reject_once", name: "Decline" },
        ],
      });
      result.push([scenario, response.outcome?.optionId]);
    }
    await writeFile(
      path.join(root, "bridge-decisions.json"),
      JSON.stringify(result),
    );
  }
  if (currentText.includes("[NATIVE_QUESTION]")) {
    const result = await ask("_x.ai/ask_user_question", {
      sessionId: s.id,
      toolCallId: "question-native",
      mode: "default",
      questions: [
        {
          question: "Which scope?",
          options: [
            { label: "Course", description: "Course management" },
            { label: "Homework", description: "Homework management" },
          ],
          multiSelect: true,
        },
      ],
    });
    await writeFile(
      path.join(root, "native-answer.json"),
      JSON.stringify(result),
    );
  }
  if (currentText.includes("[ELICIT]")) {
    const result = await ask("_x.ai/mcp/elicit", {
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
  if (currentText.includes("[PLAN_EXIT]")) {
    const result = await ask("_x.ai/exit_plan_mode", {
      sessionId: s.id,
      toolCallId: "exit-plan",
      planContent: "Create the course file after approval.",
    });
    await writeFile(path.join(root, "plan-exit.json"), JSON.stringify(result));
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
      options: currentText.includes("[RAW_SCOPE]")
        ? [
            {
              optionId: "always-allow",
              name: "always allow",
              kind: "allow_always",
            },
            { optionId: "allow-once", name: "allow once", kind: "allow_once" },
            {
              optionId: "reject-once",
              name: "reject once",
              kind: "reject_once",
            },
          ]
        : currentText.includes("[EDIT_SCOPE]")
          ? [
              {
                optionId: "allow-edits-session",
                name: "Yes, allow all edits during this session",
                kind: "allow_always",
              },
              { optionId: "allow-once", name: "Yes", kind: "allow_once" },
              { optionId: "reject-once", name: "No", kind: "reject_once" },
            ]
          : [
              { optionId: "once", name: "Allow once", kind: "allow_once" },
              {
                optionId: "tool-session",
                name: 'Always allow tool "fixture_tool"',
                kind: "allow_always",
              },
              {
                optionId: "server-session",
                name: 'Always allow all "fixture_server" server tools',
                kind: "allow_always",
              },
              {
                optionId: "proceed_always_and_save",
                name: 'Allow tool "fixture_tool" for all future sessions',
                kind: "allow_always",
              },
              { optionId: "deny", name: "Reject", kind: "reject_once" },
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
      _meta: {
        grokShell: !process.argv.includes("--fixture-unified"),
        agentVersion: "1.0.106",
      },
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
      throw new Error("Grok authentication unavailable.");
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
    const s = {
      id,
      cwd: p.cwd,
      mcp: p.mcpServers || [],
      model: previous.model || defaults.model || "grok-fixture-pro",
      mode: p._meta?.yoloMode ? "yolo" : "default",
      effort: previous.effort || defaults.effort || "high",
      meta: p._meta,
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
      ...(method === "session/new" ? { sessionId: id } : {}),
      models: models(s),
      configOptions: configOptions(s),
    };
  }
  const s = sessions.get(p.sessionId);
  if (!s) throw new Error("Unknown session");
  if (method === "session/set_config_option") {
    if (typeof p.value !== "string")
      throw new Error("Invalid configuration representation");
    if (p.configId === "model") {
      if (!models(s).availableModels.some((m) => m.modelId === p.value))
        throw new Error("Invalid model");
      s.model = p.value;
    } else if (p.configId === "reasoning_effort") {
      if (!configOptions(s)[1].options.some((e) => e.value === p.value))
        throw new Error("Invalid reasoning effort");
      s.effort = p.value;
    } else throw new Error("Unknown option");
    await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
    return { configOptions: configOptions(s) };
  }
  if (method === "_x.ai/interject") {
    if (typeof p.text !== "string" || !p.interjectionId)
      throw new Error("Invalid interjection");
    await writeFile(path.join(root, "interjection.json"), JSON.stringify(p));
    return { status: "queued" };
  }
  if (method === "session/close") {
    await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
    return {};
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
