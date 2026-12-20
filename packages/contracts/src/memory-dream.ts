import { preferenceArea, preferenceLength } from "./personal-memory.ts";
import { z } from "zod";
import { contextSourceSchema } from "./project-context.ts";
import type { ContextRef, ContextSource } from "./project-context.ts";
import type { Run } from "./contracts.ts";
import { nativeThreadTool, type AgentToolId } from "./ui-services.ts";

export function projectDreamTool(
  runs: readonly Pick<
    Run,
    "projectId" | "agent" | "status" | "toolId" | "threadId" | "updatedAt"
  >[],
  projectId: string,
  fallback: AgentToolId,
): AgentToolId {
  const latest = runs
    .filter(
      (run) =>
        run.projectId === projectId && !run.agent && run.status === "completed",
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return (
    latest?.toolId ??
    (latest?.threadId ? nativeThreadTool(latest.threadId) : fallback)
  );
}

export type DreamPhase = "reading" | "consolidating" | "checking";
export interface DreamEffect {
  topic: string;
  action: "learned" | "refined" | "merged" | "forgotten";
}
export interface DreamJobView {
  id: string;
  projectId: string;
  projectName: string;
  toolId: AgentToolId;
  status: "running" | "waiting" | "paused" | "completed" | "failed";
  phase: DreamPhase;
  reason: string;
  startedAt: string;
  finishedAt: string | null;
  effects: DreamEffect[];
  personalCount?: number;
}
export interface MemoryDreamView {
  revision: number;
  enabled: boolean;
  job: DreamJobView | null;
  history: DreamJobView[];
  project: { id: string; name: string } | null;
  blockedReason: string;
}
export const memoryDreamCommands = [
  z
    .object({
      type: z.literal("memory.dream.configure"),
      enabled: z.boolean(),
      expectedRevision: z.number().int().nonnegative(),
      commandId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("memory.dream.control"),
      action: z.enum(["start", "pause", "resume"]),
      jobId: z.string().uuid().nullable(),
      projectId: z.string().uuid().nullable(),
      commandId: z.string().uuid(),
    })
    .strict(),
] as const;

const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();
export const projectDreamReportSchema = z
  .object({
    basis: z.string().regex(/^[a-f0-9]{64}$/),
    lessons: z
      .array(
        z
          .object({
            targetId: z.string().uuid().nullable(),
            targetVersion: z.number().int().positive().nullable(),
            topic: z.string().trim().min(1).max(200),
            body: z.string().trim().min(1).max(2000),
            applicability: z.string().trim().min(1).max(1000),
            basedOn: z.array(ref).max(12),
            sources: z.array(contextSourceSchema).min(1).max(3),
          })
          .strict()
          .refine((v) => (v.targetId === null) === (v.targetVersion === null)),
      )
      .max(8),
    merges: z.array(z.object({ keep: ref, duplicate: ref }).strict()).max(8),
    forgets: z
      .array(
        z
          .object({
            target: ref,
            reason: z.string().trim().min(1).max(600),
            sources: z.array(contextSourceSchema).min(1).max(3),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();
export const dreamReportSchema = projectDreamReportSchema.extend({
  preferences: z
    .array(
      z
        .object({
          inputIds: z.array(z.string().uuid()).length(2),
          text: z.string().trim().min(4).max(preferenceLength),
          area: preferenceArea,
        })
        .strict(),
    )
    .max(3)
    .optional(),
});
export type DreamReport = z.infer<typeof dreamReportSchema>;
export interface DreamSource extends ContextSource {
  hash: string;
}
export interface DreamJob extends DreamJobView {
  personal?: { revision: number; inputIds: string[] };
  basis: string;
  projectRevision: number;
  material: string;
  sources: DreamSource[];
  refs: ContextRef[];
  threadId: string | null;
  turnId: string | null;
  staged: DreamReport | null;
  automatic: boolean;
  touchedAt: number;
  attempts?: number;
}
