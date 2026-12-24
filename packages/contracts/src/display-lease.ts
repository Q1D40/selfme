import { z } from "zod";

// Cross-process mutual exclusion only. The owner keeps its own input and capture implementation.
export const displayLease = z
  .object({
    type: z.enum(["reserveDisplay", "release"]),
    id: z.string().uuid(),
  })
  .strict();
export type DisplayLease = z.infer<typeof displayLease>;
export type LeaseResult =
  { ok: true } | { ok: false; error: "busy" | "closed" | "timeout" | "locked" };
