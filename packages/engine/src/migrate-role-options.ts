import type { Store } from "./store.ts";
import {
  copyRoleTuning,
  type RoleTuning,
} from "../../contracts/src/agent-roles.ts";
import { toolDefaultsSchema } from "../../contracts/src/tool-settings.ts";
import {
  AGENT_TOOL_IDS,
  nativeThreadTool,
  type AgentToolId,
  type ToolDefaults,
} from "../../contracts/src/ui-services.ts";

// Runs in the Store upgrade transaction. The obsolete field itself is the
// migration marker, including on imports of same-version portable backups.
export function migrateRoleOptions(store: Store) {
  const legacy = new Map<AgentToolId, ToolDefaults>();
  for (const tool of AGENT_TOOL_IDS) {
    const key =
      tool === "codex" ? "tool-settings.v1" : "tool-settings.v1." + tool;
    const saved = store.preference(key);
    if (
      !saved ||
      typeof saved !== "object" ||
      !Object.hasOwn(saved, "defaults")
    )
      continue;
    const { defaults, ...installation } = saved as Record<string, unknown>;
    const parsed = toolDefaultsSchema.safeParse(defaults);
    if (
      parsed.success &&
      Object.values(parsed.data).some((value) => value !== "inherit")
    )
      legacy.set(tool, parsed.data);
    store.putPreference(key, installation);
  }
  if (!legacy.size) return;

  // Only owners of a CLI binding get explicit options. Descendants following
  // that binding must keep following it when the user changes it later.
  function options(
    tool: AgentToolId | "inherit" | undefined,
    model?: string,
    tuning?: RoleTuning,
  ) {
    if (!tool || tool === "inherit") return;
    const saved = legacy.get(tool);
    if (!saved) return;
    const nextModel =
      model ?? (saved.model !== "inherit" ? saved.model : undefined);
    const nextTuning = copyRoleTuning({
      effort: tuning?.effort ?? saved.effort,
      speed: tuning?.speed ?? saved.speed,
    });
    return { model: nextModel, tuning: nextTuning };
  }

  const preferred = store.preferredAgentTool();
  const roles = store.agentRoles();
  const assistant = roles.assistant;
  const prior = JSON.stringify(roles);
  Object.assign(
    assistant,
    options(preferred, assistant.model, assistant.tuning),
  );
  const group = options(
    roles.expertDefaultTool,
    roles.expertDefaultModel,
    roles.expertDefaultTuning,
  );
  if (group) {
    roles.expertDefaultModel = group.model;
    roles.expertDefaultTuning = group.tuning;
  }
  for (const expert of roles.experts)
    Object.assign(expert, options(expert.tool, expert.model, expert.tuning));
  if (JSON.stringify(roles) !== prior)
    store.putPreference("agent.roles.v1", {
      ...roles,
      revision: roles.revision + 1,
    });

  function members(
    tools?: Record<string, AgentToolId>,
    models?: Record<string, string>,
    tunings?: Record<string, RoleTuning>,
  ) {
    for (const [id, tool] of Object.entries(tools ?? {})) {
      const merged = options(tool, models?.[id], tunings?.[id]);
      if (merged?.model) (models ??= {})[id] = merged.model;
      if (merged?.tuning) (tunings ??= {})[id] = merged.tuning;
    }
    return { models, tunings };
  }

  for (const chat of store.conversations()) {
    const before = JSON.stringify(chat);
    const previous = chat.toolId ?? nativeThreadTool(chat.threadId);
    const legacyTool =
      !roles.assistantConfigured &&
      !chat.followsAssistantDefault &&
      previous !== preferred
        ? previous
        : undefined;
    const own = options(
      chat.toolOverride ?? legacyTool,
      chat.modelOverride,
      chat.tuningOverride,
    );
    if (own) {
      chat.toolOverride ??= legacyTool;
      chat.modelOverride = own.model;
      chat.tuningOverride = own.tuning;
    }
    const experts = members(
      chat.expertToolOverrides,
      chat.expertModelOverrides,
      chat.expertTuningOverrides,
    );
    chat.expertModelOverrides = experts.models;
    chat.expertTuningOverrides = experts.tunings;
    if (JSON.stringify(chat) !== before) store.putConversation(chat);
  }

  // A queued dispatch owns a snapshot independent of the current role catalog.
  // Already started runs keep their original execution configuration.
  for (const message of store.pendingRunningMessages()) {
    const route = message.routing;
    if (!route) continue;
    const before = JSON.stringify(route);
    const own = options(
      route.assistantTool,
      route.assistantModel,
      route.assistantTuning,
    );
    if (own) {
      route.assistantModel = own.model;
      route.assistantTuning = own.tuning;
    }
    const experts = members(
      route.expertTools,
      route.expertModels,
      route.expertTunings,
    );
    route.expertModels = experts.models;
    route.expertTunings = experts.tunings;
    if (JSON.stringify(route) !== before)
      store.putPendingRunningMessage(message);
  }
}
