import { useId, useRef, useState } from "react";
import { CatalogUsageNotice, useCatalogUsage } from "./CatalogUsage.tsx";
import {
  WORKBENCH_LIMITS,
  workbenchNameKey,
  type CustomWorkbench,
  type WorkbenchSampleMaterial,
} from "../../../packages/contracts/src/workbenches.ts";
import {
  selectedMemberDrafts,
  type CreationDraftSummary,
} from "../../../packages/contracts/src/creation-drafts.ts";
import {
  workbenchExampleIssue,
  workbenchExampleText,
} from "../../../packages/contracts/src/workbench-example.ts";
import { WorkflowEditor } from "./WorkbenchWorkflow.tsx";
import { workflowSchema } from "../../../packages/contracts/src/workbench-workflow.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useLocale, useT } from "./localization.tsx";
import {
  OrganizationModal,
  type Confirmation,
} from "./OrganizationDialogs.tsx";
import { professionalWorkbenchCategories as categories } from "./professional-workbenches.ts";
import { useCatalogSamplePreview } from "./WorkbenchSample.tsx";
import type { PreviewDocument, PreviewPanelProps } from "./PreviewPanel.tsx";
import { SettingSelect } from "./SettingSelect.tsx";

import {
  emptyWorkbenchSetup,
  WorkbenchSampleMaterials,
  WorkbenchSetupFields,
  type WorkbenchOptions,
} from "./WorkbenchSetupFields.tsx";

export type WorkbenchEditorMode = "new" | "copy" | "edit";
const optionalFields = [
  { key: "materials", label: "参考材料" },
  { key: "deliverables", label: "产出示例" },
] as const;
function comparableSetup(draft: CustomWorkbench) {
  const { instructions, skills, experts } =
    draft.composition ?? emptyWorkbenchSetup();
  const group = (items: typeof skills) => items.map(({ id }) => id);
  return JSON.stringify([
    draft.workflow ?? [],
    draft.workflowMode ?? "adaptive",
    instructions["zh-CN"],
    instructions.en,
    group(skills),
    group(experts),
    (draft.sampleMaterials ?? []).map((item) => [
      item.kind,
      item.kind === "resource" && item.skillId,
      item.path,
      item.label,
    ]),
  ]);
}
const sameContent = (a: CustomWorkbench, b: CustomWorkbench) =>
  a.title === b.title &&
  a.description === b.description &&
  a.category === b.category &&
  a.materials === b.materials &&
  a.deliverables === b.deliverables &&
  a.exampleTask === b.exampleTask &&
  comparableSetup(a) === comparableSetup(b);

export function WorkbenchEditor({
  initial,
  mode,
  targetId,
  sourceName,
  title,
  saveLabel,
  options,
  memberDrafts = [],
  chooseSampleFiles,
  onPreviewMaterial,
  onFileAction,
  existing,
  names,
  disabled,
  onSave,
  onClose,
  confirm,
  onRecover,
  onTrial,
  onCompleteExample,
}: {
  targetId?: string;
  initial: CustomWorkbench;
  mode: WorkbenchEditorMode;
  sourceName?: string;
  title?: string;
  saveLabel?: string;
  options: WorkbenchOptions;
  memberDrafts?: CreationDraftSummary[];
  chooseSampleFiles: () => Promise<string[]>;
  onPreviewMaterial: (
    item: WorkbenchSampleMaterial,
  ) => Promise<PreviewDocument>;
  onFileAction?: PreviewPanelProps["onFileAction"];
  existing?: CustomWorkbench;
  names: ReadonlySet<string>;
  disabled: boolean;
  onSave: (draft: CustomWorkbench) => Promise<void>;
  onCompleteExample?: () => void;
  onTrial?: (draft: CustomWorkbench) => Promise<void>;
  onClose: () => void;
  confirm: (value: Confirmation) => Promise<boolean>;
  onRecover: (draft: CustomWorkbench) => void;
}) {
  const id = useId(),
    locale = useLocale(),
    tr = useT();
  const usage = useCatalogUsage(
    "workbench",
    mode === "edit" ? initial.id : targetId,
  );
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [choosingFiles, setChoosingFiles] = useState(false);
  const pending = useRef(false);
  const dirty = !sameContent(draft, initial);
  const linked = selectedMemberDrafts(draft, memberDrafts);
  const choices = (kind: "skill" | "expert") =>
    memberDrafts
      .filter((member) => member.kind === kind)
      .map(({ id, name, purpose }) => ({
        id,
        name,
        source: purpose,
        status: tr("本对话草稿"),
      }));
  const members = memberDrafts.length
    ? {
        skills: [...choices("skill"), ...options.skills],
        experts: [...choices("expert"), ...options.experts],
      }
    : options;
  const missingSkill = draft.composition?.skills.some(
    ({ id }) => !members.skills.some((skill) => skill.id === id),
  );
  const conflict =
    mode === "edit" && (!existing || !sameContent(existing, initial));
  const duplicateName = names.has(workbenchNameKey(draft.title));
  const locked = saving || disabled || choosingFiles;
  const sampleIssue = workbenchExampleIssue(draft);
  const canSave =
    !locked &&
    !conflict &&
    !duplicateName &&
    !sampleIssue &&
    !missingSkill &&
    !!draft.title.trim() &&
    !!draft.description.trim() &&
    workflowSchema.safeParse(draft.workflow ?? []).success &&
    (mode !== "edit" || dirty);
  async function addFiles() {
    if (pending.current || locked) return;
    pending.current = true;
    setChoosingFiles(true);
    setError("");
    try {
      const paths = await chooseSampleFiles();
      const sampleMaterials = [...(draft.sampleMaterials ?? [])];
      for (const path of paths) {
        if (
          sampleMaterials.some(
            (item) => item.kind === "file" && item.path === path,
          )
        )
          continue;
        sampleMaterials.push({
          kind: "file",
          path,
          label: path.split(/[\\/]/).pop() || path,
        });
      }
      if (sampleMaterials.length > WORKBENCH_LIMITS.sampleMaterials) {
        setError(
          tr(
            "最多可添加 {0} 份示例材料。",
            String(WORKBENCH_LIMITS.sampleMaterials),
          ),
        );
        return;
      }
      setDraft((current) => ({ ...current, sampleMaterials }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setChoosingFiles(false);
      pending.current = false;
    }
  }
  async function close() {
    if (pending.current) return;
    pending.current = true;
    try {
      if (
        dirty &&
        !(await confirm({
          title: "放弃未保存的修改？",
          description: "本次填写不会保存。",
          confirm: "放弃修改",
          cancel: "继续编辑",
          danger: true,
        }))
      )
        return;
      onClose();
    } finally {
      pending.current = false;
    }
  }
  async function save(action = onSave) {
    if (!canSave || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      if (
        linked.length &&
        (action !== onSave ||
          !(await confirm({
            title: "同时保存这些草稿？",
            subject: linked
              .map(({ name }) => name)
              .join(locale === "zh-CN" ? "、" : ", "),
            description: "所选草稿会加入技能或专家列表，并关联到这个工作台。",
            confirm: "一起保存",
            cancel: "返回编辑",
          })))
      )
        return;
      await action(draft);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  const sample = useCatalogSamplePreview(onPreviewMaterial, onFileAction);
  return (
    <OrganizationModal
      configuration
      busy={saving || choosingFiles}
      className="workbench-editor-dialog"
      back={!!sample.pane}
      translateTitle={!sample.pane}
      title={
        sample.title ??
        title ??
        (onTrial
          ? "工作台草稿"
          : mode === "copy"
            ? "创建工作台副本"
            : mode === "edit"
              ? "编辑工作台"
              : "新建工作台")
      }
      onClose={sample.pane ? sample.close : () => void close()}
    >
      <form
        hidden={!!sample.pane}
        className="workbench-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="workbench-editor-body">
          {sourceName && (
            <p className="expert-copy-origin">
              <DesignIcon name="copy" />
              {tr("源自{0}", sourceName)}
            </p>
          )}
          <div className="workbench-input-field">
            <label className="ui-label" htmlFor={id + "-title"}>
              {tr("名称")}
            </label>
            <input
              id={id + "-title"}
              className="ui-input"
              required
              data-dialog-initial-focus
              data-dialog-select-initial={mode === "copy" ? true : undefined}
              value={draft.title}
              maxLength={WORKBENCH_LIMITS.title}
              disabled={locked}
              aria-invalid={duplicateName || undefined}
              aria-describedby={duplicateName ? id + "-duplicate" : undefined}
              onChange={(event) =>
                setDraft({ ...draft, title: event.target.value })
              }
            />
            {duplicateName && (
              <span
                className="workbench-name-error"
                id={id + "-duplicate"}
                role="status"
              >
                {tr("已有相同名称，请换一个名称。")}
              </span>
            )}
          </div>
          <div className="workbench-input-field">
            <label className="ui-label" htmlFor={id + "-description"}>
              {tr("用途")}
            </label>
            <textarea
              id={id + "-description"}
              className="ui-input"
              required
              rows={3}
              placeholder={tr(
                "例如，把每周的会议纪要和交付记录整理成客户周报。",
              )}
              value={draft.description}
              maxLength={WORKBENCH_LIMITS.description}
              disabled={locked}
              onChange={(event) =>
                setDraft({ ...draft, description: event.target.value })
              }
            />
          </div>
          <div className="workbench-category-field">
            <span className="ui-label">{tr("分类")}</span>
            <SettingSelect
              label={tr("分类")}
              value={draft.category ?? ""}
              disabled={locked}
              options={[
                { value: "", label: tr("未分类") },
                ...categories.map(({ id, label }) => ({
                  value: id,
                  label: label[locale],
                })),
              ]}
              onSelect={(value) =>
                setDraft({
                  ...draft,
                  category:
                    categories.find(({ id }) => id === value)?.id ?? null,
                })
              }
            />
          </div>
          <WorkflowEditor
            flow={draft.workflow ?? []}
            mode={draft.workflowMode ?? "adaptive"}
            locked={locked}
            changeMode={(workflowMode) => setDraft({ ...draft, workflowMode })}
            change={(workflow) => setDraft({ ...draft, workflow })}
          />
          <WorkbenchSetupFields
            composition={draft.composition ?? emptyWorkbenchSetup()}
            options={members}
            locked={locked}
            instructionsLimit={Math.max(
              WORKBENCH_LIMITS.instructions,
              initial.composition?.instructions[locale].length ?? 0,
            )}
            onChange={(composition) => setDraft({ ...draft, composition })}
          />
          <details
            className="workbench-optional"
            data-workbench-example
            open={!!workbenchExampleIssue(initial) || undefined}
          >
            <summary>
              <span>{tr("任务示例")}</span>
              <DesignIcon name="chevron-right" />
            </summary>
            <div className="workbench-optional-fields">
              <div className="workbench-input-field">
                <label className="ui-label" htmlFor={id + "-example"}>
                  {tr("示例任务")}
                </label>
                <textarea
                  id={id + "-example"}
                  className="ui-input"
                  rows={Math.min(
                    8,
                    Math.max(3, draft.exampleTask.split("\n").length + 1),
                  )}
                  maxLength={WORKBENCH_LIMITS.exampleTask}
                  placeholder={tr(
                    "写一条可以直接试用的任务。需要原文时，另起一段写在这里。",
                  )}
                  aria-invalid={!!sampleIssue || undefined}
                  aria-describedby={
                    sampleIssue ? id + "-sample-issue" : undefined
                  }
                  disabled={locked}
                  value={draft.exampleTask}
                  onChange={(event) =>
                    setDraft({ ...draft, exampleTask: event.target.value })
                  }
                />
                {sampleIssue && (
                  <div className="workbench-example-issue">
                    <span
                      className="workbench-name-error"
                      id={id + "-sample-issue"}
                      role="status"
                    >
                      {tr(sampleIssue)}
                    </span>
                    {!dirty && onCompleteExample && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={locked}
                        onClick={onCompleteExample}
                      >
                        {tr("请 SelfMe 补全")}
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div>
                <div className="workbench-section-line">
                  <h4>{tr("示例材料")}</h4>
                  <button
                    type="button"
                    className="workbench-add-link"
                    disabled={
                      locked ||
                      (draft.sampleMaterials?.length ?? 0) >=
                        WORKBENCH_LIMITS.sampleMaterials
                    }
                    onClick={() => void addFiles()}
                  >
                    <DesignIcon name="plus" />
                    {tr("添加文件")}
                  </button>
                </div>
                {!!draft.sampleMaterials?.length && (
                  <WorkbenchSampleMaterials
                    items={draft.sampleMaterials}
                    preview={sample.open}
                    locked={locked}
                    remove={(item) =>
                      setDraft({
                        ...draft,
                        sampleMaterials: draft.sampleMaterials?.filter(
                          (entry) => entry !== item,
                        ),
                      })
                    }
                  />
                )}
              </div>
            </div>
          </details>
          <details
            className="workbench-optional"
            open={optionalFields.some(({ key }) => !!initial[key]) || undefined}
          >
            <summary>
              <span>{tr("补充信息")}</span>
              <DesignIcon name="chevron-right" />
            </summary>
            <div className="workbench-optional-fields">
              {optionalFields.map(({ key, label }) => (
                <div className="workbench-input-field" key={key}>
                  <label className="ui-label" htmlFor={id + key}>
                    {tr(label)}
                  </label>
                  <textarea
                    id={id + key}
                    className="ui-input"
                    rows={2}
                    value={draft[key]}
                    maxLength={WORKBENCH_LIMITS[key]}
                    disabled={locked}
                    onChange={(event) =>
                      setDraft({ ...draft, [key]: event.target.value })
                    }
                  />
                </div>
              ))}
            </div>
          </details>
          {linked.length > 0 && (
            <div className="workbench-conflict" role="status">
              <p>
                {tr(
                  "所选的 {0} 份草稿将与工作台一起保存，保存后即可试用。",
                  String(linked.length),
                )}
              </p>
            </div>
          )}
          {error && <ErrorNotice error={error} role="alert" />}
          {conflict && (
            <div className="workbench-conflict" role="status">
              <p>
                {tr(
                  existing
                    ? "这个工作台已在其他窗口修改。可以将当前填写另存为副本。"
                    : "这个工作台已被删除。可以将当前填写另存为新的工作台。",
                )}
              </p>
              <button
                className="text-button"
                type="button"
                disabled={locked}
                onClick={() => onRecover(draft)}
              >
                {tr("另存为副本")}
              </button>
            </div>
          )}
        </div>
        {missingSkill && (
          <p role="alert" className="catalog-usage catalog-usage-error">
            {tr("请移除或替换已失效的技能引用。")}
          </p>
        )}
        <CatalogUsageNotice
          usage={usage}
          dirty={dirty}
          onLeave={onClose}
          busy={locked}
        />
        <footer className="dialog-actions">
          {onTrial && (
            <button
              className="ui-button ui-button--ghost"
              type="button"
              disabled={!canSave || linked.length > 0}
              title={
                linked.length
                  ? tr("请先保存所选的技能和专家草稿，再试用工作台。")
                  : undefined
              }
              onClick={() => void save(onTrial)}
            >
              {tr(workbenchExampleText(draft, locale) ? "试用样例" : "试用")}
            </button>
          )}
          <button
            className="ui-button"
            type="button"
            disabled={saving || choosingFiles}
            onClick={() => void close()}
          >
            {tr("取消")}
          </button>
          <button
            className="ui-button ui-button--primary"
            type="submit"
            disabled={!canSave}
          >
            {tr(
              saveLabel ??
                (onTrial
                  ? "保存工作台"
                  : mode === "copy"
                    ? "创建副本"
                    : mode === "edit"
                      ? "保存修改"
                      : "创建工作台"),
            )}
          </button>
        </footer>
      </form>
      {sample.pane}
    </OrganizationModal>
  );
}
