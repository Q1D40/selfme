import { z } from "zod";

const composerReferenceSourceSchema = z
  .object({
    kind: z.enum([
      "message",
      "artifact",
      "resource",
      "outline",
      "discussion",
      "improvement",
      "skill",
      "plugin",
      "connector",
      "browser",
      "computer",
      "creation",
    ]),
    id: z.string().min(1).max(16000),
    label: z.string().min(1).max(512),
    excerpt: z.string().max(2000).optional(),
    conversationId: z.string().min(1).max(256).optional(),
    projectId: z.string().min(1).max(256).optional(),
    runId: z.string().min(1).max(256).optional(),
    revision: z.string().max(256).optional(),
    path: z.string().max(16000).optional(),
    location: z.string().max(256).optional(),
  })
  .strict();

export type ComposerReferenceSource = z.infer<
  typeof composerReferenceSourceSchema
>;
export const composerReferencesSchema = z
  .array(
    z
      .object({
        start: z.number().int().nonnegative(),
        end: z.number().int().positive(),
        source: composerReferenceSourceSchema,
      })
      .strict(),
  )
  .max(64);
export type ComposerReference = z.infer<
  typeof composerReferencesSchema
>[number];

export function referenceToken(source: ComposerReferenceSource) {
  return "〔" + source.label + "〕";
}

export function validComposerReferences(
  text: string,
  references: readonly ComposerReference[] = [],
) {
  let previousEnd = 0;
  return references.every(({ start, end, source }) => {
    const valid =
      start >= previousEnd &&
      end <= text.length &&
      text.slice(start, end) === referenceToken(source);
    previousEnd = end;
    return valid;
  });
}

export function composerReferenceKey(source: ComposerReferenceSource) {
  return JSON.stringify([
    source.kind,
    source.id,
    source.projectId,
    source.conversationId,
    source.runId,
    source.path,
    source.revision,
    source.location,
    source.excerpt,
  ]);
}

/** Multiple inline mentions may address the same source. Excerpts from different selections remain distinct. */
export function composerReferenceContext(
  references: readonly ComposerReference[] = [],
): ComposerReferenceSource[] {
  const seen = new Set<string>();
  return references.flatMap(({ source }) => {
    const key = composerReferenceKey(source);
    if (seen.has(key)) return [];
    seen.add(key);
    return [source];
  });
}

export function offsetComposerReferences(
  references: readonly ComposerReference[] | undefined,
  delta: number,
) {
  return references?.map((ref) => ({
    ...ref,
    start: ref.start + delta,
    end: ref.end + delta,
  }));
}
