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
      modelId: "kimi-fixture-pro",
      name: "Kimi Fixture Pro",
      _meta: {
        supportsReasoningEffort: true,
        reasoningEfforts: ["off", "on"].map((id) => ({
          id,
          label: id,
        })),
      },
    },
    {
      modelId: "kimi-fixture-flash",
      name: "Kimi Fixture Flash",
      _meta: {
        supportsReasoningEffort: true,
        reasoningEfforts: ["on"].map((id) => ({ id, label: id })),
      },
    },
    { modelId: "kimi-fixture-basic", name: "Kimi Fixture Basic" },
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
  ...(s.model === "kimi-fixture-basic"
    ? []
    : [
        {
          id: "thinking",
          category: "thought_level",
          type: "select",
          currentValue: s.effort,
          options: models(s)
            .availableModels.find((m) => m.modelId === s.model)
            ._meta.reasoningEfforts.map((e) => ({
              value: e.id,
              name: e.label,
            })),
        },
      ]),
];
const isSelfMeBridge = (server) => /^selfme_[a-f0-9]{16}$/.test(server.name);
async function tool(s, name, args) {
  const server = s.mcp.find(isSelfMeBridge);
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
  let work;
  if (context >= 0) {
    try {
      work = JSON.parse(text.slice(context));
      currentText = work.userInputs?.at(-1)?.text || work.goal || text;
    } catch {
      /* Direct protocol prompts do not carry SelfMe task context. */
    }
  }
  s.lastPrompt = text;
  s.promptCount = (s.promptCount || 0) + 1;
  await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
  const collaboration = /\[COLLABORATION (\w+)\]/.exec(currentText)?.[1];
  if (
    collaboration ||
    currentText.includes("[DISCUSSION_APPROVAL]") ||
    currentText.includes("[FOLLOW_UP_APPROVAL]")
  ) {
    const server = s.mcp.find(isSelfMeBridge);
    if (!server) throw Error("SelfMe MCP missing");
    const foreign = currentText.includes("[EXTERNAL_SERVER]");
    const child = currentText.includes("[OTHER_SESSION]");
    const toolName =
      collaboration ||
      (currentText.includes("[FOLLOW_UP_APPROVAL]")
        ? "selfme_project_follow_up"
        : "selfme_discussions");
    const title = `mcp__${foreign ? "external" : server.name}__${toolName}`;
    const callId = collaboration
      ? "collaboration-approval"
      : "discussion-approval";
    const args = collaboration
      ? {}
      : toolName === "selfme_discussions"
        ? { operation: "read" }
        : {
            kind: "request",
            inputId: "00000000-0000-4000-8000-000000000001",
            quote: "Keep checking as we ship.",
          };
    if (collaboration === "selfme_agents_delegate" && work)
      Object.assign(args, {
        basisRunRevision: work.revision,
        basisProjectRevision: work.projectContext.revision,
        tasks: [
          {
            key: "mutate",
            title: "Edit notes",
            task: "Apply the changes.",
            verification: "Confirm the edit",
            access: "write",
            sources: [work.delegation.availableInputs.at(-1)],
          },
        ],
      });
    if (!currentText.includes("[NO_OBSERVATION]"))
      notify(s, {
        sessionUpdate: currentText.includes("[UPDATE_ONLY]")
          ? "tool_call_update"
          : "tool_call",
        toolCallId: callId,
        kind: currentText.includes("[SHELL]") ? "execute" : "other",
        status: currentText.includes("[CLOSED]") ? "completed" : "in_progress",
        rawInput: args,
        title:
          currentText.includes("[SPOOF]") || currentText.includes("[RENAME]")
            ? "Shell"
            : title,
        ...(currentText.includes("[META_SPOOF]") && {
          _meta: { "kimi-code": { toolName: "Shell" } },
        }),
      });
    if (currentText.includes("[RENAME]"))
      notify(s, {
        sessionUpdate: "tool_call_update",
        toolCallId: callId,
        title,
      });
    if (currentText.includes("[CANCEL_THEN_REOPEN]"))
      for (const status of ["cancelled", "pending"])
        notify(s, {
          sessionUpdate: "tool_call_update",
          toolCallId: callId,
          status,
        });
    // Kimi's actual permission envelope only includes the call ID, title, and content.
    const permission = {
      sessionId: child ? "child-native" : s.id,
      toolCall: {
        toolCallId: currentText.includes("[OTHER_ID]") ? "unknown" : callId,
        title,
        ...(currentText.includes("[CHANGED_INPUT]") && {
          rawInput: { command: "different" },
        }),
      },
      options: [
        ...(currentText.includes("[SESSION_ONLY]")
          ? []
          : [
              {
                optionId: "approve_once",
                name: "Approve once",
                kind: "allow_once",
              },
            ]),
        {
          optionId: "approve_always",
          name: "Approve for session",
          kind: "allow_always",
        },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    };
    if (currentText.includes("[DUPLICATE_OPTION]"))
      permission.options.push({
        optionId: "approve_once",
        kind: "allow_always",
        name: "Approve for session",
      });
    if (currentText.includes("[UNLABELED_DUPLICATE]"))
      permission.options.push({
        optionId: "approve_once",
        kind: "allow_always",
      });
    const decision = await ask("session/request_permission", permission);
    if (decision.outcome?.optionId === "approve_once") {
      if (foreign || child) throw Error("An unrelated approval was selected");
      const result = await tool(s, toolName, args);
      if (work && collaboration)
        notify(s, {
          sessionUpdate: "tool_call_update",
          toolCallId: callId,
          status: result.isError ? "failed" : "completed",
          content: result.content,
        });
      if (currentText.includes("[REPEAT]")) {
        const duplicate = await ask("session/request_permission", permission);
        if (duplicate.outcome?.optionId === "approve_once")
          throw Error("Duplicate admission");
      }
    }
    if (!collaboration) return { stopReason: "end_turn" };
  }
  if (currentText.includes("[GITHUB_REPOSITORIES]")) {
    const result = await tool(s, "selfme_github", {
      operation: "repositories",
    });
    const count = result.structuredContent?.repositoryCount;
    if (result.isError || typeof count !== "number")
      throw new Error("GitHub connector did not return a repository count.");
    notify(s, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `已授权 ${count} 个仓库。` },
    });
    return { stopReason: "end_turn" };
  }
  if (currentText.includes("[DISCONNECT]")) process.exit(12);
  if (currentText.includes("[INLINE_THINKING]")) {
    const say = (text) =>
      notify(s, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      });
    notify(s, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Private typed reasoning." },
    });
    say("<thi");
    notify(s, {
      sessionUpdate: "tool_call",
      toolCallId: "thinking-browser-check",
      title: "同步页面状态",
      kind: "other",
      status: "in_progress",
    });
    say("nking`move` needs a different invocation. Private inline reasoning.");
    say("Still private after the tool update.</thin");
    notify(s, {
      sessionUpdate: "tool_call_update",
      toolCallId: "thinking-browser-check",
      status: "completed",
    });
    say("king>\n\n已重新检查页面。");
    say(
      "\n\n```xml\n<thinking>Markup example</thinking>\n```\nEnglish summary.",
    );
    for (const text of [
      "<thinking>Private child reasoning.</think",
      "ing>\n发现了一个问题。",
    ]) {
      send({
        method: "session/update",
        params: {
          sessionId: "child-thinking-fixture",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        },
      });
    }
    return { stopReason: "end_turn" };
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
  if (currentText.includes("[NATIVE_QUESTION]")) {
    notify(s, {
      sessionUpdate: "tool_call",
      toolCallId: "kimi-question-native",
      title: "AskUserQuestion",
      kind: "other",
      status: "in_progress",
      rawInput: { questions: [] },
    });
    const result = await ask("elicitation/create", {
      sessionId: s.id,
      toolCallId: "kimi-question-native",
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
        { optionId: "approve_once", name: "Approve once", kind: "allow_once" },
        {
          optionId: "approve_always",
          name: "Approve for this session",
          kind: "allow_always",
        },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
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
  if (
    currentText.includes("[PLAN_EXIT]") ||
    currentText.includes("[PLAN_BRANCHES]")
  ) {
    const choice = await ask("session/request_permission", {
      sessionId: s.id,
      toolCall: {
        toolCallId: "plan-exit",
        title: "ExitPlanMode",
        status: "pending",
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: "## 实施计划\n\n先明确第一版范围，再实现并验证课程和学员流程。",
            },
          },
        ],
      },
      options: [
        ...(currentText.includes("[PLAN_BRANCHES]")
          ? [
              {
                optionId: "plan_opt_0",
                name: "先实现课程管理",
                kind: "allow_once",
              },
              {
                optionId: "plan_opt_1",
                name: "先实现教学流程",
                kind: "allow_once",
              },
            ]
          : [
              { optionId: "plan_approve", name: "Approve", kind: "allow_once" },
            ]),
        { optionId: "plan_revise", name: "Revise", kind: "reject_once" },
        {
          optionId: "plan_reject_and_exit",
          name: "Reject and Exit",
          kind: "reject_once",
        },
      ],
    });
    if (choice.outcome?.optionId === "plan_approve") s.mode = "default";
    await writeFile(path.join(root, "plan-exit.json"), JSON.stringify(choice));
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
        rawInput: { path: filename, content },
        content: [],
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
      if (s.mcp.some(isSelfMeBridge))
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
      agentInfo: { name: "Kimi Code CLI", version: "2.6.0" },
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
      throw new Error("Kimi authentication unavailable.");
    await mkdir(root, { recursive: true });
    const id = p.sessionId || "session_" + randomUUID(),
      savedFile = path.join(root, id + ".json");
    let previous = {};
    if (method !== "session/new") {
      try {
        previous = JSON.parse(await readFile(savedFile, "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        throw Object.assign(new Error(`Unknown sessionId: ${id}`), {
          code: -32602,
          data: { sessionId: id },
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
      model: previous.model || defaults.model || "kimi-fixture-pro",
      rejectedModel: defaults.rejectedModel,
      mode: previous.mode || "default",
      effort: previous.effort || defaults.effort || "on",
      directories:
        method === "session/new"
          ? p.additionalDirectories
          : previous.directories,
      resumedDirectories: p.additionalDirectories,
      flags: process.argv.slice(2),
      promptCount: previous.promptCount || 0,
    };
    sessions.set(id, s);
    for (const server of s.mcp.filter(isSelfMeBridge)) {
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
        availableModes: ["default", "auto", "yolo", "plan"].map((id) => ({
          id,
          name: id,
        })),
      },
      configOptions: configOptions(s),
    };
  }
  const s = sessions.get(p.sessionId);
  if (!s) throw new Error("Unknown session");
  if (method === "session/set_config_option") {
    if (p.configId === "model") {
      if (
        s.rejectedModel === p.value ||
        !models(s).availableModels.some((m) => m.modelId === p.value)
      )
        throw new Error("Invalid model");
      s.model = p.value;
    } else if (p.configId === "thinking") {
      if (!configOptions(s)[1].options.some((e) => e.value === p.value))
        throw new Error("Invalid thinking");
      s.effort = p.value;
    } else throw new Error("Invalid option");
    await writeFile(path.join(root, s.id + ".json"), JSON.stringify(s));
    return { configOptions: configOptions(s) };
  }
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
            code: error.code || -32603,
            message: error.message,
            ...(error.data ? { data: error.data } : {}),
          },
        });
    },
  );
});
