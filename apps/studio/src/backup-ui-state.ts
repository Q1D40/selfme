import type { BackupUIState } from "../../../packages/contracts/src/data-backup.ts";
import { backupUIStateSchema } from "../../../packages/contracts/src/data-backup-schema.ts";

const themeKey = "selfme-app-theme";
const draftKey = "selfme-app-drafts";
const appliedKey = "selfme-backup-ui-revision";

export function readBackupUI(storage?: Storage): BackupUIState {
  function read(key: string, fallback: unknown) {
    try {
      return JSON.parse(storage?.getItem(key) ?? "null") ?? fallback;
    } catch {
      return fallback;
    }
  }
  const theme = read(themeKey, "system");
  const drafts = read(draftKey, {});
  return backupUIStateSchema.parse({ theme, drafts });
}

export function applyRestoredBackupUI(
  storage: Storage,
  revision: string,
  data: BackupUIState,
) {
  if (storage.getItem(appliedKey) === revision) return;
  storage.setItem(themeKey, JSON.stringify(data.theme));
  storage.setItem(draftKey, JSON.stringify(data.drafts));
  for (const key of [
    "selfme-app-project",
    "selfme-app-conversation",
    "selfme-app-new-conversation",
    "selfme-app-draft-key",
  ])
    storage.removeItem(key);
  storage.setItem(appliedKey, revision);
}
