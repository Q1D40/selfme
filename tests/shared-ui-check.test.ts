import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { Writable } from "node:stream";
import { createPackage } from "@electron/asar";
import { uiSourceVersion } from "../scripts/ui-source.mjs";
import {
  writeSharedManifest,
  verifyPackagedRenderer,
  verifySharedArtifact,
} from "../scripts/shared-ui-check.mjs";

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "selfme-shared-check-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
async function build(root: string) {
  await mkdir(join(root, "assets"));
  await writeFile(
    join(root, "index.html"),
    '<html><head><link rel="stylesheet" href="./assets/styles.css"><meta name="selfme-ui-source" content="ui-one"></head><script src="./assets/app.js"></script></html>',
  );
  await writeFile(join(root, "assets/styles.css"), "body{color:white}");
  await writeFile(join(root, "assets/app.js"), "console.log('shared')");
}

test("verification detects changed resource bytes, missing resources and stale source metadata", () =>
  fixture(async (root) => {
    await build(root);
    const options = {
      directory: root,
      entry: "index.html",
      uiSource: "ui-one",
    };
    await writeSharedManifest(options);
    await verifySharedArtifact(options);
    await writeFile(join(root, "assets/styles.css"), "body{color:red}");
    await assert.rejects(verifySharedArtifact(options), /resources differ/);
    await writeFile(join(root, "assets/styles.css"), "body{color:white}");
    await verifySharedArtifact(options);
    await assert.rejects(
      verifySharedArtifact({ ...options, uiSource: "ui-other" }),
      /stale/,
    );
    await rm(join(root, "assets/app.js"));
    await assert.rejects(verifySharedArtifact(options));
  }));
test("packaged renderer matches the verified build including its manifest and complete file list", () =>
  fixture(async (root) => {
    const source = join(root, "package");
    const directory = join(source, "dist", "renderer");
    const archive = join(root, "app.asar");
    await mkdir(directory, { recursive: true });
    await build(directory);
    await writeSharedManifest({
      directory,
      entry: "index.html",
      uiSource: "ui-one",
    });
    const stream: unknown = await createPackage(source, archive);
    if (stream instanceof Writable) await finished(stream);
    assert.equal(await verifyPackagedRenderer(directory, archive), 4);
    await writeFile(join(directory, "extra.js"), "");
    await assert.rejects(
      verifyPackagedRenderer(directory, archive),
      /Missing.*extra.js/,
    );
    await rm(join(directory, "extra.js"));
    await writeFile(join(directory, "manifest.json"), "{}");
    await assert.rejects(
      verifyPackagedRenderer(directory, archive),
      /differs: manifest.json/,
    );
    await writeSharedManifest({
      directory,
      entry: "index.html",
      uiSource: "ui-one",
    });
    await rm(join(directory, "assets", "app.js"));
    await assert.rejects(
      verifyPackagedRenderer(directory, archive),
      /Unexpected.*app.js/,
    );
  }));
test("private scenarios carry a versioned manifest and entry digest independent of common source", () =>
  fixture(async (root) => {
    await build(root);
    const options = {
      directory: root,
      entry: "index.html",
      uiSource: "ui-one",
      sceneSource: "scene-one",
    };
    await writeSharedManifest(options);
    await verifySharedArtifact(options);
    await assert.rejects(
      verifySharedArtifact({ ...options, sceneSource: "scene-other" }),
      /sceneSource/,
    );
    const html = await readFile(join(root, "index.html"), "utf8");
    await writeFile(
      join(root, "index.html"),
      html.replace("</html>", "changed</html>"),
    );
    await assert.rejects(verifySharedArtifact(options), /entry differs/);
  }));
test("a modified protocol manifest cannot pass as a valid preview", () =>
  fixture(async (root) => {
    await build(root);
    const options = {
      directory: root,
      entry: "index.html",
      uiSource: "ui-one",
      sceneSource: "scene-one",
    };
    await writeSharedManifest(options);
    const manifest = JSON.parse(
      await readFile(join(root, "manifest.json"), "utf8"),
    );
    manifest.protocolVersion = 99;
    await writeFile(join(root, "manifest.json"), JSON.stringify(manifest));
    await assert.rejects(verifySharedArtifact(options), /protocolVersion/);
  }));
test("common UI versions include contracts, resources and lockfile but exclude private scenes and test files", () =>
  fixture(async (root) => {
    for (const part of [
      "apps/studio/src",
      "packages/contracts/src",
      "resources",
      "private-scenes",
    ])
      await mkdir(join(root, part), { recursive: true });
    const files = [
      "apps/studio/src/App.tsx",
      "packages/contracts/src/contracts.ts",
      "resources/logo.svg",
      "package-lock.json",
      "apps/studio/vite.config.ts",
    ];
    for (const file of files) await writeFile(join(root, file), file);
    const first = uiSourceVersion(root);
    await writeFile(join(root, "apps/studio/src/App.test.tsx"), "test only");
    assert.equal(uiSourceVersion(root), first);
    for (const file of files) {
      const before = uiSourceVersion(root);
      await writeFile(join(root, file), "changed " + file);
      assert.notEqual(uiSourceVersion(root), before);
    }
  }));
