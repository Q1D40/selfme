import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  isAppLanguage,
  resolveAppLocale,
} from "../../../packages/contracts/src/language.ts";
import type { AppPreferencesView } from "../../../packages/contracts/src/app-preferences-client.ts";
import type { Reply } from "../../../packages/contracts/src/contracts.ts";

const preferencesCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("read") }).strict(),
  z
    .object({
      type: z.literal("language"),
      value: z.enum(["system", "zh-CN", "en"]),
    })
    .strict(),
  z
    .object({ type: z.literal("keep-display-awake"), value: z.boolean() })
    .strict(),
  z
    .object({
      type: z.literal("continue-tasks-when-locked"),
      value: z.boolean(),
    })
    .strict(),
  z
    .object({ type: z.literal("completion-sound"), value: z.boolean() })
    .strict(),
]);
export class AppPreferences {
  private state: AppPreferencesView;
  private saving: Promise<void> = Promise.resolve();
  constructor(
    private options: {
      filename: string;
      systemLanguages: () => readonly string[];
      changed: (view: AppPreferencesView) => void;
    },
  ) {
    this.state = {
      revision: 0,
      language: "system",
      locale: resolveAppLocale("system", options.systemLanguages()),
      keepDisplayAwake: false,
      continueTasksWhenLocked: true,
      completionSound: true,
    };
  }
  async start() {
    try {
      const saved = JSON.parse(await readFile(this.options.filename, "utf8"));
      if (isAppLanguage(saved?.language)) this.state.language = saved.language;
      if (typeof saved?.keepDisplayAwake === "boolean")
        this.state.keepDisplayAwake = saved.keepDisplayAwake;
      if (typeof saved?.continueTasksWhenLocked === "boolean")
        this.state.continueTasksWhenLocked = saved.continueTasksWhenLocked;
      if (typeof saved?.completionSound === "boolean")
        this.state.completionSound = saved.completionSound;
    } catch {
      /* A missing or corrupt preference file falls back to application defaults. */
    }
    this.refreshSystem();
  }
  read() {
    return structuredClone(this.state);
  }
  refreshSystem() {
    const locale = resolveAppLocale(
      this.state.language,
      this.options.systemLanguages(),
    );
    if (locale !== this.state.locale) {
      this.state = { ...this.state, locale, revision: this.state.revision + 1 };
      this.publish();
    }
  }
  private publish() {
    try {
      this.options.changed(this.read());
    } catch (error) {
      console.warn("[SelfMe Preferences]", error);
    }
  }
  async command(
    value: unknown,
  ): Promise<{ view: AppPreferencesView; result: Reply<null> }> {
    const parsed = preferencesCommandSchema.safeParse(value);
    try {
      if (!parsed.success) throw parsed.error;
      const command = parsed.data;
      if (command.type === "read") this.refreshSystem();
      else {
        const operation = this.saving
          .catch(() => {})
          .then(async () => {
            const saved = {
              language:
                command.type === "language"
                  ? command.value
                  : this.state.language,
              keepDisplayAwake:
                command.type === "keep-display-awake"
                  ? command.value
                  : this.state.keepDisplayAwake,
              continueTasksWhenLocked:
                command.type === "continue-tasks-when-locked"
                  ? command.value
                  : this.state.continueTasksWhenLocked,
              completionSound:
                command.type === "completion-sound"
                  ? command.value
                  : this.state.completionSound,
            };
            const filename = this.options.filename;
            await mkdir(path.dirname(filename), { recursive: true });
            await writeFile(filename + ".tmp", JSON.stringify(saved) + "\n", {
              mode: 0o600,
            });
            await rename(filename + ".tmp", filename);
            this.state = {
              ...saved,
              locale: resolveAppLocale(
                saved.language,
                this.options.systemLanguages(),
              ),
              revision: this.state.revision + 1,
            };
            this.publish();
          });
        this.saving = operation;
        await operation;
      }
      return { view: this.read(), result: { ok: true, value: null } };
    } catch {
      return {
        view: this.read(),
        result: {
          ok: false,
          error:
            parsed.data?.type === "language"
              ? "未能保存语言偏好，请稍后重试。"
              : "暂时未能保存，请重试。",
        },
      };
    }
  }
  close() {
    return this.saving.catch(() => {});
  }
}
