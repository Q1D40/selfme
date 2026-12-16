import type { AgentToolId } from "../../contracts/src/ui-services.ts";

type Platform = "darwin" | "win32";
type Arch = "arm64" | "x64";
type Version = [number, number, number, string[]];

export function releaseVersion(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const version = value.trim().replace(/^v/, "");
  if (
    version.length <= 128 &&
    /^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.test(
      version,
    )
  )
    return version;
}

function versionParts(value: string): Version {
  const [base, ...suffix] = value.split("+")[0].split("-");
  const [major, minor, patch] = base.split(".").map(Number);
  return [
    major,
    minor,
    patch,
    suffix.length ? suffix.join("-").split(".") : [],
  ];
}

export function isNewerToolVersion(latest: string, installed: string): boolean {
  const left = releaseVersion(latest),
    right = releaseVersion(installed);
  if (!left || !right) return false;
  const [major, minor, patch, pre] = versionParts(left);
  const [oldMajor, oldMinor, oldPatch, oldPre] = versionParts(right);
  const baseOrder = major - oldMajor || minor - oldMinor || patch - oldPatch;
  if (baseOrder) return baseOrder > 0;
  if (!pre.length || !oldPre.length) return !pre.length && !!oldPre.length;
  for (let i = 0; i < Math.max(pre.length, oldPre.length); i++) {
    const a = pre[i],
      b = oldPre[i];
    if (a === b) continue;
    if (a === undefined || b === undefined) return a !== undefined;
    const aNumeric = /^\d+$/.test(a),
      bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      if (BigInt(a) === BigInt(b)) continue;
      return BigInt(a) > BigInt(b);
    }
    return aNumeric !== bNumeric ? bNumeric : a > b;
  }
  return false;
}

type NpmDistribution = { kind: "npm"; name: string; command: string };
type NativeDistribution = { kind: "native"; command: string };
export const toolDistributions: Record<
  AgentToolId,
  NpmDistribution | NativeDistribution
> = {
  codex: { kind: "npm", name: "@openai/codex", command: "codex" },
  claude: { kind: "native", command: "claude" },
  antigravity: { kind: "native", command: "agy" },
  grok: { kind: "native", command: "grok" },
  qwen: { kind: "npm", name: "@qwen-code/qwen-code", command: "qwen" },
  kimi: { kind: "native", command: "kimi" },
  minimax: { kind: "npm", name: "@minimax-ai/code", command: "mcode" },
  dsh: { kind: "npm", name: "@deepseek-ai/dsh", command: "dsh" },
};

const npmRegistry = "https://registry.npmjs.org/";
const claudeReleases = "https://downloads.claude.ai/claude-code-releases";
const kimiReleases = "https://code.kimi.com/kimi-code";
const antigravityReleases =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const grokReleases = [
  "https://x.ai/cli",
  "https://storage.googleapis.com/grok-build-public-artifacts/cli",
] as const;

export type NativeDownload = {
  url: string;
  checksum?: { algorithm: "sha256" | "sha512"; value: string };
  archiveMember?: string;
  compression?: "gzip";
};
export type ToolRelease =
  | { version: string; kind: "npm"; name: string; command: string }
  | {
      version: string;
      kind: "native";
      command: string;
      download: NativeDownload;
      fallback?: NativeDownload;
    };

export type ReleaseReader = (url: string) => Promise<string>;
const invalidRelease = () =>
  new Error("未能读取工具官方发布信息。请稍后重试。");
const unsupported = () => new Error("官方暂未提供适用于此系统的安装包。");
function versionOf(value: unknown) {
  const version = releaseVersion(value);
  if (!version) throw invalidRelease();
  return version;
}
function checksumOf(value: unknown, algorithm: "sha256" | "sha512") {
  const hex = algorithm === "sha256" ? /^[a-f0-9]{64}$/i : /^[a-f0-9]{128}$/i;
  if (typeof value !== "string" || !hex.test(value)) throw invalidRelease();
  return { algorithm, value: value.toLowerCase() };
}

async function npmRelease(source: NpmDistribution, read: ReleaseReader) {
  const info = JSON.parse(
    await read(npmRegistry + encodeURIComponent(source.name) + "/latest"),
  );
  if (info?.name !== source.name) throw invalidRelease();
  return { ...source, version: versionOf(info.version) };
}

async function manifestRelease(
  tool: "claude" | "kimi",
  platform: Platform,
  arch: Arch,
  read: ReleaseReader,
) {
  const base = tool === "claude" ? claudeReleases : kimiReleases;
  const version = versionOf(await read(base + "/latest"));
  const target = platform + "-" + arch;
  const folder =
    (tool === "claude" ? base : base + "/binaries") + "/" + version;
  const manifest = JSON.parse(await read(folder + "/manifest.json"));
  if (versionOf(manifest?.version) !== version) throw invalidRelease();
  const entry = manifest.platforms?.[target];
  if (!entry) throw unsupported();
  const suffix = platform === "win32" ? ".exe" : "";
  const command = tool === "claude" ? "claude" : "kimi";
  const url =
    tool === "claude"
      ? folder + "/" + target + "/claude" + suffix
      : folder + "/kimi-code-" + target + suffix;
  const direct = { url, checksum: checksumOf(entry.checksum, "sha256") };
  const compressed =
    tool === "claude"
      ? await claudeCompressedRelease(target, version, suffix, read).catch(
          () => undefined,
        )
      : undefined;
  return {
    version,
    kind: "native" as const,
    command,
    download: compressed ?? direct,
    fallback: compressed ? direct : undefined,
  };
}

async function claudeCompressedRelease(
  target: string,
  version: string,
  suffix: string,
  read: ReleaseReader,
): Promise<NativeDownload | undefined> {
  const packageName = "@anthropic-ai/claude-code-" + target;
  const info = JSON.parse(
    await read(npmRegistry + encodeURIComponent(packageName) + "/" + version),
  );
  if (info?.name !== packageName || versionOf(info?.version) !== version)
    throw invalidRelease();
  const url =
    npmRegistry +
    packageName +
    "/-/claude-code-" +
    target +
    "-" +
    version +
    ".tgz";
  const integrity = info.dist?.integrity?.match(
    /^sha512-([A-Za-z0-9+/]{86}==)$/,
  )?.[1];
  if (info.dist?.tarball !== url || !integrity) throw invalidRelease();
  return {
    url,
    archiveMember: "package/claude" + suffix,
    checksum: checksumOf(
      Buffer.from(integrity, "base64").toString("hex"),
      "sha512",
    ),
  };
}

async function antigravityRelease(
  platform: Platform,
  arch: Arch,
  read: ReleaseReader,
) {
  const target =
    (platform === "win32" ? "windows" : platform) +
    "_" +
    (arch === "x64" ? "amd64" : arch);
  const manifest = JSON.parse(
    await read(antigravityReleases + "/" + target + ".json"),
  );
  const version = versionOf(manifest?.version);
  const url = new URL(manifest.url);
  if (
    url.origin !== "https://storage.googleapis.com" ||
    url.username ||
    url.password ||
    !url.pathname.startsWith(
      "/antigravity-public/antigravity-cli/" + version + "-",
    ) ||
    !url.pathname.endsWith(platform === "win32" ? ".exe" : ".tar.gz")
  )
    throw invalidRelease();
  return {
    version,
    kind: "native" as const,
    command: "agy",
    download: {
      url: url.href,
      checksum: checksumOf(manifest.sha512, "sha512"),
      archiveMember: platform === "darwin" ? "antigravity" : undefined,
    },
  };
}

async function grokRelease(
  platform: Platform,
  arch: Arch,
  read: ReleaseReader,
): Promise<ToolRelease> {
  const windows = platform === "win32";
  const resolve = async (
    root: string,
    mirror: string,
  ): Promise<ToolRelease> => {
    const base = root + "/unified";
    const version = versionOf(
      await read(base + (windows ? "/latest-windows" : "/latest")),
    );
    const artifact = (architecture: Arch) =>
      "agent-host-" +
      version +
      "-" +
      (windows ? "windows" : "macos") +
      "-" +
      (architecture === "arm64" ? "aarch64" : "x86_64") +
      (windows ? ".exe" : "");
    let name = artifact(arch);
    let digest: string;
    try {
      digest = await read(base + "/" + name + ".sha256");
    } catch (error) {
      if (!windows || arch !== "arm64") throw error;
      // The official Windows installer uses an emulated x64 build when ARM64 isn't published.
      name = artifact("x64");
      digest = await read(base + "/" + name + ".sha256");
    }
    const checksum = checksumOf(digest.trim().split(/\s+/, 1)[0], "sha256");
    return {
      version,
      kind: "native",
      command: "grok",
      download: {
        url: base + "/" + name + ".gz",
        checksum,
        compression: "gzip",
      },
      fallback: { url: mirror + "/unified/" + name, checksum },
    };
  };
  return resolve(grokReleases[0], grokReleases[1]).catch(() =>
    resolve(grokReleases[1], grokReleases[0]),
  );
}

export async function grokWindowsCompanions(
  publicVersion: string | undefined,
  arch: Arch,
  read: ReleaseReader,
) {
  let base: string = grokReleases[0];
  const version = versionOf(
    publicVersion ??
      (await read(base + "/stable").catch(() => {
        base = grokReleases[1];
        return read(base + "/stable");
      })),
  );
  const target = arch === "arm64" ? "windows-aarch64" : "windows-x86_64";
  return Object.fromEntries(
    ["grove", "grove-fsmonitor", "grove-credential"].map((name) => [
      name + ".exe",
      { url: base + "/" + name + "-" + version + "-" + target + ".exe" },
    ]),
  );
}

/** Sources used by the tools' official installers or public npm releases. */
export async function fetchToolRelease(
  tool: AgentToolId,
  platform: NodeJS.Platform,
  arch: string,
  read: ReleaseReader,
): Promise<ToolRelease> {
  if (
    (platform !== "darwin" && platform !== "win32") ||
    (arch !== "arm64" && arch !== "x64")
  )
    throw unsupported();
  const source = toolDistributions[tool];
  if (source.kind === "npm") return npmRelease(source, read);
  switch (tool) {
    case "claude":
    case "kimi":
      return manifestRelease(tool, platform, arch, read);
    case "antigravity":
      return antigravityRelease(platform, arch, read);
    case "grok":
      return grokRelease(platform, arch, read);
    default:
      throw unsupported();
  }
}
