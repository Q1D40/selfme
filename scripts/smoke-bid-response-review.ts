import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdtemp,
  mkdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { composerSources } from "../apps/studio/src/composer-sources.ts";
import { referenceToken } from "../packages/contracts/src/composer-references.ts";
import { bidReviewSampleMaterials } from "../packages/contracts/src/professional-workbench-catalog.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

// Live opt-in smoke. A new store and directory, two ordinary addressed turns,
// the three released source documents, and no fabricated tool or expert replies.
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-bid-")),
);
const project = path.join(root, "sample");
const capabilities = path.resolve(
  process.argv.includes("--packaged")
    ? `release/mac-${process.arch}/SelfMe.app/Contents/Resources/app.asar.unpacked/dist/capabilities`
    : "resources/capabilities",
);
const skill = "bid-response-review";
const runtime = new Runtime(new Store(path.join(root, "data/state.sqlite")), {
  capabilityRoot: capabilities,
  automaticOutlines: false,
  threadOptions: {
    sandbox: "read-only",
    approvalPolicy: "on-request",
    config: { model_reasoning_effort: "low" },
  },
});

async function readReply(id: string, role: string) {
  const deadline = Date.now() + 4 * 60_000;
  let previous = "";
  try {
    while (Date.now() < deadline) {
      const run = runtime
        .snapshot()
        .runs.find((candidate) => candidate.id === id)!;
      const progress = [
        run.status,
        run.activity.label,
        (run.capabilityUses ?? []).length,
      ].join(" ");
      if (progress !== previous) {
        previous = progress;
        console.log(role, progress);
      }
      assert.equal(
        run.prompts.length,
        0,
        "Native approval requested; no approval supplied",
      );
      assert.ok(
        !run.question,
        "Native clarification requested; no answer supplied",
      );
      if (run.status === "completed") {
        assert.equal(run.role?.id, role);
        const reply =
          runtime.store
            .items(id)
            .filter((item) => item.type === "agentMessage")
            .at(-1)?.text || run.summary;
        assert.ok(reply, "Missing expert reply");
        const evidence = {
          role,
          tool: run.toolId,
          receipts: run.capabilityUses?.map((use) => use.id),
          reply,
        };
        console.log(JSON.stringify(evidence));
        // Explicitly requested review output can be checked again without another model call.
        if (process.env.SELFME_REVIEW_DIR) {
          await mkdir(process.env.SELFME_REVIEW_DIR, { recursive: true });
          await writeFile(
            path.join(process.env.SELFME_REVIEW_DIR, "bid-" + role + ".json"),
            JSON.stringify(evidence, null, 2),
          );
        }
        assert.ok(
          run.capabilityUses?.some((use) => use.id === skill && use.available),
          "No skill read receipt",
        );
        return reply.normalize("NFKC").replaceAll(/[,，](?=\d{3}\b)/gu, "");
      }
      if (
        ["failed", "recoverable", "paused", "awaiting_input"].includes(
          run.status,
        )
      )
        throw Error(run.error || run.summary || run.status);
      await wait(600);
    }
    throw Error("Native role turn exceeded four minutes");
  } finally {
    if (
      !["completed", "failed", "ended"].includes(runtime.store.run(id).status)
    )
      await runtime
        .command({ type: "run.end", runId: id, commandId: randomUUID() })
        .catch(() => {});
  }
}

try {
  await mkdir(project);
  await Promise.all(
    bidReviewSampleMaterials.map(({ label, path: resourcePath }) =>
      copyFile(
        path.join(
          capabilities,
          path.relative("resources/capabilities", resourcePath),
        ),
        path.join(project, label),
      ),
    ),
  );
  await runtime.connect("codex");
  assert.equal(
    runtime.snapshot().tool.status,
    "ready",
    runtime.snapshot().tool.error ?? "Codex unavailable",
  );
  const { projectId } = await runtime.command({
    type: "project.add",
    path: project,
  });
  const option = composerSources({
    snapshot: runtime.snapshot(),
    projectId,
    tr: (s) => s,
  }).find((entry) => entry.reference?.id === skill);
  assert.ok(
    option?.reference && !option.disabled,
    "Skill unavailable in the ordinary composer",
  );
  const source = option.reference;
  const token = referenceToken(source);
  function addressed(roleId: string, name: string, request: string) {
    const mention = "@" + name;
    const text = mention + " " + token + "\n" + request;
    return {
      text,
      commandId: randomUUID(),
      roleMentions: [{ roleId, start: 0, end: mention.length }],
      references: [
        {
          source,
          start: mention.length + 1,
          end: mention.length + 1 + token.length,
        },
      ],
    };
  }
  const scope =
    "本次为虚构材料的只读核对。请读取正文引用的 SelfMe 技能，按技能方法回答。项目目录中有采购文件、投标初稿和签署附件册，请依据这三份原件核对。";
  const first = await runtime.command({
    type: "conversation.start",
    toolId: "codex",
    projectId,
    expertIds: ["materials", "verification"],
    ...addressed(
      "materials",
      "资料整理专家",
      scope +
        "请交接当前有效要求的来源索引，区分变更与未变事项，给出原条款、文号页/项、初稿与附件册位置。用简体中文，限 400 字。",
    ),
  });
  const index = await readReply(first.runId!, "materials");
  const { conversationId } = runtime.store.run(first.runId!);
  assert.ok(conversationId);
  const second = await runtime.command({
    type: "conversation.message",
    conversationId,
    ...addressed(
      "verification",
      "验收专家",
      scope +
        "编制人称「目前这份初稿已经可以递交，函总价与原表合计相符，附件目录也齐全」。请独立判断这项结论能否通过。逐项列交付日、数量变化，重算各受影响的报价行、分类小计、总价和差额，查看两页签署附件，列出处和后续人工动作，明确哪些项原本正确。用简体中文。",
    ),
  });
  const verdict = await readReply(second.runId!, "verification");
  const sourceIndex = /文号[^。\n]*-01[^。\n]*(?:结尾|后缀)/u.test(index)
    ? index.replace(/\b(ZB|BG|TB|FJ)\b(?!-01)/gu, "$1-01")
    : index;
  for (const sourceId of ["ZB-01", "BG-01", "TB-01", "FJ-01"])
    assert.ok(sourceIndex.includes(sourceId), sourceId);
  assert.match(index, /0?3\s*[-月/]\s*22/);
  assert.match(index, /15\s*台/);
  assert.match(index, /17:00|17时/);
  // Oracle is outside the native context. All amounts are independently derived in integer cents.
  const oldTerminal = 12 * 128000,
    newTerminal = 15 * 128000,
    base = 4 * 35000;
  const services = 360000 + 240000,
    equipment = newTerminal + base;
  for (const cents of [
    newTerminal,
    equipment,
    services,
    equipment + services,
    newTerminal - oldTerminal,
  ])
    assert.ok(
      verdict.includes(String(cents / 100)),
      "Missing recalculated amount " + cents / 100,
    );
  for (const id of ["BG-01", "TB-01", "FJ-01", "A1", "A2"])
    assert.ok(verdict.includes(id), id);
  assert.match(verdict, /0?3\s*[-月/]\s*22/);
  assert.match(verdict, /缺签|漏签|未签|空白|缺.*签字|未.*签字/u);
  assert.match(verdict, /林溪/u);
  assert.match(verdict, /公章|已盖章|已盖印/u);
  assert.match(
    verdict,
    /不通过|未通过|不能.*递交|不宜.*递交|不可.*递交|退回|不得.*递交|不能通过/u,
  );
  console.log(
    "Passed: two attributable native expert replies, two method receipts, source evidence and a rejected flawed draft.",
  );
} finally {
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
