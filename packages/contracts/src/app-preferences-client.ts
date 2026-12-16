import type { Reply } from "./contracts.ts";
import type { AppLanguage, LanguagePreference } from "./language.ts";

export interface AppPreferencesView extends LanguagePreference {
  keepDisplayAwake: boolean;
  continueTasksWhenLocked: boolean;
  completionSound: boolean;
}

type PreferenceChange =
  | { type: "language"; value: AppLanguage }
  | { type: "keep-display-awake"; value: boolean }
  | { type: "continue-tasks-when-locked"; value: boolean }
  | { type: "completion-sound"; value: boolean };

export interface AppPreferencesClient {
  read(): AppPreferencesView;
  onChange(listener: (view: AppPreferencesView) => void): () => void;
  setLanguage(language: AppLanguage): Promise<Reply<null>>;
  setKeepDisplayAwake(enabled: boolean): Promise<Reply<null>>;
  setContinueTasksWhenLocked(enabled: boolean): Promise<Reply<null>>;
  setCompletionSound(enabled: boolean): Promise<Reply<null>>;
  refresh(): Promise<void>;
}
export function createAppPreferencesClient(
  send: (
    command: { type: "read" } | PreferenceChange,
  ) => Promise<{ view: AppPreferencesView; result: Reply<null> }>,
  initial: AppPreferencesView = {
    revision: -1,
    language: "system",
    locale: "en",
    keepDisplayAwake: false,
    continueTasksWhenLocked: true,
    completionSound: true,
  },
) {
  let view = initial;
  const listeners = new Set<(view: AppPreferencesView) => void>();
  function accept(next: AppPreferencesView) {
    if (
      next.revision < view.revision ||
      JSON.stringify(next) === JSON.stringify(view)
    )
      return;
    view = structuredClone(next);
    for (const listener of listeners) listener(structuredClone(view));
  }
  async function change(command: PreferenceChange): Promise<Reply<null>> {
    try {
      const reply = await send(command);
      accept(reply.view);
      return reply.result;
    } catch {
      return {
        ok: false,
        error:
          command.type === "language"
            ? "未能保存语言偏好，请稍后重试。"
            : "暂时未能保存，请重试。",
      };
    }
  }
  const service: AppPreferencesClient = {
    read: () => structuredClone(view),
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setLanguage: (value) => change({ type: "language", value }),
    setKeepDisplayAwake: (value) =>
      change({ type: "keep-display-awake", value }),
    setContinueTasksWhenLocked: (value) =>
      change({ type: "continue-tasks-when-locked", value }),
    setCompletionSound: (value) => change({ type: "completion-sound", value }),
    async refresh() {
      const reply = await send({ type: "read" });
      accept(reply.view);
    },
  };
  return { service, accept };
}
