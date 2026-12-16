import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

// A real native-protocol check. Never uses a user project or approves permissions.
const directory = await mkdtemp(
  path.join(os.tmpdir(), "selfme-native-questions-"),
);
const project = path.join(directory, "question-check");
const database = path.join(directory, "state.sqlite");
let runtime: Runtime | null = null;
try {
  await mkdir(project);
  await writeFile(
    path.join(project, "README.md"),
    "# Question check\n\nAn isolated, read-only teaching project example.\n",
  );
  runtime = new Runtime(new Store(database));
  await runtime.connect();
  const added = await runtime.command({ type: "project.add", path: project });
  const started = await runtime.command({
    type: "run.start",
    projectId: added.projectId!,
    commandId: randomUUID(),
    text: "只在这个隔离目录做本地检查，不联网、不发布、不修改文件。先用原生 request_user_input 提一个使用对象问题，给‘教师日常教学’和‘学员自学’两个选项。这个选择不阻碍你先读取当前目录文件清单并检查 README，所以用可用的原生非阻塞提问后继续这些只读检查；收到回答再给一段对应场景的建议。不替我作选择。不需要创建项目记忆或额外产物。",
  });
  const deadline = Date.now() + 240000;
  const answered = new Set<string>();
  let finished = false;
  while (Date.now() < deadline) {
    const run = runtime
      .snapshot()
      .runs.find((run) => run.id === started.runId)!;
    const question = run.userQuestions?.find(
      (question) => question.status === "open" && !answered.has(question.id),
    );
    if (question) {
      const text =
        question.options.find((option) => option.label.includes("学员"))
          ?.label ??
        question.options[1]?.label ??
        "面向学员自学";
      await runtime.command({
        type: "user-question.answer",
        runId: run.id,
        questionId: question.id,
        text,
        commandId: randomUUID(),
      });
      answered.add(question.id);
      console.log(
        JSON.stringify({
          phase: "answered",
          source: question.source,
          mode: question.mode,
          title: question.title,
          text,
        }),
      );
    }
    if (run.prompts.some((prompt) => prompt.kind !== "input"))
      throw new Error(
        "只读检查意外触发了工具权限请求：" +
          run.prompts
            .map((prompt) => prompt.summary ?? prompt.title)
            .join("；"),
      );
    if (run.status === "completed") {
      finished = true;
      break;
    }
    if (["failed", "paused", "recoverable"].includes(run.status))
      throw new Error(`${run.status}: ${run.error ?? run.summary}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.ok(finished, "真实问题与回答验证超时。");
  assert.ok(
    answered.size > 0,
    "CLI 没有产生结构化提问，不能把普通文字当成功。",
  );
  const run = runtime.snapshot().runs.find((run) => run.id === started.runId)!;
  const questions = run.userQuestions!.filter((question) =>
    answered.has(question.id),
  );
  assert.ok(
    questions.every(
      (question) =>
        question.status === "sent" && question.answer?.delivery === "delivered",
    ),
  );
  assert.equal(
    run.inputs.filter((input) => input.kind === "answer").length,
    answered.size,
  );
  assert.ok(
    run.items.some(
      (item) => item.type === "commandExecution" && item.exitCode === 0,
    ),
    "没有实际只读检查记录。",
  );
  await runtime.close();
  runtime = new Runtime(new Store(database));
  const restored = runtime
    .snapshot()
    .runs.find((entry) => entry.id === started.runId)!;
  assert.equal(restored.status, "completed");
  assert.equal(
    restored.userQuestions?.filter((question) => question.status === "sent")
      .length,
    answered.size,
  );
  console.log(
    JSON.stringify({
      phase: "verified",
      answered: answered.size,
      questions: questions.map((question) => ({
        mode: question.mode,
        source: question.source,
        delivery: question.answer?.delivery,
      })),
      nativeItems: run.itemCount,
      restored: true,
    }),
  );
} finally {
  await runtime?.close();
  await rm(directory, { recursive: true, force: true });
}
