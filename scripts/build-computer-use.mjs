import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
// Recheck the Microsoft.Windows.SDK.NET.Ref redist list before shipping other files.
const sdkFiles = new Set([
  "Microsoft.Windows.SDK.NET.dll",
  "WinRT.Runtime.dll",
]);

// PublishSingleFile embeds the runtime. Preserve the runtime notices beside
// the executable without copying the build machine's paths or reference packs.
export async function windowsRuntimeNotices({
  RuntimePackAsset,
  ResolvedRuntimePack,
}) {
  const key = (item) => item.NuGetPackageId + "/" + item.NuGetPackageVersion;
  const packs = new Map(
    ResolvedRuntimePack.map((item) => [key(item), item.PackageDirectory]),
  );
  const used = new Set(RuntimePackAsset.map(key));
  // Self-contained runtime packs do not always appear in the NuGet audit.
  // Check the versions selected for this publish, not the SDK on PATH.
  for (const id of used) {
    if (!/^Microsoft\.(NETCore|WindowsDesktop)\.App\.Runtime\.win-/i.test(id))
      continue;
    const match = id.match(/\/10\.0\.(\d+)$/);
    if (!match || Number(match[1]) < 16)
      throw new Error(
        "Windows 构建需要 .NET 10.0.16 或更新的 10.0 运行库，请更新 .NET 10 SDK。当前组件为 " +
          id,
      );
  }
  for (const asset of RuntimePackAsset) {
    if (
      asset.NuGetPackageId === "Microsoft.Windows.SDK.NET.Ref" &&
      !sdkFiles.has(asset.DestinationSubPath)
    )
      throw new Error(
        "请先核对新增 Windows SDK 文件的分发许可：" + asset.DestinationSubPath,
      );
  }
  if (!used.size) throw new Error("Windows 电脑操作组件缺少运行库清单。");
  const sections = [];
  for (const id of [...used].sort()) {
    const root = packs.get(id);
    if (!root) throw new Error("未找到运行库目录 " + id);
    const files = await readdir(root);
    const notices = files
      .filter((file) =>
        /^(?:LICENSE|THIRD-PARTY-NOTICES)(?:\.txt)?$/i.test(file),
      )
      .sort();
    const texts = await Promise.all(
      notices.map(async (file) =>
        (await readFile(path.join(root, file), "utf8")).trim(),
      ),
    );
    if (id.startsWith("Microsoft.Windows.SDK.NET.Ref/") && !texts.length) {
      // Microsoft supplies a license URL instead of a standalone license.
      const spec = files.find((file) =>
        /^microsoft\.windows\.sdk\.net\.ref\.nuspec$/i.test(file),
      );
      if (spec) {
        const metadata = await readFile(path.join(root, spec), "utf8");
        texts.push(
          metadata.match(/<copyright>([^<]+)<\/copyright>/i)?.[1],
          ...RuntimePackAsset.filter((asset) => key(asset) === id)
            .map((asset) => asset.DestinationSubPath)
            .sort(),
          metadata.match(/<licenseUrl>(https:\/\/[^<]+)<\/licenseUrl>/i)?.[1],
          "https://learn.microsoft.com/en-us/legal/windows-sdk/redist#microsoftwindowssdknetref",
        );
      }
    }
    if (!texts.length || texts.some((text) => !text))
      throw new Error("缺少 Windows 运行库声明 " + id);
    sections.push(["=== " + id + " ===", ...texts].join("\n\n"));
  }
  return sections.join("\n\n") + "\n";
}

export async function buildComputerUse(
  platform = process.platform,
  arch = process.arch,
) {
  if (platform !== "darwin" && platform !== "win32") return;
  if (!["x64", "arm64"].includes(arch))
    throw Error(`Unsupported desktop helper architecture: ${arch}`);
  const directory = path.join(root, "dist/computer-use", platform, arch);
  await mkdir(directory, { recursive: true });
  const run = async (file, args, options = {}) => {
    try {
      await execute(file, args, {
        cwd: root,
        maxBuffer: 4 * 1024 * 1024,
        ...options,
      });
    } catch (error) {
      throw Error(
        [error.stdout, error.stderr, error.message].filter(Boolean).join("\n"),
      );
    }
  };
  if (platform === "darwin") {
    await run("/usr/bin/xcrun", [
      "swiftc",
      "-parse-as-library",
      "-O",
      "-target",
      `${arch === "x64" ? "x86_64" : "arm64"}-apple-macos14.0`,
      "apps/desktop/native/macos/ComputerUse.swift",
      "-o",
      path.join(directory, "SelfMeComputerUse"),
    ]);
  } else {
    const cache = path.join(root, ".cache/computer-use-win", arch);
    const inventory = path.join(cache, "runtime-packs.json");
    await run(process.env.SELFME_DOTNET ?? "dotnet", [
      "publish",
      "apps/desktop/native/windows/SelfMeComputerUse.csproj",
      "-c",
      "Release",
      "-r",
      `win-${arch}`,
      "--self-contained",
      "true",
      "-p:PublishSingleFile=true",
      "-p:EnableCompressionInSingleFile=true",
      "-p:IncludeNativeLibrariesForSelfExtract=true",
      "-p:DebugType=None",
      "-getItem:ResolvedRuntimePack,RuntimePackAsset",
      "-getResultOutputFile:" + inventory,
      `-p:BaseIntermediateOutputPath=${cache}${path.sep}`,
      "-o",
      directory,
    ]);
    const { Items } = JSON.parse(await readFile(inventory, "utf8"));
    await writeFile(
      path.join(directory, "THIRD_PARTY_NOTICES.txt"),
      await windowsRuntimeNotices(Items),
    );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await buildComputerUse(process.argv[2], process.argv[3]);
