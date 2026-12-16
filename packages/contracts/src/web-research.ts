import { z } from "zod";

const term = z.string().trim().min(1).max(420);
export const webResearchSchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("search"),
      query: term.describe(
        "Concise public search terms in the relevant language.",
      ),
      subject: term
        .max(120)
        .optional()
        .describe(
          "If known, the exact public name of the organization, product or topic, without the question. Infer this yourself.",
        ),
    })
    .strict(),
  z
    .object({
      operation: z.literal("read"),
      url: z.string().max(8192),
      findText: z.string().trim().min(1).max(180).optional(),
      offset: z.number().int().min(0).max(1000000).optional(),
    })
    .strict(),
]);
export type WebResearchCall = z.infer<typeof webResearchSchema>;
// Some native CLIs only accept an object at the root of a tool definition.
export const WEB_RESEARCH_TOOL = {
  type: "function" as const,
  name: "selfme_web",
  description:
    "Search or read the public web without opening a browser window. Prefer working native web search/fetch; use this when it is absent, empty, irrelevant or cannot read the original. Search with concise public keywords and an optional known subject. When you know the publisher but its overview omits the requested detail, search for 'site:hostname specific terms' in the publisher's language; this also checks its own public search. Read the relevant original URL. Use findText to locate a phrase, offset for more text, or siteSearchURL to search the publisher. Candidate links and search snippets are leads only. Report any remaining gap. Public GET only; never send private material. Use the browser for a page the user wants to see or interact with.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["operation"],
    properties: {
      operation: { type: "string", enum: ["search", "read"] },
      query: {
        type: "string",
        description:
          "Required for search. Public keywords, optionally scoped to a publisher with site:hostname.",
      },
      subject: {
        type: "string",
        description: "Optional known public name for search; omit if unknown.",
      },
      url: {
        type: "string",
        description: "Required for read. An actual public HTTP(S) URL.",
      },
      findText: {
        type: "string",
        description: "Optional phrase to locate on the original page.",
      },
      offset: {
        type: "integer",
        minimum: 0,
        description: "Optional character offset for a long original.",
      },
    },
  },
};
