import { appendFile, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  awakenTrace,
  type AwakenTrace,
} from "../../../packages/contracts/src/awaken.ts";

// Restrict the on-disk format to fixed enums, duration and clock time.
// This is outside the chat store. Do not write sessions, targets, user data or exceptions.
export function createAwakenLog(dir: string) {
  const folder = path.join(dir, "diagnostics");
  const file = path.join(folder, "awaken.jsonl");
  const schema = awakenTrace.omit({ id: true, type: true });
  let queue = Promise.resolve();
  return (record: Omit<AwakenTrace, "id" | "type">) => {
    const checked = schema.safeParse(record);
    if (!checked.success) return queue;
    const line =
      JSON.stringify({ time: new Date().toISOString(), ...checked.data }) +
      "\n";
    queue = queue
      .then(async () => {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const info = await stat(file).catch(() => undefined);
        const write =
          info &&
          (info.size >= 128 * 1024 || Date.now() - info.mtimeMs > 7 * 86400000)
            ? writeFile
            : appendFile;
        await write(file, line, { mode: 0o600 });
      })
      .catch(() => {});
    return queue;
  };
}
