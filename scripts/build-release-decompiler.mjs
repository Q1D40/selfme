// Package the two macOS executables omitted from the pinned Ghidra distribution.
// Usage on a Mac with Xcode Command Line Tools: node scripts/build-release-decompiler.mjs <release.zip>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

if (process.platform !== "darwin" || !process.argv[2])
  throw Error(
    "Run on macOS and supply the Ghidra 12.1.4 official release ZIP.",
  );
const archive = path.resolve(process.argv[2]);
const digest = createHash("sha256");
for await (const chunk of createReadStream(archive)) digest.update(chunk);
if (
  digest.digest("hex") !==
  "ddac49f903da9d5bac833e5cc79395098b9c33cfd3279be5f31bd00387d2d4db"
)
  throw Error("The archive does not match the official Ghidra 12.1.4 release.");
const release = "ghidra_12.1.4_PUBLIC";
const source = release + "/Ghidra/Features/Decompiler/src/decompile/cpp";
const destination = fileURLToPath(
  new URL(
    "../resources/capabilities/plugins/software-engineering/rea/macos/",
    import.meta.url,
  ),
);
const scratch = await mkdtemp(path.join(tmpdir(), "selfme-build-decompiler-"));
try {
  await mkdir(destination, { recursive: true });
  for (const [arch, name] of [
    ["arm64", "arm64"],
    ["x86_64", "x64"],
  ]) {
    const build = path.join(scratch, arch);
    await mkdir(build);
    execFileSync("/usr/bin/tar", [
      "-xf",
      archive,
      "-C",
      build,
      source,
      release + "/LICENSE",
    ]);
    const cwd = path.join(build, source);
    execFileSync(
      "/usr/bin/make",
      [
        "-j6",
        "ghidra_opt",
        "CXX=/usr/bin/clang++ -std=c++11",
        "ARCH_TYPE=-arch " + arch,
        "ADDITIONAL_FLAGS=-mmacosx-version-min=11.0 -w",
      ],
      { cwd, stdio: "inherit" },
    );
    const bin = path.join(cwd, "ghidra_opt");
    execFileSync("/usr/bin/strip", ["-x", bin]);
    execFileSync("/usr/bin/codesign", [
      "--force",
      "--sign",
      "-",
      "--timestamp=none",
      "--identifier",
      "org.selfme.ghidra.decompiler",
      bin,
    ]);
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", bin]);
    const actual = execFileSync("/usr/bin/lipo", ["-archs", bin], {
      encoding: "utf8",
    }).trim();
    if (actual !== arch)
      throw Error("Unexpected decompiler architecture: " + actual);
    const data = await readFile(bin);
    await writeFile(
      path.join(destination, "decompile-" + name + ".gz"),
      gzipSync(data, { level: 9 }),
    );
    console.log(name, createHash("sha256").update(data).digest("hex"));
    if (arch === "arm64")
      await copyFile(
        path.join(build, release, "LICENSE"),
        path.join(destination, "LICENSE.txt"),
      );
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
