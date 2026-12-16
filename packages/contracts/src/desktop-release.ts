/** The same four filenames are used for packaging, verification and update checks. */
export const selfMeRepository = "https://github.com/Q1D40/selfme";
export const desktopReleaseFeed = "https://selfme.ai/release-state.json";

export const desktopPlatforms = ["darwin", "win32"] as const;
export const desktopArchitectures = ["arm64", "x64"] as const;
export const desktopTargets = desktopPlatforms.flatMap((platform) =>
  desktopArchitectures.map((arch) => ({ platform, arch })),
);

/** SHA256SUMS is UTF-8 in desktopTargets order, independent of GitHub's asset order. */
export function checksumList(
  files: readonly { name: string; sha256: string }[],
) {
  return files.map((file) => file.sha256 + "  " + file.name + "\n").join("");
}

export function repositorySlug(repository: string) {
  const match = /^https:\/\/github\.com\/([a-z\d-]+\/[a-z\d_.-]+)\/?$/i.exec(
    repository,
  );
  if (!match || /\/\.{1,2}$/.test(match[1]))
    throw Error("ERR_UPDATER_INVALID_REPOSITORY");
  return match[1];
}

export function versionParts(version: string) {
  const parts = version.split(".").map(Number);
  if (
    parts.length !== 3 ||
    parts.some((v) => !Number.isSafeInteger(v) || v < 0) ||
    parts.join(".") !== version
  )
    throw Error("ERR_UPDATER_INVALID_VERSION");
  return parts;
}

export function installerName(version: string, platform: string, arch: string) {
  versionParts(version);
  if (
    !desktopTargets.some(
      (target) => target.platform === platform && target.arch === arch,
    )
  )
    throw Error("ERR_UPDATER_NO_COMPATIBLE_PACKAGE");
  return platform === "darwin"
    ? `SelfMe-${version}-macOS-${arch}.dmg`
    : `SelfMe-${version}-Windows-${arch}.exe`;
}

export function installerURL(
  repository: string,
  version: string,
  platform: string,
  arch: string,
) {
  return `https://github.com/${repositorySlug(repository)}/releases/download/v${version}/${installerName(version, platform, arch)}`;
}

/** A release body has one second-level heading per language, with optional subsections. */
export function localizedReleaseNotes(body: string, locale: "en" | "zh-CN") {
  const sections = body.split(/^##[ \t]+(English|简体中文)[ \t]*\r?$/im);
  if (sections.length === 1) return body.trim();
  const index = sections.findIndex(
    (v, i) =>
      i % 2 === 1 &&
      v.toLowerCase() === (locale === "en" ? "english" : "简体中文"),
  );
  return sections[index < 0 ? 2 : index + 1].trim();
}
