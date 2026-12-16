import { processMessages } from "../packages/contracts/src/reply-presentation.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activityGroups,
  conversationsAwaitingAction,
  questionBindings,
  questionIsCurrent,
} from "../apps/studio/src/activity-bindings.ts";
import type {
  Conversation,
  Project,
  RunView,
  WorkItem,
} from "../packages/contracts/src/contracts.ts";

function item(
  id: string,
  type: string,
  turnId = "turn",
  runId = "run",
): WorkItem {
  return {
    id,
    type,
    turnId,
    runId,
    status: "completed",
    text: type === "agentMessage" ? id : "",
    command: null,
    cwd: null,
    exitCode: null,
    details: "{}",
    createdAt: "2026-11-02T00:00:00Z",
    totalLength: 0,
    truncated: false,
  };
}

test("actions stay in their own turn and attach to the nearest public reply without duplication", () => {
  const groups = activityGroups([
    item("early", "commandExecution"),
    item("hello", "agentMessage"),
    item("search", "commandExecution"),
    item("final", "agentMessage"),
    item("after", "fileChange"),
    item("new-turn", "commandExecution", "turn2"),
    item("other-run", "commandExecution", "turn", "other"),
  ]);
  assert.deepEqual(
    groups.map((group) => [
      group.messageId,
      group.items.map((action) => action.id),
    ]),
    [
      ["hello", ["early", "search"]],
      ["final", ["after"]],
      [null, ["new-turn"]],
      [null, ["other-run"]],
    ],
  );
  assert.equal(new Set(groups.flatMap((group) => group.items)).size, 5);
});

test("a pending group keeps its disclosure identity when its first public reply arrives", () => {
  const action = item("first-action", "commandExecution");
  const before = activityGroups([action])[0];
  const after = activityGroups([action, item("reply", "agentMessage")])[0];
  assert.equal(before.id, after.id);
  assert.equal(before.messageId, null);
  assert.equal(after.messageId, "reply");
});

test("a saved continuity note replaces successful submissions in its own turn, across public replies", () => {
  const submitted = {
    ...item("submitted", "dynamicToolCall"),
    details: JSON.stringify({
      tool: "selfme_context_checkpoint",
      success: true,
    }),
  };
  const saved = {
    ...item("saved", "contextCompaction"),
    details: JSON.stringify({ source: "selfme.checkpoint", kind: "semantic" }),
  };
  const ids = (records: WorkItem[]) =>
    activityGroups(records).flatMap((group) =>
      group.items.map((record) => record.id),
    );
  assert.deepEqual(ids([submitted]), ["submitted"]);
  assert.deepEqual(
    ids([
      submitted,
      item("reply", "agentMessage"),
      item("another-reply", "agentMessage"),
      { ...submitted, id: "failed", status: "failed" },
      { ...submitted, id: "other-turn", turnId: "earlier" },
      {
        ...submitted,
        id: "external",
        type: "mcpToolCall",
        details: JSON.stringify({
          server: "other",
          tool: "selfme_context_checkpoint",
        }),
      },
      saved,
      item("native", "contextCompaction"),
    ]).sort(),
    ["external", "failed", "native", "other-turn", "saved"],
  );
});

test("private reasoning and native user echoes never become execution actions", () => {
  assert.deepEqual(
    activityGroups([
      item("u", "userMessage"),
      item("r", "reasoning"),
      item("a", "agentMessage"),
    ]),
    [],
  );
});

test("native callbacks share one turn-bound group across public replies without swallowing other actions", () => {
  const groups = activityGroups([
    item("before", "commandExecution"),
    item("start", "subAgentActivity"),
    item("intro", "agentMessage"),
    item("read", "commandExecution"),
    item("progress", "agentMessage"),
    item("wait", "collabAgentToolCall"),
    item("end", "subAgentActivity"),
    item("edit", "fileChange"),
    item("other-turn", "subAgentActivity", "turn2"),
    item("other-run", "subAgentActivity", "turn", "run2"),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.messageId, !!g.native, g.items.map((i) => i.id)]),
    [
      ["intro", false, ["before"]],
      ["intro", true, ["start", "wait", "end"]],
      ["intro", false, ["read"]],
      ["progress", false, ["edit"]],
      [null, true, ["other-turn"]],
      [null, true, ["other-run"]],
    ],
  );
  assert.equal(new Set(groups.flatMap((g) => g.items)).size, 8);
});

test("old runs without question metadata remain valid and ordinary prose is never parsed", () => {
  const run = {
    id: "run",
    prompts: [],
    question: null,
    items: [item("Do A or B?", "agentMessage")],
  } as unknown as RunView;
  assert.deepEqual(questionBindings([run]), []);
});

test("single native questions are controls while multi-question and secret requests keep their form", () => {
  const prompt = {
    id: "prompt",
    kind: "input",
    questions: [
      {
        id: "q",
        question: "Choose",
        secret: false,
        options: [
          { label: "A", description: "" },
          { label: "B", description: "" },
        ],
      },
    ],
  };
  const run = {
    id: "run",
    prompts: [prompt],
    question: null,
  } as unknown as RunView;
  assert.equal(questionBindings([run])[0].question.mode, "blocking");
  assert.equal(questionBindings([run])[0].nativeQuestionId, "q");
  assert.equal(
    questionBindings([
      {
        ...run,
        prompts: [
          {
            ...prompt,
            questions: [
              ...prompt.questions,
              { ...prompt.questions[0], id: "q2" },
            ],
          },
        ],
      } as RunView,
    ]).length,
    0,
  );
  assert.equal(
    questionBindings([
      {
        ...run,
        prompts: [
          { ...prompt, questions: [{ ...prompt.questions[0], secret: true }] },
        ],
      } as RunView,
    ]).length,
    0,
  );
});

test("persisted native and handoff questions replace their live duplicates while multi-question forms stay intact", () => {
  const question = {
    id: "q",
    title: "Choose",
    options: [{ label: "A", description: "", recommended: false }],
    mode: "blocking",
    source: "request",
    status: "open",
    native: { promptId: "p", questionId: "q" },
    itemId: "message",
    turnId: "turn",
    sourceKey: "request:p:q",
    createdAt: "2026-11-02T00:00:00Z",
  };
  const prompt = {
    id: "p",
    kind: "input" as const,
    title: "Choose",
    detail: "",
    revision: 1,
    turnId: "turn",
    questions: [
      { id: "q", question: "Choose", secret: false, options: question.options },
    ],
  };
  const run = {
    id: "run",
    userQuestions: [question],
    prompts: [prompt],
    question: null,
  } as unknown as RunView;
  assert.equal(questionBindings([run]).length, 1);
  assert.equal(questionBindings([run])[0].kind, "record");
  assert.equal(
    questionBindings([
      {
        ...run,
        prompts: [
          {
            ...prompt,
            questions: [
              ...prompt.questions,
              { ...prompt.questions[0], id: "q2" },
            ],
          },
        ],
      } as RunView,
    ]).length,
    0,
  );
  const handoff = {
    ...run,
    prompts: [],
    userQuestions: [{ ...question, source: "handoff", native: undefined }],
    question: {
      id: "q",
      revision: 1,
      title: "Choose",
      options: question.options,
    },
  } as RunView;
  assert.equal(questionBindings([handoff]).length, 1);
});

test("a historical question cannot attach the composer to another conversation, scope or execution epoch", () => {
  const binding = {
    key: "run/question/q",
    runId: "run",
    kind: "record" as const,
    question: {
      id: "q",
      title: "Choose",
      options: [],
      mode: "async" as const,
      status: "open" as const,
    },
  };
  const run = {
    id: "run",
    conversationId: "conversation",
    projectId: "scope",
    executionEpoch: 1,
  } as RunView;
  const conversation = {
    id: "conversation",
    projectId: "scope",
    scopeId: "scope",
    executionEpoch: 1,
  } as Conversation;
  assert.equal(questionIsCurrent(binding, [run], conversation), true);
  assert.equal(
    questionIsCurrent(binding, [run], { ...conversation, executionEpoch: 2 }),
    false,
  );
  assert.equal(
    questionIsCurrent(binding, [run], { ...conversation, scopeId: "other" }),
    false,
  );
  assert.equal(
    questionIsCurrent(binding, [run], { ...conversation, id: "other" }),
    false,
  );
});

test("the sidebar marks only conversations with an actionable request in their current scope", () => {
  const run = {
    id: "run",
    status: "running",
    projectId: "scope",
    executionEpoch: 1,
    createdAt: "2026-11-10",
    prompts: [],
  } as unknown as RunView;
  const conversation = {
    projectId: "scope",
    executionEpoch: 1,
  } as Conversation;
  const prompt: RunView["prompts"][number] = {
    id: "approve",
    kind: "command",
    title: "Allow",
    detail: "Read a page",
    revision: 1,
    turnId: "turn",
  };
  const question: NonNullable<RunView["userQuestions"]>[number] = {
    id: "feedback",
    title: "Choose",
    options: [],
    mode: "async",
    source: "message",
    status: "open",
    sourceKey: "question",
    turnId: "turn",
    itemId: "message",
    createdAt: "2026-11-10T00:00:00Z",
  };
  const runs: RunView[] = [
    { ...run, conversationId: "approval", prompts: [prompt] },
    {
      ...run,
      conversationId: "question",
      status: "completed",
      userQuestions: [question],
    },
    { ...run, conversationId: "question", createdAt: "2026-11-11" },
    { ...run, conversationId: "archived", prompts: [prompt] },
    {
      ...run,
      conversationId: "moved",
      projectId: "old-scope",
      userQuestions: [question],
    },
    {
      ...run,
      conversationId: "restarted",
      executionEpoch: 0,
      prompts: [prompt],
    },
    {
      ...run,
      conversationId: "waiting",
      status: "starting",
      waitingForRunId: "previous",
    },
  ];
  const conversations = [
    ...new Set(runs.map((value) => value.conversationId!)),
  ].map((id) => ({
    ...conversation,
    id,
    archivedAt: id === "archived" ? "2026-11-12" : undefined,
  }));
  assert.deepEqual(
    [...conversationsAwaitingAction(conversations, runs)].sort(),
    ["approval", "question"],
  );
  runs[0].prompts = [];
  question.status = "sent";
  assert.equal(conversationsAwaitingAction(conversations, runs).size, 0);
});

test("an outstanding improvement review stays visible past newer chat, and pausing clears its marker", () => {
  const run = {
    id: "review",
    conversationId: "owner",
    projectId: "project",
    status: "awaiting_input",
    createdAt: "2026-11-10",
    prompts: [],
    experience: { status: "review" },
    evolution: { kind: "cycle" },
  } as unknown as RunView;
  const conversations = [
    { id: "owner", projectId: "project" },
  ] as Conversation[];
  const projects = [
    {
      id: "project",
      evolution: { enabled: true, runId: "review", status: "review" },
    },
  ] as Project[];
  const runs = [
    run,
    {
      id: "newer-chat",
      conversationId: "owner",
      projectId: "project",
      status: "completed",
      createdAt: "2026-11-11",
      prompts: [],
    },
  ] as RunView[];
  assert.deepEqual(
    [...conversationsAwaitingAction(conversations, runs, [], projects)],
    ["owner"],
  );
  projects[0].evolution!.status = "paused";
  assert.equal(
    conversationsAwaitingAction(conversations, runs, [], projects).size,
    0,
  );
});

test("only long intermediate tool commentary folds, never final replies or ordinary English", () => {
  const note = {
    ...item("process", "agentMessage"),
    text: "Let me check the tool schema. I need to read the sourceVersion. ".repeat(
      12,
    ),
  };
  const answer = {
    ...item("answer", "agentMessage"),
    text: "Long answer in the requested language. ".repeat(120),
  };
  const code = {
    ...item("code", "agentMessage"),
    text: "~~~text\\n" + note.text + "~~~",
  };
  const chinese = {
    ...item("progress", "agentMessage"),
    text: "我先查看草稿 ID 和工具参数，我需要确认相关工具调用。".repeat(20),
  };
  const other = { ...note, turnId: "next" };
  assert.deepEqual(
    [...processMessages([note, answer, chinese, code, other])],
    [chinese, note],
  );
  assert.equal(processMessages([note]).size, 0);
  assert.ok(processMessages([note], { id: "run", turnId: "turn" }).has(note));
  assert.equal(processMessages([note], { id: "run", turnId: "turn2" }).size, 0);
});

test("code wrappers around draft bookkeeping do not add extra actions, mixed calls and failures stay visible", () => {
  const bridge = (code: string) => ({
    ...item("bridge", "mcpToolCall"),
    details: JSON.stringify({ tool: "run_code", arguments: { code } }),
  });
  const draft = bridge("return tools.mcp__selfme__selfme_creation({})");
  assert.equal(activityGroups([draft]).length, 0);
  assert.equal(activityGroups([{ ...draft, status: "failed" }]).length, 1);
  assert.equal(
    activityGroups([
      bridge(
        "await tools.selfme_context_read({}); await tools.web_search({});",
      ),
    ]).length,
    1,
  );
});
