import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import { useEffect, useState } from "react";
import { useAppClient } from "./runtime.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { SettingSelect } from "./SettingSelect.tsx";
import type { ToolConfigurationView } from "../../../packages/contracts/src/ui-services.ts";
import {
  findToolModel,
  reconcileToolDefaults,
  toolEffortLabel,
  toolModelSpeeds,
} from "../../../packages/contracts/src/tool-model-options.ts";

export function ToolDefaults({
  id,
  name,
  onUnavailable,
}: {
  id: string;
  name: string;
  onUnavailable: (feature: string) => void;
}) {
  const tr = useT();
  const service = useAppClient().toolSettings,
    [revision, setRevision] = useState(0),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [saving, setSaving] = useState(false),
    [refreshing, setRefreshing] = useState(false);
  useEffect(
    () => service?.onChange(() => setRevision((v) => v + 1)),
    [service],
  );
  useEffect(() => {
    setNotice("");
    setError("");
  }, [id]);
  const configuration = service?.read(id),
    defaults = configuration?.defaults ?? {
      model: "inherit",
      effort: "inherit",
      speed: "inherit",
    },
    selected = findToolModel(
      configuration?.models ?? [],
      defaults.model === "inherit"
        ? configuration?.effective?.model
        : defaults.model,
    );
  const effectiveModel = configuration?.effective?.model;
  const inheritedModel =
    findToolModel(configuration?.models ?? [], effectiveModel)?.label ??
    effectiveModel;
  async function save(next: ToolConfigurationView["defaults"]) {
    if (!service) return onUnavailable(name + " 默认配置");
    setSaving(true);
    try {
      const reconciled = reconcileToolDefaults(configuration, next);
      const result = await service.saveDefaults(id, reconciled.defaults);
      if (!result.ok) setError(result.error);
      else {
        setError("");
        setNotice(
          reconciled.reset.length
            ? `${reconciled.reset.join("、")}已恢复为跟随 CLI。`
            : "",
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
  async function refresh() {
    if (!service) return onUnavailable(name + " 模型列表刷新");
    setRefreshing(true);
    setError("");
    try {
      const result = await service.refreshModels(id);
      if (!result.ok) setError(result.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
    }
  }
  void revision;
  return (
    <section
      className="tool-model-settings"
      aria-label={tr("{0} 默认配置", name)}
    >
      <header className="tool-model-heading">
        <h2>{tr("默认配置")}</h2>
        <button
          type="button"
          className="ui-icon-button"
          aria-label={tr("刷新模型列表")}
          data-tooltip={tr("刷新模型列表")}
          disabled={refreshing || configuration?.modelStatus === "loading"}
          aria-busy={refreshing || configuration?.modelStatus === "loading"}
          onClick={() => void refresh()}
        >
          {refreshing || configuration?.modelStatus === "loading" ? (
            <span className="ui-spinner" aria-hidden="true" />
          ) : (
            <DesignIcon name="refresh" />
          )}
        </button>
      </header>
      <div className="ui-group">
        {[
          { key: "model" as const, label: tr("模型") },
          {
            key: "effort" as const,
            label: tr(toolEffortLabel(selected)),
          },
          { key: "speed" as const, label: tr("速度") },
        ].map((field) => {
          const choices =
            field.key === "model"
              ? (configuration?.models ?? [])
              : field.key === "effort"
                ? (selected?.efforts ?? [])
                : toolModelSpeeds(selected);
          if (
            field.key !== "model" &&
            !choices.length &&
            defaults[field.key] === "inherit"
          )
            return null;
          const value =
            field.key === "model" && defaults.model !== "inherit"
              ? (selected?.value ?? defaults.model)
              : defaults[field.key];
          const unavailable =
            value !== "inherit" && !choices.some((o) => o.value === value);
          return (
            <div className="ui-setting-row tool-model-row" key={field.key}>
              <span className="ui-setting-title">{field.label}</span>
              <div className="tool-model-control">
                <SettingSelect
                  disabled={saving}
                  label={field.label}
                  popupClassName="tool-model-popup"
                  value={value}
                  options={[
                    {
                      value: "inherit",
                      label:
                        field.key === "model" && inheritedModel
                          ? tr("跟随 CLI · {0}", inheritedModel)
                          : tr("跟随 CLI"),
                    },
                    ...choices.map((choice) => ({
                      ...choice,
                      ...(field.key !== "model"
                        ? {
                            label: tr(choice.label),
                            description:
                              "description" in choice && choice.description
                                ? tr(choice.description)
                                : undefined,
                          }
                        : {}),
                      ...(field.key === "model" && choice.value === "auto"
                        ? { label: "Auto" }
                        : {}),
                      ...(field.key === "speed" &&
                      ["fast", "priority"].includes(choice.value)
                        ? { description: tr("消耗更多用量或费用") }
                        : {}),
                    })),
                    ...(unavailable
                      ? [
                          {
                            value,
                            label: tr(
                              field.key === "model"
                                ? "{0} · 未列出"
                                : "{0} · 不再可用",
                              value,
                            ),
                            disabled: true,
                          },
                        ]
                      : []),
                  ]}
                  onSelect={(next) =>
                    void save({ ...defaults, [field.key]: next })
                  }
                />
              </div>
            </div>
          );
        })}
      </div>
      {notice && !(error || configuration?.modelError) && (
        <p className="tool-model-hint" role="status">
          {tr(notice)}
        </p>
      )}
      {(error || configuration?.modelError) && (
        <ErrorNotice
          error={error || configuration?.modelError}
          className="ui-error"
          role="alert"
        />
      )}
    </section>
  );
}
