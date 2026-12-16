import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { jobSamples } from "../packages/contracts/src/professional-workbench-catalog.ts";
import type { JobManifest } from "../packages/contracts/src/job-workflow.ts";
import {
  jobFormat,
  readJobSource,
  verifyJobDelivery,
} from "../packages/engine/src/job-evidence.ts";
import { wordBody } from "../packages/engine/src/workflow-evidence.ts";

const sources = jobSamples.map((item) => ({
  file: path.resolve(item.path),
  label: item.label,
}));
const passage = (source: string, at: number, quote: string) => ({
  source,
  at,
  quote,
});
const plan: JobManifest = {
  folder: "申请材料",
  language: "zh-CN",
  sources: sources.map((item, index) => ({
    id: ["vacancy", "launch", "renewal"][index],
    type: index === 0 ? "role" : "experience",
    reference: { kind: "file", file: item.label },
  })),
  role: passage("vacancy", 1, "客户成功专员"),
  requirements: [
    {
      id: "launch",
      passage: passage("vacancy", 4, "协助客户完成产品上线与使用培训。"),
      coverage: "supported",
      experience: ["training", "result"],
    },
    {
      id: "renewal",
      passage: passage(
        "vacancy",
        5,
        "梳理客户使用情况和风险，协助客户经理准备续约。",
      ),
      coverage: "partial",
      experience: ["preparation"],
    },
  ],
  experience: [
    {
      id: "context",
      passage: passage(
        "launch",
        4,
        "青岭零售的两个门店要在同一周切换到新系统。",
      ),
    },
    {
      id: "training",
      passage: passage(
        "launch",
        5,
        "我整理上线清单、协调账号权限，并为两个门店班组做了产品培训。",
      ),
    },
    { id: "result", passage: passage("launch", 6, "两个门店按约定日期上线。") },
    {
      id: "preparation",
      passage: passage(
        "renewal",
        5,
        "我整理了近三个月的使用情况和待解决问题，协助客户经理准备续约沟通。",
      ),
    },
  ],
  resume: [
    { requirement: "launch", experience: ["training", "result"] },
    { requirement: "renewal", experience: ["preparation"] },
  ],
  interview: [
    {
      requirement: "launch",
      situation: ["context"],
      actions: ["training"],
      outcome: ["result"],
    },
  ],
  cover: { experience: ["preparation"] },
  pending: [
    {
      detail: "请本人核对续约金额与签署结果。",
      passage: passage(
        "renewal",
        7,
        "合同是否完成签署及续约金额均待本人确认。",
      ),
    },
  ],
};

test("job delivery uses source-linked experience and creates editable Word without pending claims", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-job-test-"));
  const input = {
    cwd,
    selectedSources: sources,
    messages: ["我在会后整理了待跟进事项。"],
    english: false,
  };
  const save = (value: JobManifest) =>
    writeFile(path.join(cwd, "job.json"), JSON.stringify(value));
  const verify = () =>
    verifyJobDelivery({ ...input, manifest: "job.json", active: () => true });
  try {
    const format = await jobFormat(input);
    assert.ok(
      format.materials.some(
        (material) =>
          material.reference.kind === "file" &&
          "unit" in material &&
          material.unit === "paragraph",
      ),
    );
    const pasted = await readJobSource(
      input,
      { kind: "message", message: 1 },
      1,
      10,
    );
    assert.equal(pasted.lines[0].text, input.messages[0]);

    const fabricated = structuredClone(plan);
    fabricated.experience[3].passage.quote =
      "我主导了续约并获得了100万元合同。";
    await save(fabricated);
    await assert.rejects(verify(), /找不到这段原话/);
    fabricated.experience[3].passage.quote = "协助客户经理准备续约沟通";
    await save(fabricated);
    await assert.rejects(verify(), /完整语句/);
    fabricated.experience[3].passage = fabricated.pending[0].passage!;
    await save(fabricated);
    await assert.rejects(verify(), /待确认/);
    const relabeled = structuredClone(plan);
    relabeled.sources[2].reference = relabeled.sources[0].reference;
    await save(relabeled);
    await assert.rejects(verify(), /同一段材料/);
    await assert.rejects(access(path.join(cwd, "申请材料")));

    await save(plan);
    const delivery = await verify();
    const receipt = delivery.jobApplication;
    assert.equal(receipt.opening.unit, "paragraph");
    assert.deepEqual(
      receipt.materials.map((item) => item.kind),
      ["resume", "interview", "cover"],
    );
    assert.equal(receipt.materials[0].sections.length, 2);
    assert.equal(
      receipt.experience.find((item) => item.id === "preparation")?.passage
        .source,
      "续约准备记录.txt",
    );
    assert.match(receipt.pending[0].passage!.quote, /待本人确认/);
    assert.equal(receipt.authorizedInputs?.length, 3);
    const bodies = await Promise.all(
      receipt.materials.map(async (item) =>
        wordBody(await readFile(path.join(cwd, item.file))),
      ),
    );
    assert.match(bodies[0], /整理上线清单.+两个门店班组/);
    assert.match(bodies[0], /协助客户经理准备续约沟通/);
    assert.match(bodies[1], /背景[\s\S]+行动[\s\S]+结果/);
    assert.match(bodies[2], /招聘团队您好/);
    for (const body of bodies)
      assert.doesNotMatch(body, /续约金额|签署结果|100万元/);
    await assert.rejects(verify(), /交付目录已存在/);
    assert.equal(
      await wordBody(await readFile(path.join(cwd, receipt.materials[0].file))),
      bodies[0],
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
