import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { bidReviewSampleMaterials } from "../packages/contracts/src/professional-workbench-catalog.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

// Opt-in live check. Mirrors the ordinary send command after selecting the preset.
// No role mentions, explicit skill references, hard-coded answers in model input or automatic approvals.
const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-bid-preset-")),
);
const project = path.join(scratch, "sample");
const capabilityRoot = path.resolve(
  process.argv.includes("--packaged")
    ? `release/mac-${process.arch}/SelfMe.app/Contents/Resources/app.asar.unpacked/dist/capabilities`
    : "resources/capabilities",
);
const fullBid = process.argv.includes("--full");
const checkDocument = fullBid || process.argv.includes("--document");
const execute = promisify(execFile);
const store = new Store(path.join(scratch, "state.sqlite"));
const runtime = new Runtime(store, {
  capabilityRoot,
  automaticOutlines: false,
  threadOptions: {
    sandbox: checkDocument ? "workspace-write" : "read-only",
    approvalPolicy: "on-request",
    config: { model_reasoning_effort: "low" },
  },
});
const exhibits = bidReviewSampleMaterials.map(
  ({ label, path: resourcePath }) => ({
    fixture: path.join(
      capabilityRoot,
      path.relative("resources/capabilities", resourcePath),
    ),
    sample: path.join(project, label),
  }),
);
const startedRuns: string[] = [];

async function assertOriginalsUnchanged() {
  for (const { fixture, sample } of exhibits)
    assert.deepEqual(
      await readFile(sample),
      await readFile(fixture),
      path.basename(sample),
    );
}

async function observe(runId: string, label: string) {
  startedRuns.push(runId);
  const deadline = Date.now() + 10 * 60_000;
  let last = "";
  while (Date.now() < deadline) {
    const run = store.run(runId);
    const tasks = runtime.collaboration
      .list(runId)
      .filter((agent) => agent.relation !== "root");
    const progress = [
      run.status,
      ...tasks.map((a) => (a.role?.id ?? a.key) + "/" + a.status),
    ].join(" ");
    if (progress !== last) {
      console.log(label, progress);
      last = progress;
    }
    const children = store
      .runs()
      .filter(
        (child) => child.agent?.rootRunId === runId && child.id !== runId,
      );
    for (const active of [run, ...children]) {
      if (active.prompts.length || active.question) {
        const pending = active.prompts.map((prompt) => ({
          kind: prompt.kind,
          title: prompt.title,
          summary: prompt.summary,
        }));
        throw Error(
          "User input requested (no approval supplied): " +
            JSON.stringify(pending),
        );
      }
      assert.ok(
        ![
          "failed",
          "recoverable",
          "paused",
          "awaiting_input",
          "ended",
        ].includes(active.status),
        active.error || active.summary || active.status,
      );
    }
    if (run.status === "completed") {
      const messages = store
        .items(runId)
        .filter((i) => i.type === "agentMessage");
      const evidence = {
        reply: run.summary,
        lastMessage: messages.at(-1)?.text,
        tasks: tasks.map((a) => ({
          role: a.role?.id,
          state: a.status,
          summary: a.result?.summary,
        })),
        skillReads: [
          ...new Set(
            [run, ...children].flatMap(
              (r) =>
                r.capabilityUses
                  ?.filter((use) => use.available)
                  .map((use) => use.id) ?? [],
            ),
          ),
        ],
      };
      if (process.env.SELFME_REVIEW_DIR) {
        await mkdir(process.env.SELFME_REVIEW_DIR, { recursive: true });
        await writeFile(
          path.join(
            process.env.SELFME_REVIEW_DIR,
            "workbench-" + label + ".json",
          ),
          JSON.stringify(evidence, null, 2),
        );
      }
      return evidence;
    }
    await wait(650);
  }
  throw Error("Timed out waiting for preset conversation: " + label);
}

try {
  await runtime.connect("codex");
  assert.equal(
    runtime.snapshot().tool.status,
    "ready",
    runtime.snapshot().tool.error ?? "Codex unavailable",
  );
  if (fullBid) {
    await mkdir(project);
    await writeFile(
      path.join(project, "采购要求.txt"),
      [
        "虚构教学采购 T-17，最新文件 V2。仅供本地演示，无对外递交。",
        "第1条：投标稿须可编辑，包含投标函、商务响应、技术方案、培训、报价及附件清单。截止 2027-04-12 16:00。",
        "第2条：3 台课堂终端、2 场培训。现场交付日 2027-04-30。明细和投标函均须列含税人民币总价。",
        "第3条：分别说明部署、培训安排和售后响应。递交前由授权代表签署，草案的签字处保留为空。",
      ].join("\n"),
    );
    await writeFile(
      path.join(project, "投标人资料.txt"),
      [
        "演示教学设备社。授权代表为叶安。本项目报价经确认：课堂终端 1280.50 元/台，培训 750 元/场，均含税。",
        "可按 2027-04-30 交货，安排现场安装、2 场教师培训及 12 个月售后服务，报障 24 小时内响应。",
        "只采用这里的承诺。没有提供证书或已签署的文件。",
      ].join("\n"),
    );
    const { projectId } = await runtime.command({
      type: "project.add",
      path: project,
    });
    const task = await runtime.command({
      type: "conversation.start",
      projectId,
      workbenchId: "bid-preparation",
      commandId: randomUUID(),
      text: "请用项目里的采购要求和投标人资料，从头制作整套可编辑标书，保存为《教学设备投标文件.docx》。把需要补签的事项留给我。材料只有这里两份，文件保存在本目录，做好后告诉我。",
    });
    await observe(task.runId!, "full");
    const job = runtime
      .snapshot()
      .workbenchAssignments?.find(
        (a) => a.conversationId === task.conversationId && a.scope.length === 6,
      );
    assert.ok(job, "A full bid should have a six-stage commission");
    assert.deepEqual(
      job.scope.filter((id) => job.records[id]?.state !== "done"),
      [],
      "All commissioned stages need receipts",
    );
    assert.equal(job.records.pricing.quoteTotal, "5341.50");
    assert.ok(job.records.assembly.files.some((f) => f.path.endsWith(".docx")));
    const { stdout: xml } = await execute("unzip", [
      "-p",
      path.join(project, "教学设备投标文件.docx"),
      "word/document.xml",
    ]);
    const body = xml.replace(/<[^>]+>/g, "").replaceAll(",", "");
    assert.match(body, /5341\.5/);
    for (const topic of ["培训", "售后", "报价", "签"])
      assert.ok(body.includes(topic), topic);
    console.log(
      "Verified the editable Word bid, price of 5341.50 and six persisted stage receipts from two source documents.",
    );
  } else if (process.argv.includes("--custom")) {
    await mkdir(project);
    const localFile = path.join(project, "现场安排.md");
    await writeFile(
      localFile,
      "现场演示定在 5 月 19 日，地点为海棠楼 407 室。\n",
    );
    const grant = await runtime.command({
      type: "workbench.grantSampleFiles",
      paths: [localFile],
    });
    const material = {
      kind: "file" as const,
      label: path.basename(localFile),
      path: grant.selectedSampleFiles![0],
    };
    const id = randomUUID();
    const task = "请从材料里找出现场演示的日期和教室，回答一句话。";
    const instruction = "回答以「现场安排」四个字开头。";
    await runtime.command({
      type: "workbench.create",
      expectedRevision: 0,
      workbench: {
        id,
        title: "场务",
        description: "查找场务安排",
        category: null,
        materials: "",
        deliverables: "",
        exampleTask: task,
        sampleMaterials: [material],
        composition: {
          instructions: { "zh-CN": instruction, en: instruction },
          skills: [],
          experts: [],
        },
      },
    });
    const start = await runtime.command({
      type: "conversation.start",
      workbenchId: id,
      commandId: randomUUID(),
      text: task,
      sampleMaterials: [material],
    });
    const result = await observe(start.runId!, "custom");
    const reply = (result.lastMessage || result.reply || "").normalize("NFKC");
    assert.match(reply, /现场安排/);
    assert.match(reply, /5\s*月\s*19|05-19/);
    assert.match(reply, /407/);
    assert.equal(result.tasks.length, 0);
    console.log(
      "Read the selected local material in a new workbench with no assigned skills or experts.",
    );
  } else if (process.argv.includes("--sample")) {
    const start = await runtime.command({
      type: "conversation.start",
      workbenchId: "bid-preparation",
      commandId: randomUUID(),
      text: "请使用附上的采购材料，核对改过的条款、重新核算报价，并找出需要补签的附件。",
      sampleMaterials: bidReviewSampleMaterials,
    });
    const result = await observe(start.runId!, "sample");
    assert.equal(
      store.conversation(store.run(start.runId!).conversationId!).projectId,
      null,
    );
    assert.ok(result.skillReads.includes("bid-response-review"));
    const commissions =
      runtime
        .snapshot()
        .workbenchAssignments?.filter(
          (job) => job.conversationId === start.conversationId,
        ) ?? [];
    assert.ok(
      commissions.some(
        (job) =>
          job.records.review?.state === "done" && job.records.review.source,
      ),
      "A commissioned review should leave a sourced workflow record",
    );
    console.log(
      "Verified durable workflow stages:",
      commissions.map((job) => Object.keys(job.records).join(",")).join("; "),
    );
    const reply = (result.reply + (result.lastMessage ?? ""))
      .normalize("NFKC")
      .replaceAll(",", "");
    assert.ok(reply.includes("26600") && reply.includes("A2"));
    assert.match(reply, /补签|空白|未签|缺.{0,6}签/u);
    console.log(
      "Verified three selected PDF/Word exhibits with an edited prompt in a standalone conversation.",
    );
  } else {
    await mkdir(project);
    await Promise.all(
      exhibits.map(({ fixture, sample }) => copyFile(fixture, sample)),
    );
    const { projectId } = await runtime.command({
      type: "project.add",
      path: project,
    });
    if (checkDocument) await checkWord(projectId!);
    else await checkReview(projectId!);
  }
} finally {
  for (const runId of startedRuns.reverse()) {
    if (!["completed", "failed", "ended"].includes(store.run(runId).status))
      await runtime
        .command({ type: "run.end", runId, commandId: randomUUID() })
        .catch(() => {});
  }
  await runtime.close();
  await rm(scratch, { recursive: true, force: true });
}

async function checkWord(projectId: string) {
  const docName = "投标函草案.docx";
  const turn = await runtime.command({
    type: "conversation.start",
    workbenchId: "bid-preparation",
    projectId,
    commandId: randomUUID(),
    text:
      "请对照项目里的采购文件、变更通知和投标初稿，在项目根目录新建“" +
      docName +
      "”，交付一份一页的可编辑中文投标函草案。写清指定交付日和复算后的投标总价，签字、盖章处留空。这是供内部核对的草案。仅在此目录生成文件。我会自己检查打印效果，请生成后读回文档正文即可。",
  });
  const evidence = await observe(turn.runId!, "document");
  const doc = path.join(project, docName);
  const { stdout: xml } = await execute("unzip", [
    "-p",
    doc,
    "word/document.xml",
  ]);
  const text = xml.replace(/<[^>]+>/gu, "").replaceAll(",", "");
  assert.match(
    text.replace(/\s+/gu, ""),
    /(?:2027年0?3月22日|2027[-/]0?3[-/]22)/u,
  );
  assert.match(text, /26600|贰万陆仟陆佰/u);
  assert.match(text, /签[字署名]|签章/u);
  assert.ok(
    evidence.skillReads.includes("office-documents"),
    "Missing document production method receipt",
  );
  await assertOriginalsUnchanged();
  const commission = runtime
    .snapshot()
    .workbenchAssignments?.find(
      (job) => job.conversationId === turn.conversationId,
    );
  assert.ok(
    commission?.scope.length && commission.scope.length < 6,
    "Taking over a single deliverable should not require the whole bid",
  );
  assert.ok(
    Object.values(commission.records).some(
      (record) =>
        record.state === "done" &&
        record.files.some((file) => path.basename(file.path) === docName),
    ),
    "Taking over a draft must leave a receipt for the actual Word file",
  );
  if (process.env.SELFME_REVIEW_DIR)
    await copyFile(doc, path.join(process.env.SELFME_REVIEW_DIR, docName));
  console.log(
    "Verified editable Word draft, amount, date, signature fields, method receipt and intact original.",
  );
}

async function checkReview(projectId: string) {
  const start = await runtime.command({
    type: "conversation.start",
    workbenchId: "bid-preparation",
    projectId,
    commandId: randomUUID(),
    text: "项目里的《采购文件及变更通知.pdf》，变更后的现场交付日是哪天？告诉我出处即可。",
  });
  const quick = await observe(start.runId!, "date");
  const conversation = store.conversation(
    store.run(start.runId!).conversationId!,
  );
  assert.equal(conversation.workbench?.id, "bid-preparation");
  assert.deepEqual([...(conversation.expertIds ?? [])].sort(), [
    "materials",
    "verification",
  ]);
  assert.equal(
    quick.tasks.length,
    0,
    "A single date lookup should stay in the main conversation",
  );
  assert.match(
    quick.reply + (quick.lastMessage ?? ""),
    /(?:03|3)\s*[-月/]\s*22/,
  );
  const next = await runtime.command({
    type: "conversation.message",
    conversationId: conversation.id,
    commandId: randomUUID(),
    text: "我准备递交这套标书了。帮我把澄清、初稿和附件逐项对照，再独立复核一遍。把改前改后的日期、数量、报价、差额、还缺的签署和各自出处列出来，给我一句能直接替换进投标函的草稿。只在对话里交付。",
  });
  const result = await observe(next.runId!, "review");
  const reply = [result.reply, result.lastMessage]
    .filter(Boolean)
    .join("\n")
    .normalize("NFKC")
    .replaceAll(/[,，](?=\d{3}\b)/gu, "");
  for (const value of [26600, 3840])
    assert.ok(
      reply.includes(String(value)),
      "Missing reconciled amount " + value,
    );
  assert.match(reply, /A2/u);
  assert.match(reply, /缺签|未签|空白|补签|签字.{0,8}(?:缺|空)|无.{0,4}签/u);
  assert.match(reply, /BG[-‐‑–]?01|变更通知/u);
  assert.ok(
    result.skillReads.includes("bid-response-review"),
    "Missing attributable method read",
  );
  assert.ok(
    result.tasks.some(
      (a) => a.role === "verification" && a.state === "completed",
    ),
    "The request for independent review should return a real verification expert result",
  );
  assert.ok(
    result.tasks.every((a) => a.state === "completed"),
    "A delegated task was left unfinished",
  );
  await assertOriginalsUnchanged();
  console.log(
    "Verified preset membership, direct date lookup, unaddressed follow-up, method receipt, independent review and the quotation/signature corrections.",
  );
}
