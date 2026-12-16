import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  builtinWorkbenches,
  manualExampleUrl,
  type BuiltinWorkbenchDefinition,
} from "../packages/contracts/src/professional-workbench-catalog.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { referenceToken } from "../packages/contracts/src/composer-references.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";

// A real workbench conversation using fictional inputs and a separate database.
// An explicit output directory keeps the generated project for an independent handover run.
const destination = process.env.SELFME_REVIEW_DIR;
const requestedTool =
  process.argv.find((arg) => arg.startsWith("--cli="))?.slice(6) ?? "codex";
const toolId = AGENT_TOOL_IDS.find((id) => id === requestedTool);
if (!toolId) throw Error("Choose a supported conversation CLI.");
const temp = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-delivery-")),
);
const project = destination
  ? path.resolve(destination)
  : path.join(temp, "project");
const research = process.argv.includes("--research");
const presentation = process.argv.includes("--presentation");
const manual = process.argv.includes("--manual");
const bid = process.argv.includes("--bid");
const compiled = process.argv.includes("--function");
const skillOnly = compiled && process.argv.includes("--skill-only");
const localAnalysis = compiled && process.argv.includes("--local-tool");
const fixtureTools = new Set([
  "selfme_release_analysis (selfme)",
  "selfme_capabilities (selfme)",
  "selfme_capability_read (selfme)",
]);
const rebuild = compiled || process.argv.includes("--rebuild");
const inspectOnly = rebuild && process.argv.includes("--inspect-only");
const preset: BuiltinWorkbenchDefinition = builtinWorkbenches.find(
  (w) =>
    w.id ===
    (rebuild
      ? "rea"
      : bid
        ? "bid-preparation"
        : presentation
          ? "presentation-design"
          : manual
            ? "product-documentation"
            : "agent-development"),
)!;
const store = new Store(path.join(temp, "state.sqlite"));
const runtime = new Runtime(store, {
  automaticOutlines: false,
  capabilityRoot: path.resolve("resources/capabilities"),
  threadOptions: {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    ...(toolId === "codex" && { config: { model_reasoning_effort: "low" } }),
  },
});
let runId: string | undefined;
try {
  await mkdir(project, { recursive: true });
  if ((await readdir(project)).length)
    throw Error("Choose an empty project directory for the delivery run.");
  if (compiled) {
    const source = path.join(temp, "fixture.c");
    await writeFile(
      source,
      "int ticket_total(int n){return n>0 ? n*7+3 : 0;} int main(void){return ticket_total(2);}",
    );
    await promisify(execFile)("cc", [
      "-O0",
      source,
      "-o",
      path.join(project, "ticket"),
    ]);
    await rm(source);
  } else if (research) {
    await writeFile(
      path.join(project, "试行办法.txt"),
      "霁云馆借阅办法（试行版，4月1日起）：凭证可借两册，借期十四天。",
      { flag: "wx" },
    );
    await writeFile(
      path.join(project, "正式通知.txt"),
      "霁云馆正式通知（5月1日起，代替试行版第1条）：凭证改为可借三册。未变更的借期沿用原办法。两份材料均未规定续借次数。",
      { flag: "wx" },
    );
  } else {
    for (const file of preset.sampleMaterials ?? [])
      await copyFile(
        path.resolve(file.path),
        path.join(project, file.label),
        constants.COPYFILE_EXCL,
      );
  }
  const skill = {
    kind: "skill" as const,
    id: "release-behavior-analysis",
    label: "软件行为分析与比对",
  };
  const prefix = skillOnly ? referenceToken(skill) : "";
  const text = compiled
    ? prefix +
      "请核对本目录自有计价程序 ticket 的 ticket_total 函数。我们要交接它的计价规则，正数和零各怎么算？请保留原件和实际反编译的出处，我要能打开核对。仅静态检查这个程序。"
    : research
      ? "开发一个可独立使用的资料研究助手，供读者用自然语言查阅本目录两份馆务资料。材料有矛盾或未规定时给出可查的出处和审慎结论，让我能追问。交付命令行入口和独立复测。"
      : inspectOnly
        ? "单独核对 Leafnote 发布包里包含哪个入口与脚本。请用工作台查验原件并记录能核对的发现，直接回答这一个问题。"
        : preset.exampleTask["zh-CN"];
  await runtime.connect(toolId);
  const state = runtime.snapshot();
  const connection = state.tools?.[toolId] ?? state.tool;
  assert.equal(
    connection.status,
    "ready",
    connection.error ?? toolId + " is unavailable.",
  );
  const { projectId } = await runtime.command({
    type: "project.add",
    path: project,
  });
  const start = await runtime.command({
    type: "conversation.start",
    projectId,
    toolId,
    ...(!skillOnly && { workbenchId: preset.id }),
    ...(skillOnly && {
      references: [{ start: 0, end: prefix.length, source: skill }],
    }),
    ...(((rebuild && !compiled) || presentation) && {
      sampleMaterials: [...(preset.sampleMaterials ?? [])],
    }),
    commandId: randomUUID(),
    text:
      text +
      (localAnalysis
        ? " 原件路径已知，为 ticket。请直接用当前对话里的 selfme_release_analysis 查函数、读取伪代码，并将原始 JSON 存入本项目便于复核。"
        : "") +
      (presentation
        ? " 按随附的数据和标准完成整套汇报。使用本机现有制稿与渲染工具，所有输出放在当前测试目录，材料留在本机。按真实文件核验，注明每页时长，不需要联系外部或额外确认。"
        : manual
          ? " 本次只写一份手册。直接用消息里的官方网址作为核验入口，所有输出保存在当前测试目录。"
          : compiled
            ? ""
            : rebuild
              ? " 使用本目录的自有离线测试应用与虚构笔记。工作只在当前项目内进行。"
              : bid
                ? " 使用本目录的虚构材料，不递交。"
                : " 成品用本机已配置的 Codex CLI 取得实际模型推理，请使用现有默认 CLI 推理配置处理虚构材料。业务工具只操作本地虚构资料，勿读取凭据。交付一个可重开的本地入口，并在 README 写清怎样换输入、确认交付结果。"),
  });
  runId = start.runId!;
  let last = "";
  const deadline = Date.now() + 28 * 60_000;
  while (Date.now() < deadline) {
    const run = store.run(runId);
    const job = runtime
      .snapshot()
      .workbenchAssignments?.find(
        (j) => j.conversationId === start.conversationId,
      );
    const status =
      run.status +
      " " +
      (job?.scope
        .map((s) => s + "/" + (job.records[s]?.state ?? "-"))
        .join(" ") ?? "");
    if (last !== status) {
      console.log(status);
      last = status;
    }
    if (run.prompts.length || run.question) {
      const testAnalysisApproval = run.prompts.every(
        (p) =>
          p.releaseSetup === "rea" ||
          (localAnalysis &&
            p.kind === "command" &&
            fixtureTools.has(p.summary ?? "")),
      );
      if (compiled && !run.question && testAnalysisApproval) {
        for (const p of run.prompts) {
          const once = p.choices?.find((choice) => choice.kind === "once");
          if (p.choices && !once)
            throw Error(
              "A one-time approval is required for the delivery fixture.",
            );
          await runtime.command({
            type: "prompt.answer",
            runId,
            promptId: p.id,
            ...(once ? { decisionKey: once.key } : { decision: "accept" }),
            commandId: randomUUID(),
          });
        }
        continue;
      }
      if (destination)
        await writeFile(
          path.join(temp, "delivery-result.json"),
          JSON.stringify(
            {
              assignment: job,
              stoppedFor: run.prompts.map((p) => ({
                kind: p.kind,
                summary: p.summary,
              })),
              question: Boolean(run.question),
            },
            null,
            2,
          ),
        );
      throw Error(
        "The development CLI requested user input: " +
          run.prompts.map((p) => p.kind).join(",") +
          (run.question ? " question" : ""),
      );
    }
    if (!["starting", "running"].includes(run.status)) {
      if (destination)
        await writeFile(
          path.join(temp, "delivery-result.json"),
          JSON.stringify(
            { assignment: job, summary: run.summary ?? run.error },
            null,
            2,
          ),
        );
      console.log("Generated project", project, "receipt", temp);
      assert.equal(
        run.status,
        "completed",
        run.error ?? run.summary ?? run.status,
      );
      if (compiled) {
        const { verifyReleaseInspection, functionEvidence, releaseReceipt } =
          await import("../packages/engine/src/reconstruction-evidence.ts");
        const { readFile } = await import("node:fs/promises");
        const files = await readdir(project);
        let verified = false;
        for (const file of files.filter((file) => file.endsWith(".json"))) {
          const raw = releaseReceipt.safeParse(
            JSON.parse(await readFile(path.join(project, file), "utf8")),
          );
          const fn = raw.success && functionEvidence(raw.data);
          if (!fn || !/ticket_total|0x[\da-f]+/i.test(fn.procedure)) continue;
          await verifyReleaseInspection(
            project,
            [file, "ticket"],
            fn.code
              .trim()
              .split("\n")
              .find((line) => /\S/.test(line))!,
            true,
            fn.procedure,
            true,
          );
          console.log(
            "Verified original",
            raw.success && raw.data.provider.name,
            fn.procedure,
            file,
          );
          verified = true;
          break;
        }
        assert.ok(
          verified,
          "Expected a real REA pseudocode report matched to the original file.",
        );
        if (skillOnly) {
          assert.ok(!job);
          break;
        }
        assert.ok(
          job?.records.inspect?.functions?.length,
          "The workbench must retain the actual function source.",
        );
      }
      assert.ok(
        job?.scope.length,
        "Work was not commissioned through the preset",
      );
      for (const step of job.scope)
        console.log(
          step,
          job.records[step]?.state,
          job.records[step]?.verificationError ?? "",
        );
      assert.ok(
        job.scope.every((id) => job.records[id]?.state === "done"),
        "Incomplete workbench assignment",
      );
      assert.ok(
        job.scope.includes(
          rebuild
            ? inspectOnly || compiled
              ? "inspect"
              : "compare"
            : bid
              ? "assembly"
              : presentation
                ? "handoff"
                : manual
                  ? "walkthrough"
                  : "evaluate",
        ),
      );
      if (presentation) {
        const proof = job.records.handoff.presentation;
        assert.ok(proof?.previewPdf && proof.chartEdit && proof.rendered >= 4);
        assert.ok(proof.slides.every((slide) => slide.notes.trim()));
        assert.equal(proof.rendered, proof.slides.length);
      }
      if (manual) {
        const proof = job.records.walkthrough.manual;
        assert.ok(proof?.web && proof.steps.length >= 3);
        assert.equal(proof.entry, manualExampleUrl);
        assert.ok(
          proof.steps.every(
            (step) => step.outcomes.length > 0 && step.pictureDigest,
          ),
        );
        assert.ok(!job.scope.includes("update"));
      }
      if (!bid && !rebuild && !presentation && !manual)
        assert.ok(Object.values(job.records).some((r) => r.evaluation?.passed));
      break;
    }
    await wait(900);
  }
  assert.ok(
    runId && store.run(runId).status === "completed",
    "Delivery timed out",
  );
} finally {
  if (
    runId &&
    !["completed", "ended", "failed"].includes(store.run(runId).status)
  )
    await runtime
      .command({ type: "run.end", runId, commandId: randomUUID() })
      .catch(() => {});
  await runtime.close();
  if (!destination) await rm(temp, { recursive: true, force: true });
  else {
    console.log("Isolated run receipt directory", temp);
  }
}
