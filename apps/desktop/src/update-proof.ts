import { createPublicKey, verify } from "node:crypto";
import {
  desktopTargets,
  installerName,
  repositorySlug,
  versionParts,
} from "../../../packages/contracts/src/desktop-release.ts";

export interface UpdateFile {
  name: string;
  bytes: number;
  sha256: string;
}

export function updateKey(encoded: string) {
  const key = createPublicKey({
    key: Buffer.from(encoded, "base64"),
    format: "der",
    type: "spki",
  });
  if (
    key.asymmetricKeyType !== "ed25519" ||
    key.export({ type: "spki", format: "der" }).toString("base64") !== encoded
  )
    throw Error("ERR_UPDATE_SIGNATURE_KEY");
  return key;
}

// Bind the four files and the bilingual copy, independent of the transport,
// GitHub asset order, publish time or CRLF conversion. Never trust a key in the feed.
export function releasePayload(
  repository: string,
  version: string,
  files: UpdateFile[],
  notes: string,
) {
  versionParts(version);
  const ordered = desktopTargets.map(({ platform, arch }) => {
    const name = installerName(version, platform, arch);
    const file = files.find((f) => f.name === name);
    if (
      !file ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 1 ||
      file.bytes > 2 ** 31 ||
      !/^[0-9a-f]{64}$/.test(file.sha256)
    )
      throw Error("ERR_UPDATER_INVALID_METADATA");
    return [name, file.bytes, file.sha256];
  });
  if (files.length !== ordered.length)
    throw Error("ERR_UPDATER_INVALID_METADATA");
  return Buffer.from(
    JSON.stringify([
      "selfme-update-v1",
      repositorySlug(repository).toLowerCase(),
      version,
      ordered,
      notes.replace(/\r\n?/g, "\n").trim(),
    ]),
  );
}

export function verifyRelease(
  publicKey: string,
  repository: string,
  version: string,
  files: UpdateFile[],
  body: string,
) {
  // A leading comment preserves GitHub's visible notes and the exact set of
  // five attachments expected by 0.1.0 and 0.1.1.
  const header = /^<!-- selfme-update-v1:([A-Za-z0-9+/]{86}==) -->\r?\n/.exec(
    body,
  );
  if (!header) throw Error("ERR_UPDATE_SIGNATURE_MISSING");
  const notes = body.slice(header[0].length).trim();
  if (
    !verify(
      null,
      releasePayload(repository, version, files, notes),
      updateKey(publicKey),
      Buffer.from(header[1], "base64"),
    )
  )
    throw Error("ERR_UPDATE_SIGNATURE_INVALID");
  return notes;
}
