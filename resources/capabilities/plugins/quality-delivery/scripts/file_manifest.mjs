import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

async function digest(root, relative) {
  if (
    typeof relative !== "string" ||
    !relative ||
    path.isAbsolute(relative) ||
    relative.includes("\\") ||
    relative.split("/").some((v) => v === ".." || !v)
  )
    throw Error("Use a relative forward-slash file path within ROOT.");
  const file = path.resolve(root, relative),
    actual = await realpath(file),
    delta = path.relative(root, actual);
  if (
    delta === ".." ||
    delta.startsWith(".." + path.sep) ||
    path.isAbsolute(delta)
  )
    throw Error("File resolves outside ROOT.");
  const before = await lstat(file);
  if (!before.isFile() || before.isSymbolicLink())
    throw Error("Expected a regular file, not a symlink.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const after = await lstat(file);
  if (
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.ino !== after.ino
  )
    throw Error("File changed while hashing.");
  return { path: relative, bytes: after.size, sha256: hash.digest("hex") };
}
async function main(args) {
  if (args.includes("--help")) {
    console.log(
      "node file_manifest.mjs ROOT FILE...\nnode file_manifest.mjs ROOT --verify MANIFEST.json\nPrints JSON. Checks only explicitly listed files; no signing, publishing or functional verification.",
    );
    return;
  }
  const [directory, ...rest] = args;
  if (!directory || !rest.length)
    throw Error(
      "Specify ROOT and at least one file, or --verify MANIFEST.json.",
    );
  const root = await realpath(directory);
  if (!(await lstat(root)).isDirectory())
    throw Error("ROOT must be a directory.");
  if (rest[0] === "--verify") {
    if (rest.length !== 2) throw Error("Specify one manifest file.");
    if ((await lstat(rest[1])).size > 1024 * 1024)
      throw Error("Manifest exceeds 1 MiB.");
    const manifest = JSON.parse(await readFile(rest[1], "utf8"));
    if (
      manifest.schema !== 1 ||
      !Array.isArray(manifest.files) ||
      !manifest.files.length ||
      manifest.files.length > 1000
    )
      throw Error("Invalid manifest.");
    const seen = new Set(),
      checks = [];
    for (const expected of manifest.files) {
      if (
        typeof expected?.path !== "string" ||
        seen.has(expected.path) ||
        !/^[a-f0-9]{64}$/.test(expected.sha256) ||
        !Number.isSafeInteger(expected.bytes) ||
        expected.bytes < 0
      )
        throw Error("Invalid or duplicate file entry.");
      seen.add(expected.path);
      try {
        const actual = await digest(root, expected.path);
        checks.push({
          path: expected.path,
          matches:
            actual.bytes === expected.bytes &&
            actual.sha256 === expected.sha256,
          actual,
        });
      } catch (e) {
        checks.push({ path: expected.path, matches: false, error: e.message });
      }
    }
    const matches = checks.every((c) => c.matches);
    console.log(
      JSON.stringify({ matches, scope: "listed-files-only", checks }, null, 2),
    );
    if (!matches) process.exitCode = 1;
  } else {
    if (rest.length > 1000 || new Set(rest).size !== rest.length)
      throw Error("Specify at most 1000 distinct files.");
    const files = [];
    for (const relative of rest) files.push(await digest(root, relative));
    console.log(
      JSON.stringify({ schema: 1, algorithm: "sha256", files }, null, 2),
    );
  }
}
main(process.argv.slice(2)).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
