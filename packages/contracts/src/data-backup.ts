import type { Reply } from "./contracts.ts";

export const backupExtension = "selfme-backup";

export type BackupUIState = {
  theme: "system" | "light" | "dark";
  drafts: Record<string, { text: string } & Record<string, unknown>>;
};

export interface BackupDirectory {
  id: string;
  path: string;
  projects: string[];
  replacement?: string;
}

export interface BackupContents {
  createdAt: string;
  projects: number;
  conversations: number;
  files: number;
  localDirectories: number;
  skippedLinks: number;
}

export interface BackupPreview extends BackupContents {
  id: string;
  name: string;
  replacesData: boolean;
  directories: BackupDirectory[];
}

export interface BackupState {
  restoredAt?: string;
  recoveryPoint?: string;
  directories: BackupDirectory[];
}

export type BackupCommand =
  | { type: "read" }
  | { type: "export"; ui: BackupUIState }
  | { type: "inspect" }
  | { type: "cancel"; id: string }
  | { type: "locate"; id: string; directoryId: string }
  | { type: "restore"; id: string; ui: BackupUIState }
  | { type: "undo"; ui: BackupUIState }
  | { type: "relink"; directoryId: string; ui: BackupUIState }
  | { type: "ui" };

type BackupReplies = {
  read: BackupState;
  export: { name: string } | null;
  inspect: BackupPreview | null;
  cancel: null;
  locate: BackupPreview | null;
  restore: null;
  undo: null;
  relink: null;
  ui: { revision: string; data: BackupUIState } | null;
};

export interface BackupClient {
  read(): Promise<Reply<BackupState>>;
  export(ui: BackupUIState): Promise<Reply<{ name: string } | null>>;
  inspect(): Promise<Reply<BackupPreview | null>>;
  cancel(id: string): Promise<Reply<null>>;
  locate(id: string, directoryId: string): Promise<Reply<BackupPreview | null>>;
  restore(id: string, ui: BackupUIState): Promise<Reply<null>>;
  undo(ui: BackupUIState): Promise<Reply<null>>;
  relink(directoryId: string, ui: BackupUIState): Promise<Reply<null>>;
  restoredUI(): Promise<
    Reply<{ revision: string; data: BackupUIState } | null>
  >;
}

export function createBackupClient(
  send: <T extends BackupCommand>(
    command: T,
  ) => Promise<Reply<BackupReplies[T["type"]]>>,
): BackupClient {
  return {
    read: () => send({ type: "read" }),
    export: (ui) => send({ type: "export", ui }),
    inspect: () => send({ type: "inspect" }),
    cancel: (id) => send({ type: "cancel", id }),
    locate: (id, directoryId) => send({ type: "locate", id, directoryId }),
    restore: (id, ui) => send({ type: "restore", id, ui }),
    undo: (ui) => send({ type: "undo", ui }),
    relink: (directoryId, ui) => send({ type: "relink", directoryId, ui }),
    restoredUI: () => send({ type: "ui" }),
  };
}
