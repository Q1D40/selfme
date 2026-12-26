import type { RoleTuning } from "./agent-roles.ts";
import type {
  ToolConfigurationView,
  ToolDefaults,
  ToolModelChoice,
} from "./ui-services.ts";

/** Native aliases identify the same catalog entry. */
export function findToolModel(
  models: readonly ToolModelChoice[],
  value?: string,
) {
  if (!value || value === "inherit") return;
  const exact = models.find((model) => model.value === value);
  if (exact) return exact;
  const aliases = models.filter((model) => model.aliases?.includes(value));
  return aliases.length === 1 ? aliases[0] : undefined;
}

type Choices = readonly { value: string }[] | undefined;

// Options are protocol IDs. Do not guess from a localized label, a substring,
// or whichever model happened to be listed first.
function optionId(choices: Choices, value?: string | null) {
  if (!choices || !value || value === "inherit") return;
  if (choices.some((choice) => choice.value === value)) return value;
  const matches = choices.filter(
    (choice) => choice.value.toLowerCase() === value.toLowerCase(),
  );
  if (matches.length === 1) return matches[0].value;
}

export function resolveToolEffort(
  model?: ToolModelChoice,
  value?: string | null,
) {
  return optionId(model?.efforts, value);
}

export function resolveToolSpeed(
  model?: ToolModelChoice,
  value?: string | null,
) {
  const choices = toolModelSpeeds(model);
  const exact = optionId(choices, value);
  if (exact || !value) return exact;
  // Codex config/read and model/list can spell the same service tier
  // differently. Always emit the spelling declared by the selected model.
  const id = value.toLowerCase();
  if (id === "priority" || id === "fast") {
    if (choices.some((c) => c.value.toLowerCase() === id)) return;
    return optionId(choices, id === "priority" ? "fast" : "priority");
  }
}

type Effective = NonNullable<ToolConfigurationView["effective"]>;
export function normalizeToolEffective(
  models: readonly ToolModelChoice[],
  effective: Effective,
): Effective {
  const model = findToolModel(models, effective.model);
  const next = { ...effective };
  const effort = resolveToolEffort(model, effective.effort);
  const speed = resolveToolSpeed(model, effective.speed);
  if (effort) next.effort = effort;
  if (speed) next.speed = speed;
  return next;
}

export function toolEffortLabel(model?: ToolModelChoice) {
  return model?.efforts?.length &&
    model.efforts.every((e) => ["on", "off"].includes(e.value))
    ? "思考模式"
    : "推理强度";
}

export function toolModelSpeeds(model?: ToolModelChoice) {
  const speeds = model?.speeds ?? [];
  return speeds.some((s) => s.value !== "default") ? speeds : [];
}

/** Reconcile only an explicit user edit. Background catalog refreshes preserve saved intent. */
export function reconcileToolDefaults(
  configuration:
    Pick<ToolConfigurationView, "models" | "effective"> | undefined,
  defaults: ToolDefaults,
) {
  const model = findToolModel(
    configuration?.models ?? [],
    defaults.model === "inherit"
      ? configuration?.effective?.model
      : defaults.model,
  );
  const next = { ...defaults },
    reset: string[] = [];
  for (const field of ["effort", "speed"] as const) {
    if (next[field] === "inherit") continue;
    const id =
      field === "effort"
        ? resolveToolEffort(model, next[field])
        : resolveToolSpeed(model, next[field]);
    if (id) next[field] = id;
    else {
      next[field] = "inherit";
      reset.push(field === "effort" ? toolEffortLabel(model) : "速度");
    }
  }
  return { defaults: next, reset };
}

/** Check a manual selection against the connected CLI. Existing role settings
 * are reconciled again at dispatch when the CLI catalog may have changed. */
export function validateRoleSelection(
  configuration: Pick<ToolConfigurationView, "models" | "effective">,
  next: ToolDefaults,
) {
  const selected = findToolModel(
    configuration.models,
    next.model === "inherit" ? configuration.effective?.model : next.model,
  );
  if (next.model !== "inherit" && !selected)
    throw new Error("所选模型不在 CLI 的模型列表中，请刷新列表或选择自动。");
  if (next.effort !== "inherit" && !resolveToolEffort(selected, next.effort))
    throw new Error("当前模型未声明支持该推理强度，请刷新模型列表或选择自动。");
  if (next.speed !== "inherit" && !resolveToolSpeed(selected, next.speed))
    throw new Error("当前模型未声明支持该速度，请刷新模型列表或选择自动。");
}

/** Apply role options independently, keeping only tuning supported by the
 * selected model. Omitted fields come directly from the native CLI. */
export function roleToolDefaults(
  configuration: Pick<ToolConfigurationView, "models" | "effective">,
  model?: string,
  tuning?: RoleTuning,
): ToolDefaults {
  const selected = model
    ? findToolModel(configuration.models, model)
    : undefined;
  if (model && !selected)
    throw new Error("指定的模型未列出，请刷新模型列表或在对话中重新选择模型。");
  return reconcileToolDefaults(configuration, {
    model: selected?.value ?? "inherit",
    effort: tuning?.effort ?? "inherit",
    speed: tuning?.speed ?? "inherit",
  }).defaults;
}
