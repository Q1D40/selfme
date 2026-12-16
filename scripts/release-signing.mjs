import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, readFile, writeFile, realpath, lstat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  releasePayload,
  verifyRelease,
} from "../apps/desktop/src/update-proof.ts";
import { appRoot } from "./ui-source.mjs";

export function signedNotes(
  { repository, version, files },
  notes,
  key,
  publicKey,
) {
  notes = notes.replace(/\r\n?/g, "\n").trim();
  if (
    !/^## 简体中文\n[\s\S]+\n## English\n[\s\S]+$/.test(notes) ||
    notes.includes("selfme-update-v1:") ||
    notes.length > 119000
  )
    throw Error(
      "Provide plain bilingual release notes with ## 简体中文 followed by ## English.",
    );
  const signature = sign(
    null,
    releasePayload(repository, version, files, notes),
    key,
  ).toString("base64");
  const signed =
    "<!-- selfme-update-v1:" + signature + " -->\n\n" + notes + "\n";
  verifyRelease(publicKey, repository, version, files, signed);
  return signed;
}

async function main() {
  const [action, folder, notes] = process.argv.slice(2);
  if (!folder || !path.isAbsolute(folder))
    throw Error(
      "Pass an absolute path to a private signing directory outside the repository.",
    );
  const root = await realpath(appRoot);
  if (action === "init") {
    const parent = await realpath(path.dirname(path.resolve(folder)));
    if (parent === root || parent.startsWith(root + path.sep))
      throw Error("Keep the private key outside this checkout.");
    await mkdir(folder, { mode: 0o700 });
  }
  const dir = await realpath(folder);
  const info = await lstat(dir);
  if (
    !info.isDirectory() ||
    dir === root ||
    dir.startsWith(root + path.sep) ||
    (process.platform !== "win32" && info.mode & 0o077)
  )
    throw Error("Use a private directory outside this checkout (mode 0700).");
  const file = path.join(dir, "selfme-updates.key");
  if (action === "init") {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    await writeFile(file, privateKey.export({ format: "pem", type: "pkcs8" }), {
      mode: 0o600,
      flag: "wx",
    });
    const encoded = publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64");
    await writeFile(path.join(dir, "selfme-updates.pub"), encoded + "\n", {
      flag: "wx",
    });
    console.log(
      "Pin the public key from selfme-updates.pub as updateKey in release.json before building. Back up the signing key offline.",
    );
    return;
  }
  if (action !== "sign" || !notes)
    throw Error("Pass a path to the reviewed bilingual release notes.");
  const stat = await lstat(file);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    (process.platform !== "win32" && stat.mode & 0o077)
  )
    throw Error("Expected a private signing key (mode 0600).");
  const read = async (name) =>
    JSON.parse(await readFile(path.join(appRoot, name), "utf8"));
  const { version } = await read("package.json");
  const { repository, updateKey } = await read("release.json");
  const rootDir = path.join("release", "candidates", version);
  const manifest = await read(path.join(rootDir, "release-index.json"));
  if (manifest.version !== version || manifest.repository !== repository)
    throw Error("Release index is for a different version or repository.");
  const { assemble, source } = await import("./build-release.mjs");
  await assemble(path.join(appRoot, rootDir), source(), true);
  const signed = signedNotes(
    manifest,
    await readFile(notes, "utf8"),
    await readFile(file),
    updateKey,
  );
  const output = path.join(appRoot, rootDir, "signed-notes.md");
  await writeFile(output, signed, { flag: "wx" });
  console.log("Use this file unchanged for the GitHub release body:", output);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main();
