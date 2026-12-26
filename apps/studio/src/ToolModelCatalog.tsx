import { useId, useState } from "react";
import type {
  ToolConfigurationView,
  ToolSettingsClient,
} from "../../../packages/contracts/src/ui-services.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useLocale, useT } from "./localization.tsx";
import { compactModelLabel } from "./role-models.ts";
import "./tool-catalog-list.css";

export function ToolModelCatalog({
  name,
  configuration,
  onRefresh,
}: {
  name: string;
  configuration: ToolConfigurationView;
  onRefresh: () => ReturnType<ToolSettingsClient["refreshModels"]>;
}) {
  const tr = useT();
  const en = useLocale() === "en";
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      const result = await onRefresh();
      if (!result.ok) setError(result.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
    }
  }
  const loading = refreshing || configuration.modelStatus === "loading";
  const models = configuration.models.filter(
    (item) => item.value !== "inherit",
  );
  const failure = loading ? undefined : error || configuration.modelError;
  const failed = !!failure || configuration.modelStatus === "failed";
  const title = en ? "Models" : "模型列表";
  let status = models.length || (en ? "No models found" : "未发现模型");
  if (loading) status = tr("正在加载…");
  else if (failed && models.length)
    status = en ? "Showing previous results" : "显示上次结果";
  else if (failed) status = en ? "Couldn't load models" : "获取失败";
  return (
    <section
      className="tool-model-settings ui-group tool-model-catalog"
      aria-label={name + " · " + title}
    >
      <div className="tool-model-catalog-head">
        <button
          className="tool-model-disclosure"
          type="button"
          aria-expanded={expanded && !!models.length}
          aria-controls={listId}
          disabled={!models.length}
          onClick={() => setExpanded((value) => !value)}
        >
          {!!models.length && (
            <DesignIcon name={expanded ? "chevron-down" : "chevron-right"} />
          )}
          {title}
          <span role="status">{status}</span>
        </button>
        <button
          type="button"
          className="ui-icon-button"
          aria-label={tr("刷新模型列表")}
          data-tooltip={tr("刷新模型列表")}
          disabled={loading}
          aria-busy={loading}
          onClick={() => void refresh()}
        >
          {loading ? (
            <span className="ui-spinner" aria-hidden="true" />
          ) : (
            <DesignIcon name="refresh" />
          )}
        </button>
      </div>
      {failure && (
        <ErrorNotice error={failure} className="ui-error" role="alert" />
      )}
      <ul id={listId} hidden={!expanded || !models.length}>
        {expanded &&
          models.map((model) => {
            const label = compactModelLabel(models, model);
            return (
              <li
                key={model.value}
                data-tooltip={label === model.value ? undefined : model.value}
              >
                {label}
              </li>
            );
          })}
      </ul>
    </section>
  );
}
