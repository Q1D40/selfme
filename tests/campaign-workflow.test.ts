import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CampaignManifest } from "../packages/contracts/src/campaign-workflow.ts";
import { campaignSamples } from "../packages/contracts/src/professional-workbench-catalog.ts";
import { verifyCampaign } from "../packages/engine/src/campaign-evidence.ts";
import { cells, wordBody } from "../packages/engine/src/workflow-evidence.ts";

test("campaign delivery verifies actual sources, rewrites all affected channels and retains the old draft", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-campaign-test-"));
  const initial = "2027 年 1 月 16 日 14:00–16:00";
  const updated = "2027 年 1 月 17 日 14:00–16:00";
  const brief = campaignSamples[0];
  const file = brief.label;
  const sample = {
    title: "周末陶艺课活动文案",
    folder: "陶艺课 初稿",
    facts: [
      {
        id: "time",
        label: "开课时间",
        value: initial,
        source: {
          file,
          quote: `开课时间为 ${initial}，地点在青坯陶艺工作室一楼。`,
        },
      },
      {
        id: "bring",
        label: "课前准备",
        value: "自带围裙",
        source: { file, quote: "学员须自带围裙。" },
      },
    ],
    drafts: [
      {
        id: "web",
        channel: "报名页",
        headline: "周末做一只小碟子",
        body: "开课时间为 {{time}}。",
      },
      {
        id: "mail",
        channel: "提醒邮件",
        headline: "上课前提醒",
        body: "请于 {{time}} 到场，记得{{bring}}。",
      },
      {
        id: "social",
        channel: "社交帖",
        headline: "一起玩泥巴",
        body: "{{time}}，约一个动手的下午。",
      },
    ],
    schedule: [
      { id: "announce", draft: "web", when: "1 月 10 日", action: "开放报名" },
      {
        id: "remind",
        draft: "mail",
        when: "{{time}}的前一天 18:00",
        action: "发给已报名的学员",
      },
      {
        id: "share",
        draft: "social",
        when: "1 月 10 日",
        action: "发布活动帖",
      },
    ],
    outstanding: ["成品领取日期待定"],
  } satisfies CampaignManifest;
  const message = `改期通知：活动时间改为 ${updated}。其他安排照旧。`;
  type Previous = {
    proof: Awaited<ReturnType<typeof verifyCampaign>>["campaign"];
    runId: string;
  };
  async function check(value: CampaignManifest, prior?: Previous) {
    const manifest = value.folder + ".json";
    await writeFile(path.join(cwd, manifest), JSON.stringify(value));
    return verifyCampaign({
      cwd,
      manifest,
      prior,
      revision: !!prior,
      english: false,
      active: () => true,
      messages: [message],
      selectedSources: [{ file: path.resolve(brief.path), label: brief.label }],
    });
  }
  try {
    const fake = structuredClone(sample);
    fake.facts[0].source.quote = "并没有这条说明 " + initial;
    await assert.rejects(check(fake), /原材料中未读到引用内容/);
    await assert.rejects(stat(path.join(cwd, sample.folder)), {
      code: "ENOENT",
    });
    const typo: CampaignManifest = {
      ...sample,
      schedule: [
        { id: "unknown", draft: "missing", when: "明日", action: "发出" },
      ],
    };
    await assert.rejects(check(typo), /排期引用了不存在的稿件/);
    const first = await check(sample);
    const original = await readFile(path.join(cwd, first.campaign.document));
    assert.equal((await wordBody(original)).split(initial).length - 1, 3);
    assert.ok(first.campaign.facts.every((fact) => fact.source.file === file));
    await assert.rejects(check(sample), /交付目录已存在/);
    const revision: CampaignManifest = {
      ...sample,
      folder: "陶艺课 改期稿",
      facts: [
        {
          id: "time",
          label: "开课时间",
          value: updated,
          source: { quote: `活动时间改为 ${updated}。` },
        },
        sample.facts[1],
      ],
    };
    const second = await check(revision, {
      proof: first.campaign,
      runId: "first-delivery",
    });
    assert.deepEqual(second.campaign.changes.facts, [
      { id: "time", label: "开课时间", before: initial, after: updated },
    ]);
    assert.deepEqual(second.campaign.changes.channels, [
      "报名页",
      "提醒邮件",
      "社交帖",
    ]);
    assert.equal(second.campaign.changes.schedule, true);
    assert.equal(second.campaign.previous?.document, first.campaign.document);
    assert.deepEqual(
      await readFile(path.join(cwd, first.campaign.document)),
      original,
    );
    const body = await wordBody(
      await readFile(path.join(cwd, second.campaign.document)),
    );
    assert.equal(body.split(updated).length - 1, 3);
    assert.ok(
      body.includes("自带围裙") &&
        !body.includes(initial) &&
        !body.includes("{{"),
    );
    const plan = cells(
      (
        await readFile(path.join(cwd, second.campaign.schedule!), "utf8")
      ).replace(/^\uFEFF/u, ""),
    );
    assert.equal(plan.length, 4);
    assert.ok(plan[2][1].includes(updated));
    assert.equal(plan[1][1], "1 月 10 日");
    assert.deepEqual(second.outstanding, ["成品领取日期待定"]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
