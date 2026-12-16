import { z } from "zod";
import {
  creationFileInputs,
  creationForms,
  creationSkillFileSchema,
  packagedSkillSchema,
  portableCreationPath,
} from "./creation-drafts.ts";

const entryId = z.string().min(1).max(160);
const revision = z.number().int().nonnegative();
const packagePath = z.string().min(1).max(240).refine(portableCreationPath);

export const capabilityEditorMode = z.enum(["new", "edit", "copy"]);
export type CapabilityEditorMode = z.infer<typeof capabilityEditorMode>;
const methodKind = z.enum(["skill", "plugin"]);
export type CapabilityMethodKind = z.infer<typeof methodKind>;

const directorySkill = creationForms.skill.extend({
  files: creationFileInputs(127),
});
const packagedSkill = packagedSkillSchema(127);

export const capabilityMethodContentSchema = z.discriminatedUnion("kind", [
  directorySkill,
  creationForms.plugin.extend({
    files: creationFileInputs(64),
    toolIds: z.array(z.string().min(1).max(120)).max(64).default([]),
    bundledSkills: z.array(packagedSkill).max(64).default([]),
  }),
]);
export type CapabilityMethodContent = z.infer<
  typeof capabilityMethodContentSchema
>;
export type PackagedSkill = z.infer<typeof packagedSkill>;

export interface CapabilityEditorDocument {
  id: string;
  content: CapabilityMethodContent;
  skillHeaders: Record<string, string>;
  skillOrigins?: Record<string, string>;
  skillAssets?: Record<string, string[]>;
  skillExternalFiles?: Record<string, { path: string; packagePath: string }[]>;
  previewFiles: { path: string; bytes: number }[];
}

const connectorName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value));
const connectorDetails = z
  .object({
    name: connectorName,
    summary: z.string().trim().max(1200),
    address: z.string().trim().min(1).max(8192),
  })
  .strict();
export type ConnectorDetails = z.infer<typeof connectorDetails>;

export type ConnectorCheck =
  | { state: "connected"; id: string; tools: number }
  | { state: "saved"; id: string }
  | { state: "authorization" }
  | { state: "authorizing"; attemptId: string; url: string }
  | { state: "pending" };

export const capabilityEditorCommands = [
  z
    .object({
      type: z.literal("capabilities.editor.open"),
      kind: methodKind,
      mode: capabilityEditorMode,
      source: z
        .discriminatedUnion("kind", [
          z.object({ kind: z.literal("entry"), id: entryId }).strict(),
          z
            .object({
              kind: z.literal("folder"),
              path: z.string().min(1).max(8192),
            })
            .strict(),
        ])
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.editor.file"),
      id: z.string().uuid(),
      path: packagePath,
      selectedFile: z.string().min(1).max(8192).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.editor.save"),
      id: z.string().uuid(),
      content: capabilityMethodContentSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.editor.preview"),
      id: z.string().uuid(),
      content: capabilityMethodContentSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.editor.skill"),
      id: z.string().uuid(),
      skillId: entryId,
      file: creationSkillFileSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.editor.close"),
      id: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.connector.save"),
      id: entryId.optional(),
      details: connectorDetails,
      expectedRevision: revision,
      authorization: z
        .discriminatedUnion("kind", [
          z
            .object({
              kind: z.literal("token"),
              token: z
                .string()
                .trim()
                .min(1)
                .max(2048)
                .refine((v) => !/[\s\u0000-\u001f\u007f]/u.test(v)),
            })
            .strict(),
          z.object({ kind: z.literal("browser") }).strict(),
          z.object({ kind: z.literal("none") }).strict(),
        ])
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.connector.authorization"),
      attemptId: z.string().uuid(),
      action: z.enum(["status", "cancel"]),
    })
    .strict(),
] as const;
