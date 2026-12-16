import { useState } from "react";
import { DesignIcon } from "./DesignIcon.tsx";
import { SettingSelect } from "./SettingSelect.tsx";
import { useLocale, useT } from "./localization.tsx";
import {
  workflowChecks,
  workflowModes,
  workflowModeLabels,
  type WorkflowMode,
  workflowCheckLabels,
  workflowCheckRules,
  workflowPolicy,
  workflowStatuses,
  type WorkbenchAssignment,
  type WorkbenchWorkflow,
  type WorkflowStep,
} from "../../../packages/contracts/src/workbench-workflow.ts";
import { comparisonMarkdown } from "../../../packages/contracts/src/comparison-workflow.ts";
import type { PrototypeReceipt } from "../../../packages/contracts/src/prototype-workflow.ts";
import type { AppCheckReceipt } from "../../../packages/contracts/src/app-workflow.ts";
import type { BrandReceipt } from "../../../packages/contracts/src/brand-workflow.ts";
import type { PresentationReceipt } from "../../../packages/contracts/src/presentation-workflow.ts";
import type {
  ManualChangeKind,
  ManualReceipt,
} from "../../../packages/contracts/src/manual-workflow.ts";
import type { CampaignReceipt } from "../../../packages/contracts/src/campaign-workflow.ts";
import type { InterviewReceipt } from "../../../packages/contracts/src/interview-workflow.ts";
import type { BusinessReceipt } from "../../../packages/contracts/src/business-workflow.ts";
import type {
  JobApplicationReceipt,
  JobPassage,
} from "../../../packages/contracts/src/job-workflow.ts";
import type { StudyReceipt } from "../../../packages/contracts/src/study-workflow.ts";

const fields = [
  ["inputs", "所需材料"],
  ["output", "阶段成果"],
  ["acceptance", "完成条件"],
] as const;
const shared = (value: string) => ({ "zh-CN": value, en: value });
function StepDetails({
  step,
  flow,
}: {
  step: WorkflowStep;
  flow: WorkbenchWorkflow;
}) {
  const tr = useT(),
    locale = useLocale();
  return (
    <dl className="workflow-fields">
      {fields.map(([key, label]) => (
        <div key={key}>
          <dt>{tr(label)}</dt>
          <dd>{step[key][locale]}</dd>
        </div>
      ))}
      {!!step.requires.length && (
        <div>
          <dt>{tr("前置步骤")}</dt>
          <dd>
            {flow
              .filter((s) => step.requires.includes(s.id))
              .map((s) => s.title[locale])
              .join(" · ")}
          </dd>
        </div>
      )}
      <div>
        <dt>{tr(workflowCheckLabels[step.check])}</dt>
        <dd>{workflowCheckRules[step.check][locale]}</dd>
      </div>
      {step.check === "run" && (
        <div>
          <dt>{tr("通过条件")}</dt>
          <dd>
            {tr(
              step.runPolicy === "observed"
                ? "全部用例完成观察，保留失败发现"
                : "全部用例通过，保留原有基线",
            )}
          </dd>
        </div>
      )}
    </dl>
  );
}
export function WorkflowDefinition({
  flow,
  mode,
}: {
  flow: WorkbenchWorkflow;
  mode: WorkflowMode;
}) {
  const tr = useT(),
    locale = useLocale();
  return (
    <section className="workbench-flow" data-workbench-flow>
      <h3>{tr("工作流程")}</h3>
      <p className="workflow-policy">
        <strong>{tr(workflowModeLabels[mode])}</strong>
        {" · "}
        {workflowPolicy[mode][locale]}
      </p>
      <ol>
        {flow.map((step, index) => (
          <li key={step.id}>
            <details>
              <summary>
                <span className="workflow-index">{index + 1}</span>
                <strong>{step.title[locale]}</strong>
                <DesignIcon name="chevron-right" />
              </summary>
              <StepDetails step={step} flow={flow} />
            </details>
          </li>
        ))}
      </ol>
    </section>
  );
}
export function WorkflowEditor({
  flow,
  mode,
  locked,
  change,
  changeMode,
}: {
  flow: WorkbenchWorkflow;
  mode: WorkflowMode;
  locked: boolean;
  change: (steps: WorkbenchWorkflow) => void;
  changeMode: (mode: WorkflowMode) => void;
}) {
  const tr = useT(),
    locale = useLocale();
  const [expanded, setExpanded] = useState<string | null>(null);
  const update = (i: number, patch: Partial<WorkflowStep>) =>
    change(flow.map((step, n) => (n === i ? { ...step, ...patch } : step)));
  const move = (a: number, b: number) => {
    const next = [...flow];
    [next[a], next[b]] = [next[b], next[a]];
    change(next);
  };
  return (
    <section className="workbench-flow workflow-editor" data-workflow-editor>
      <div className="workbench-section-line">
        <h3>{tr("工作流程")}</h3>
        <button
          type="button"
          className="workbench-add-link"
          disabled={locked || flow.length >= 24}
          onClick={() => {
            const id = crypto.randomUUID();
            setExpanded(id);
            change([
              ...flow,
              {
                id,
                title: shared(""),
                inputs: shared(""),
                output: shared(""),
                acceptance: shared(""),
                check: "review",
                requires: [],
              },
            ]);
          }}
        >
          <DesignIcon name="plus" />
          {tr("添加步骤")}
        </button>
      </div>
      {!!flow.length && (
        <div className="workflow-mode">
          <div className="workbench-category-field">
            <span className="ui-label">{tr("执行范围")}</span>
            <SettingSelect
              label={tr("执行范围")}
              value={mode}
              disabled={locked}
              options={workflowModes.map((value) => ({
                value,
                label: tr(workflowModeLabels[value]),
              }))}
              onSelect={(value) => changeMode(value as WorkflowMode)}
            />
          </div>
          <p className="workflow-policy">{workflowPolicy[mode][locale]}</p>
        </div>
      )}
      <ol>
        {flow.map((step, i) => (
          <li key={step.id}>
            <details open={expanded === step.id}>
              <summary
                onClick={(event) => {
                  event.preventDefault();
                  setExpanded(expanded === step.id ? null : step.id);
                }}
              >
                <span className="workflow-index">{i + 1}</span>
                <strong>{step.title[locale] || tr("新步骤")}</strong>
                {(!step.title[locale].trim() ||
                  fields.some(([key]) => !step[key][locale].trim())) && (
                  <small>{tr("待补全")}</small>
                )}
                <DesignIcon name="chevron-right" />
              </summary>
              <div className="workflow-edit-fields">
                <label>
                  {tr("步骤名称")}
                  <input
                    className="ui-input"
                    required
                    maxLength={100}
                    value={step.title[locale]}
                    disabled={locked}
                    onChange={(e) =>
                      update(i, { title: shared(e.target.value) })
                    }
                  />
                </label>
                {fields.map(([key, label]) => (
                  <label key={key}>
                    {tr(label)}
                    <textarea
                      aria-label={tr(label)}
                      className="ui-input"
                      rows={2}
                      required
                      maxLength={key === "acceptance" ? 1600 : 1200}
                      value={step[key][locale]}
                      disabled={locked}
                      onChange={(e) =>
                        update(i, { [key]: shared(e.target.value) })
                      }
                    />
                  </label>
                ))}
                {i > 0 && (
                  <fieldset>
                    <legend>{tr("前置步骤")}</legend>
                    {flow.slice(0, i).map((earlier, n) => (
                      <label key={earlier.id}>
                        <input
                          type="checkbox"
                          checked={step.requires.includes(earlier.id)}
                          disabled={locked}
                          onChange={(e) =>
                            update(i, {
                              requires: e.target.checked
                                ? [...step.requires, earlier.id]
                                : step.requires.filter((v) => v !== earlier.id),
                            })
                          }
                        />
                        {earlier.title[locale] || tr("步骤 {0}", n + 1)}
                      </label>
                    ))}
                  </fieldset>
                )}
                <span>{tr("核验方式")}</span>
                <SettingSelect
                  label={tr("核验方式")}
                  value={step.check}
                  options={workflowChecks.map((value) => ({
                    value,
                    label: tr(workflowCheckLabels[value]),
                  }))}
                  disabled={locked}
                  onSelect={(value) =>
                    update(i, {
                      check: value as WorkflowStep["check"],
                      runPolicy:
                        value === "run"
                          ? (step.runPolicy ?? "passed")
                          : undefined,
                    })
                  }
                />
                <small>{workflowCheckRules[step.check][locale]}</small>
                {step.check === "run" && (
                  <>
                    <span>{tr("通过条件")}</span>
                    <SettingSelect
                      label={tr("通过条件")}
                      value={step.runPolicy ?? "passed"}
                      disabled={locked}
                      options={[
                        {
                          value: "observed",
                          label: tr("全部用例完成观察，保留失败发现"),
                        },
                        {
                          value: "passed",
                          label: tr("全部用例通过，保留原有基线"),
                        },
                      ]}
                      onSelect={(value) =>
                        update(i, {
                          runPolicy: value as WorkflowStep["runPolicy"],
                        })
                      }
                    />
                  </>
                )}
                <div className="workflow-edit-actions">
                  <button
                    type="button"
                    className="text-button"
                    disabled={
                      locked || !i || step.requires.includes(flow[i - 1]?.id)
                    }
                    onClick={() => move(i, i - 1)}
                  >
                    {tr("上移")}
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    disabled={
                      locked ||
                      i + 1 === flow.length ||
                      flow[i + 1]?.requires.includes(step.id)
                    }
                    onClick={() => move(i, i + 1)}
                  >
                    {tr("下移")}
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    disabled={
                      locked || flow.some((s) => s.requires.includes(step.id))
                    }
                    title={
                      flow.some((s) => s.requires.includes(step.id))
                        ? tr("请先解除后续步骤对它的依赖。")
                        : undefined
                    }
                    onClick={() => change(flow.filter((s) => s.id !== step.id))}
                  >
                    {tr("移除步骤")}
                  </button>
                </div>
              </div>
            </details>
          </li>
        ))}
      </ol>
    </section>
  );
}
const prototypeActions = {
  click: "点击",
  fill: "填写",
  select: "选择",
  press: "按键",
  expect_text: "页面显示",
  expect_value: "表单中的值",
} as const;
const prototypeResults = {
  passed: "通过",
  failed: "失败",
  unrun: "未运行",
} as const;

function BrandResults({
  proof,
  open,
}: {
  proof: BrandReceipt;
  open: (file: string) => void;
}) {
  const tr = useT();
  const variants = [
    ["source", "彩色 SVG"],
    ["mono", "单色 SVG"],
    ["small", "小尺寸 SVG"],
  ] as const;
  return (
    <details className="workflow-observations" data-brand-results>
      <summary>
        {tr("标志用稿")} · {proof.material}
        <DesignIcon name="chevron-right" />
      </summary>
      <button
        type="button"
        className="workflow-source"
        onClick={() => open(proof.guide)}
      >
        <DesignIcon name="file" />
        <span>{tr("配色与字体指南")}</span>
      </button>
      {proof.directions.map((direction) => (
        <details key={direction.id} data-brand-direction={direction.id}>
          <summary>
            <span>{direction.name}</span>
            <DesignIcon name="chevron-right" />
          </summary>
          {variants.map(([key, label]) => (
            <button
              type="button"
              className="workflow-source"
              key={key}
              data-brand-source={key}
              title={direction[key]}
              onClick={() => open(direction[key])}
            >
              <DesignIcon name="file" />
              <span>
                {tr(label)}
                {key === "small"
                  ? ` · ${proof.smallPx} px`
                  : key === "mono"
                    ? " · " + direction.ink
                    : ""}
              </span>
            </button>
          ))}
        </details>
      ))}
    </details>
  );
}

function PresentationResults({
  proof,
  historical,
  open,
}: {
  proof: PresentationReceipt;
  historical: boolean;
  open: (file: string) => void;
}) {
  const tr = useT();
  return (
    <details className="workflow-observations" data-presentation-results>
      <summary>
        {tr(historical ? "上次演示核验" : "演讲者备注与出处")}
        {" · "}
        {tr("已渲染 {0} 页", proof.rendered)}
        <DesignIcon name="chevron-right" />
      </summary>
      <p>
        {tr("第 {0} 页的正文已试改", proof.textEditSlide)}
        {proof.chartEdit &&
          " · " +
            tr(
              "第 {0} 页试改了 {1} 个图表值",
              proof.chartEdit.slide,
              proof.chartEdit.points,
            )}
      </p>
      {proof.slides
        .filter((slide) => slide.notes || slide.sources.length)
        .map((slide) => (
          <details key={slide.number} data-presentation-slide={slide.number}>
            <summary>
              <span>
                {tr("第 {0} 页", slide.number)}
                {slide.title && " · " + slide.title}
              </span>
              <DesignIcon name="chevron-right" />
            </summary>
            {slide.notes
              .split("\n")
              .filter(Boolean)
              .map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            {slide.sources.map(({ title, location, file }, i) =>
              file ? (
                <button
                  type="button"
                  className="workflow-source"
                  key={i}
                  onClick={() => open(file)}
                  title={file}
                >
                  <DesignIcon name="file" />
                  <span>
                    {title} · {location}
                  </span>
                </button>
              ) : (
                <p key={i}>
                  {title} · {location}
                </p>
              ),
            )}
          </details>
        ))}
    </details>
  );
}

const manualChangeLabels: Record<ManualChangeKind, string> = {
  added: "新增步骤",
  removed: "步骤已移除",
  text: "步骤文案",
  operations: "操作方式",
  results: "页面反馈",
  picture: "配图",
  order: "步骤顺序",
};

function ManualResults({
  proof,
  historical,
  open,
  visit,
}: {
  proof: ManualReceipt;
  historical: boolean;
  open: (file: string, fragment?: string) => void;
  visit: (url: string) => void;
}) {
  const tr = useT();
  return (
    <details className="workflow-observations" data-manual-results>
      <summary>
        {tr(
          historical
            ? "上次实测"
            : proof.baseline
              ? "版本变更"
              : "手册操作实测",
        )}
        {" · "}
        {proof.baseline
          ? `${proof.baseline.version ?? proof.baseline.web?.checkedAt.slice(0, 10) ?? ""} → ${proof.version ?? proof.web?.checkedAt.slice(0, 10) ?? ""}`
          : tr("复走 {0} 步", proof.steps.length)}
        <DesignIcon name="chevron-right" />
      </summary>
      {proof.baseline ? (
        <>
          {proof.changes.length ? (
            <ol className="workflow-turns">
              {proof.changes.map((change) => (
                <li key={change.id} data-manual-change>
                  <strong>{change.title}</strong>
                  <p>
                    {change.kinds
                      .map((kind) => tr(manualChangeLabels[kind]))
                      .join(" · ")}
                  </p>
                  {change.controls && (
                    <p>
                      {change.controls.before.join("、")}
                      {" → "}
                      {change.controls.after.join("、")}
                    </p>
                  )}
                  <button
                    type="button"
                    className="workflow-source"
                    data-open-manual-step
                    onClick={() =>
                      open(
                        change.kinds.includes("removed")
                          ? proof.baseline!.guide
                          : proof.guide,
                        "step-" + change.id,
                      )
                    }
                  >
                    <DesignIcon name="file" />
                    <span>{tr("在手册中查看")}</span>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p>{tr("复走结果、步骤和配图均一致。")}</p>
          )}
          <button
            type="button"
            className="workflow-source"
            data-open-previous-manual
            onClick={() => open(proof.baseline!.guide)}
          >
            <DesignIcon name="book" />
            <span>
              {tr("打开上一版手册")}
              {proof.baseline.version && " · " + proof.baseline.version}
            </span>
          </button>
        </>
      ) : (
        <ol className="workflow-turns">
          {proof.steps.map((step) => (
            <li key={step.id}>
              <strong>{step.title}</strong>
              <p>{step.outcomes.join(" · ")}</p>
            </li>
          ))}
        </ol>
      )}
      {proof.entry && (
        <button
          type="button"
          className="workflow-source"
          data-open-manual-product
          title={proof.web ? proof.entry : undefined}
          onClick={() => (proof.web ? visit(proof.entry) : open(proof.entry))}
        >
          <DesignIcon name={proof.web ? "globe" : "play"} />
          <span>
            {tr(proof.web ? "打开实测网页" : "打开测试页面")}
            {proof.version && " · " + proof.version}
          </span>
        </button>
      )}
      {!!proof.unverified.length && (
        <details>
          <summary>
            {tr("待核对的操作")} · {proof.unverified.length}
            <DesignIcon name="chevron-right" />
          </summary>
          {proof.unverified.map((item, index) => (
            <p key={index}>
              <strong>{item.title}</strong> · {item.reason}
            </p>
          ))}
        </details>
      )}
    </details>
  );
}

function CampaignResults({
  proof,
  open,
}: {
  proof: CampaignReceipt;
  open: (file: string, runId: string) => void;
}) {
  const tr = useT(),
    locale = useLocale();
  const previous = proof.previous;
  return (
    <details className="workflow-observations" data-campaign-results>
      <summary>
        {tr(previous ? "活动改版记录" : "活动信息与出处")}
        <DesignIcon name="chevron-right" />
      </summary>
      {previous && (
        <>
          {proof.changes.facts.map((fact) => (
            <p key={fact.id} data-campaign-fact-change>
              <strong>{fact.label}</strong> · {fact.before ?? tr("未填写")}
              {" → "}
              {fact.after ?? tr("已移除")}
            </p>
          ))}
          {!!proof.changes.channels.length && (
            <p data-campaign-channels>
              {tr("受影响的稿件")}
              {" · "}
              {proof.changes.channels.join(locale === "en" ? ", " : "、")}
            </p>
          )}
          {proof.changes.schedule && <p>{tr("发布排期已更新")}</p>}
          <button
            type="button"
            className="workflow-source"
            data-open-previous-campaign
            onClick={() => open(previous.document, previous.runId)}
          >
            <DesignIcon name="file" />
            <span>{tr("打开上一版文案")}</span>
          </button>
          {previous.schedule && (
            <button
              type="button"
              className="workflow-source"
              onClick={() => open(previous.schedule!, previous.runId)}
            >
              <DesignIcon name="list" />
              <span>{tr("查看上一版排期")}</span>
            </button>
          )}
        </>
      )}
      {proof.facts.map((fact) => (
        <details key={fact.id}>
          <summary>
            <span>
              {fact.label} · {fact.value}
            </span>
            <DesignIcon name="chevron-right" />
          </summary>
          <p>{fact.source.file ?? tr("用户消息")}</p>
          <p>{fact.source.quote}</p>
        </details>
      ))}
    </details>
  );
}

function InterviewResults({
  proof,
  open,
}: {
  proof: InterviewReceipt;
  open: (fragment: string) => void;
}) {
  const tr = useT();
  return (
    proof.themes.length > 0 && (
      <details className="workflow-observations" data-interview-results>
        <summary>
          {tr("主题与出处")}
          <DesignIcon name="chevron-right" />
        </summary>
        {proof.themes.map((theme) => (
          <button
            key={theme.id}
            type="button"
            className="workflow-source"
            data-interview-theme
            title={tr(
              "{0} 位支持 · {1} 位有不同经历",
              theme.supporting,
              theme.contrasting,
            )}
            onClick={() => open("theme-" + theme.id)}
          >
            <DesignIcon name="messages" />
            <span>{theme.title}</span>
          </button>
        ))}
      </details>
    )
  );
}

function BusinessResults({
  proof,
  runId,
  open,
}: {
  proof: BusinessReceipt;
  runId: string;
  open: (file: string, run: string, fragment?: string) => void;
}) {
  const tr = useT(),
    locale = useLocale();
  const previous = proof.previous;
  const number = new Intl.NumberFormat(locale, {
    signDisplay: "exceptZero",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return (
    <details className="workflow-observations" data-business-results>
      <summary>
        {tr(previous ? "复算记录" : "门店与原表明细")}
        <DesignIcon name="chevron-right" />
      </summary>
      {previous && (
        <>
          <button
            type="button"
            className="workflow-source"
            data-business-revision
            onClick={() => open(proof.report, runId, "revision")}
          >
            <DesignIcon name="history" />
            <span>
              {tr(
                "与上一版相比，本期毛利 {0} {1}",
                number.format(previous.profitChange / 100),
                proof.currency,
              )}
            </span>
          </button>
          <button
            type="button"
            className="workflow-source"
            data-open-previous-business
            onClick={() => open(previous.report, previous.runId)}
          >
            <DesignIcon name="book" />
            <span>{tr("查看上一版分析")}</span>
          </button>
          <button
            type="button"
            className="workflow-source"
            onClick={() => open(previous.workbook, previous.runId)}
          >
            <DesignIcon name="grid" />
            <span>{tr("查看上一版对账表")}</span>
          </button>
        </>
      )}
      {proof.drivers.slice(0, 3).map((item) => (
        <button
          key={item.id}
          type="button"
          className="workflow-source"
          data-business-driver
          title={tr(
            "毛利变化 {0} {1}",
            number.format(item.factors.change / 100),
            proof.currency,
          )}
          onClick={() => open(proof.report, runId, item.id)}
        >
          <DesignIcon name="list" />
          <span>
            {item.store} / {item.name}
          </span>
        </button>
      ))}
    </details>
  );
}

function BrowserCaseResults({
  proof,
  stale,
  app,
}: {
  proof: Pick<PrototypeReceipt, "cases">;
  stale: boolean;
  app?: AppCheckReceipt;
}) {
  const tr = useT();
  const api = app?.api;
  const counts = { passed: 0, failed: 0, unrun: 0 };
  for (const scenario of proof.cases) counts[scenario.result]++;
  return (
    <details
      className="workflow-observations"
      data-prototype-results={app ? undefined : ""}
      data-app-results={app && !api ? "" : undefined}
      data-api-results={api ? "" : undefined}
    >
      <summary>
        {tr(
          stale
            ? "上次实测"
            : api
              ? "接口联调记录"
              : app
                ? "应用实测"
                : "原型实测",
        )}
        {" · "}
        {tr(
          "{0} 通过 · {1} 失败 · {2} 未运行",
          counts.passed,
          counts.failed,
          counts.unrun,
        )}
        <DesignIcon name="chevron-right" />
      </summary>
      {api && (
        <p>
          {tr("本地 HTTP 测试服务")} · {api.service} · {api.version}
        </p>
      )}
      {app && (
        <p>
          {[
            app.target,
            app.node && "Node.js " + app.node,
            app.platform,
            app.browser && "Chromium " + app.browser,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {proof.cases.map((scenario) => (
        <details key={scenario.title}>
          <summary>
            <small>{tr(prototypeResults[scenario.result])}</small>
            <span>{scenario.title}</span>
            <small>
              {tr(scenario.viewport.width < 600 ? "手机视口" : "桌面视口")}
              {app &&
                " · " +
                  scenario.viewport.width +
                  " × " +
                  scenario.viewport.height}
            </small>
          </summary>
          {scenario.reason && <p>{scenario.reason}</p>}
          {api?.cases
            .find((item) => item.title === scenario.title)
            ?.requests.map((request, index) => (
              <p className="workflow-call" key={index} data-api-request>
                <code>
                  {[request.method, request.path].filter(Boolean).join(" ")}
                </code>
                <span aria-hidden="true"> → </span>
                <span>
                  {request.result === "response"
                    ? "HTTP " + request.status
                    : tr(
                        request.result === "cancelled"
                          ? "客户端取消等待"
                          : request.result === "unexpected"
                            ? "未按用例请求"
                            : "请求未结束",
                      )}
                </span>
              </p>
            ))}
          {!!scenario.steps.length && (
            <ol className="workflow-turns">
              {scenario.steps.map((step, index) => (
                <li key={index}>
                  <strong>
                    {tr(prototypeActions[step.action])}
                    {step.target && " · " + step.target}
                  </strong>
                  {step.expected !== undefined && (
                    <p>
                      {tr("预期")} · {step.expected || tr("空值")}
                    </p>
                  )}
                  {step.observed !== undefined && (
                    <p>
                      {tr("实际")} · {step.observed || tr("空值")}
                    </p>
                  )}
                  {step.result === "failed" && <p>{tr("未达到预期")}</p>}
                </li>
              ))}
            </ol>
          )}
        </details>
      ))}
    </details>
  );
}

const jobMaterialLabels = {
  resume: "打开简历要点",
  interview: "打开面试案例",
  cover: "打开求职信",
} as const;
const jobEvidenceLabels = {
  resume: "简历要点的其他出处",
  interview: "面试案例的其他出处",
  cover: "求职信的其他出处",
} as const;
const jobCoverageLabels = {
  supported: "有对应经历",
  partial: "部分对应",
  unconfirmed: "待本人确认",
} as const;

function JobPassageText({ passage }: { passage: JobPassage }) {
  const tr = useT();
  return (
    <p data-job-passage>
      {passage.quote}
      <br />
      <small>
        {passage.source}
        {" · "}
        {tr(
          passage.unit === "paragraph" ? "第 {0} 段" : "第 {0} 行",
          passage.at,
        )}
      </small>
    </p>
  );
}

function JobApplicationResults({ proof }: { proof: JobApplicationReceipt }) {
  const tr = useT();
  const experience = new Map(
    proof.experience.map((item) => [item.id, item.passage]),
  );
  const mapped = new Set(proof.requirements.flatMap((row) => row.experience));
  const additionalSources = proof.materials
    .map((material) => ({
      kind: material.kind,
      ids: [
        ...new Set(material.sections.flatMap((section) => section.experience)),
      ].filter((id) => !mapped.has(id)),
    }))
    .filter((material) => material.ids.length);
  return (
    <details className="workflow-observations" data-job-application-results>
      <summary>
        {tr("岗位与经历核对")}
        <DesignIcon name="chevron-right" />
      </summary>
      <JobPassageText passage={proof.opening} />
      {proof.requirements.map((row) => (
        <details key={row.id} data-job-requirement>
          <summary>
            <small>{tr(jobCoverageLabels[row.coverage])}</small>
            <span>{row.passage.quote}</span>
          </summary>
          <p>
            <small>
              {row.passage.source}
              {" · "}
              {tr(
                row.passage.unit === "paragraph" ? "第 {0} 段" : "第 {0} 行",
                row.passage.at,
              )}
            </small>
          </p>
          {row.experience.map((id, index) => {
            const passage = experience.get(id);
            return (
              passage && <JobPassageText key={id + index} passage={passage} />
            );
          })}
        </details>
      ))}
      {additionalSources.map((material) => (
        <details key={material.kind}>
          <summary>{tr(jobEvidenceLabels[material.kind])}</summary>
          {material.ids.map((id) => {
            const passage = experience.get(id);
            return passage && <JobPassageText key={id} passage={passage} />;
          })}
        </details>
      ))}
      {proof.pending.length > 0 && (
        <details data-job-pending>
          <summary>
            {tr("待本人确认")} <small>{proof.pending.length}</small>
          </summary>
          {proof.pending.map((item, index) => (
            <div key={index}>
              <p>{item.detail}</p>
              {item.passage && <JobPassageText passage={item.passage} />}
            </div>
          ))}
        </details>
      )}
    </details>
  );
}

function StudyRetestResults({ proof }: { proof: StudyReceipt }) {
  const tr = useT();
  const adjustment = proof.adjustment;
  if (!adjustment) return null;
  const topics = new Map(proof.topics.map((topic) => [topic.id, topic.name]));
  return (
    <details className="workflow-observations" data-study-adjustment>
      <summary>
        {tr("复测后调整")}
        <DesignIcon name="chevron-right" />
      </summary>
      <p>{tr("已保留第 {0} 天及之前的安排", adjustment.day)}</p>
      {adjustment.additions.map((item) => (
        <p key={item.topic} data-study-added>
          {tr(
            "第 {0} 天补练 {1}，{2} 分钟",
            item.day,
            topics.get(item.topic) ?? item.topic,
            item.minutes,
          )}
        </p>
      ))}
      {adjustment.deferred.length > 0 && (
        <p>
          {tr("待安排补练")}
          {" · "}
          {adjustment.deferred.map((id) => topics.get(id) ?? id).join(" / ")}
        </p>
      )}
    </details>
  );
}

export function AssignmentProgress({
  assignment,
  onOpenFile,
  onOpenArtifact,
  onOpenReport,
  onOpenWeb,
  onCheck,
}: {
  assignment: WorkbenchAssignment;
  onCheck: () => Promise<void>;
  onOpenFile: (path: string, runId: string, fragment?: string) => void;
  onOpenArtifact: (artifactId: string, runId: string) => void;
  onOpenReport: (
    kind: "trip" | "comparison",
    id: string,
    title: string,
    markdown: string,
  ) => void;
  onOpenWeb: (url: string) => void;
}) {
  const tr = useT(),
    locale = useLocale();
  const [checkError, setCheckError] = useState("");
  const done = assignment.scope.filter(
    (id) => assignment.records[id]?.state === "done",
  ).length;
  const attention = assignment.scope.map((id) => assignment.records[id]?.state);
  const tripReceipt = Object.entries(assignment.records)
    .reverse()
    .filter(([, r]) => !!r.trip)
    .sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt))[0];
  const comparisonReceipt = Object.entries(assignment.records)
    .reverse()
    .filter(([, r]) => !!r.comparison)
    .sort(([, a], [, b]) =>
      (b.comparisonAcceptedAt ?? b.updatedAt).localeCompare(
        a.comparisonAcceptedAt ?? a.updatedAt,
      ),
    )[0];
  const prototypeReceipt = Object.values(assignment.records)
    .filter((record) => record.prototype)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const appReceipt = [...assignment.workflow]
    .reverse()
    .map((step) => assignment.records[step.id])
    .find((record) => record?.app);
  const brandReceipt = Object.values(assignment.records)
    .filter((record) => record.brand)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const presentationReceipt = Object.values(assignment.records)
    .filter((record) => record.presentation)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const manualReceipt = [...assignment.workflow]
    .reverse()
    .map((step) => assignment.records[step.id])
    .find((record) => record?.manual);
  const campaignReceipt = Object.values(assignment.records)
    .reverse()
    .filter((record) => record.campaign)
    .sort((a, b) =>
      b.campaign!.checkedAt.localeCompare(a.campaign!.checkedAt),
    )[0];
  const interviewReceipt = [...assignment.workflow]
    .reverse()
    .map((step) => assignment.records[step.id])
    .find((record) => record?.interview);
  const jobReceipt = [...assignment.workflow]
    .reverse()
    .map((step) => assignment.records[step.id])
    .find((record) => record?.jobApplication);
  const studyReceipt = [...assignment.workflow]
    .reverse()
    .map((step) => assignment.records[step.id])
    .find((record) => record?.study);
  const businessReceipt = Object.values(assignment.records)
    .filter((record) => record.business)
    .sort((a, b) =>
      b.business!.checkedAt.localeCompare(a.business!.checkedAt),
    )[0];
  const revisingComparison = assignment.workflow.some(
    (step) =>
      step.check === "comparison-update" &&
      assignment.scope.includes(step.id) &&
      assignment.records[step.id]?.state !== "done",
  );
  const checksRuntime = (step: WorkflowStep) =>
    [
      "prototype-test",
      "app-walkthrough",
      "api-integration",
      "brand-delivery",
      "presentation-delivery",
      "manual-delivery",
      "manual-update",
    ].includes(step.check);
  const attentionText = attention.includes("needs-fix")
    ? tr("待修正")
    : attention.includes("stale")
      ? tr("待重新核对")
      : assignment.workflow.some(
            (step) =>
              checksRuntime(step) &&
              assignment.scope.includes(step.id) &&
              assignment.records[step.id]?.state === "blocked",
          )
        ? tr("待验证")
        : attention.includes("blocked")
          ? tr("待补材料")
          : "";
  return (
    <details
      className="workbench-flow workflow-progress"
      data-workflow-progress
      onToggle={(event) => {
        if (
          event.target !== event.currentTarget ||
          !event.currentTarget.open ||
          !Object.values(assignment.records).some(
            (r) =>
              (r.state === "done" && r.files.length) ||
              (r.state === "working" && r.appCheckPending),
          )
        )
          return;
        setCheckError("");
        void onCheck().catch((error) =>
          setCheckError(error instanceof Error ? error.message : String(error)),
        );
      }}
    >
      <summary>
        <DesignIcon name="list" />
        <strong>{assignment.title}</strong>
        {attentionText && <small>{attentionText}</small>}
        <span>
          {done} / {assignment.scope.length}
        </span>
        <DesignIcon name="chevron-right" />
      </summary>
      {tripReceipt?.[1].trip && (
        <button
          type="button"
          className="workflow-source"
          onClick={() => {
            const trip = tripReceipt[1].trip!;
            onOpenReport("trip", tripReceipt[0], trip.title, trip.markdown);
          }}
        >
          <DesignIcon name="compass" />
          <span>{tr(attentionText ? "查看上次行程" : "查看行程")}</span>
        </button>
      )}
      {comparisonReceipt?.[1].comparison && (
        <button
          type="button"
          className="workflow-source"
          onClick={() => {
            const report = comparisonReceipt[1].comparison!;
            onOpenReport(
              "comparison",
              comparisonReceipt[0],
              report.question,
              comparisonMarkdown(report, locale === "en"),
            );
          }}
        >
          <DesignIcon name="layers" />
          <span>
            {tr(
              attentionText || revisingComparison
                ? "查看上次对照"
                : "查看竞品对照",
            )}
          </span>
        </button>
      )}
      {prototypeReceipt?.prototype && (
        <button
          type="button"
          className="workflow-source"
          data-open-prototype
          onClick={() =>
            onOpenArtifact(
              prototypeReceipt.prototype!.artifactId,
              prototypeReceipt.runId,
            )
          }
        >
          <DesignIcon name="play" />
          <span>{tr("打开原型")}</span>
        </button>
      )}
      {appReceipt?.app && (
        <button
          type="button"
          className="workflow-source"
          data-open-app-guide
          title={appReceipt.app.guide}
          onClick={() => onOpenFile(appReceipt.app!.guide, appReceipt.runId)}
        >
          <DesignIcon name="file" />
          <span>
            {tr(appReceipt.app.api ? "配置与复测说明" : "启动与复测说明")}
          </span>
        </button>
      )}
      {appReceipt?.app?.api && (
        <button
          type="button"
          className="workflow-source"
          data-open-api-contract
          title={appReceipt.app.api.contract}
          onClick={() =>
            onOpenFile(appReceipt.app!.api!.contract, appReceipt.runId)
          }
        >
          <DesignIcon name="book" />
          <span>{tr("接口说明")}</span>
        </button>
      )}
      {jobReceipt?.jobApplication?.materials.map((material) => (
        <button
          type="button"
          className="workflow-source"
          key={material.file}
          data-open-job-material={material.kind}
          title={material.file}
          onClick={() => onOpenFile(material.file, jobReceipt.runId)}
        >
          <DesignIcon name="file" />
          <span>{tr(jobMaterialLabels[material.kind])}</span>
        </button>
      ))}
      {studyReceipt?.study && (
        <button
          type="button"
          className="workflow-source"
          data-open-study
          onClick={() =>
            onOpenFile(studyReceipt.study!.report, studyReceipt.runId)
          }
        >
          <DesignIcon name="book" />
          <span>{tr("查看复习计划")}</span>
        </button>
      )}
      {studyReceipt?.study?.adjustment && (
        <button
          type="button"
          className="workflow-source"
          data-open-previous-study
          onClick={() => {
            const previous = studyReceipt.study!.adjustment!.previous;
            onOpenFile(previous.report, previous.runId);
          }}
        >
          <DesignIcon name="history" />
          <span>{tr("查看调整前的计划")}</span>
        </button>
      )}
      {brandReceipt?.brand && (
        <button
          type="button"
          className="workflow-source"
          data-open-brand
          onClick={() =>
            onOpenArtifact(brandReceipt.brand!.artifactId, brandReceipt.runId)
          }
        >
          <DesignIcon name="image" />
          <span>{tr("打开物料对照")}</span>
        </button>
      )}
      {presentationReceipt?.presentation && (
        <>
          {presentationReceipt.presentation.previewPdf && (
            <button
              type="button"
              className="workflow-source"
              data-open-presentation-preview
              onClick={() =>
                onOpenFile(
                  presentationReceipt.presentation!.previewPdf!,
                  presentationReceipt.runId,
                )
              }
            >
              <DesignIcon name="play" />
              <span>{tr("打开演示预览")}</span>
            </button>
          )}
          <button
            type="button"
            className="workflow-source"
            data-open-presentation-source
            onClick={() =>
              onOpenFile(
                presentationReceipt.presentation!.deck,
                presentationReceipt.runId,
              )
            }
          >
            <DesignIcon name="file" />
            <span>{tr("查看可编辑 PPTX")}</span>
          </button>
        </>
      )}
      {manualReceipt?.manual && (
        <button
          type="button"
          className="workflow-source"
          data-open-manual
          onClick={() =>
            onOpenFile(manualReceipt.manual!.guide, manualReceipt.runId)
          }
        >
          <DesignIcon name="book" />
          <span>
            {tr(manualReceipt.state === "done" ? "打开手册" : "打开上次手册")}
            {manualReceipt.manual.version &&
              " · " + manualReceipt.manual.version}
          </span>
        </button>
      )}
      {campaignReceipt?.campaign && (
        <>
          <button
            type="button"
            className="workflow-source"
            data-open-campaign
            onClick={() =>
              onOpenFile(
                campaignReceipt.campaign!.document,
                campaignReceipt.runId,
              )
            }
          >
            <DesignIcon name="file" />
            <span>
              {tr(
                campaignReceipt.state === "done" ? "打开文案" : "打开上次文案",
              )}
            </span>
          </button>
          {campaignReceipt.campaign.schedule && (
            <button
              type="button"
              className="workflow-source"
              data-open-campaign-schedule
              onClick={() =>
                onOpenFile(
                  campaignReceipt.campaign!.schedule!,
                  campaignReceipt.runId,
                )
              }
            >
              <DesignIcon name="list" />
              <span>
                {tr(
                  campaignReceipt.state === "done"
                    ? "查看发布排期"
                    : "查看上次排期",
                )}
              </span>
            </button>
          )}
        </>
      )}
      {interviewReceipt?.interview && (
        <button
          type="button"
          className="workflow-source"
          data-open-interview
          onClick={() =>
            onOpenFile(
              interviewReceipt.interview!.report,
              interviewReceipt.runId,
            )
          }
        >
          <DesignIcon name="book" />
          <span>
            {tr(
              interviewReceipt.state === "done"
                ? "查看访谈分析"
                : "查看上次访谈分析",
            )}
          </span>
        </button>
      )}
      {businessReceipt?.business && (
        <>
          <button
            type="button"
            className="workflow-source"
            data-open-business
            onClick={() =>
              onOpenFile(
                businessReceipt.business!.report,
                businessReceipt.runId,
              )
            }
          >
            <DesignIcon name="book" />
            <span>
              {tr(
                businessReceipt.state === "done"
                  ? "查看毛利分析"
                  : "查看上次毛利分析",
              )}
            </span>
          </button>
          <button
            type="button"
            className="workflow-source"
            data-open-business-workbook
            onClick={() =>
              onOpenFile(
                businessReceipt.business!.workbook,
                businessReceipt.runId,
              )
            }
          >
            <DesignIcon name="grid" />
            <span>
              {tr(
                businessReceipt.state === "done"
                  ? "查看 Excel 对账表"
                  : "查看上次对账表",
              )}
            </span>
          </button>
        </>
      )}
      {checkError && (
        <p className="workflow-policy" role="status">
          {tr(checkError)}
        </p>
      )}
      {assignment.scopeReason && (
        <p className="workflow-policy">{assignment.scopeReason}</p>
      )}
      {assignment.scope.length < assignment.workflow.length && (
        <p className="workflow-policy">
          {tr("本次范围之外")}
          {" · "}
          {assignment.workflow
            .filter((s) => !assignment.scope.includes(s.id))
            .map((s) => s.title[locale])
            .join(" · ")}
        </p>
      )}
      <ol>
        {assignment.workflow
          .filter((step) => assignment.scope.includes(step.id))
          .map((step, i) => {
            const record = assignment.records[step.id];
            const cause = record?.recheck;
            const recheck =
              cause &&
              ("file" in cause
                ? cause.file
                : assignment.workflow.find((s) => s.id === cause.dependency)
                    ?.title[locale]);
            return (
              <li key={step.id}>
                <details>
                  <summary>
                    <span className="workflow-index">{i + 1}</span>
                    <strong>{step.title[locale]}</strong>
                    <small>
                      {tr(
                        record
                          ? record.state === "blocked" && checksRuntime(step)
                            ? "待验证"
                            : workflowStatuses[record.state]
                          : "待进行",
                      )}
                    </small>
                    <DesignIcon name="chevron-right" />
                  </summary>
                  <StepDetails step={step} flow={assignment.workflow} />
                  {record && (
                    <div className="workflow-receipt">
                      {record.note && <p>{record.note}</p>}
                      {record.verificationError && (
                        <p>
                          {tr("核验结果")} · {tr(record.verificationError)}
                        </p>
                      )}
                      {record.source && (
                        <p>
                          {tr("依据")} · {record.source}
                        </p>
                      )}
                      {recheck && (
                        <p>
                          {tr("需要复核")} · {recheck}
                        </p>
                      )}
                      {record.verified && (
                        <p>
                          {tr(
                            record.state === "stale" ? "上次核验" : "核验结果",
                          )}
                          {" · "}
                          {record.evaluation
                            ? tr(
                                "{0} 通过 · {1} 失败 · {2} 未运行",
                                record.evaluation.passed,
                                record.evaluation.failed,
                                record.evaluation.unrun,
                              )
                            : tr(record.verified)}
                        </p>
                      )}
                      {record.outstanding?.length ? (
                        <details className="workflow-observations">
                          <summary>
                            {tr(
                              step.check === "release-evidence"
                                ? "分析范围与限制"
                                : step.check === "behavior-match"
                                  ? "尚未验证"
                                  : "待人工核对与补充",
                            )}
                            {" · "}
                            {record.outstanding.length}
                            <DesignIcon name="chevron-right" />
                          </summary>
                          {record.outstanding.map((note, i) => (
                            <p key={i}>{tr(note)}</p>
                          ))}
                        </details>
                      ) : null}
                      {record.evaluation?.cases.some((c) => c.observation) && (
                        <details className="workflow-observations">
                          <summary>
                            {tr("逐例查看")}
                            <DesignIcon name="chevron-right" />
                          </summary>
                          {record.evaluation.cases.map(
                            (c) =>
                              c.observation && (
                                <details key={c.id}>
                                  <summary>
                                    <small>
                                      {tr(
                                        {
                                          passed: "通过",
                                          failed: "失败",
                                          unrun: "未运行",
                                        }[c.observation.state],
                                      )}
                                    </small>
                                    <span>{c.observation.input}</span>
                                    {!!c.observation.turns?.length && (
                                      <small>
                                        {tr(
                                          "{0} 轮",
                                          c.observation.turns.length,
                                        )}
                                      </small>
                                    )}
                                  </summary>
                                  {!c.observation.turns?.length && (
                                    <p>
                                      {tr("预期")}
                                      {" · "}
                                      {c.observation.expected.join(" / ")}
                                    </p>
                                  )}
                                  {!c.observation.turns?.length &&
                                    c.observation.outcome && (
                                      <p>
                                        {tr("实际结论")}
                                        {" · "}
                                        {c.observation.outcome}
                                      </p>
                                    )}
                                  {c.observation.turns?.length ? (
                                    <ol className="workflow-turns">
                                      {c.observation.turns.map((t, i) => (
                                        <li key={i}>
                                          <strong>{t.input}</strong>
                                          {t.reply && <p>{t.reply}</p>}
                                          {t.tools.length > 0 && (
                                            <p>
                                              {tr("工具调用")}
                                              {" · "}
                                              {t.tools.join(" → ")}
                                            </p>
                                          )}
                                          {t.expectedState && (
                                            <p>
                                              {tr("测试环境实况")}
                                              {" · "}
                                              <code>{t.state}</code>
                                            </p>
                                          )}
                                          {t.reasons.map((reason, index) => (
                                            <p key={index}>{reason}</p>
                                          ))}
                                        </li>
                                      ))}
                                    </ol>
                                  ) : (
                                    c.observation.reply && (
                                      <p>{c.observation.reply}</p>
                                    )
                                  )}
                                  {!c.observation.turns?.length && (
                                    <p>
                                      {tr("工具调用")}
                                      {" · "}
                                      {c.observation.tools.length
                                        ? c.observation.tools.join(" → ")
                                        : tr("无")}
                                    </p>
                                  )}
                                  {c.observation.exchanges?.map((x, i) => (
                                    <p key={i} className="workflow-call">
                                      <code>{x.args}</code>
                                      <span aria-hidden="true"> → </span>
                                      <code>{x.result}</code>
                                    </p>
                                  ))}
                                  {c.observation.reasons
                                    .filter(
                                      (r) =>
                                        !c.observation?.turns?.some((t) =>
                                          t.reasons.includes(r),
                                        ),
                                    )
                                    .map((r, i) => (
                                      <p key={i}>{r}</p>
                                    ))}
                                </details>
                              ),
                          )}
                        </details>
                      )}
                      {record.prototype && (
                        <BrowserCaseResults
                          proof={record.prototype}
                          stale={
                            record.state === "stale" ||
                            record.state === "working"
                          }
                        />
                      )}
                      {record.app && (
                        <BrowserCaseResults
                          proof={record.app}
                          app={record.app}
                          stale={
                            record.state === "stale" ||
                            record.appCheckPending === true
                          }
                        />
                      )}
                      {record.brand && (
                        <BrandResults
                          proof={record.brand}
                          open={(file) => onOpenFile(file, record.runId)}
                        />
                      )}
                      {record.presentation && (
                        <PresentationResults
                          proof={record.presentation}
                          historical={record.state !== "done"}
                          open={(file) => onOpenFile(file, record.runId)}
                        />
                      )}
                      {record.manual && (
                        <ManualResults
                          proof={record.manual}
                          historical={record.state !== "done"}
                          open={(file, fragment) =>
                            onOpenFile(file, record.runId, fragment)
                          }
                          visit={onOpenWeb}
                        />
                      )}
                      {record.campaign && (
                        <CampaignResults
                          proof={record.campaign}
                          open={onOpenFile}
                        />
                      )}
                      {record.interview && (
                        <InterviewResults
                          proof={record.interview}
                          open={(fragment) =>
                            onOpenFile(
                              record.interview!.report,
                              record.runId,
                              fragment,
                            )
                          }
                        />
                      )}
                      {record.business && (
                        <BusinessResults
                          proof={record.business}
                          runId={record.runId}
                          open={onOpenFile}
                        />
                      )}
                      {record.jobApplication && (
                        <JobApplicationResults proof={record.jobApplication} />
                      )}
                      {record.study && (
                        <StudyRetestResults proof={record.study} />
                      )}
                      {record.functions?.map((fn) => (
                        <details
                          key={fn.report}
                          className="workflow-observations workflow-function"
                        >
                          <summary>
                            <DesignIcon name="chevron-right" />
                            {tr("查看函数出处")} · <code>{fn.procedure}</code>
                          </summary>
                          <p>
                            {fn.file} · {fn.provider}
                          </p>
                          <pre tabIndex={0}>
                            <code>{fn.excerpt}</code>
                          </pre>
                          {fn.partial && (
                            <button
                              type="button"
                              className="workflow-source"
                              onClick={() =>
                                onOpenFile(fn.report, record.runId)
                              }
                            >
                              {tr("查看完整反编译结果")}
                            </button>
                          )}
                        </details>
                      ))}
                      {!record.brand &&
                        !record.presentation &&
                        !record.manual &&
                        !record.campaign &&
                        !record.interview &&
                        !record.business &&
                        !record.jobApplication &&
                        !record.study &&
                        record.files.map((file) => (
                          <button
                            key={file.path}
                            type="button"
                            className="workflow-source"
                            onClick={() => onOpenFile(file.path, record.runId)}
                            title={file.path}
                          >
                            <DesignIcon name="file" />
                            <span>{file.path}</span>
                          </button>
                        ))}
                    </div>
                  )}
                </details>
              </li>
            );
          })}
      </ol>
    </details>
  );
}
