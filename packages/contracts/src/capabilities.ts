import { z } from "zod";
import {
  githubConnectorCommand,
  type GitHubConnectionView,
} from "./github-connector.ts";
import {
  tencentDocsConnectorCommand,
  type TencentDocsConnectionView,
} from "./tencent-docs-connector.ts";

export const capabilitySectionSchema = z.enum([
  "skills",
  "mcp",
  "plugins",
  "connectors",
  "enhancements",
]);
export type CapabilitySection = z.infer<typeof capabilitySectionSchema>;
export interface CapabilitySectionDefinition {
  title: string;
  description: string;
  filters: string[];
  categories?: Array<{ id: string; label: string; icon: string }>;
}
export const capabilitySourceSchema = z
  .object({
    kind: z.enum(["directory", "http", "command", "repository"]),
    location: z
      .string()
      .trim()
      .min(1)
      .max(8192)
      .refine((v) => !/[\u0000-\u001f\u007f]/.test(v)),
  })
  .strict();
export interface CapabilityEntry {
  id: string;
  section: CapabilitySection;
  name: string;
  summary: string;
  icon: string;
  version: string;
  packageId?: string;
  authoredInPlugin?: true;
  originId?: string;
  dependencies: string[];
  purpose: string;
  method: string;
  resources: string[];
  documentation?: string;
  auth?: string;
  endpoint?: string;
  source?: z.infer<typeof capabilitySourceSchema>;
  installation?: { directory: string; revision: string };
  category?: string;
  publisher?: string;
  logo?: string;
  internal?: boolean;
  editablePackage?: boolean;
  authenticated?: boolean;
  toolCount?: number;
  components?: string[];
  skillRefs?: string[];
  /** Relative skill directory to persistent member ID, independent of name and order. */
  providedSkillIds?: Record<string, string>;
  tools?: string[];
  example?: string;
  scope?: string[];
  identityHint?: string;
  displayResources?: Array<
    | string
    | { title: string; path?: string; url?: string; description?: string }
  >;
  benefits?: string[];
}

export function isPluginSkill(
  entry: Pick<CapabilityEntry, "section" | "id" | "packageId">,
) {
  return (
    entry.section === "skills" &&
    !!entry.packageId &&
    entry.id.startsWith(entry.packageId + ":")
  );
}

export function capabilityNameKey(name: string) {
  return name.trim().normalize("NFKC").toLowerCase();
}
export interface CapabilityAvailability {
  available: boolean;
  checking?: boolean;
  label: string;
  dependency?: string;
  reason?: string;
}
export interface CapabilityState {
  schema: 1;
  catalogVersion?: 2;
  revision: number;
  installed: string[];
  disabled: string[];
  custom: CapabilityEntry[];
  retiredMcp?: string[];
  retiredMcpSources?: Record<string, z.infer<typeof capabilitySourceSchema>>;
  connectorCredentials?: Record<string, string>;
  /** Runtime observations, never user assertions that a service works. */
  observations: Record<
    string,
    {
      available: boolean;
      label: string;
      detail: string;
      at: string;
      tools?: number;
      checking?: boolean;
    }
  >;
}
export interface CapabilitySnapshot {
  revision: number;
  entries: Array<CapabilityEntry & { availability: CapabilityAvailability }>;
  installed: string[];
  disabled: string[];
  github?: GitHubConnectionView;
  tencentDocs?: TencentDocsConnectionView;
}
export interface CapabilitySourceInfo {
  directory: string;
  name: string;
  summary: string;
  version?: string;
  skillCount?: number;
}
export const capabilityAddSchema = z
  .object({
    section: capabilitySectionSchema,
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((v) => !/[\u0000-\u001f\u007f]/.test(v)),
    summary: z.string().trim().max(1200),
    source: capabilitySourceSchema,
  })
  .strict();
export const capabilityCommandSchemas = [
  z.object({ type: z.literal("capabilities.read") }).strict(),
  githubConnectorCommand,
  tencentDocsConnectorCommand,
  z
    .object({
      type: z.literal("capabilities.inspect"),
      section: z.enum(["skills", "plugins"]),
      directory: z.string().trim().min(1).max(8192),
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.resource"),
      id: z.string().min(1).max(160),
      resource: z.string().min(1).max(1000),
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.change"),
      id: z.string().min(1).max(120),
      action: z.enum([
        "enable",
        "disable",
        "install",
        "remove",
        "connect",
        "disconnect",
        "retry",
        "remove-custom",
      ]),
      expectedRevision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      type: z.literal("capabilities.add"),
      input: capabilityAddSchema,
      expectedRevision: z.number().int().nonnegative(),
    })
    .strict(),
] as const;
