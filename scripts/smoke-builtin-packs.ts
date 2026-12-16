import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  realpath,
  readFile,
  writeFile,
  rm,
  cp,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

// Real native task in a disposable workspace. No deployment, accounts or installs.
const directory = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-packs-native-")),
);
const project = path.join(directory, "analysis"),
  started = Date.now();
const capabilityRoot = process.argv.includes("--packaged")
  ? path.resolve(
      `release/mac-${process.arch}/SelfMe.app/Contents/Resources/app.asar.unpacked/dist/capabilities`,
    )
  : path.resolve("resources/capabilities");
const runtime = new Runtime(
  new Store(path.join(directory, "data/selfme.sqlite")),
  {
    capabilityRoot,
    threadOptions: { sandbox: "workspace-write", approvalPolicy: "on-request" },
  },
);
const execute = promisify(execFile);
let passed = false;
try {
  await mkdir(project);
  const source = await readFile(
    path.join(capabilityRoot, "plugins/data-analysis/assets/orders.csv"),
  );
  await writeFile(path.join(project, "orders.csv"), source);
  await runtime.connect();
  const created = await runtime.command({ type: "project.add", path: project });
  const accepted = await runtime.command({
    type: "run.start",
    projectId: created.projectId!,
    commandId: randomUUID(),
    text:
      "请完成一次真实的数据整理与正式报告交付，只操作当前隔离项目，不联网、不安装依赖、不启动服务、不发布。先通过 selfme_capability_read 读取本次 SelfMe 的 data-cleaning 和 office-documents 方法，并按需读取其中声明的指南、表格脚本与文档渲染脚本，使用返回的实际来源路径。原生已有工具仍可正常使用。\n" +
      "orders.csv 为来源，请保持原文件字节不变。按订单号处理完全重复的订单，同键但内容不同要报告冲突；订单号和客户号保留字符串与前导零，备注中的逗号和换行保持原值。清理后输出 cleaned.csv。成交额口径只计 status=paid 的订单，退款和待支付另列；金额按分计算，空金额保持未知。\n" +
      "analysis.json 使用字段 sourceRows、uniqueOrders、paidOrders、paidTotal、paidAverage、refundedOrders、missingAmountOrders；金额用两位小数字符串，其余用数量。再制作中文 report.docx，包含口径、结果表和数据质量说明，保留可编辑结构。可使用本机已安装的 python-docx。本阶段只负责生成文件，不打开或渲染文档，不调用 LibreOffice、Poppler 或字体工具；独立测试驱动会在任务结束后执行渲染与页面验收。\n" +
      "最后自行重新读取导出文件并检查，再在当前对话交付。不要替原始数据创建新含义，不补充其它产品功能，也不要改动插件资源或本机 CLI 配置。",
  });
  let prior = "";
  while (Date.now() - started < 10 * 60000) {
    const run = runtime.snapshot().runs.find((r) => r.id === accepted.runId)!;
    const progress = JSON.stringify({
      status: run.status,
      activity: run.activity.label,
      methods: run.capabilityUses?.map((m) => m.id),
    });
    if (progress !== prior) {
      prior = progress;
      console.log(
        JSON.stringify({
          phase: "native-progress",
          elapsedMs: Date.now() - started,
          ...JSON.parse(progress),
        }),
      );
    }
    if (run.prompts.length || run.question) {
      console.log(
        JSON.stringify({
          phase: "native-needs-person",
          requests: run.prompts.map((p) => ({
            kind: p.kind,
            title: p.title,
            summary: p.summary,
          })),
          question: !!run.question,
        }),
      );
      throw Error(
        "A native permission or question needs a person; no answer was supplied automatically.",
      );
    }
    if (
      ["failed", "recoverable", "paused", "awaiting_input"].includes(run.status)
    )
      throw Error(run.error || run.summary || run.status);
    if (run.status === "completed") {
      assert.deepEqual(
        await readFile(path.join(project, "orders.csv")),
        source,
      );
      const result = JSON.parse(
        await readFile(path.join(project, "analysis.json"), "utf8"),
      );
      assert.deepEqual(result, {
        sourceRows: 6,
        uniqueOrders: 5,
        paidOrders: 2,
        paidTotal: "200.50",
        paidAverage: "100.25",
        refundedOrders: 1,
        missingAmountOrders: 1,
      });
      const profile = await execute(process.execPath, [
        path.join(
          capabilityRoot,
          "plugins/data-analysis/scripts/table_profile.mjs",
        ),
        path.join(project, "cleaned.csv"),
      ]);
      assert.equal(JSON.parse(profile.stdout).records, 5);
      assert.equal(JSON.parse(profile.stdout).columns[0].numericCandidates, 0);
      const { parseDelimited } = await import(
        pathToFileURL(
          path.join(
            capabilityRoot,
            "plugins/data-analysis/scripts/table_profile.mjs",
          ),
        ).href
      );
      const originalRows: string[][] = parseDelimited(source.toString("utf8")),
        cleanedRows: string[][] = parseDelimited(
          await readFile(path.join(project, "cleaned.csv"), "utf8"),
        );
      assert.deepEqual(cleanedRows[0], originalRows[0]);
      const expectedRows = [
        ...new Map(originalRows.slice(1).map((r) => [r[0], r])).values(),
      ];
      const byId = (a: string[], b: string[]) => a[0].localeCompare(b[0]);
      assert.deepEqual(
        cleanedRows.slice(1).sort(byId),
        expectedRows.sort(byId),
      );
      const renderedOutput = await execute(
        process.env.SELFME_TEST_PYTHON ?? "python3",
        [
          path.join(
            capabilityRoot,
            "plugins/documents/scripts/render_document.py",
          ),
          path.join(project, "report.docx"),
          "--output",
          path.join(project, "pages"),
        ],
        { cwd: project, timeout: 120000 },
      );
      assert.equal(JSON.parse(renderedOutput.stdout).complete, true);
      const rendered = JSON.parse(
        await readFile(path.join(project, "pages/rendering.json"), "utf8"),
      );
      assert.equal(rendered.complete, true);
      assert.ok(rendered.renderedPages > 0);
      assert.ok(
        (await readFile(path.join(project, "report.docx"))).length > 1000,
      );
      const uses = run.capabilityUses?.map((m) => m.id) ?? [];
      assert.ok(uses.includes("data-cleaning"), JSON.stringify(uses));
      assert.ok(uses.includes("office-documents"), JSON.stringify(uses));
      if (process.env.SELFME_REVIEW_DIR) {
        await mkdir(process.env.SELFME_REVIEW_DIR, { recursive: true });
        for (const name of ["analysis.json", "report.docx", "pages"])
          await cp(
            path.join(project, name),
            path.join(process.env.SELFME_REVIEW_DIR, name),
            { recursive: true },
          );
      }
      passed = true;
      console.log(
        JSON.stringify({
          phase: "native-passed",
          selectedCLI: run.toolId,
          elapsedMs: Date.now() - started,
          methods: uses,
          dataVerifiedIndependently: true,
          renderedPages: rendered.renderedPages,
          sourceUnchanged: true,
          rendering: "independent-test-driver",
          userPrompts: 0,
        }),
      );
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.ok(passed, "Native package exercise exceeded ten minutes.");
} finally {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
}
