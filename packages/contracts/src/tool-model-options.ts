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
  return models.find(
    (m) =>
      m.value === value || (value !== undefined && m.aliases?.includes(value)),
  );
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
    const choices =
      field === "effort" ? model?.efforts : toolModelSpeeds(model);
    if (
      next[field] !== "inherit" &&
      !choices?.some((o) => o.value === next[field])
    ) {
      next[field] = "inherit";
      reset.push(field === "effort" ? toolEffortLabel(model) : "速度");
    }
  }
  return { defaults: next, reset };
}
