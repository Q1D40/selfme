import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  manualManifestSchema,
  type ManualManifest,
} from "../packages/contracts/src/manual-workflow.ts";
import { legacyManualSamples } from "../packages/contracts/src/professional-workbench-catalog.ts";
import { BrowserService } from "../packages/engine/src/browser.ts";
import { verifyManual } from "../packages/engine/src/manual-evidence.ts";
import { verifyPublicProduct } from "../packages/engine/src/prototype-evidence.ts";
import { installedBrowser } from "../packages/engine/src/browser-policy.ts";
import { Store } from "../packages/engine/src/store.ts";

function sample(version: "1.0.0" | "1.1.0"): ManualManifest {
  const first = version === "1.0.0";
  const action = first ? "撤回" : "撤回申请";
  const label = { label: "单位名称" };
  const wrong = "清禾社区服物站";
  const right = "清禾社区服务站";
  const click = (name: string) =>
    ({ action: "click", target: { role: "button", name } }) as const;
  return {
    title: "开票申请操作手册",
    audience: "给第一次在清禾财务工作台提交开票申请的同事。",
    version,
    versionMarker: "版本 " + version,
    assets: [],
    entry: legacyManualSamples[first ? 0 : 1].label,
    guide: `开票申请手册-${version}.html`,
    introduction:
      "在演示页练习把填错的申请撤回并改正。打开「开票申请」，准备要填入的单位全称。练习中的资料和操作都是虚构的。",
    steps: [
      {
        id: "save-draft",
        title: "填写并保存草稿",
        instruction: `在「单位名称」填入练习用的错名「${wrong}」，点击「保存草稿」。`,
        actions: [
          { action: "fill", target: label, value: wrong },
          click("保存草稿"),
          { action: "expect_text", text: "草稿" },
        ],
        picture: {
          moment: "after",
          target: { testId: "application" },
          alt: "草稿已保存，提交审核按钮出现在表单底部。",
        },
      },
      {
        id: "submit",
        title: "提交并确认待审核",
        instruction:
          "点击「提交审核」。看到「待审核」后，仍可在审核开始前撤回申请。",
        actions: [click("提交审核"), { action: "expect_text", text: "待审核" }],
        picture: {
          moment: "after",
          target: { testId: "status" },
          alt: "状态变为待审核，页面提示审核开始前可以撤回。",
        },
      },
      {
        id: "withdraw",
        title: "撤回填错的申请",
        instruction: `在待审核的申请中点击「${action}」。状态回到草稿，原先填写的单位名称仍在。`,
        actions: [
          click(action),
          { action: "expect_text", text: "申请已撤回，可以修改后再次提交。" },
          { action: "expect_text", text: "草稿" },
          { action: "expect_value", target: label, value: wrong },
        ],
        picture: {
          moment: "before",
          target: { testId: "application" },
          alt: `待审核的表单底部有「${action}」按钮。`,
        },
      },
      {
        id: "resubmit",
        title: "改正名称并重新提交",
        instruction: `把「单位名称」改为「${right}」，点击「保存草稿」，再点击「提交审核」。确认新名称和「待审核」状态。`,
        actions: [
          { action: "fill", target: label, value: right },
          click("保存草稿"),
          click("提交审核"),
          { action: "expect_value", target: label, value: right },
          { action: "expect_text", text: "待审核" },
        ],
        picture: {
          moment: "after",
          target: { testId: "company" },
          alt: "重新提交后，单位名称显示改正后的清禾社区服务站。",
        },
      },
    ],
    unverified: [
      {
        title: "审批开始后的撤回",
        reason: "演示页面只呈现待审核，未走查审批开始后的权限和处理方式。",
      },
      {
        title: "审批与实际开票",
        reason: "未在真实财务系统验证审批、驳回或开票。",
      },
    ],
  };
}

test("the manual contract requires visible control labels and an observable result in each step", () => {
  const original = sample("1.0.0");
  assert.ok(manualManifestSchema.safeParse(original).success);
  const draft = structuredClone(original);
  draft.steps[2].instruction = "点底部按钮。";
  assert.equal(manualManifestSchema.safeParse(draft).success, false);
  draft.steps[2].instruction = original.steps[2].instruction;
  draft.steps[2].actions = [
    draft.steps[2].actions[1],
    draft.steps[2].actions[2],
  ];
  assert.equal(manualManifestSchema.safeParse(draft).success, false);
});

test("manuals capture real screens, reject old instructions on the new version and identify changes", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-manual-test-"));
  const store = new Store(path.join(cwd, "state.sqlite"));
  const browser = new BrowserService(store, () => {});
  try {
    if (!browser.view().available) {
      t.skip("Local Chrome or Edge is required for captured screenshots.");
      return;
    }
    for (const item of legacyManualSamples)
      await copyFile(item.path, path.join(cwd, item.label));
    const exercise = async (
      value: ManualManifest,
      previous?: Awaited<ReturnType<typeof verifyManual>>["manual"],
    ) => {
      const manifest = `${value.version}.json`;
      await writeFile(path.join(cwd, manifest), JSON.stringify(value));
      return verifyManual({
        cwd,
        manifest,
        previous,
        revision: !!previous,
        active: () => true,
        english: false,
        test: (opts) => browser.testPrototype(opts),
      });
    };
    const first = sample("1.0.0");
    const second = sample("1.1.0");
    const checked = await exercise(first);
    const output = await readFile(path.join(cwd, checked.manual.guide), "utf8");
    assert.equal(
      (output.match(/data:image\/png;base64,iVBORw0KGgo/g) ?? []).length,
      4,
    );
    assert.match(output, /清禾社区服务站 · 待审核/);
    assert.match(output, /待核对的操作/);

    await assert.rejects(
      exercise({ ...second, steps: first.steps }, checked.manual),
      /撤回填错的申请.*撤回/,
    );
    assert.ok(
      (await readFile(path.join(cwd, second.guide)).catch(() => null)) === null,
    );
    const revised = await exercise(second, checked.manual);
    assert.deepEqual(revised.manual.changes, [
      {
        id: "withdraw",
        title: "撤回填错的申请",
        kinds: ["text", "operations", "picture"],
        controls: { before: ["撤回"], after: ["撤回申请"] },
      },
    ]);
    assert.deepEqual(await exercise(second, revised.manual), revised);
    assert.equal(await readFile(path.join(cwd, first.guide), "utf8"), output);

    const empty = path.join(cwd, "已有手册.html");
    await writeFile(empty, "Keep this file");
    await assert.rejects(
      exercise({ ...second, guide: path.basename(empty) }, checked.manual),
      /手册文件已存在/,
    );
    assert.equal(await readFile(empty, "utf8"), "Keep this file");

    const destination = process.env.SELFME_MANUAL_FIXTURE_DIR;
    if (destination) {
      await mkdir(destination, { recursive: true });
      await writeFile(
        path.join(destination, "receipts.json"),
        JSON.stringify({ walkthrough: checked, update: revised }, null, 2) +
          "\n",
      );
      for (const guide of [first.guide, second.guide])
        await copyFile(path.join(cwd, guide), path.join(destination, guide));
    }
  } finally {
    await browser.close();
    store.close();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a public product guide records observed browser feedback and blocks server writes", async (t) => {
  const executablePath = installedBrowser();
  if (!executablePath)
    return t.skip("Local Chrome or Edge is required for captured screenshots.");
  const cwd = await mkdtemp(path.join(os.tmpdir(), "selfme-manual-url-test-"));
  try {
    const url = "https://reader.example.org/viewer#open";
    const requested: string[] = [];
    const exercise = async (write: boolean, allowed = true) => {
      const guide = write ? "write.html" : "guide.html";
      await writeFile(
        path.join(cwd, "guide.json"),
        JSON.stringify({
          title: "Reader guide",
          audience: "New colleagues",
          entry: url,
          guide,
          steps: [
            {
              id: "turn-page",
              title: "Turn the page",
              instruction: "Click Next page.",
              actions: [
                {
                  action: "click",
                  target: { role: "button", name: "Next page" },
                },
                {
                  action: "expect_text",
                  target: { id: "status" },
                  text: "2 /",
                  contains: true,
                },
              ],
              picture: {
                moment: "after",
                target: { id: "status" },
                alt: "The current page is two.",
              },
            },
          ],
        }),
      );
      return verifyManual({
        cwd,
        manifest: "guide.json",
        revision: false,
        english: true,
        active: () => true,
        allowPublic: () => allowed,
        test: async () => {
          throw Error("A public URL must use the online walkthrough.");
        },
        testPublic: (input) =>
          verifyPublicProduct({
            ...input,
            executablePath,
            locate: (page, target) =>
              target.id
                ? page.locator("[id=" + JSON.stringify(target.id) + "]")
                : page.getByRole(target.role!, {
                    name: target.name,
                    exact: true,
                  }),
            load: async (address) => {
              requested.push(address.href);
              const script = write
                ? "fetch('/save',{method:'POST'}).catch(()=>{});"
                : "";
              return {
                url: address.origin + address.pathname,
                status: 200,
                type: "text/html",
                data: Buffer.from(`<!doctype html>
              <button id="next">Next page</button><p id="status" style="padding:8px">1 / 7</p>
              <script>document.querySelector('#next').onclick=()=>{document.querySelector('#status').textContent='2 / 7';${script}}</script>`),
              };
            },
          }),
      });
    };
    await assert.rejects(
      exercise(false, false),
      /you supplied in this conversation/,
    );
    assert.deepEqual(requested, []);
    const proof = await exercise(false);
    assert.equal(proof.manual.entry, url);
    assert.ok(proof.manual.web?.checkedAt);
    assert.deepEqual(proof.manual.steps[0].outcomes, ["2 / 7"]);
    assert.deepEqual(
      proof.files.map((file) => file.path),
      ["guide.json", "guide.html"],
    );
    const guide = await readFile(path.join(cwd, "guide.html"), "utf8");
    assert.ok(guide.includes(`href="${url}"`));
    assert.match(guide, /data:image\/png;base64,iVBORw0KGgo/);

    await assert.rejects(exercise(true), /attempted to submit data/);
    assert.ok(
      !requested.some((address) => new URL(address).pathname === "/save"),
    );
    await assert.rejects(readFile(path.join(cwd, "write.html")), {
      code: "ENOENT",
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
