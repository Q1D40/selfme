import path from "node:path";
import { constants, createWriteStream } from "node:fs";
import { mkdtemp, open, realpath, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import {
  resourceFileStamp,
  type LocalResourceFile,
} from "../../../packages/contracts/src/resource-preview.ts";

export async function saveResourceCopy(
  source: LocalResourceFile,
  destination: string,
) {
  const samePath =
    process.platform === "win32"
      ? source.path.toLowerCase() === destination.toLowerCase()
      : source.path === destination;
  if (samePath) throw new Error("请为副本选择不同的保存位置。");
  if ((await realpath(source.path)) !== source.path)
    throw new Error("文件位置已变化，请重新打开后再保存。");
  const file = await open(
    source.path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const original = await file.stat();
    if (!original.isFile() || resourceFileStamp(original) !== source.stamp)
      throw new Error("文件已变化，请重新打开后再保存。");
    const directory = await mkdtemp(
      path.join(path.dirname(destination), ".selfme-save-"),
    );
    try {
      const temporary = path.join(directory, "copy");
      await pipeline(
        file.createReadStream({ autoClose: false }),
        createWriteStream(temporary),
      );
      if (resourceFileStamp(await file.stat()) !== source.stamp)
        throw new Error("文件已变化，请重新打开后再保存。");
      await rename(temporary, destination);
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    await file.close();
  }
}
