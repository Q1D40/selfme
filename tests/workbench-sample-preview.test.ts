import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { rendererCommandSchema } from "../packages/contracts/src/contracts.ts";
import {
  agentSampleMaterials,
  bidDraftSampleMaterials,
  bidReviewSampleMaterials,
  legacyAgentSampleMaterials,
  previousAgentBrief,
  reconstructionSamples,
  travelSamples,
  legacyTravelSample,
} from "../packages/contracts/src/professional-workbench-catalog.ts";
import {
  workbenchSampleMaterialsSchema,
  workbenchSampleMaterialKey,
} from "../packages/contracts/src/workbenches.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

test("a sample previews only the chosen file and a saved selection survives restarting", async () => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "workbench-samples-")),
  );
  const database = path.join(root, "state.sqlite");
  const chosen = path.join(root, "现场安排.html");
  const neighbor = path.join(root, "其他资料.md");
  const file = (value: string) => ({
    kind: "file" as const,
    path: value,
    label: path.basename(value),
  });
  let runtime = new Runtime(new Store(database));
  try {
    await writeFile(chosen, "<h1>测试日程</h1>");
    await writeFile(neighbor, "其他资料");
    const workbench = {
      id: randomUUID(),
      title: "活动安排",
      description: "读日程",
      category: null,
      materials: "",
      deliverables: "",
      exampleTask: "",
      sampleMaterials: [file(chosen)],
    };
    const preview = (value: string) =>
      runtime.command({
        type: "workbench.samplePreview",
        material: file(value),
      });
    const original = (path: string) =>
      runtime.command({
        type: "resource.file",
        source: { kind: "workbench-file", path },
      });
    const grant = {
      type: "workbench.grantSampleFiles" as const,
      paths: [chosen],
    };
    assert.equal(rendererCommandSchema.safeParse(grant).success, false);
    await assert.rejects(preview(chosen), /文件选择器/);
    await assert.rejects(original(chosen), /文件选择器/);
    await assert.rejects(
      runtime.command({
        type: "workbench.create",
        expectedRevision: 0,
        workbench,
      }),
      /文件选择器/,
    );
    assert.deepEqual((await runtime.command(grant)).selectedSampleFiles, [
      chosen,
    ]);
    const resource = (await preview(chosen)).resource;
    assert.equal((await original(chosen)).localFile?.path, chosen);
    assert.equal(resource?.kind, "text");
    assert.equal(resource.content, "<h1>测试日程</h1>");
    await assert.rejects(preview(neighbor), /文件选择器/);
    await assert.rejects(original(neighbor), /文件选择器/);
    for (const [filename, canOpen] of [
      ["报价.xlsx", true],
      ["setup.exe", false],
    ] as const) {
      const pathToFile = path.join(root, filename);
      await writeFile(pathToFile, "preview fixture");
      await runtime.command({ ...grant, paths: [pathToFile] });
      assert.equal((await preview(pathToFile)).resource?.kind, "file");
      assert.equal((await original(pathToFile)).localFile?.canOpen, canOpen);
    }
    for (const material of bidReviewSampleMaterials) {
      const bundled = await runtime.command({
        type: "workbench.samplePreview",
        material,
      });
      assert.equal(bundled.resource?.kind, "asset");
      assert.equal(
        bundled.resource.format,
        material.path.endsWith(".pdf") ? "pdf" : "word",
      );
      assert.equal(bundled.resource.title, material.label);
      assert.equal(bundled.resource.previewError, undefined);
      assert.ok(bundled.resource.size > 1000);
    }
    for (const [i, material] of travelSamples.entries()) {
      const result = (
        await runtime.command({ type: "workbench.samplePreview", material })
      ).resource;
      assert.equal(result?.kind, "asset");
      assert.equal(result.format, i === 0 ? "pdf" : "image");
      assert.ok(result.size > 1000 && !result.previewError);
    }
    assert.equal(
      (
        await runtime.command({
          type: "workbench.samplePreview",
          material: legacyTravelSample,
        })
      ).resource?.kind,
      "markdown",
    );
    const archive = await runtime.command({
      type: "workbench.samplePreview",
      material: reconstructionSamples[0],
    });
    assert.ok(archive.resource?.kind === "archive");
    assert.deepEqual(archive.resource.entries.map((e) => e.name).sort(), [
      "Leafnote.html",
      "leafnote.js",
      "package.json",
    ]);
    const oldBrief = (
      await runtime.command({
        type: "workbench.samplePreview",
        material: previousAgentBrief,
      })
    ).resource;
    const newBrief = (
      await runtime.command({
        type: "workbench.samplePreview",
        material: agentSampleMaterials[0],
      })
    ).resource;
    assert.deepEqual(oldBrief, newBrief);
    const historical = {
      kind: "resource" as const,
      skillId: "bid-response-review",
      label: "虚构采购材料",
      path: "resources/capabilities/plugins/documents/references/bid-review-case.md",
    };
    const old = await runtime.command({
      type: "workbench.samplePreview",
      material: historical,
    });
    assert.equal(old.resource?.kind, "markdown");
    assert.match(old.resource.content, /A2/);
    await assert.rejects(
      runtime.command({
        type: "workbench.samplePreview",
        material: {
          ...bidReviewSampleMaterials[0],
          path: "resources/capabilities/workbench-samples/undeclared.md",
        },
      }),
      /示例材料已不可用/,
    );
    await runtime.command({
      type: "workbench.create",
      expectedRevision: 0,
      workbench,
    });
    await runtime.close();
    runtime = new Runtime(new Store(database));
    assert.equal((await preview(chosen)).resource?.kind, "text");
    assert.equal((await original(chosen)).localFile?.canOpen, true);
    await assert.rejects(preview(neighbor), /文件选择器/);
    await rm(chosen);
    await assert.rejects(preview(chosen));
    if (process.platform !== "win32") {
      await symlink(neighbor, chosen);
      await assert.rejects(preview(chosen), /重新选择/);
      await assert.rejects(original(chosen), /重新选择/);
    }
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("workbench exhibits have one source across current and historical references and never appear in a skill or plugin catalogue", async () => {
  const runtime = new Runtime(new Store(":memory:"));
  try {
    const entries = runtime.capabilities.snapshot().entries;
    const listed = new Set(
      entries.flatMap((e) => [
        ...e.resources,
        ...(e.displayResources ?? []).flatMap((r) =>
          typeof r === "object" && r.path ? [r.path] : [],
        ),
      ]),
    );
    for (const [skill, group, samples] of [
      [
        "bid-response-review",
        "documents/references",
        [...bidDraftSampleMaterials, ...bidReviewSampleMaterials],
      ],
      [
        "agent-behavior-evaluation",
        "quality-delivery/references",
        [...agentSampleMaterials, ...legacyAgentSampleMaterials],
      ],
      [
        "release-behavior-analysis",
        "software-engineering/assets",
        reconstructionSamples,
      ],
    ] as const) {
      for (const material of samples) {
        const previous = {
          kind: "resource" as const,
          skillId: skill,
          label: material.label,
          path: `resources/capabilities/plugins/${group}/${material.label}`,
        };
        assert.equal(
          listed.has(material.path) || listed.has(previous.path),
          false,
          material.label,
        );
        assert.equal(
          workbenchSampleMaterialKey(previous),
          workbenchSampleMaterialKey(material),
        );
        assert.equal(
          workbenchSampleMaterialsSchema.safeParse([previous, material])
            .success,
          false,
        );
        const open = async (sample: typeof material | typeof previous) =>
          (
            await runtime.command({
              type: "workbench.samplePreview",
              material: sample,
            })
          ).resource;
        const current = await open(material);
        assert.ok(current && current.kind !== "file");
        assert.deepEqual(await open(previous), current);
        assert.throws(
          () => runtime.capabilities.locateResource(skill, previous.path),
          /声明/,
        );
        if (material.label.endsWith(".zip")) {
          const archive = runtime.capabilities.load(skill, previous.path);
          assert.equal(archive.mime, "application/zip");
          assert.equal(
            archive.localFile,
            runtime.capabilities.locateSample(material).source,
          );
        }
      }
    }
  } finally {
    await runtime.close();
  }
});
