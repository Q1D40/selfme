import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { activityAction } from "../apps/studio/src/conversation-activity-model.ts";
import type {
  CommandResult,
  CoreCommand,
  PendingPrompt,
  Run,
} from "../packages/contracts/src/contracts.ts";
import { diagnosticText } from "../packages/contracts/src/diagnostic-text.ts";
import { ownedToolName } from "../packages/contracts/src/tool-identity.ts";
import { isAgentToolId } from "../packages/contracts/src/ui-services.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

const tool =
  process.argv.find((value) => value.startsWith("--tool="))?.slice(7) ??
  "codex";
assert.ok(isAgentToolId(tool));
const root = await realpath(
  await mkdtemp(path.join(tmpdir(), "selfme-core-native-")),
);
const workspaceRoot = path.join(root, "workspaces");
const project = path.join(workspaceRoot, "project");
await mkdir(project, { recursive: true });
const token = randomUUID().slice(0, 12);
const report = path.join(project, "report.md");
const started = path.join(project, "checkpoint.started");
const finished = path.join(project, "checkpoint.finished");
const out = path.join(project, "verified.txt");
const input = `Status: archived\nACTIVE_HANDOFF: ${token}\nRemember only the active line.\n`;
await Promise.all([
  writeFile(path.join(project, "source.txt"), input),
  writeFile(path.join(project, "archive.txt"), "OLD_HANDOFF: retired\n"),
  writeFile(report, "# Review result\n\nToken: pending\n"),
  writeFile(
    path.join(project, "verify.mjs"),
    String.raw`import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
const source = await readFile(new URL("source.txt", import.meta.url), "utf8");
const document = await readFile(new URL("report.md", import.meta.url), "utf8");
assert.ok(document.includes(source.match(/^ACTIVE_HANDOFF: (.+)$/m)[1]));
await writeFile(new URL("verified.txt", import.meta.url), "CORE_NATIVE_VERIFIED\n");
console.log("CORE_NATIVE_VERIFIED");
`,
  ),
  writeFile(
    path.join(project, "checkpoint.mjs"),
    String.raw`import { writeFile } from "node:fs/promises";
await writeFile(new URL("checkpoint.started", import.meta.url), "started\n");
await new Promise((resolve) => setTimeout(resolve, 18000));
await writeFile(new URL("checkpoint.finished", import.meta.url), "finished\n");
`,
  ),
]);
for (const file of ["verify.mjs", "checkpoint.mjs"])
  execFileSync(process.execPath, ["--check", path.join(project, file)]);
const store = new Store(path.join(root, "state.sqlite"));
store.putPreference("agent.default", tool);
const runtime = new Runtime(store, { workspaceRoot });
const pauseOnly = process.argv.includes("--pause-only");
const developmentOnly = process.argv.includes("--development-only");
const knownCommands = new Set([
  "node verify.mjs",
  "node ./verify.mjs",
  "node checkpoint.mjs",
  "node ./checkpoint.mjs",
  "rg -n ACTIVE_HANDOFF source.txt",
  "rg -n 'ACTIVE_HANDOFF' source.txt",
  "grep -n ACTIVE_HANDOFF source.txt",
  "cat source.txt",
  "cat report.md",
  "grep -n ACTIVE_HANDOFF source.txt; cat report.md",
]);
const verifyCommand =
  tool === "kimi"
    ? "node verify.mjs"
    : `${JSON.stringify(process.execPath)} verify.mjs`;
const checkpointCommand =
  tool === "kimi"
    ? "node checkpoint.mjs"
    : `${JSON.stringify(process.execPath)} checkpoint.mjs`;
for (const file of ["verify.mjs", "checkpoint.mjs"]) {
  knownCommands.add(`${process.execPath} ${file}`);
  knownCommands.add(`${JSON.stringify(process.execPath)} ${file}`);
}
for (const command of [...knownCommands]) {
  knownCommands.add(`cd ${JSON.stringify(project)} && ${command}`);
  // Some native tools prepend an unquoted cd to the same fixture directory.
  // Match only a literal, shell-safe path and an already approved command.
  if (/^\/[a-zA-Z0-9_./-]+$/.test(project)) {
    knownCommands.add(`cd ${project} && ${command}`);
    knownCommands.add(`cd '${project}' && ${command}`);
  }
}
const approvalKinds = new Set([
  "selfme_project_state",
  "selfme_context_read",
  "selfme_context_history",
  "selfme_context_source",
  "selfme_handoff",
  "selfme_present",
]);
const observed = new Set<string>();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function log(stage: string, details: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ tool, stage, ...details }));
}

async function accepted(result: CommandResult) {
  if (!result.workspaceTrust) return result;
  assert.equal(result.workspaceTrust.cwd, project);
  assert.deepEqual(result.workspaceTrust.directories, [project]);
  return runtime.command({
    type: "workspace.trust.respond",
    requestId: result.workspaceTrust.id,
    accept: true,
  });
}

function belongsToReport(target: string) {
  try {
    return realpathSync(path.resolve(project, target)) === report;
  } catch {
    return false;
  }
}

function argumentsOf(prompt: PendingPrompt): Record<string, unknown> {
  try {
    const payload = JSON.parse(
      prompt.detail.slice(prompt.detail.indexOf("{")).trim(),
    );
    return payload.rawInput ?? payload.input ?? payload.arguments ?? payload;
  } catch {
    return {};
  }
}

function approvedFixtureAction(prompt: PendingPrompt) {
  const name = ownedToolName(prompt.operation?.name);
  if (prompt.cwd) {
    try {
      if (realpathSync(prompt.cwd) !== project) return false;
    } catch {
      return false;
    }
  }
  const input = argumentsOf(prompt);
  if (prompt.operation?.kind === "tool" && name && approvalKinds.has(name))
    return true;
  const operation = prompt.operation?.name ?? "";
  if (
    (!prompt.operation && prompt.kind === "command") ||
    prompt.operation?.kind === "command" ||
    /^(bash|run_command|exec_command|execute)(\b|$)/i.test(operation)
  ) {
    const described = /^Execute `([^`]+)`$/i.exec(operation)?.[1];
    const commands = [
      prompt.command,
      input.command,
      input.cmd,
      input.CommandLine,
      described,
    ].filter(
      (value): value is string => typeof value === "string" && !!value.trim(),
    );
    if (
      !commands.length &&
      prompt.source === "Kimi Code" &&
      /^bash$/i.test(operation) &&
      Array.isArray(input.content)
    ) {
      const prefix = "Requesting approval to Running: ";
      const preview = input.content
        .map((entry) => entry?.content?.text)
        .find((value) => typeof value === "string" && value.startsWith(prefix));
      if (typeof preview === "string")
        commands.push(preview.slice(prefix.length).trim());
    }
    return (
      commands.length > 0 &&
      commands.every((value) => knownCommands.has(value.trim()))
    );
  }
  const described = /^(?:Edit|Write) `([^`]+)`$/i.exec(operation)?.[1];
  const targets = [
    input.file_path,
    input.filePath,
    input.path,
    input.TargetFile,
    input.FilePath,
    input.target_file,
    described,
    ...(prompt.operation?.targets ?? []),
  ].filter(
    (value): value is string => typeof value === "string" && !!value.trim(),
  );
  return (
    (prompt.kind === "file" ||
      prompt.operation?.kind === "file" ||
      /^(edit|write|replace)(\b|_|$)/i.test(operation)) &&
    targets.length > 0 &&
    targets.every(belongsToReport)
  );
}

async function awaitRun(
  id: string,
  stop: (run: Run) => Promise<boolean> | boolean,
  ms = 180000,
) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const run = store.run(id);
    if (await stop(run)) return run;
    for (const prompt of run.prompts) {
      if (observed.has(prompt.id)) continue;
      const once = prompt.choices?.find((choice) => choice.kind === "once");
      if (!once || !approvedFixtureAction(prompt)) {
        if (process.argv.includes("--diagnostics"))
          log("unverified-approval", {
            once: !!once,
            kind: prompt.operation?.kind ?? prompt.kind,
            tool: diagnosticText(prompt.operation?.name ?? "")
              .replaceAll(project, ".")
              .slice(0, 140),
            detail: diagnosticText(prompt.detail)
              .replaceAll(project, ".")
              .slice(0, 1200),
          });
        throw Error(
          `Fixture did not authorize ${prompt.operation?.kind ?? prompt.kind} / ${prompt.operation?.name ?? "unstructured"} / ${prompt.command && knownCommands.has(prompt.command.trim()) ? "known command" : "unverified target"}`,
        );
      }
      observed.add(prompt.id);
      assert.ok(observed.size <= 20, "Unexpected approval loop");
      await runtime.command({
        type: "prompt.answer",
        runId: id,
        promptId: prompt.id,
        commandId: randomUUID(),
        decisionKey: once.key,
      });
    }
    if (
      [
        "failed",
        "recoverable",
        "paused",
        "awaiting_input",
        "completed",
      ].includes(run.status) &&
      !run.prompts.length
    )
      throw Error(
        `Unexpected terminal status: ${run.status}${run.error ? " · " + diagnosticText(run.error).slice(0, 320) : ""}`,
      );
    await wait(100);
  }
  throw Error(
    "Isolated fixture did not reach the expected state within the timeout.",
  );
}

const startConversation = async (projectId: string, text: string) => {
  const result = await accepted(
    await runtime.command({
      type: "conversation.start",
      toolId: tool,
      projectId,
      commandId: randomUUID(),
      text,
    }),
  );
  assert.ok(result.runId && result.conversationId);
  return { runId: result.runId, conversationId: result.conversationId };
};

function activityFor(runId: string) {
  return store.items(runId, true).map((item) => {
    const details = JSON.parse(item.details);
    const output =
      details.aggregatedOutput ?? details.output ?? details.stderr ?? item.text;
    return {
      type: item.type,
      status: item.status,
      exitCode: item.exitCode,
      ...(process.argv.includes("--diagnostics") && item.type === "mcpToolCall"
        ? {
            tool: diagnosticText(String(details.tool ?? ""))
              .replaceAll(project, ".")
              .slice(0, 96),
            kind: details.native?.kind,
            keys: Object.keys(details.native?.rawInput ?? {}),
            fields: Object.keys(details.native ?? {}),
            inputKeys: Object.keys(details.arguments ?? {}),
          }
        : {}),
      command: item.command?.replaceAll(project, ".").slice(0, 220),
      ...(item.type === "commandExecution" &&
      item.status === "failed" &&
      typeof output === "string"
        ? {
            diagnostic: output.replaceAll(project, ".").slice(0, 420),
            cwdMatches: item.cwd === project,
          }
        : {}),
    };
  });
}

async function stopOwnedRun(runId?: string) {
  if (
    runId &&
    ["starting", "running", "pausing", "awaiting_input"].includes(
      store.run(runId).status,
    )
  )
    await runtime
      .command({ type: "run.pause", runId, commandId: randomUUID() })
      .catch(() => {});
}

try {
  await runtime.connect(tool);
  const added = await runtime.command({ type: "project.add", path: project });
  assert.ok(added.projectId);
  const base =
    "This is an isolated SelfMe integration check. Work only in the current temporary folder. Do not access a network, external file, credentials, or publish. Do not install dependencies. ";
  if (!pauseOnly) {
    let runId: string | undefined;
    try {
      const run = await startConversation(
        added.projectId,
        base +
          "Read source.txt and locate its ACTIVE_HANDOFF line using a native read or search tool. Edit only report.md, replacing 'Token: pending' with 'Token: ' and the exact value from that line. Run exactly `" +
          verifyCommand +
          "` using your native command tool; the check must actually print CORE_NATIVE_VERIFIED. Leave its generated verified.txt in place for independent verification. Do not clean up any files. Use the available SelfMe tool selfme_present (sometimes prefixed mcp__selfme__) with items [{kind:'file',path:'report.md',title:'Review result'}] to register the actual file. Then report the observed test result and end this turn.",
      );
      runId = run.runId;
      const saved = await awaitRun(
        run.runId,
        (value) => value.status === "completed",
      );
      assert.equal(
        await readFile(report, "utf8"),
        `# Review result\n\nToken: ${token}\n`,
      );
      assert.equal(
        await readFile(path.join(project, "source.txt"), "utf8"),
        input,
      );
      assert.equal(await readFile(out, "utf8"), "CORE_NATIVE_VERIFIED\n");
      const items = store.items(run.runId, true);
      const runKinds = [...new Set(items.map((item) => item.type))];
      // Some CLIs display the outer shell (e.g. /bin/zsh -c '...').
      // This checks recorded evidence only, never a pending approval.
      const verification = items.find((item) => {
        const action = activityAction(item);
        return (
          action.status === "completed" &&
          /(?:^|[/\\\s'"])node(?:\.exe)?["']?\s+["']?(?:\.[/\\])?verify\.mjs(?:$|[\s'"])/im.test(
            action.command,
          )
        );
      });
      assert.ok(verification, "Missing visible verification command");
      log("file-and-command-passed", {
        evidence: runKinds,
        verification: verification.type,
      });
      const artifact = saved.artifacts?.find(
        (item) =>
          item.kind === "file" && item.path && belongsToReport(item.path),
      );
      assert.ok(artifact, "Missing file registration");
      const opened = await runtime.command({
        type: "artifact.open",
        runId: run.runId,
        artifactId: artifact.id,
      });
      assert.ok(opened.resource, "Registered artifact could not be opened");
      assert.ok(
        runtime.snapshot().conversationCompletions?.[run.conversationId],
      );
      log("development-passed", {
        evidence: runKinds,
        openedKind: opened.resource.kind,
      });
    } catch (error) {
      log("development-failed", {
        issue: (error as Error).message,
        evidence: runId && activityFor(runId),
      });
      process.exitCode = 1;
      await stopOwnedRun(runId);
    }
  }
  if (!developmentOnly) {
    let runId: string | undefined;
    try {
      const initial = await startConversation(
        added.projectId,
        base +
          "Run `" +
          checkpointCommand +
          "` once, immediately, without inspecting or editing the script. This is a timed owned fixture. If the command is interrupted and I send a follow-up, use the follow-up instruction.",
      );
      runId = initial.runId;
      const interrupted = await awaitRun(
        initial.runId,
        async (run) =>
          run.status === "running" &&
          (await readFile(started, "utf8").catch(() => "")) === "started\n",
      );
      log("checkpoint-running");
      await runtime.command({
        type: "run.pause",
        runId: initial.runId,
        commandId: randomUUID(),
      });
      await awaitRun(initial.runId, (run) => run.status === "paused", 30000);
      assert.equal(await readFile(finished, "utf8").catch(() => ""), "");
      log("paused-during-command");
      const answer = await accepted(
        await runtime.command({
          type: "conversation.message",
          conversationId: initial.conversationId,
          text: "The checkpoint command was paused. Do not rerun any command and do not use tools. Reply exactly CHECKPOINT_RESUMED.",
          commandId: randomUUID(),
        } satisfies CoreCommand),
      );
      assert.ok(answer.runId);
      runId = answer.runId;
      const resumed = await awaitRun(
        answer.runId,
        (run) => run.status === "completed",
      );
      assert.equal(resumed.conversationId, initial.conversationId);
      assert.equal(resumed.threadId, interrupted.threadId);
      assert.ok(
        store
          .items(resumed.id, true)
          .some(
            (item) =>
              item.type === "agentMessage" &&
              item.text.includes("CHECKPOINT_RESUMED"),
          ),
      );
      log("pause-resume-passed");
    } catch (error) {
      log("pause-resume-failed", {
        issue: (error as Error).message,
        evidence: runId && activityFor(runId),
      });
      process.exitCode = 1;
      await stopOwnedRun(runId);
    }
  }
} finally {
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
