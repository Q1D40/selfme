import { safeStorage } from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export class ConnectorVault {
  private pending = Promise.resolve<unknown>(null);
  constructor(
    private readonly file: string,
    private readonly service: string,
    private readonly maxLength = 2048,
  ) {}

  private async assertAvailable() {
    if (
      !(await safeStorage.isAsyncEncryptionAvailable()) ||
      (process.platform === "linux" &&
        ["basic_text", "unknown"].includes(
          safeStorage.getSelectedStorageBackend(),
        ))
    )
      throw Error(`系统安全存储不可用，无法保存 ${this.service} 授权。`);
  }

  // Launching the app must not unlock or decrypt an unused credential.
  async hasEntry(): Promise<boolean> {
    await this.pending.catch(() => {});
    const entry = await stat(this.file).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
    return !!entry?.isFile() && entry.size > 0;
  }

  private async write(value: string) {
    await this.assertAvailable();
    const encoded = await safeStorage.encryptStringAsync(value);
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, encoded, { mode: 0o600, flag: "wx" });
      await rename(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  command(action: unknown, value: unknown): Promise<string | null> {
    const result = this.pending
      .catch(() => {})
      .then(() => this.dispatch(action, value));
    this.pending = result;
    return result;
  }

  private async dispatch(
    action: unknown,
    value: unknown,
  ): Promise<string | null> {
    if (
      action === "write" &&
      typeof value === "string" &&
      value.length <= this.maxLength
    ) {
      await this.write(value);
      return null;
    }
    if (action === "clear") {
      await rm(this.file, { force: true });
      return null;
    }
    if (action !== "read") throw Error("无效的连接器安全存储操作。");
    const bytes = await readFile(this.file).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
    if (!bytes) return null;
    if (bytes.length > Math.max(8192, this.maxLength * 4 + 1024))
      throw Error(`无法读取此设备保存的 ${this.service} 授权。`);
    await this.assertAvailable();
    let decoded = await safeStorage.decryptStringAsync(bytes);
    if (decoded.shouldReEncrypt) {
      decoded = await safeStorage.decryptStringAsync(bytes);
      await this.write(decoded.result);
    }
    return decoded.result;
  }
}
