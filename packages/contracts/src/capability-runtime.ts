import type { AgentToolId } from "./ui-services.ts";

/** Runtime records are separate from the user-facing capability catalogue. */
export interface CapabilityDefinition {
  id: string;
  revision: string;
  kind: "tool" | "skill" | "plugin" | "connector" | "resource";
  owner: "selfme" | "cli";
  source: "core" | "builtin" | "custom" | "native";
  name: string;
  version: string | null;
  description: string;
  /** Catalogue IDs are aliases, not the identity of a package component. */
  entryId?: string;
  parentId?: string;
  components?: string[];
  dependencies?: string[];
  toolReferences?: string[];
  contractHash?: string;
  contentHash?: string;
  methodSourceHash?: string;
  methodScopeHash?: string;
}

export interface CapabilityScope {
  locale?: import("./language.ts").AppLocale;
  kind: "run" | "outline" | "probe" | "dream" | "compass";
  workId: string;
  toolId: AgentToolId;
  toolVersion?: string | null;
  projectId?: string;
  conversationId?: string;
  cwd?: string;
  executionEpoch?: number;
  permissionHash?: string;
}

export interface CapabilitySession {
  id: string;
  runtimeId: string;
  scope: CapabilityScope;
  threadId: string | null;
  configurationRevision: number;
  toolContractHash: string;
  state: "active" | "closed";
  mcpInventory: "unknown" | "observed";
  skillInventory?: "unknown" | "observed";
  skillRevision?: number;
  reservedMcpNames?: string[];
  createdAt: string;
  closedAt?: string;
  closeReason?: string;
}

export interface CapabilityBinding {
  id: string;
  sessionId: string;
  definitionId: string;
  definitionRevision: string;
  placement: "core" | "cli-injected" | "cli-native";
  executor: "selfme" | "cli";
  interface: {
    kind:
      | "selfme-tool"
      | "method"
      | "package"
      | "mcp"
      | "native-activity"
      | "native-skill";
    name?: string;
    server?: string;
    path?: string;
  };
  availability:
    "available" | "unavailable" | "disabled" | "unknown" | "expired";
  basis: "local" | "declaration" | "observation";
  /** A connection fingerprint contains no URL, token or credential. */
  connectionHash?: string;
  entryId?: string;
  configurationRevision: number;
  updatedAt: string;
  lastObservation?: { available: boolean; at: string; reason?: string };
  reason?: string;
}

export interface CapabilityInvocation {
  id: string;
  sessionId: string;
  bindingId: string;
  definitionId: string;
  definitionRevision: string;
  kind: "tool" | "method";
  origin: "selfme" | "native";
  turnId: string;
  actorThreadId: string;
  callId: string;
  parentInvocationId?: string;
  inputHash?: string;
  selectionId?: string;
  configurationRevision: number;
  status: "running" | "completed" | "failed" | "cancelled" | "unknown";
  startedAt: string;
  completedAt?: string;
  result?: {
    success: boolean | null;
    hash?: string;
    /** A tool receipt is not evidence that the product passed verification. */
    verified: false;
    reason?: string;
    itemId?: string;
    source?: string;
  };
}

export interface CapabilityRuntimeView {
  sessions: CapabilitySession[];
  definitions: CapabilityDefinition[];
  bindings: CapabilityBinding[];
  invocations: CapabilityInvocation[];
  assemblies: CapabilityAssemblyRecord[];
}

export interface CapabilityRegistration {
  definition: Omit<CapabilityDefinition, "revision">;
  available: boolean;
  disabled: boolean;
  reason?: string;
  interface: CapabilityBinding["interface"];
  executor: CapabilityBinding["executor"];
  placement: CapabilityBinding["placement"];
  connectionHash?: string;
  methodSource?: {
    path: string;
    scopeHash: string;
    externalResources: boolean;
  };
}

/** Metadata published by a native discovery interface, not a file-system scan. */
export interface NativeSkillObservation {
  name: string;
  description: string;
  path: string;
  enabled: boolean;
  cwd: string;
}
export interface CapabilityMethodCandidate {
  id: string;
  definitionId: string;
  name: string;
  description: string;
  version: string;
  available: boolean;
  label: string;
  readable: boolean;
  sourceHash?: string;
  scopeHash?: string;
  contentHash?: string;
  externalResources?: boolean;
}
export interface CapabilityMethodChoice {
  id: string;
  aliases: Array<{ id: string; name: string }>;
  provider: "selfme" | "native";
  reason: "selfme-method" | "same-source-method" | "shared-native-method";
  nativeBindingId?: string;
  nativeName?: string;
  sourceHash?: string;
  scopeHash?: string;
  contentHash?: string;
}
export interface CapabilityAssembly {
  policyVersion: 1;
  configurationRevision: number;
  createdAt: string;
  fingerprint: string;
  query: string;
  methods: Array<
    CapabilityMethodCandidate & { selection: CapabilityMethodChoice }
  >;
  choices: CapabilityMethodChoice[];
  omitted: Array<{
    id: string;
    reason: "method-unreadable" | "duplicate-method";
  }>;
  conflicts: Array<{ id: string; name: string; reason: "native-server-name" }>;
}
export interface CapabilityAssemblyRecord extends CapabilityAssembly {
  id: string;
  sessionId: string;
  stage: "thread-instructions" | "catalog" | "method-read";
}
