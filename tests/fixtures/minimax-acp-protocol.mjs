import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
// Native protocol fixture only; no model or user configuration is accessed.
const flag = (n) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? undefined : process.argv[i + 1];
};
const root = flag("--fixture-store"),
  sessions = new Map(),
  pending = new Map();
let nextId = 100000,
  permission = "auto";
const send = (x) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...x }) + "\n");
const ask = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
const notify = (s, update) =>
  send({ method: "session/update", params: { sessionId: s.id, update } });
const catalogue = [
  {
    value: "m:fixture:pro:v:thinking",
    name: "MiniMax Fixture Pro",
    efforts: ["low", "high", "max"],
  },
  { value: "m:fixture:flash:v:", name: "MiniMax Fixture Flash", efforts: [] },
  { value: "m:other:pro:v:thinking", name: "Other Pro", efforts: ["high"] },
];
if (process.argv.includes("--fixture-bad-model"))
  catalogue.push({
    value: "m:fixture:broken:v:",
    name: "Broken Native Variant",
    efforts: [],
  });
const controls = (s) => [
  {
    type: "select",
    id: "permissionMode",
    category: "_permission",
    currentValue: permission,
    options: ["default", "auto", "bypassPermissions"].map((value) => ({
      value,
      name: value,
    })),
    _meta: { "minimax-code/scope": "process" },
  },
  {
    type: "select",
    id: "model",
    category: "model",
    currentValue: s.model,
    options: catalogue.map(({ value, name }) => ({ value, name })),
  },
  ...(catalogue.find((x) => x.value === s.model)?.efforts.length
    ? [
        {
          type: "select",
          id: "thinkingEffort",
          category: "thought_level",
          currentValue: s.effort,
          options: catalogue
            .find((x) => x.value === s.model)
            .efforts.map((value) => ({ value, name: value })),
        },
      ]
    : []),
];
const persist = async (s) =>
  writeFile(
    path.join(root, s.id + ".json"),
    JSON.stringify({ ...s, permission }),
  );
async function tool(s, name, args) {
  const server = s.mcp.find((m) => m.name === "selfme");
  if (!server) throw new Error("SelfMe MCP missing");
  const r = await fetch(server.url, {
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
  const v = await r.json();
  if (v.error) throw new Error(v.error.message);
  return v.result;
}
async function prompt(s, p) {
  let text = p.prompt.map((x) => x.text || "").join("\n");
  s.lastPrompt = text;
  s.promptCount = (s.promptCount || 0) + 1;
  const prefix = "继续处理用户当前交流与已授权工作。\n";
  const position = text.lastIndexOf(prefix);
  const marker =
    position < 0 ? text.indexOf('{\n  "goal":') : position + prefix.length;
  if (marker >= 0) {
    try {
      const work = JSON.parse(text.slice(marker));
      text = work.userInputs?.at(-1)?.text || work.goal || text;
    } catch {}
  }
  if (s.pendingMode) {
    s.mode = s.pendingMode;
    delete s.pendingMode;
    notify(s, { sessionUpdate: "current_mode_update", currentModeId: s.mode });
  }
  s.active = true;
  await persist(s);
  if (text.includes("[DISCONNECT]")) process.exit(12);
  if (text.includes("[REPLY-LANGUAGE]")) {
    notify(s, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Let me sanity-check the manifest." },
    });
    notify(s, {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: "已更新 README.md，原文是 ‘Run the test before committing.’",
      },
    });
    s.active = false;
    await persist(s);
    return { stopReason: "end_turn" };
  }
  notify(s, {
    sessionUpdate: "agent_message_chunk",
    messageId: "intro",
    content: { type: "text", text: "先读取当前项目。" },
  });
  if (text.includes("[CHILD]"))
    send({
      method: "session/update",
      params: {
        sessionId: "mvs_child",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "CHILD PRIVATE OUTPUT" },
        },
      },
    });
  if (text.includes("[NATIVE_QUESTION]")) {
    const result = await ask("elicitation/create", {
      sessionId: s.id,
      mode: "form",
      message: "Choose scope",
      requestedSchema: {
        type: "object",
        properties: {
          scope: {
            type: "array",
            title: "Which scope?",
            items: {
              anyOf: [
                { const: "course", title: "Course" },
                { const: "homework", title: "Homework" },
              ],
            },
          },
          scope__other: { type: "string", title: "Which scope? — Other" },
        },
        required: [],
      },
    });
    await writeFile(
      path.join(root, "native-answer.json"),
      JSON.stringify(result),
    );
  }
  if (text.includes("[TOOL_UPDATE_BURST]")) {
    notify(s, {
      sessionUpdate: "tool_call",
      toolCallId: "burst",
      name: "Read",
      title: "Read",
      kind: "read",
      status: "in_progress",
    });
    for (let i = 0; i < 400; i++)
      notify(s, {
        sessionUpdate: "tool_call_update",
        toolCallId: "burst",
        status: "in_progress",
        rawInput: { filePath: "notes.md", partial: "x".repeat(i) },
      });
    notify(s, {
      sessionUpdate: "tool_call_update",
      toolCallId: "burst",
      status: "completed",
      content: [{ type: "text", text: "Finished the read" }],
    });
  }
  if (text.includes("[QUESTION]"))
    await tool(s, "selfme_ask_user", {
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
  if (text.includes("[APPROVE]")) {
    const choice = await ask("session/request_permission", {
      sessionId: s.id,
      toolCall: {
        toolCallId: "approval",
        name: "Bash",
        title: "运行本机检查",
        kind: "execute",
        status: "pending",
        rawInput: { command: "node --test" },
      },
      options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        {
          optionId: "allow-always",
          name: "Always allow",
          kind: "allow_always",
        },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    await writeFile(path.join(root, "permission.json"), JSON.stringify(choice));
    notify(s, {
      sessionUpdate: "tool_call_update",
      toolCallId: "approval",
      status: choice.outcome?.optionId === "deny" ? "failed" : "completed",
      rawOutput: { result: "native decision received" },
    });
  }
  if (text.includes("[PLAN_EXIT]")) {
    notify(s, {
      sessionUpdate: "plan_update",
      plan: {
        type: "markdown",
        planId: "plan-review",
        content:
          "## 实施计划\n\n先明确第一版范围，再实现并验证课程和学员流程。",
      },
    });
    const response = await ask("elicitation/create", {
      sessionId: s.id,
      mode: "form",
      message: "确认实施计划",
      requestedSchema: {
        type: "object",
        properties: {
          decision: {
            type: "string",
            title: "如何继续？",
            oneOf: [
              { const: "approve", title: "按计划继续" },
              { const: "revise", title: "调整计划" },
            ],
          },
        },
        required: ["decision"],
      },
    });
    await writeFile(
      path.join(root, "plan-exit.json"),
      JSON.stringify(response),
    );
    if (
      response.action === "accept" &&
      response.content?.decision === "approve"
    )
      s.mode = "default";
    notify(s, { sessionUpdate: "plan_removed", planId: "plan-review" });
  }
  if (text.includes("[DEVELOP]")) {
    const filename = path.join(s.cwd, "course.js"),
      content = "export const course = 'Learning';\n";
    if (s.mode !== "plan") {
      await writeFile(filename, content);
      // MiniMax may supply a completed tool_call with no earlier start or diff.
      notify(s, {
        sessionUpdate: "tool_call",
        toolCallId: "write",
        name: "Write",
        title: "Write",
        kind: "edit",
        status: "completed",
        rawInput: { filePath: filename, content },
        rawOutput: "File written",
      });
      if (s.mcp.some((m) => m.name === "selfme"))
        await tool(s, "selfme_present", {
          items: [
            { title: "课程源码", path: filename, kind: "file", url: null },
          ],
        });
    } else
      notify(s, {
        sessionUpdate: "tool_call",
        toolCallId: "write",
        title: "Write",
        kind: "edit",
        status: "failed",
        rawOutput: "Plan mode rejects writes",
      });
  }
  if (text.includes("[HOLD]"))
    await new Promise((resolve) => {
      s.cancel = resolve;
    });
  s.active = false;
  notify(s, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: s.cancelled ? "已停止。" : "本轮完成。" },
  });
  await persist(s);
  return { stopReason: s.cancelled ? "cancelled" : "end_turn" };
}
async function handle(method, p) {
  if (method === "initialize")
    return {
      protocolVersion: 1,
      agentInfo: { name: "minimax-code", version: "0.7.7" },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {}, close: {} },
        mcpCapabilities: { http: true, sse: true },
        promptCapabilities: { image: true, embeddedContext: false },
      },
      _meta: {
        "minimax-code/extensions": {
          version: 1,
          methods: process.argv.includes("--fixture-no-steer")
            ? []
            : ["mcode/session/steer"],
        },
      },
    };
  if (method === "authenticate")
    throw new Error("Must not change native authentication");
  if (["session/new", "session/resume", "session/load"].includes(method)) {
    if (p.additionalDirectories?.length)
      throw new Error(
        "Additional directories are not supported by MiniMax Code ACP.",
      );
    if (process.argv.includes("--fixture-auth-failure"))
      throw new Error("MiniMax authentication unavailable.");
    await mkdir(root, { recursive: true });
    const id = p.sessionId || "mvs_" + randomUUID().replaceAll("-", "");
    let previous = {},
      defaults = {};
    if (p.sessionId) {
      try {
        previous = JSON.parse(
          await readFile(path.join(root, id + ".json"), "utf8"),
        );
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
        throw Object.assign(new Error("Resource not found: " + id), {
          code: -32002,
          data: { uri: id },
        });
      }
    }
    try {
      defaults = JSON.parse(
        await readFile(path.join(root, "model-defaults.json"), "utf8"),
      );
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    const s = {
      ...previous,
      id,
      cwd: p.cwd,
      mcp: p.mcpServers || [],
      model: previous.model || defaults.model || catalogue[0].value,
      effort: previous.effort || defaults.effort || "high",
      mode: previous.mode || "default",
      flags: process.argv.slice(2),
    };
    sessions.set(id, s);

    await persist(s);
    return {
      ...(p.sessionId ? {} : { sessionId: id }),
      configOptions: controls(s),
      modes: {
        currentModeId: s.mode,
        availableModes: ["default", "plan"].map((id) => ({ id, name: id })),
      },
    };
  }
  const s = sessions.get(p.sessionId);
  if (!s) throw new Error("Unknown session");
  if (method === "session/set_config_option") {
    if (p.configId === "model" && p.value === "m:fixture:broken:v:")
      throw new Error("Invalid model reasoning");
    const option = controls(s).find((o) => o.id === p.configId);
    if (!option?.options.some((o) => o.value === p.value))
      throw new Error("Invalid advertised config option");
    if (p.configId === "model") {
      s.model = p.value;
      s.effort = catalogue.find((m) => m.value === s.model).efforts[0] || "";
    } else if (p.configId === "permissionMode") permission = p.value;
    else if (p.configId === "thinkingEffort") s.effort = p.value;
    await persist(s);
    notify(s, {
      sessionUpdate: "config_option_update",
      configOptions: controls(s),
    });
    return { configOptions: controls(s) };
  }
  if (method === "session/set_mode") {
    if (!["default", "plan"].includes(p.modeId))
      throw new Error("Invalid mode");
    s.pendingMode = p.modeId;
    return { _meta: { "minimax-code/transition": "next_prompt" } };
  }
  if (method === "mcode/session/steer") {
    if (!s.active) throw new Error("No active prompt");
    await writeFile(path.join(root, "steer.json"), JSON.stringify(p));
    return {
      turnId: "native-turn",
      mode: process.argv.includes("--fixture-bad-steer")
        ? "unknown"
        : "steered",
    };
  }
  if (method === "session/prompt") return prompt(s, p);
  if (method === "session/cancel") {
    s.cancelled = true;
    s.cancel?.();
    return {};
  }
  if (method === "session/close") {
    s.cancel?.();
    await persist(s);
    sessions.delete(s.id);
    return {};
  }
  throw Object.assign(new Error("Method not found"), { code: -32601 });
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const value = JSON.parse(line);
  if (typeof value.method === "string")
    void handle(value.method, value.params || {}).then(
      (result) => {
        if ("id" in value) send({ id: value.id, result });
      },
      (e) => {
        if ("id" in value)
          send({
            id: value.id,
            error: {
              code: e.code || -32603,
              message: e.message,
              ...(e.data ? { data: e.data } : {}),
            },
          });
      },
    );
  else {
    const r = pending.get(value.id);
    if (!r) continue;
    pending.delete(value.id);
    if (value.error) r.reject(new Error(value.error.message));
    else r.resolve(value.result);
  }
}
