import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { Store } from "../packages/engine/src/store.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";

// Metadata alone is free of inference. --execute explicitly runs one bounded,
// local-only development task against the user's installed and signed-in CLI.
const execute = process.argv.includes("--execute");
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-claude-native-")),
);
const project = path.join(root, "project");
await mkdir(project);
const files = [
  path.join(os.homedir(), ".claude", "settings.json"),
  path.join(os.homedir(), ".claude", "settings.local.json"),
];
async function fingerprint() {
  return Promise.all(
    files.map(async (file) =>
      createHash("sha256")
        .update(await readFile(file).catch(() => Buffer.from("missing")))
        .digest("hex"),
    ),
  );
}
const before = await fingerprint();
const store = new Store(path.join(root, "data", "selfme.sqlite"));
const runtime = new Runtime(store, {
  workspaceRoot: path.join(root, "conversations"),
});
const sessions = new Set<string>();
const checks: string[] = [];
let runId: string | undefined;
try {
  await runtime.connect("claude");
  const config = runtime.claudeToolSettings.read();
  assert.equal(config.status, "ready");
  assert.equal(config.modelStatus, "ready");
  assert.ok(config.models.some((m) => m.source === "catalog"));
  const nativePermission = await runtime.command({
    type: "permissions.read",
    toolId: "claude",
  });
  assert.equal(nativePermission.permissions?.toolId, "claude");
  assert.equal(nativePermission.permissions?.toolName, "Claude Code");
  checks.push(
    "local executable, authentication, models and native permissions",
  );
  if (execute) {
    await writeFile(
      path.join(project, "sum.mjs"),
      "export const sum = (a, b) => a - b;\n",
    );
    await writeFile(
      path.join(project, "sum.test.mjs"),
      "import {test} from 'node:test';\nimport assert from 'node:assert/strict';\nimport {sum} from './sum.mjs';\ntest('sum',()=>{assert.equal(sum(2,3),5);assert.equal(sum(-2,3),1);});\n",
    );
    const haiku = config.models.find((m) => m.aliases?.includes("haiku"));
    assert.ok(haiku);
    await runtime.command({ type: "tool.select", id: "claude" });
    const roles = runtime.snapshot().agentRoles!;
    await runtime.command({
      type: "role.save",
      expectedRevision: roles.revision,
      role: {
        ...roles.assistant,
        tool: "claude",
        model: haiku.value,
        tuning: {
          effort: haiku.efforts?.find((e) => e.value === "low")?.value,
          speed: haiku.speeds?.find((s) => s.value === "default")?.value,
        },
      },
    });
    const added = await runtime.command({ type: "project.add", path: project });
    const start = await runtime.command({
      type: "conversation.start",
      toolId: "claude",
      projectId: added.projectId,
      commandId: randomUUID(),
      text: "这是隔离的本机验收项目。只在当前项目工作，不联网、不安装依赖、不委派子代理。先用原生 AskUserQuestion 提问：修复整数求和还是保留现状？我会选择修复。然后读取并用 Edit 修复 sum.mjs，使用 Write 新建 README.md 和 index.html（简洁中文求和说明页），用 Bash 运行 node --test 确认。最后用 selfme_present 登记 HTML 预览和 README 文件，并通过 selfme_handoff 结束本轮。工具名在 MCP 中可能带 mcp__selfme__ 前缀；使用实际可调用的工具，不要只在正文假装调用。",
    });
    runId = start.runId!;
    const answered = new Set<string>();
    const end = Date.now() + 300000;
    let last = "";
    for (;;) {
      const run = runtime.snapshot().runs.find((r) => r.id === runId)!;
      if (run.threadId) sessions.add(run.threadId.replace(/^claude:/, ""));
      const status = `${run.status}:${run.items.length}:${run.prompts.length}`;
      if (status !== last) {
        console.log(
          JSON.stringify({
            phase: run.status,
            activities: run.items.length,
            questions: run.prompts.map((p) => p.kind),
          }),
        );
        last = status;
      }
      for (const p of run.prompts) {
        if (answered.has(p.id)) continue;
        answered.add(p.id);
        if (p.kind === "input") {
          assert.ok(p.questions?.length);
          await runtime.command({
            type: "prompt.answer",
            runId: run.id,
            promptId: p.id,
            commandId: randomUUID(),
            answers: Object.fromEntries(
              p.questions.map((q) => [
                q.id,
                [
                  q.options.find((o) => /修复/.test(o.label))?.label ??
                    "修复整数求和",
                ],
              ]),
            ),
          });
          checks.push(
            "native AskUserQuestion answered through the existing shared UI contract",
          );
        } else if (p.kind === "command") {
          const detail = [p.command, p.detail, p.summary]
            .filter(Boolean)
            .join("\n");
          assert.ok(
            !/https?:|curl\b|\bnpm\b|\bgit\b|\brm\b|\.\.[/\\]/.test(detail),
            "Acceptance task requested an out-of-scope operation",
          );
          await runtime.command({
            type: "prompt.answer",
            runId: run.id,
            promptId: p.id,
            commandId: randomUUID(),
            decision: "accept",
          });
        } else throw new Error(`Unexpected approval: ${p.kind}`);
      }
      if (run.status === "completed") break;
      if (
        ["failed", "recoverable", "paused", "awaiting_input"].includes(
          run.status,
        ) &&
        !run.prompts.length
      )
        throw new Error(`${run.status}: ${run.error ?? run.summary}`);
      assert.ok(Date.now() < end, "Claude Code native task timed out");
      await new Promise((r) => setTimeout(r, 200));
    }
    const run = runtime.snapshot().runs.find((r) => r.id === runId)!;
    assert.equal(run.configuration?.tool, "claude");
    assert.equal(run.configuration?.requested.model, haiku.value);
    assert.ok(run.threadId?.startsWith("claude:"));
    assert.match(
      await readFile(path.join(project, "sum.mjs"), "utf8"),
      /a\s*\+\s*b/,
    );
    const output = execFileSync(process.execPath, ["--test"], {
      cwd: project,
      encoding: "utf8",
    });
    assert.match(output, /pass 1/);
    assert.ok(
      run.items.some((i) => i.type === "fileChange"),
      "Missing native file change",
    );
    assert.ok(
      run.items.some((i) => i.type === "commandExecution"),
      "Missing native Bash activity",
    );
    const preview = run.artifacts?.find((a) => a.kind === "preview");
    assert.ok(preview, "Missing SelfMe artifact registration");
    const opened = await runtime.command({
      type: "artifact.open",
      runId: run.id,
      artifactId: preview.id,
    });
    assert.equal(opened.resource?.kind, "web");
    if (opened.resource?.kind === "web")
      assert.ok((await fetch(opened.resource.url)).ok);
    checks.push(
      "native Edit / Write / Bash, verified test, SelfMe handoff and local artifact preview",
    );
    const original = runtime
      .snapshot()
      .conversations.find((c) => c.id === run.conversationId)!;
    assert.equal(original.nativeSessions?.claude, run.threadId);
    checks.push(
      "durable Claude-owned native session and captured per-work configuration",
    );
    if (process.argv.includes("--switch")) {
      await runtime.command({
        type: "tool.select",
        id: "codex",
        conversationId: original.id,
      });
      let c = runtime
        .snapshot()
        .conversations.find((c) => c.id === original.id)!;
      assert.equal(c.toolId, "codex");
      assert.equal(
        c.threadId,
        null,
        "A Claude UUID must not be passed to Codex",
      );
      await runtime.command({
        type: "tool.select",
        id: "claude",
        conversationId: original.id,
      });
      c = runtime.snapshot().conversations.find((c) => c.id === original.id)!;
      assert.equal(c.threadId, run.threadId);
      checks.push(
        "switching tools preserves the Claude session and never reuses its ID in Codex",
      );
    }
    const continued = await runtime.command({
      type: "conversation.message",
      conversationId: original.id,
      commandId: randomUUID(),
      text: "不要修改文件、不要执行命令。仅根据本对话此前已经完成的真实测试，用一句话回答刚才修复了什么，并使用 selfme_handoff finish 结束本轮。",
    });
    const followEnd = Date.now() + 120000;
    for (;;) {
      const next = runtime
        .snapshot()
        .runs.find((r) => r.id === continued.runId)!;
      assert.equal(
        next.prompts.length,
        0,
        "Resume unexpectedly asked for approval",
      );
      if (next.status === "completed") {
        assert.equal(next.threadId, run.threadId);
        assert.equal(next.configuration?.tool, "claude");
        assert.ok(next.items.some((i) => i.type === "agentMessage" && i.text));
        checks.push(
          "a later work resumes the same persisted Claude session and completes its own SelfMe handoff",
        );
        break;
      }
      assert.ok(
        !["failed", "recoverable", "awaiting_input"].includes(next.status),
        next.error ?? next.summary,
      );
      assert.ok(Date.now() < followEnd, "Native Claude resume timed out");
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  assert.deepEqual(
    await fingerprint(),
    before,
    "User's native settings changed",
  );
  console.log(
    JSON.stringify({
      claudeVersion: config.version,
      modelCount: config.models.length,
      execute,
      checks,
      globalSettingsUnchanged: true,
    }),
  );
} finally {
  await runtime.close();
  // Only remove the native sessions created by this acceptance project.
  if (sessions.size) {
    const sdk = await import("@anthropic-ai/claude-agent-sdk/core");
    for (const sessionId of sessions)
      await sdk.deleteSession(sessionId, { dir: project }).catch(() => {});
  }
  await rm(root, { recursive: true, force: true });
}
