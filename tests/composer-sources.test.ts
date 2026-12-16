import { test } from "node:test";
import assert from "node:assert/strict";
import { composerSources } from "../apps/studio/src/composer-sources.ts";
import { roleMentionsIn } from "../apps/studio/src/role-mentions.tsx";
import { agentRoles } from "../packages/contracts/src/agent-roles.ts";
import { translateAppText } from "../packages/contracts/src/localization.ts";
import { previewReference } from "../apps/studio/src/preview-quote.ts";
import { capabilityCatalog } from "../packages/contracts/src/capability-catalog.ts";
import {
  LOCAL_ATTACHMENTS_HEADER,
  type Conversation,
  type RunView,
  type Snapshot,
} from "../packages/contracts/src/contracts.ts";

const tr = (source: string) => source;
const time = "2026-12-01T12:00:00Z";
const peer = (id: string, projectId: string | null): Conversation => ({
  id,
  title: id,
  projectId,
  threadId: null,
  createdAt: time,
  updatedAt: time,
});
function previous(
  id: string,
  projectId: string,
  conversationId: string,
): RunView {
  return {
    id,
    projectId,
    conversationId,
    revision: 1,
    createdAt: time,
    updatedAt: time,
    status: "completed",
    goal: "test",
    summary: "",
    threadId: null,
    turnId: null,
    error: null,
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
    activity: { label: "", detail: null, since: time, lastEventAt: time },
    items: [],
    itemCount: 0,
    inputs: [
      {
        id: id + "-input",
        runId: id,
        text: id + LOCAL_ATTACHMENTS_HEADER + "/private/attachment.txt",
        kind: "goal",
        revision: 1,
        delivery: "delivered",
        createdAt: time,
      },
    ],
  };
}
const snapshot: Snapshot = {
  sequence: 0,
  tool: {
    status: "ready",
    path: null,
    name: "Codex",
    version: null,
    error: null,
  },
  projects: [{ id: "mine", name: "Project", createdAt: time, path: "/mine" }],
  conversations: [
    peer("here", "mine"),
    peer("peer", "mine"),
    peer("another", "other"),
    peer("independent", null),
    { ...peer("removed", "mine"), deletedAt: time },
  ],
  projectContexts: [],
  runs: [
    previous("peer-first", "mine", "peer"),
    previous("current", "mine", "here"),
    previous("other-project", "other", "another"),
    previous("solo", "private", "independent"),
    previous("removed", "mine", "removed"),
  ],
  capabilities: {
    installed: [],
    disabled: [],
    revision: 0,
    entries: capabilityCatalog.map((entry) => ({
      ...entry,
      availability: {
        available: entry.id !== "github",
        label: entry.id === "github" ? "未连接" : "已启用",
      },
    })),
  },
};
test("a verification copy keeps its chosen name when selecting and mentioning it in English", () => {
  const roles = agentRoles(null);
  const copy = {
    id: "my-verifier",
    sourceRoleId: "verification",
    name: "文件",
    instructions: "复核材料",
    tool: "inherit",
  } as const;
  roles.experts.push(copy);
  const options = composerSources({
    snapshot: { ...snapshot, agentRoles: roles },
    tr: (source) => translateAppText(source, "en"),
  });
  assert.equal(
    options.find((option) => option.roleId === copy.id)?.label,
    "文件",
  );
  assert.deepEqual(roleMentionsIn("@文件", [copy]), [
    { roleId: copy.id, start: 0, end: 3 },
  ]);
  assert.deepEqual(roleMentionsIn("@File", [copy]), []);
  assert.equal(
    roleMentionsIn("@Verification expert", roles.experts)[0]?.roleId,
    "verification",
  );
});

test("the composer shows the effective expert CLI when an expert follows the group or pins a tool", () => {
  const roles = agentRoles(null);
  const verifier = roles.experts.find((role) => role.id === "verification")!;
  verifier.tool = "codex";
  const configured: Snapshot = {
    ...snapshot,
    selectedTool: "claude",
    agentRoles: roles,
  };
  const toolFor = (id: string) =>
    composerSources({ snapshot: configured, tr }).find(
      (entry) => entry.roleId === id,
    )?.detail;
  assert.equal(toolFor("research"), "Claude Code");
  roles.expertDefaultTool = "kimi";
  assert.equal(toolFor("research"), "Kimi Code");
  assert.equal(toolFor("verification"), "Codex");
  const draftOptions = composerSources({
    snapshot: configured,
    tr,
    expertToolOverrides: { verification: "qwen" },
  });
  assert.equal(
    draftOptions.find((entry) => entry.roleId === "verification")?.detail,
    "Qwen Code",
  );
  assert.equal(
    draftOptions.find((entry) => entry.roleId === "research")?.detail,
    "Kimi Code",
  );
});

test("message sources prioritize the selected conversation and stay within its visible project", () => {
  const options = composerSources({
    snapshot,
    projectId: "mine",
    conversationId: "here",
    tr,
  });
  const current = options.filter((o) => o.reference?.kind === "message");
  assert.deepEqual(
    current.map((option) => option.reference!.id),
    ["current-input", "peer-first-input"],
  );
  assert.deepEqual(
    current.map((option) => option.reference!.excerpt),
    ["current", "peer-first"],
  );
  assert.equal(current[0].reference?.conversationId, "here");
  assert.equal(current[0].reference?.runId, "current");
  const solo = composerSources({
    snapshot,
    conversationId: "independent",
    tr,
  }).filter((o) => o.reference?.kind === "message");
  assert.deepEqual(
    solo.map((option) => option.reference!.id),
    ["solo-input"],
  );
  assert.equal(
    composerSources({ snapshot, tr }).filter((o) => o.section === "content")
      .length,
    0,
  );
});

test("capabilities are represented by their registered ids and availability; adding a role is independent", () => {
  const entries = composerSources({ snapshot, members: ["research"], tr });
  assert.deepEqual(
    entries
      .filter((row) => row.section === "tools")
      .map((row) => row.reference?.id),
    ["browser-tools", "desktop-tools"],
  );
  const github = entries.find((row) => row.reference?.id === "github");
  assert.equal(github?.section, "connectors");
  assert.equal(github?.disabled, true);
  assert.equal(github?.status, "未连接");
  assert.equal(github?.reference?.kind, "connector");
  assert.ok(entries.some((row) => row.reference?.kind === "skill"));
  assert.ok(entries.some((row) => row.reference?.kind === "plugin"));
  const expert = entries.find((row) => row.roleId === "research");
  assert.ok(expert?.selected && !expert.disabled && !expert.reference);
});

test("the composer shows sources for matching skill names without changing the saved reference", () => {
  const capabilities = snapshot.capabilities!;
  const original = capabilities.entries.find(
    ({ id }) => id === "product-writing",
  )!;
  const plugin = capabilities.entries.find(({ id }) => id === "documents")!;
  const copy = {
    ...original,
    id: "editorial-tools:writing",
    packageId: "editorial-tools",
  };
  const options = composerSources({
    snapshot: {
      ...snapshot,
      capabilities: {
        ...capabilities,
        entries: [
          ...capabilities.entries,
          { ...plugin, id: copy.packageId, name: "编辑工具" },
          copy,
        ],
      },
    },
    tr,
  });
  const source = (id: string) =>
    options.find((option) => option.reference?.id === id)!;
  assert.equal(source(original.id).detail, `文档与演示 · ${original.summary}`);
  assert.equal(source(copy.id).detail, `编辑工具 · ${copy.summary}`);
  assert.equal(source(copy.id).reference?.label, original.name);
  assert.match(source(copy.id).keywords!, /编辑工具/);
  assert.equal(
    source("interface-review").detail,
    capabilities.entries.find(({ id }) => id === "interface-review")!.summary,
  );
});

test("preview references retain actual file/owner/version/location and never embed a URL credential", () => {
  const file = previewReference(
    {
      kind: "text",
      title: "code",
      path: "snapshot-a",
      filePath: "/code/main.ts",
      projectId: "owner",
      source: {
        projectId: "owner",
        sourceVersion: "v1",
        description: "stored",
        displayPath: "main.ts",
        excerpt: true,
      },
      content: "original",
      truncated: false,
      baseUrl: "",
    },
    "other",
    "Lines 3–5",
    "selected",
  );
  assert.equal(file?.kind, "resource");
  assert.equal(file?.label, "main.ts · Lines 3–5");
  assert.equal(file?.projectId, "owner");
  assert.equal(file?.revision, "v1");
  assert.equal(file?.excerpt, "selected");
  const artifact = previewReference(
    {
      kind: "asset",
      format: "pdf",
      mime: "application/pdf",
      title: "report",
      path: "/report.pdf",
      size: 144,
      localSource: { kind: "artifact", runId: "r", artifactId: "a" },
      fileStamp: "stamp",
    },
    "p",
    "Page 2",
  );
  assert.equal(artifact?.kind, "artifact");
  assert.equal(artifact?.id, "a");
  assert.equal(artifact?.runId, "r");
  assert.equal(artifact?.location, "Page 2");
  assert.equal(artifact?.excerpt, undefined);
  assert.equal(
    previewReference({
      kind: "web",
      title: "private",
      path: "tab",
      url: "https://user:password@example.test",
      local: false,
    }),
    undefined,
  );
});

test("scoped outlines and discussion records keep their own identity and saved excerpt", () => {
  const record = (scopeId: string) => ({
    id: scopeId + "-note",
    scope: { kind: "project" as const, id: scopeId },
    title: "Shared name",
    source: {
      conversationId: "here",
      runId: "current",
      inputId: "current-input",
      text: "original discussion",
    },
    discussedAt: time,
    decision: { summary: "agreed decision", needsImplementation: true },
    revision: 3,
  });
  const sources = composerSources({
    snapshot: {
      ...snapshot,
      discussionNotes: [record("mine"), record("other")],
    },
    projectId: "mine",
    conversationId: "here",
    tr,
    outline: {
      schema: 1,
      projectId: "mine",
      revision: 4,
      currentVersion: "new",
      status: "ready",
      changes: [],
      error: "",
      updatedAt: time,
      snapshot: {
        sourceVersion: "new",
        checkedAt: 0,
        summary: "",
        coverage: { partial: false, files: 0, omitted: 0 },
        groups: [
          {
            id: "group",
            title: "Entries",
            features: [
              {
                id: "saved-feature",
                title: "Shared name",
                summary: "actual outline entry",
                behavior: [],
                limits: [],
                evidence: [],
                checks: [],
                relatedIds: [],
              },
            ],
          },
        ],
      },
    },
  });
  const sameLabel = sources.filter((s) => s.label === "Shared name");
  assert.equal(sameLabel.length, 2);
  assert.equal(new Set(sameLabel.map((s) => s.id)).size, 2);
  assert.deepEqual(
    sameLabel.map((s) => [
      s.reference?.kind,
      s.reference?.id,
      s.reference?.revision,
      s.reference?.excerpt,
    ]),
    [
      ["outline", "saved-feature", "4", "actual outline entry"],
      ["discussion", "mine-note", "3", "agreed decision"],
    ],
  );
});

test("a project peer that moved in does not expose earlier work from its old scope", () => {
  const oldRun = previous("previous-project", "former", "peer");
  const choices = composerSources({
    snapshot: { ...snapshot, runs: [...snapshot.runs, oldRun] },
    projectId: "mine",
    conversationId: "here",
    tr,
  });
  assert.ok(!choices.some((row) => row.reference?.runId === oldRun.id));
});
