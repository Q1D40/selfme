import { z } from "zod";

/** A derived navigation note. It never changes project decisions or grants authority. */
const source = z
  .object({
    runId: z.string().uuid(),
    type: z.enum(["input", "item"]),
    id: z.string().min(1).max(500),
    quote: z.string().trim().min(1).max(600),
  })
  .strict();
export const contextCheckpointSchema = z
  .object({
    basis: z.string().regex(/^[a-f0-9]{64}$/),
    basisRunRevision: z.number().int().positive(),
    basisProjectRevision: z.number().int().nonnegative(),
    notes: z
      .array(
        z
          .object({
            kind: z.enum(["progress", "unresolved", "next"]),
            text: z.string().trim().min(1).max(900),
            sources: z.array(source).min(1).max(3),
          })
          .strict(),
      )
      .min(1)
      .max(12),
  })
  .strict();
export type ContextCheckpointReport = z.infer<typeof contextCheckpointSchema>;
export interface ContextSourcePointer {
  runId: string;
  type: "input" | "item";
  id: string;
  hash: string;
}
export interface ContextCheckpoint {
  id: string;
  owner: string;
  projectId: string;
  revision: number;
  projectRevision: number;
  kind: "extractive" | "semantic";
  basis: string;
  notes: ContextCheckpointReport["notes"];
  sources: ContextSourcePointer[];
  sourceCount: number;
  omittedSources: number;
  createdAt: string;
}
export const contextHistorySchema = z
  .object({
    offset: z.number().int().nonnegative().max(1000000),
    limit: z.number().int().positive().max(40),
    query: z.string().trim().max(2000).optional(),
  })
  .strict();
