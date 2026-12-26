import {
  findToolModel,
  resolveToolEffort,
  resolveToolSpeed,
} from "../../../packages/contracts/src/tool-model-options.ts";
import {
  type ToolConfigurationView,
  type ToolModelChoice,
} from "../../../packages/contracts/src/ui-services.ts";
import type { useT } from "./localization.tsx";

type Translate = ReturnType<typeof useT>;

function modelName(model: ToolModelChoice) {
  return model.value === "auto" ? "Auto" : model.label || model.value;
}

function distinctModelName(
  models: readonly ToolModelChoice[],
  choice: ToolModelChoice,
) {
  const name = modelName(choice);
  return models.some(
    (other) => other.value !== choice.value && modelName(other) === name,
  )
    ? `${name} · ${choice.value}`
    : name;
}

/** Keep full model identifiers in the list, but avoid repeating them in compact summaries. */
export function compactModelLabel(
  models: readonly ToolModelChoice[],
  choice: ToolModelChoice,
) {
  function short(item: ToolModelChoice) {
    const name = modelName(item);
    const suffix = " · " + item.value;
    return name.endsWith(suffix) ? name.slice(0, -suffix.length).trim() : name;
  }
  const label = short(choice);
  return !label ||
    models.some(
      (other) => other.value !== choice.value && short(other) === label,
    )
    ? distinctModelName(models, choice)
    : label;
}

/** Resolve only the supplied identifier. Historical replies never use today's defaults. */
export function modelLabelForId(
  models: readonly ToolModelChoice[],
  value?: string,
) {
  if (!value || value === "inherit") return;
  const choice = findToolModel(models, value);
  return choice
    ? compactModelLabel(models, choice)
    : value === "auto"
      ? "Auto"
      : value;
}

/** A native CLI may leave the default implicit until it starts a task. */
export function roleModelLabel(
  configuration: ToolConfigurationView | undefined,
  model?: string,
) {
  return modelLabelForId(
    configuration?.models ?? [],
    model ?? configuration?.effective?.model,
  );
}

export function roleModelOptions(
  configuration: ToolConfigurationView | undefined,
  model: string | undefined,
  tr: Translate,
) {
  const models = configuration?.models ?? [];
  const options: { value: string; label: string; disabled?: boolean }[] = models
    .filter(({ value }) => value !== "inherit")
    .map((choice) => ({
      value: choice.value,
      label: distinctModelName(models, choice),
    }));
  if (model && model !== "inherit" && !findToolModel(models, model))
    options.push({
      value: model,
      label:
        configuration?.modelStatus === "loading"
          ? model
          : tr("{0} · 未列出", model),
      disabled: true,
    });
  return options;
}

export function fastSpeed(value?: string) {
  return value?.toLowerCase() === "fast" || value?.toLowerCase() === "priority";
}

export function roleSpeedLabel(
  choice: ToolModelChoice | undefined,
  value: string,
  tr: Translate,
) {
  const speeds = choice?.speeds ?? [];
  const id = resolveToolSpeed(choice, value) ?? value;
  const option = speeds.find((item) => item.value === id);
  // When both are real tiers, the user must be able to tell them apart.
  if (
    fastSpeed(id) &&
    !speeds.some((item) => item.value !== id && fastSpeed(item.value))
  )
    return "Fast";
  if (id === "default") return tr("标准");
  if (!option) return id;
  const label = tr(option.label);
  return speeds.some((item) => item.value !== id && tr(item.label) === label)
    ? `${label} · ${id}`
    : label;
}

export function recordedEffortLabel(
  choice: ToolModelChoice | undefined,
  value: string,
  tr: Translate,
) {
  const id = resolveToolEffort(choice, value) ?? value;
  if (id.toLowerCase() === "on") return tr("思考开启");
  if (id.toLowerCase() === "off") return tr("思考关闭");
  const option = choice?.efforts?.find((item) => item.value === id);
  return option ? tr(option.label) : id.charAt(0).toUpperCase() + id.slice(1);
}
