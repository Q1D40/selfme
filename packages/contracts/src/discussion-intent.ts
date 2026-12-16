import { z } from "zod";

export const DISCUSSION_TOOL_NAME = "selfme_discussions";

const id = z.string().uuid();
const summary = z.string().trim().min(1).max(360);
const quote = z.string().trim().min(1).max(1200);
const offset = z.number().int().min(0).max(10000);
const evidenceIds = z.array(z.string().min(1).max(500)).min(1).max(10);
const target = z.discriminatedUnion("by", [
  z.object({ by: z.literal("id"), id }).strict(),
  z
    .object({
      by: z.literal("number"),
      number: z.number().int().min(1).max(1000),
    })
    .strict(),
]);
const actions = z
  .array(
    z.discriminatedUnion("action", [
      z
        .object({
          action: z.literal("save"),
          title: z.string().trim().min(1).max(160),
        })
        .strict(),
      z
        .object({
          action: z.literal("list"),
          includeHistory: z.boolean().optional(),
        })
        .strict(),
      z.object({ action: z.literal("explain"), target }).strict(),
      z
        .object({
          action: z.literal("settle"),
          target,
          summary: summary
            .optional()
            .describe(
              "Omit when the user only ends the discussion. Summarize an actual decision in the user's request.",
            ),
          needsImplementation: z.boolean(),
        })
        .strict(),
      z.object({ action: z.literal("reopen"), target }).strict(),
      z
        .object({ action: z.literal("confirmImplementation"), target, summary })
        .strict(),
      z
        .object({
          action: z.literal("clarify"),
          question: z.string().trim().min(1).max(240),
        })
        .strict(),
    ]),
  )
  .min(1)
  .max(12);
export const discussionPlanSchema = z
  .object({
    mode: z.enum(["discussion", "mixed"]),
    quote,
    language: z.enum(["zh-CN", "en"]),
    actions,
  })
  .strict();
export type DiscussionPlan = z.infer<typeof discussionPlanSchema>;
export type DiscussionAction = DiscussionPlan["actions"][number];

export const discussionIntakeSchema = z.union([
  z.object({ mode: z.literal("conversation") }).strict(),
  discussionPlanSchema,
]);

export const discussionToolSchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("read"),
      offset: offset.optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("apply"),
      inputId: id,
      plan: discussionPlanSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal("linkImplementation"),
      inputId: id,
      target,
      quote,
    })
    .strict(),
  z
    .object({
      operation: z.literal("reportImplementation"),
      noteId: id,
      summary,
      resultItemIds: evidenceIds,
      verificationItemIds: evidenceIds,
    })
    .strict(),
]);

// Tool clients require an object at the root. The runtime validates each operation with the union above.
export const discussionToolParameters = z
  .object({
    operation: z.enum([
      "read",
      "apply",
      "linkImplementation",
      "reportImplementation",
    ]),
    offset: offset.optional().describe("Use only to read the next page."),
    inputId: id
      .optional()
      .describe(
        "Required for apply and linkImplementation. Copy the current discussionInput.inputId.",
      ),
    plan: discussionPlanSchema.optional().describe("Required for apply."),
    target: target.optional().describe("Required for linkImplementation."),
    quote: quote
      .optional()
      .describe(
        "Required for linkImplementation. Quote the current user's words.",
      ),
    noteId: id.optional().describe("Required for reportImplementation."),
    summary: summary.optional().describe("Required for reportImplementation."),
    resultItemIds: evidenceIds
      .optional()
      .describe("Required for reportImplementation."),
    verificationItemIds: evidenceIds
      .optional()
      .describe("Required for reportImplementation."),
  })
  .strict();

export type DiscussionTarget = z.infer<typeof target>;
export type DiscussionToolCall = z.infer<typeof discussionToolSchema>;
