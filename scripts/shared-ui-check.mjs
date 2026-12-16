import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir, realpath, stat } from "node:fs/promises";
import { join, resolve, relative, sep } from "node:path";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function resources(directory, includeManifest = false) {
  const files = {};
  async function walk(folder) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      if (
        (!includeManifest && item.name === "manifest.json") ||
        item.name.startsWith(".")
      )
        continue;
      const file = join(folder, item.name);
      if (item.isDirectory()) await walk(file);
      else if (item.isFile())
        files[relative(directory, file).replaceAll("\\", "/")] = digest(
          await readFile(file),
        );
      else
        throw Error("Build resources must be regular contained files: " + file);
    }
  }
  await walk(directory);
  return files;
}
// Verify the actual shipped bytes, including the entry and manifest. A matching
// source stamp alone cannot detect stale, missing or extra assets in an ASAR.
export async function verifyPackagedRenderer(directory, archive) {
  const { listPackage, statFile, extractFile, uncache } =
    await import("@electron/asar");
  const expected = await resources(directory, true);
  const pending = new Set(Object.keys(expected));
  try {
    for (const name of listPackage(archive)) {
      const path = name.replaceAll("\\", "/").replace(/^\//, "");
      if (!path.startsWith("dist/renderer/")) continue;
      if (statFile(archive, path, false).files) continue;
      const key = path.slice("dist/renderer/".length);
      assert.ok(
        pending.delete(key),
        "Unexpected packaged renderer file: " + key,
      );
      assert.equal(
        digest(extractFile(archive, path, false)),
        expected[key],
        "Packaged renderer differs: " + key,
      );
    }
    assert.equal(
      pending.size,
      0,
      "Missing packaged renderer files: " + [...pending].join(", "),
    );
    return Object.keys(expected).length;
  } finally {
    uncache(archive);
  }
}
export async function writeSharedManifest({
  directory,
  entry,
  uiSource,
  sceneSource,
}) {
  const manifest = {
    schemaVersion: 1,
    protocolVersion: 1,
    ...(sceneSource
      ? { sceneVersion: 1, dataMode: "design-memory", sceneSource }
      : {}),
    entry,
    uiSource,
    previewSource:
      "preview-" + digest(await readFile(join(directory, entry))).slice(0, 16),
    assets: await resources(directory),
  };
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
}
export async function verifySharedArtifact({
  directory,
  entry,
  uiSource,
  sceneSource,
}) {
  const root = await realpath(directory),
    html = await readFile(join(root, entry), "utf8");
  assert.equal(
    html.match(/name="selfme-ui-source" content="([^"]+)"/)?.[1],
    uiSource,
    "Shared interface build is stale; rebuild it.",
  );
  for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
    if (/^(?:[a-z]+:|#|\/)/i.test(match[1])) continue;
    const file = await realpath(resolve(root, match[1].split(/[?#]/)[0]));
    assert.ok(
      file.startsWith(root + sep),
      "Build asset escaped its output directory.",
    );
    assert.ok((await stat(file)).isFile(), "Missing build asset: " + match[1]);
  }
  const manifest = JSON.parse(
    await readFile(join(root, "manifest.json"), "utf8"),
  );
  for (const [name, value] of Object.entries({
    schemaVersion: 1,
    protocolVersion: 1,
    entry,
    uiSource,
    ...(sceneSource
      ? { sceneVersion: 1, dataMode: "design-memory", sceneSource }
      : {}),
  }))
    assert.equal(
      manifest[name],
      value,
      "Stale or invalid build manifest: " + name,
    );
  assert.equal(
    manifest.previewSource,
    "preview-" + digest(html).slice(0, 16),
    "Preview entry differs from its build manifest.",
  );
  assert.deepEqual(
    await resources(root),
    manifest.assets,
    "Build resources differ from the manifest; rebuild before reviewing.",
  );
}
