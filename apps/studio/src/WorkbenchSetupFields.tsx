import { useId, useRef, useState } from "react";
import {
  WORKBENCH_LIMITS,
  workbenchSampleMaterialKey,
  type CustomWorkbench,
  type WorkbenchSampleMaterial,
} from "../../../packages/contracts/src/workbenches.ts";
import type { WorkbenchComposition } from "../../../packages/contracts/src/professional-workbench-catalog.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { useLocale, useT } from "./localization.tsx";

type MemberGroup = "skills" | "experts";
export type WorkbenchOptions = Record<
  MemberGroup,
  { id: string; name: string; status?: string; source?: string }[]
>;
const sharedText = (text: string) => ({ "zh-CN": text, en: text });
export const emptyWorkbenchSetup = () => ({
  skills: [],
  experts: [],
  instructions: sharedText(""),
});

export function WorkbenchSetupFields({
  composition,
  options,
  locked,
  instructionsLimit,
  onChange,
}: {
  composition: WorkbenchComposition;
  options: WorkbenchOptions;
  locked: boolean;
  instructionsLimit: number;
  onChange: (setup: NonNullable<CustomWorkbench["composition"]>) => void;
}) {
  const locale = useLocale(),
    tr = useT(),
    id = useId();
  const [picking, setPicking] = useState<MemberGroup | null>(null);
  const [query, setQuery] = useState("");
  const toggles = useRef<
    Partial<Record<MemberGroup, HTMLButtonElement | null>>
  >({});
  function choose(group: MemberGroup | null) {
    setQuery("");
    setPicking(group);
  }
  function closePicker(group: MemberGroup) {
    choose(null);
    toggles.current[group]?.focus({ preventScroll: true });
  }
  function setGroup(
    group: MemberGroup,
    members: WorkbenchComposition[MemberGroup],
  ) {
    onChange({
      instructions: composition.instructions,
      skills: [...composition.skills],
      experts: [...composition.experts],
      [group]: [...members],
    });
  }
  return (
    <section
      className="workbench-form-section"
      data-workbench-setup
      aria-labelledby={id + "-setup"}
    >
      <h3 id={id + "-setup"}>{tr("工作台组成")}</h3>
      {(["skills", "experts"] as const).map((group) => {
        const entries = options[group];
        const members = composition[group];
        const addLabel = tr(group === "skills" ? "添加技能" : "添加专家");
        const choices = entries.filter(
          (item) => !members.some(({ id }) => id === item.id),
        );
        const needle = query.trim().toLocaleLowerCase();
        const matching = choices.filter((item) =>
          [item.name, item.source, item.id]
            .join(" ")
            .toLocaleLowerCase()
            .includes(needle),
        );
        return (
          <div
            className="workbench-member-editor"
            key={group}
            data-workbench-group={group}
          >
            <div className="workbench-section-line">
              <h4>
                <DesignIcon name={group === "skills" ? "skills" : "experts"} />
                {tr(group === "skills" ? "技能" : "专家")}
              </h4>
              <button
                type="button"
                className="workbench-add-link"
                disabled={
                  locked ||
                  !choices.length ||
                  members.length >= WORKBENCH_LIMITS.components
                }
                aria-label={addLabel}
                ref={(node) => {
                  toggles.current[group] = node;
                }}
                aria-expanded={picking === group}
                aria-controls={picking === group ? id + group : undefined}
                onClick={() => choose(picking === group ? null : group)}
              >
                <DesignIcon name="plus" />
                {tr("添加")}
              </button>
            </div>
            {picking === group && (
              <div
                className="workbench-member-picker"
                id={id + group}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closePicker(group);
                  }
                }}
              >
                <div className="workbench-picker-search">
                  <DesignIcon name="search" />
                  <input
                    autoFocus
                    type="search"
                    aria-label={tr(
                      group === "skills" ? "查找技能" : "查找专家",
                    )}
                    placeholder={tr(
                      group === "skills" ? "查找技能" : "查找专家",
                    )}
                    value={query}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.currentTarget
                          .closest(".workbench-member-picker")
                          ?.querySelector<HTMLButtonElement>(
                            "[data-workbench-choice]",
                          )
                          ?.focus();
                      }
                    }}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </div>
                <div className="workbench-picker-results">
                  {matching.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-workbench-choice={item.id}
                      disabled={locked}
                      onClick={() => {
                        setGroup(group, [...members, { id: item.id }]);
                        closePicker(group);
                      }}
                    >
                      <span className="ui-item-copy">
                        <span>{item.name}</span>
                        {item.source && <small>{item.source}</small>}
                      </span>
                      {item.status && <small>{item.status}</small>}
                    </button>
                  ))}
                  {!matching.length && <p role="status">{tr("没有匹配项")}</p>}
                </div>
              </div>
            )}
            {members.length > 0 && (
              <ul className="workbench-member-list">
                {members.map((item) => {
                  const option = entries.find(({ id }) => id === item.id);
                  const name =
                    option?.name ??
                    tr(group === "skills" ? "技能已移除" : "专家已移除");
                  return (
                    <li key={item.id} data-workbench-member={item.id}>
                      <span>{name}</span>
                      {option?.status && <small>{option.status}</small>}
                      <button
                        type="button"
                        className="ui-icon-button"
                        disabled={locked}
                        aria-label={tr("移除 {0}", name)}
                        onClick={() =>
                          setGroup(
                            group,
                            members.filter(({ id }) => id !== item.id),
                          )
                        }
                      >
                        <DesignIcon name="x" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
      <div className="workbench-input-field">
        <div className="workbench-section-line">
          <label className="ui-label" htmlFor={id + "-instructions"}>
            {tr("工作指令")}
          </label>
          <small className="workbench-field-hint">{tr("可选")}</small>
        </div>
        <textarea
          className="ui-input"
          id={id + "-instructions"}
          data-workbench-instructions
          rows={3}
          maxLength={instructionsLimit}
          value={composition.instructions[locale]}
          disabled={locked}
          onChange={(event) =>
            onChange({
              skills: [...composition.skills],
              experts: [...composition.experts],
              instructions: sharedText(event.target.value),
            })
          }
        />
      </div>
    </section>
  );
}

export function WorkbenchSampleMaterials({
  items,
  preview,
  remove,
  locked = false,
}: {
  items: readonly WorkbenchSampleMaterial[];
  preview?: (material: WorkbenchSampleMaterial) => void;
  remove?: (material: WorkbenchSampleMaterial) => void;
  locked?: boolean;
}) {
  const tr = useT();
  const previewLabel = tr("预览文件");
  return (
    <ul className="workbench-sample-materials">
      {items.map((item) => {
        const key = workbenchSampleMaterialKey(item);
        const label = item.path.split(/[\\/]/).at(-1) || item.label;
        return (
          <li key={key} data-workbench-sample-material={item.path}>
            {preview ? (
              <button
                className="workbench-material-link"
                type="button"
                data-material-preview
                disabled={locked}
                aria-label={tr("预览 {0}", label)}
                data-tooltip={
                  item.kind === "file"
                    ? `${previewLabel}\n${item.path}`
                    : previewLabel
                }
                onClick={() => preview(item)}
              >
                <DesignIcon name="file" />
                <span>{label}</span>
                <DesignIcon name="eye" />
              </button>
            ) : (
              <span className="workbench-material-name">
                <DesignIcon name="file" />
                <span>{label}</span>
              </span>
            )}
            {remove && (
              <button
                className="ui-icon-button"
                type="button"
                disabled={locked}
                data-material-remove
                aria-label={tr("移除 {0}", label)}
                onClick={() => remove(item)}
              >
                <DesignIcon name="x" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
