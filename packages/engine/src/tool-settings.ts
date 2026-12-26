import { z } from "zod";
import type { Store } from "./store.ts";
import type { CodexRPC } from "./codex/rpc.ts";
import type { RoleTuning } from "../../contracts/src/agent-roles.ts";
import type {
  ExecutionConfiguration,
  ToolConfigurationView,
  ToolDefaults,
  ToolModelChoice,
  AgentToolId,
} from "../../contracts/src/ui-services.ts";
import {
  emptyToolConfiguration,
  inheritedToolDefaults,
  toolDefaultsSchema,
} from "../../contracts/src/tool-settings.ts";
import {
  findToolModel,
  normalizeToolEffective,
  reconcileToolDefaults,
  roleToolDefaults,
  validateRoleSelection,
} from "../../contracts/src/tool-model-options.ts";

const key = "tool-settings.v1";
const savedSchema = z.object({
  mode: z.enum(["auto", "manual"]),
  path: z.string(),
});
type Saved = z.infer<typeof savedSchema>;
type RPC = Pick<CodexRPC, "request">;
type CatalogPage = { data?: unknown[]; nextCursor?: string | null };
const string = (v: unknown) =>
  typeof v === "string" &&
  v.length <= 500 &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(v)
    ? v
    : undefined;
const effortLabels: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
};
const effortSchema = z.object({
  reasoningEffort: toolDefaultsSchema.shape.effort,
  displayName: z.string().max(80).optional().catch(undefined),
  description: z.string().max(2000).optional().catch(undefined),
});
const tierSchema = z.object({
  id: toolDefaultsSchema.shape.speed,
  name: z.string().optional().catch(undefined),
  description: z.string().max(2000).optional().catch(undefined),
});
const modelSchema = z.object({
  model: z.string().min(1).max(200),
  displayName: z.string().optional().catch(undefined),
  hidden: z.boolean().optional(),
  isDefault: z.boolean().optional().catch(undefined),
  reasoningEffortLabel: z.string().max(80).optional().catch(undefined),
  supportedReasoningEfforts: z.array(z.unknown()).optional().catch(undefined),
  serviceTiers: z.array(z.unknown()).optional().catch(undefined),
  additionalSpeedTiers: z.array(z.string()).optional().catch(undefined),
  aliases: z.array(z.string()).optional().catch(undefined),
  supportsSpeed: z.boolean().optional().catch(undefined),
});

type Option = NonNullable<ToolModelChoice["efforts"]>[number];
function options(
  values: unknown[] | undefined,
  parse: (value: unknown) => Option | undefined,
) {
  if (!values) return;
  const ids = new Set(["inherit"]);
  const result: Option[] = [];
  for (const value of values) {
    const option = parse(value);
    if (!option || ids.has(option.value)) continue;
    ids.add(option.value);
    result.push(option);
  }
  return result;
}

function effortOption(raw: unknown): Option | undefined {
  const parsed = effortSchema.safeParse(raw);
  if (!parsed.success) return;
  const { reasoningEffort: value, displayName, description } = parsed.data;
  const name = string(displayName)?.trim();
  const id = value.toLowerCase();
  const label =
    name && name.toLowerCase() !== id
      ? name
      : Object.hasOwn(effortLabels, id)
        ? effortLabels[id]
        : name ||
          (/^[a-z]+$/.test(value)
            ? value[0].toUpperCase() + value.slice(1)
            : value);
  return { value, label, description: string(description) };
}

function speedOption(raw: unknown): Option | undefined {
  const parsed = tierSchema.safeParse(raw);
  if (!parsed.success) return;
  const { id: value, name, description } = parsed.data;
  return {
    value,
    label: string(name)?.trim() || value,
    description: string(description),
  };
}

/** SelfMe preferences only; never writes the CLI's config, credentials or global extensions. */
export class ToolSettingsService {
  private saved: Saved;
  private view = emptyToolConfiguration("codex");
  private catalog: ToolModelChoice[] = [];
  private refreshing: Promise<void> | null = null;
  private generation = 0;
  private revision = 0;
  constructor(
    private readonly store: Store,
    private readonly changed: () => void,
    private readonly id: AgentToolId = "codex",
  ) {
    const saved = savedSchema.safeParse(
      store.preference(this.id === "codex" ? key : key + "." + this.id),
    );
    this.saved = saved.success
      ? saved.data
      : {
          mode: "auto",
          path: "",
        };
    this.view = {
      ...emptyToolConfiguration(this.id),
      path: this.saved.mode === "manual" ? this.saved.path : "",
    };
  }
  hasSavedConfiguration(): boolean {
    return savedSchema.safeParse(
      this.store.preference(this.id === "codex" ? key : key + "." + this.id),
    ).success;
  }
  executable(): string | undefined {
    return this.saved.mode === "manual"
      ? this.saved.path || undefined
      : undefined;
  }
  pendingSetupError(): string | undefined {
    const { needsSetup, path, version, error } = this.view;
    if (needsSetup && path && version) return error;
  }
  snapshot(): Record<string, ToolConfigurationView> {
    return { [this.id]: this.read() };
  }
  read(): ToolConfigurationView {
    return structuredClone({
      ...this.view,
      revision: this.revision,
      mode: this.saved.mode,
      models: this.catalog,
    });
  }
  connection(
    status: ToolConfigurationView["status"],
    tool?: { path: string; version: string },
    error = "",
  ) {
    const executable =
      status === "missing"
        ? { path: this.executable() ?? "", version: "" }
        : tool;
    this.view = {
      ...this.view,
      status,
      error,
      ...executable,
      needsSetup: status === "failed" && nativeSetupRequired(error),
    };
    this.publish();
  }
  package(view: ToolConfigurationView["package"]) {
    this.view = { ...this.view, package: view };
    this.publish();
  }
  rememberExecutable(mode: "auto" | "manual", path: string) {
    this.saved = { ...this.saved, mode, path: mode === "manual" ? path : "" };
    this.persist();
  }
  invalidate() {
    this.generation++;
    this.refreshing = null;
    this.catalog = [];
    this.view = {
      ...this.view,
      models: [],
      effective: undefined,
      modelStatus: "idle",
      modelError: "",
    };
  }
  async refresh(client: RPC): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const generation = this.generation;
    this.view = { ...this.view, modelStatus: "loading", modelError: "" };
    this.publish();
    const operation = this.fetch(client, generation);
    this.refreshing = operation;
    try {
      await operation;
    } finally {
      if (this.refreshing === operation) this.refreshing = null;
    }
  }
  private async fetch(client: RPC, generation: number) {
    try {
      const { effective, firstPage } = await this.readConfig(client);
      if (generation !== this.generation) return;
      const models: ToolModelChoice[] = [];
      const deadline = Date.now() + 20000;
      let cursor: string | undefined;
      const cursors = new Set<string>();
      for (let page = 0; page < 20; page++) {
        if (Date.now() >= deadline)
          throw new Error("模型列表获取超时，请稍后刷新。");
        // Some native protocols return the catalog and defaults atomically.
        // Only reuse that response within this refresh, never across workspaces.
        const response: CatalogPage =
          page === 0 && firstPage
            ? firstPage
            : await client.request<CatalogPage>(
                "model/list",
                {
                  limit: 100,
                  includeHidden: false,
                  ...(cursor ? { cursor } : {}),
                },
                Math.min(12000, deadline - Date.now()),
              );
        if (!Array.isArray(response?.data))
          throw new Error("CLI 没有返回模型列表，可以选择自动。");
        for (const raw of response.data) {
          const parsed = modelSchema.safeParse(raw);
          if (!parsed.success || parsed.data.hidden) continue;
          const m = parsed.data;
          if (
            m.model === "inherit" ||
            models.some((v) => v.value === m.model) ||
            !/^[^\s\u0000-\u001f\u007f-\u009f]+$/.test(m.model)
          )
            continue;
          let speeds = options(m.serviceTiers, speedOption);
          // Older app-server catalogs advertised Fast as a speed tier; the native request uses priority.
          if (
            this.id === "codex" &&
            !speeds?.some(({ value }) =>
              ["fast", "priority"].includes(value.toLowerCase()),
            ) &&
            m.additionalSpeedTiers?.includes("fast")
          )
            (speeds ??= []).push({ value: "priority", label: "Fast" });
          models.push({
            value: m.model,
            label: string(m.displayName) || m.model,
            default: m.isDefault,
            source: "catalog",
            aliases: m.aliases,
            effortLabel: m.reasoningEffortLabel,
            efforts: options(m.supportedReasoningEfforts, effortOption),
            speeds:
              m.supportsSpeed === false ||
              !speeds?.some((s) => s.value !== "default")
                ? undefined
                : [
                    { value: "default", label: "标准" },
                    ...(speeds ?? []).filter((t) => t.value !== "default"),
                  ],
          });
        }
        if (!response.nextCursor) break;
        if (
          typeof response.nextCursor !== "string" ||
          response.nextCursor.length > 4096
        )
          throw new Error("CLI 返回了无效的模型列表分页。");
        if (cursors.has(response.nextCursor) || page === 19)
          throw new Error("CLI 模型列表分页异常，请稍后重试。");
        cursors.add(response.nextCursor);
        cursor = response.nextCursor;
      }
      if (generation !== this.generation) return;
      this.catalog = models;
      this.view = {
        ...this.view,
        effective: normalizeToolEffective(models, effective),
        modelStatus: "ready",
        modelError: "",
      };
    } catch (error) {
      if (generation !== this.generation) return;
      // Metadata failures leave the connection, previous catalog and saved preferences intact.
      this.view = {
        ...this.view,
        modelStatus: "failed",
        modelError: error instanceof Error ? error.message : String(error),
      };
      throw error;
    } finally {
      this.publish();
    }
  }
  private async readConfig(client: RPC, cwd?: string, model?: string) {
    const result = await client.request<{
      config?: Record<string, unknown>;
      modelCatalog?: CatalogPage;
    }>(
      "config/read",
      {
        includeLayers: false,
        ...(cwd ? { cwd } : {}),
        ...(this.id !== "codex" && model && model !== "inherit"
          ? { model }
          : {}),
      },
      12000,
    );
    const c = result?.config ?? {};
    return {
      firstPage: result?.modelCatalog,
      effective: {
        model: string(c.model),
        provider: string(c.model_provider),
        effort: string(c.model_reasoning_effort) ?? null,
        speed: string(c.service_tier) ?? null,
      },
    };
  }
  hasCatalog() {
    return this.catalog.length > 0;
  }
  validateSelection(model?: string, tuning?: RoleTuning) {
    const next = toolDefaultsSchema.parse({
      model: model ?? "inherit",
      effort: tuning?.effort ?? "inherit",
      speed: tuning?.speed ?? "inherit",
    });
    validateRoleSelection(
      { models: this.catalog, effective: this.view.effective },
      next,
    );
  }
  forRole(model?: string, tuning?: RoleTuning): ToolDefaults {
    return roleToolDefaults(
      {
        models: this.catalog,
        effective: this.view.effective,
      },
      model,
      tuning,
    );
  }
  normalize(effective: ExecutionConfiguration["effective"]) {
    return normalizeToolEffective(this.catalog, effective);
  }
  // Compare a native receipt to a selection using the same catalog as dispatch.
  // Unknown values stay distinct, including an explicit null from the provider.
  matches(
    model: string | undefined,
    field: keyof ToolDefaults,
    actual: string | null,
    expected?: string | null,
  ) {
    if (actual === expected) return true;
    if (!actual || !expected) return false;
    if (field === "model") {
      const target = findToolModel(this.catalog, expected);
      return !!target && target === findToolModel(this.catalog, actual);
    }
    const canonical = (value: string) =>
      this.normalize({ model, [field]: value })[field];
    return canonical(actual) === canonical(expected);
  }
  resolveForRole(
    client: RPC,
    tool: { path: string | null; version: string | null },
    cwd: string,
    model?: string,
    tuning?: RoleTuning,
  ) {
    // Automatic model selection is scoped to the working directory. The
    // settings page may have read a different model from the global config.
    const defaults = model
      ? this.forRole(model, tuning)
      : {
          model: "inherit",
          effort: tuning?.effort ?? "inherit",
          speed: tuning?.speed ?? "inherit",
        };
    return this.resolve(client, tool, cwd, defaults);
  }
  async resolve(
    client: RPC,
    tool: { path: string | null; version: string | null },
    cwd: string,
    defaults: ToolDefaults = inheritedToolDefaults(),
  ): Promise<ExecutionConfiguration> {
    const selectedModel = findToolModel(this.catalog, defaults.model);
    const intent = {
      ...defaults,
      model: selectedModel?.value ?? defaults.model,
    };
    const reconcile = (model?: string) => {
      const result = reconcileToolDefaults(
        { models: this.catalog, effective: { model } },
        intent,
      ).defaults;
      if (intent.model !== "inherit") {
        if (intent.effort !== "inherit" && result.effort === "inherit")
          throw new Error(
            "所选模型的推理强度已变化，请到 AI 工具设置重新选择。",
          );
        if (intent.speed !== "inherit" && result.speed === "inherit")
          throw new Error(
            "所选模型的速度选项已变化，请到 AI 工具设置重新选择。",
          );
      }
      return result;
    };
    const { effective: config } = await this.readConfig(
      client,
      cwd,
      intent.model,
    );
    let requested = reconcile(config.model);
    const changedCodexModel =
      this.id === "codex" &&
      requested.model !== "inherit" &&
      (selectedModel?.value ?? requested.model) !==
        (findToolModel(this.catalog, config.model)?.value ?? config.model);
    if (!config.model || !config.provider || changedCodexModel) {
      // config/read can leave the model implicit. Ask a native ephemeral thread
      // to resolve it; never replace a third-party provider with a catalog guess.
      const resolved = await client.request<{
        thread: { id: string };
        model?: string;
        modelProvider?: string;
        reasoningEffort?: string | null;
        serviceTier?: string | null;
      }>(
        "thread/start",
        {
          cwd,
          ephemeral: true,
          ...(requested.model !== "inherit" ? { model: requested.model } : {}),
          ...(requested.speed !== "inherit"
            ? { serviceTier: requested.speed }
            : {}),
          ...(requested.effort !== "inherit"
            ? { config: { model_reasoning_effort: requested.effort } }
            : {}),
          allowProviderModelFallback: false,
        },
        12000,
      );
      try {
        config.model = string(resolved.model);
        config.provider = string(resolved.modelProvider) ?? config.provider;
        // A missing native value is unknown, never a default borrowed from another model.
        config.effort = string(resolved.reasoningEffort) ?? null;
        config.speed = string(resolved.serviceTier) ?? null;
      } finally {
        if (resolved.thread?.id)
          await client
            .request(
              "thread/unsubscribe",
              { threadId: resolved.thread.id },
              5000,
            )
            .catch(() => {});
      }
    }
    // An implicit model may only have become known through the probe.
    requested = reconcile(config.model);
    return {
      tool: this.id,
      path: tool.path ?? "",
      version: tool.version ?? "",
      requested,
      effective: this.normalize({
        ...config,
        model: requested.model === "inherit" ? config.model : requested.model,
        effort:
          requested.effort === "inherit" ? config.effort : requested.effort,
        speed: requested.speed === "inherit" ? config.speed : requested.speed,
      }),
    };
  }
  private publish() {
    this.revision++;
    this.changed();
  }
  private persist() {
    this.store.putPreference(
      this.id === "codex" ? key : key + "." + this.id,
      this.saved,
    );
  }
}

function nativeSetupRequired(error: string) {
  return /尚未登录|需要认证|未能加载本机认证或中转配置|\b(?:not (?:signed|logged) in|(?:authentication|login|sign-in) (?:is )?required|no (?:api|access) key|(?:api|access) key (?:is )?(?:missing|invalid|not configured)|missing (?:api|access) key|invalid (?:api|access) key)\b/i.test(
    error,
  );
}

/** Keep permissions and tools across a model switch, leaving the new model to supply its own defaults. */
export function sessionDefaultsForModel(
  session: Record<string, unknown>,
  model: unknown,
): Record<string, unknown> {
  if (typeof model !== "string" || !model || model === session.model)
    return session;
  const next = { ...session };
  delete next.effort;
  delete next.serviceTier;
  if (session.config && typeof session.config === "object") {
    const config = { ...(session.config as Record<string, unknown>) };
    delete config.model_reasoning_effort;
    next.config = config;
  }
  return next;
}

/** Explicit values are scoped to the native thread/turn, never command-line string concatenation. */
export function configurationThread(
  config: ExecutionConfiguration | undefined,
): Record<string, unknown> {
  if (!config) return {};
  return {
    ...(config.effective.model ? { model: config.effective.model } : {}),
    ...(config.effective.provider
      ? { modelProvider: config.effective.provider }
      : {}),
    ...(config.effective.speed ? { serviceTier: config.effective.speed } : {}),
  };
}
export function configurationValues(
  config: ExecutionConfiguration | undefined,
): Record<string, unknown> {
  return config?.effective.effort
    ? { model_reasoning_effort: config.effective.effort }
    : {};
}
export function configurationTurn(
  config: ExecutionConfiguration | undefined,
): Record<string, unknown> {
  return config
    ? {
        ...(config.effective.model ? { model: config.effective.model } : {}),
        ...(config.effective.speed
          ? { serviceTier: config.effective.speed }
          : {}),
        ...(config.effective.effort ? { effort: config.effective.effort } : {}),
      }
    : {};
}
