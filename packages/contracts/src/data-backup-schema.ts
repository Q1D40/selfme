import { z } from "zod";
import type { BackupCommand, BackupUIState } from "./data-backup.ts";

export const backupUIStateSchema = z
  .object({
    theme: z.enum(["system", "light", "dark"]),
    drafts: z.record(z.string(), z.object({ text: z.string() }).passthrough()),
  })
  .strict() satisfies z.ZodType<BackupUIState>;

export const backupCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("read") }).strict(),
  z.object({ type: z.literal("export"), ui: backupUIStateSchema }).strict(),
  z.object({ type: z.literal("inspect") }).strict(),
  z.object({ type: z.literal("cancel"), id: z.uuid() }).strict(),
  z
    .object({ type: z.literal("locate"), id: z.uuid(), directoryId: z.uuid() })
    .strict(),
  z
    .object({
      type: z.literal("restore"),
      id: z.uuid(),
      ui: backupUIStateSchema,
    })
    .strict(),
  z.object({ type: z.literal("undo"), ui: backupUIStateSchema }).strict(),
  z
    .object({
      type: z.literal("relink"),
      directoryId: z.uuid(),
      ui: backupUIStateSchema,
    })
    .strict(),
  z.object({ type: z.literal("ui") }).strict(),
]) satisfies z.ZodType<BackupCommand>;
