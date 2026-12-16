import { randomUUID } from "node:crypto";
import type { Store } from "./store.ts";
import { scopeOf } from "./organization.ts";
import {
  LOCAL_ATTACHMENTS_HEADER,
  type Conversation,
  type Run,
} from "../../contracts/src/contracts.ts";
import type {
  WorkbenchBinding,
  WorkbenchSampleMaterial,
} from "../../contracts/src/workbenches.ts";
import {
  describeWorkflow,
  reviseWorkflowRecord,
  workflowCallSchema,
  type WorkbenchAssignment,
  type WorkflowRecord,
  type WorkbenchWorkflow,
  type WorkflowMode,
} from "../../contracts/src/workbench-workflow.ts";
import {
  verifyWorkflowEvidence,
  workflowFingerprint,
  workflowPath,
} from "./workflow-evidence.ts";
import {
  prepareReleaseInspection,
  verifyBehaviorMatch,
  verifyReleaseInspection,
} from "./reconstruction-evidence.ts";
import { verifyBidEvidence } from "./bid-evidence.ts";
import { tripFormat, verifyTravelEvidence } from "./travel-evidence.ts";
import { comparisonFormat, verifyComparison } from "./comparison-evidence.ts";
import { brandFormat } from "./brand-evidence.ts";
import {
  presentationFormat,
  verifyPresentationDelivery,
} from "./presentation-evidence.ts";
import { manualFormat, verifyManual } from "./manual-evidence.ts";
import {
  campaignFormat,
  campaignMaterials,
  verifyCampaign,
} from "./campaign-evidence.ts";
import {
  interviewFormat,
  readInterviewPage,
  selectedInterviewPages,
  verifyInterviews,
} from "./interview-evidence.ts";
import {
  businessFormat,
  readBusinessPage,
  verifyBusiness,
} from "./business-evidence.ts";
import { messageIncludesWalkthroughURL } from "./public-walkthrough.ts";
import { comparisonInputSchema } from "../../contracts/src/comparison-workflow.ts";
import { prototypeCasesSchema } from "../../contracts/src/prototype-workflow.ts";
import type { BrowserService } from "./browser.ts";
import { z } from "zod";
import path from "node:path";
import {
  prepareEvaluation,
  evaluationEvidence,
  recentEvaluations,
} from "./agent-evaluation.ts";
import {
  apiCheckFormat,
  appCheckFormat,
  prepareAppCheck,
} from "./app-check.ts";
import { jobSourceReferenceSchema } from "../../contracts/src/job-workflow.ts";
import { jobFormat, readJobSource, verifyJobDelivery } from "./job-evidence.ts";
import { studyFormat, verifyStudy } from "./study-evidence.ts";
import { studySources } from "./study-sources.ts";

const string = { type: "string" };
export const WORKFLOW_TOOL = {
  type: "function",
  name: "selfme_workflow",
  description:
    "Use the conversation workbench's published workflow for a commissioned deliverable. list checks existing work and fresh file evidence. start selects the requested steps. scope changes the agreed scope with a reason. record tracks progress or verifies a stage against its published gate. Use the latest revision. Simple questions need no assignment.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: {
        type: "string",
        enum: [
          "list",
          "start",
          "scope",
          "prepare_run",
          "prepare_inspection",
          "trip_format",
          "record",
        ],
      },
      title: string,
      steps: {
        type: "array",
        items: string,
        description:
          "Step IDs in scope, including required stages for a whole commission. In adaptive mode a review-only commission may use review alone. Whole mode requires every stage.",
      },
      releaseEvidence: {
        type: "string",
        enum: ["function"],
        description:
          "Set on start when the requested conclusion depends on compiled function behavior. This requires original pseudocode evidence in the release stage.",
      },
      assignmentId: string,
      revision: { type: "integer" },
      reason: { ...string, description: "User's reason for changing scope." },
      stepId: string,
      state: { type: "string", enum: ["working", "blocked", "done", "stale"] },
      note: {
        ...string,
        description: "Concrete finding, progress or missing evidence.",
      },
      source: {
        ...string,
        description:
          "Specific source and location for the conclusion, including existing inputs for skipped prerequisites.",
      },
      files: {
        type: "array",
        items: string,
        description:
          "Project-relative evidence. Tender: lot scope JSON. Covered quote: CSV and letter. Bid document: responses JSON and final Word volumes. Standalone bid checks also need their lot scope. Release evidence: one or more pairs [original REA JSON, release file]. Behavior match: one comparison JSON with the two builds, inputs and separately captured output files. The associated skill gives the exact format.",
      },
      quote: {
        ...string,
        description:
          "An actual passage in the assembled Word document or a finding in REA's observations.",
      },
      procedure: {
        ...string,
        description:
          "For a compiled behavior claim, supply the exact function name or address from REA's pseudocode evidence, and a quote from that code.",
      },
      artifact: {
        ...string,
        description:
          "prepare_inspection: the original project-relative release file.",
      },
      report: {
        ...string,
        description:
          "prepare_inspection: a new project-relative JSON output file in an existing directory.",
      },
      suite: {
        ...string,
        description:
          "prepare_run: project-relative JSON suite using the behavior evaluation skill format.",
      },
      targetFiles: {
        type: "array",
        items: string,
        description:
          "prepare_run: first the .mjs adapter exporting respond(input, tools), then any local source, instructions and config determining the tested version.",
      },
      evaluationId: {
        ...string,
        description:
          "For a run check, call prepare_run, execute its argv through your normal CLI, then record using its evaluationId.",
      },
    },
  },
};

export function workflowToolFor(binding?: WorkbenchBinding | null) {
  const comparison = binding?.workflow?.some(
    (s) => s.check === "comparison" || s.check === "comparison-update",
  );
  const prototype = binding?.workflow?.some(
    (s) => s.check === "prototype-test",
  );
  const app = binding?.workflow?.some((s) => s.check === "app-walkthrough");
  const api = binding?.workflow?.some((s) => s.check === "api-integration");
  const jobApplication = binding?.workflow?.some(
    (s) => s.check === "job-delivery",
  );
  const study = binding?.workflow?.some(
    (s) => s.check === "study-plan" || s.check === "study-retest",
  );
  const brand = binding?.workflow?.some((s) => s.check === "brand-delivery");
  const presentation = binding?.workflow?.some(
    (s) => s.check === "presentation-delivery",
  );
  const manual = binding?.workflow?.some(
    (s) => s.check === "manual-delivery" || s.check === "manual-update",
  );
  const campaign = binding?.workflow?.some(
    (s) => s.check === "campaign-delivery" || s.check === "campaign-update",
  );
  const interview = binding?.workflow?.some(
    (s) => s.check === "interview-report",
  );
  const business = binding?.workflow?.some(
    (s) => s.check === "business-report" || s.check === "business-update",
  );
  if (
    !comparison &&
    !prototype &&
    !app &&
    !api &&
    !jobApplication &&
    !study &&
    !brand &&
    !presentation &&
    !manual &&
    !campaign &&
    !interview &&
    !business
  )
    return WORKFLOW_TOOL;
  const { inputSchema } = WORKFLOW_TOOL;
  const properties = inputSchema.properties;
  return {
    ...WORKFLOW_TOOL,
    inputSchema: {
      ...inputSchema,
      properties: {
        ...properties,
        action: {
          type: "string",
          enum: [
            ...properties.action.enum,
            ...(comparison ? ["comparison_format"] : []),
            ...(prototype ? ["test_prototype"] : []),
            ...(app || api ? ["prepare_app"] : []),
            ...(app ? ["app_format"] : []),
            ...(api ? ["api_format"] : []),
            ...(jobApplication ? ["job_format", "job_read"] : []),
            ...(study ? ["study_format", "study_read"] : []),
            ...(brand ? ["brand_format"] : []),
            ...(presentation ? ["presentation_format"] : []),
            ...(manual ? ["manual_format"] : []),
            ...(campaign ? ["campaign_format"] : []),
            ...(interview ? ["interview_format", "interview_read"] : []),
            ...(business ? ["business_format", "business_read"] : []),
          ],
        },
        ...(comparison && {
          comparison: {
            ...z.toJSONSchema(comparisonInputSchema, { target: "draft-7" }),
            description:
              "At record(done) for a comparison stage. Call comparison_format, then pass findings inline.",
          },
        }),
        ...(prototype && {
          artifact: {
            ...string,
            description:
              "For test_prototype, the same HTML entry registered with selfme_present(kind: preview) in this run.",
          },
          targetFiles: {
            ...properties.targetFiles,
            description:
              "For test_prototype, list included assets such as local CSS, JS and fake data, excluding the HTML entry. For prepare_run, use the agent adapter and its source files.",
          },
          prototypeCases: {
            ...z.toJSONSchema(prototypeCasesSchema, { target: "draft-7" }),
            description:
              "For test_prototype. Each case starts from a fresh copy of the preview. Use exact role/name, label or text. Each case must interact and end with an assertion. Use expect_text for visible exact text and expect_value for the actual form value. The tool records outcomes directly.",
          },
        }),
        ...((app || api) && {
          manifest: {
            ...string,
            description:
              "For prepare_app, the project-relative JSON manifest from the stage's app_format or api_format. Run the returned argv through your normal CLI, then list for the observed result.",
          },
        }),
        ...(brand && {
          files: {
            ...properties.files,
            description:
              "For brand-delivery, provide the single manifest created using brand_format. Other stages record the project-relative files they produced.",
          },
        }),
        ...(presentation && {
          files: {
            ...properties.files,
            description:
              "For presentation-delivery, record the single manifest created using presentation_format. For other stages use their declared local evidence.",
          },
        }),
        ...(manual && {
          files: {
            ...properties.files,
            description:
              "For manual-delivery or manual-update, record the single JSON manifest prepared from manual_format. The check runs the walkthrough and generates the guide.",
          },
        }),
        ...(campaign && {
          files: {
            ...properties.files,
            description:
              "For campaign-delivery or campaign-update, pass the single JSON manifest from campaign_format. SelfMe verifies sources and generates the editable drafts and schedule.",
          },
        }),
        ...(interview && {
          files: {
            ...properties.files,
            description:
              "For interview-report, pass the single JSON analysis manifest from interview_format. SelfMe verifies passages and generates a linked report.",
          },
          file: {
            ...string,
            description:
              "For interview_read, the selected transcript's name, exact attachment path, or a project-relative transcript path.",
          },
          from: {
            type: "integer",
            description:
              "interview_read: first one-based line or Word paragraph to return.",
          },
          limit: {
            type: "integer",
            description:
              "interview_read: maximum lines or paragraphs in this page (up to 250).",
          },
        }),
        ...(business && {
          files: {
            ...properties.files,
            description:
              "For business-report and business-update pass only the JSON manifest made from business_format. SelfMe verifies and exports the report and workbook.",
          },
          file: {
            ...string,
            description:
              "Source table in the current directory or exact selected attachment, for business_read.",
          },
          sheet: {
            ...string,
            description:
              "Excel sheet for business_read. Omit to list multiple sheet names.",
          },
          from: {
            type: "integer",
            description: "business_read: first source row to read.",
          },
          limit: {
            type: "integer",
            description: "business_read: maximum rows in this page, up to 80.",
          },
        }),
        ...(jobApplication && {
          files: {
            ...properties.files,
            description:
              "For job-delivery pass the single JSON manifest from job_format. SelfMe reads the references and generates the requested editable Word drafts.",
          },
          reference: {
            ...z.toJSONSchema(jobSourceReferenceSchema, { target: "draft-7" }),
            description:
              "For job_read, a material filename or one-based user message index from job_format.",
          },
          from: {
            type: "integer",
            description: "job_read: first line or paragraph, one-based.",
          },
          limit: {
            type: "integer",
            description:
              "job_read: maximum lines or paragraphs in one page, up to 160.",
          },
        }),
        ...(study && {
          files: {
            ...properties.files,
            description:
              "For study-plan and study-retest pass the one JSON manifest from study_format. SelfMe checks time, source material and answers, then writes the plan.",
          },
          file: {
            ...string,
            description:
              "For study_read, the selected filename, exact attachment path or a project-relative file.",
          },
          sheet: {
            ...string,
            description:
              "For study_read, an Excel worksheet. Omit to list sheets when there are several.",
          },
          message: {
            type: "integer",
            description:
              "For study_read, a one-based user message index. Use it instead of file.",
          },
          from: {
            type: "integer",
            description:
              "For study_read, first one-based row, line or paragraph.",
          },
          limit: {
            type: "integer",
            description: "For study_read, page size up to 80.",
          },
        }),
      },
    },
  };
}
export function workflowAssignments(store: Store, conversationId?: string) {
  const sql = `SELECT a.data FROM workbench_assignments a JOIN conversations c ON a.conversation_id=c.id
    WHERE json_extract(c.data,'$.deletedAt') IS NULL AND
      json_extract(a.data,'$.projectId')=COALESCE(json_extract(c.data,'$.scopeId'),json_extract(c.data,'$.projectId')) AND
      json_extract(a.data,'$.epoch')=COALESCE(json_extract(c.data,'$.executionEpoch'),0)`;
  const rows = conversationId
    ? store.db
        .prepare(sql + " AND a.conversation_id=? ORDER BY a.rowid")
        .all(conversationId)
    : store.db.prepare(sql + " ORDER BY a.rowid").all();
  return rows.map((row) => JSON.parse(String(row.data)) as WorkbenchAssignment);
}
const conflict = () => Error("工作流程已有新进展，请先读取最新记录。");
function toolRecord(record: WorkflowRecord) {
  if (record.comparison) {
    const { sources, findings, ...report } = record.comparison;
    return {
      ...record,
      comparison: {
        ...report,
        findings,
        sources: sources.map(({ id, title, url, checkedOn }) => ({
          id,
          title,
          url,
          checkedOn,
        })),
      },
    };
  }
  if (record.trip) {
    const { markdown: _body, ...summary } = record.trip;
    return { ...record, trip: summary };
  }
  if (record.presentation) {
    const { slides, ...proof } = record.presentation;
    return {
      ...record,
      presentation: {
        ...proof,
        slideCount: slides.length,
        notesCount: slides.filter((slide) => slide.notes).length,
      },
    };
  }
  if (record.manual) {
    const { steps, baseline, ...proof } = record.manual;
    return {
      ...record,
      manual: {
        ...proof,
        steps: steps.map(({ id, title, controls, outcomes }) => ({
          id,
          title,
          controls,
          outcomes,
        })),
        ...(baseline && {
          baseline: {
            version: baseline.version,
            web: baseline.web,
            guide: baseline.guide,
          },
        }),
      },
    };
  }
  if (record.interview)
    return {
      ...record,
      interview: {
        ...record.interview,
        themes: record.interview.themes.map((theme) => ({
          ...theme,
          passages: theme.passages.map(
            ({ before: _before, after: _after, ...quote }) => quote,
          ),
        })),
      },
    };
  if (record.business) {
    const {
      items: _items,
      authorizedInputs: _inputs,
      ...summary
    } = record.business;
    return { ...record, business: summary };
  }
  if (record.jobApplication) {
    const { authorizedInputs: _inputs, ...summary } = record.jobApplication;
    return { ...record, jobApplication: summary };
  }
  if (record.study) {
    const {
      title,
      report,
      availability,
      topics,
      questions,
      attempts,
      adjustment,
    } = record.study;
    return {
      ...record,
      study: {
        title,
        report,
        days: availability.days,
        minutes: availability.minutes,
        topics: topics.map(({ id, name }) => ({ id, name })),
        questions: questions.map(({ id, topic, answer }) => ({
          id,
          topic,
          answer: answer.kind === "review" ? undefined : answer.value,
        })),
        attempts: attempts
          .slice(-24)
          .map(({ question, day, answer, grade }) => ({
            question,
            day,
            answer,
            grade,
          })),
        adjustment,
      },
    };
  }
  if (record.prototype || record.app) {
    const key = record.app ? "app" : "prototype";
    const { cases, ...proof } = (record.app ?? record.prototype)!;
    return {
      ...record,
      [key]: {
        ...proof,
        cases: cases.map(({ steps, ...scenario }) => ({
          ...scenario,
          ...(steps.at(-1)?.result === "failed" && {
            failedStep: steps.at(-1),
          }),
        })),
      },
    };
  }
  if (!record.evaluation) return record;
  const { cases, ...evaluation } = record.evaluation;
  return { ...record, evaluation: { ...evaluation, caseCount: cases.length } };
}
function scopeSteps(
  flow: WorkbenchWorkflow,
  selected: string[],
  mode: WorkflowMode = "adaptive",
) {
  const ids = flow.map((s) => s.id).filter((id) => selected.includes(id));
  if (ids.length !== selected.length)
    throw Error("所选步骤不在这份工作流程中。");
  if (mode === "whole" && ids.length !== flow.length)
    throw Error("此工作台要求执行完整流程，请保留全部步骤。");
  return ids;
}
type Authority = {
  store: Store;
  run: Pick<Run, "id" | "turnId" | "projectId" | "executionEpoch">;
  conversation: Conversation;
  binding: WorkbenchBinding;
  cwd: string;
  capabilityRoot?: string;
  releaseToolEnabled?: boolean;
  writeDeliverables?: boolean;
  browser?: Pick<
    BrowserService,
    "testPrototype" | "testBrand" | "testPublicProduct"
  > &
    Partial<Pick<BrowserService, "testLocalApp">>;
  samplePath?: (
    material: Exclude<WorkbenchSampleMaterial, { kind: "file" }>,
  ) => string;
  current: () => boolean;
  observing?: () => boolean;
  publish: () => void;
};
const runningAppChecks = new Set<string>();

type EvidenceHost = Pick<Authority, "store" | "cwd" | "current" | "publish">;
function commit(
  ctx: EvidenceHost,
  previous: WorkbenchAssignment,
  changes: Partial<WorkbenchAssignment>,
) {
  if (!ctx.current()) throw Error("这项调用已不属于当前在途回合。");
  const saved = {
    ...previous,
    ...changes,
    revision: previous.revision + 1,
    updatedAt: new Date().toISOString(),
  };
  const result = ctx.store.db
    .prepare(
      "UPDATE workbench_assignments SET data=?, revision=? WHERE id=? AND revision=?",
    )
    .run(JSON.stringify(saved), saved.revision, saved.id, previous.revision);
  if (!result.changes) throw conflict();
  ctx.publish();
  return saved;
}

async function refreshEvidence(
  ctx: EvidenceHost,
  assignment: WorkbenchAssignment,
  cache: Map<string, string | null>,
  english = false,
) {
  let records = assignment.records;
  for (const step of assignment.workflow) {
    const record = records[step.id];
    if (
      record?.state === "working" &&
      record.appCheckPending &&
      !runningAppChecks.has(assignment.id + "/" + step.id)
    ) {
      records = reviseWorkflowRecord({ ...assignment, records }, step.id, {
        ...record,
        state: "blocked",
        note: "",
        verificationError: english
          ? "App check stopped. Start a new check to verify the delivery."
          : "应用实测已中断，请重新核对交付版本。",
      });
      continue;
    }
    if (record?.state !== "done" || !assignment.scope.includes(step.id))
      continue;
    const authorized = [
      ...(record.business?.authorizedInputs ?? []),
      ...(record.jobApplication?.authorizedInputs ?? []),
      ...(record.study?.authorizedInputs ?? []),
    ];
    const inputs = [
      ...record.files.map((file) => ({ file, outside: false })),
      ...authorized.map((file) => ({ file, outside: true })),
    ];
    for (const { file, outside } of inputs) {
      if (!cache.has(file.path)) {
        const digest = await workflowFingerprint(
          outside ? path.dirname(file.path) : ctx.cwd,
          file.path,
        ).then(
          (s) => s.evidence.digest,
          () => null,
        );
        cache.set(file.path, digest);
      }
      if (cache.get(file.path) === file.digest) continue;
      records = reviseWorkflowRecord({ ...assignment, records }, step.id, {
        ...record,
        state: "stale",
        recheck: { file: outside ? path.basename(file.path) : file.path },
      });
      break;
    }
  }
  return records === assignment.records
    ? assignment
    : commit(ctx, assignment, { records });
}

/** Reread only files already recorded for this commission, without invoking a CLI. */
export async function checkCommissionEvidence(
  store: Store,
  chat: Conversation,
  id: string,
  publish: () => void,
) {
  const job = workflowAssignments(store, chat.id).find((job) => job.id === id);
  if (!job) throw Error("此任务不属于当前工作台与对话。");
  const current = () => {
    const latest = store.conversation(chat.id);
    return (
      !latest.deletedAt &&
      !latest.archivedAt &&
      scopeOf(latest) === job.projectId &&
      (latest.executionEpoch ?? 0) === job.epoch
    );
  };
  if (!current()) return;
  const cwd =
    store.run(job.createdRunId).cwd ??
    chat.cwd ??
    store.project(job.projectId).path;
  // A concurrent agent may have already published a newer receipt; never overwrite it from an open panel.
  try {
    await refreshEvidence(
      { store, cwd, current, publish },
      job,
      new Map(),
      chat.workbench?.locale === "en",
    );
  } catch (error) {
    if (
      workflowAssignments(store, chat.id).find((a) => a.id === id)?.revision ===
        job.revision &&
      current()
    )
      throw error;
  }
}

function workbenchInputSources(ctx: Authority) {
  const selected = new Map<string, { file: string; label: string }>();
  const messages: string[] = [];
  const { store, conversation, run } = ctx;
  const inputs = store
    .runsByConversation(conversation.id, true)
    .filter(
      (owner) =>
        !owner.agent &&
        owner.projectId === run.projectId &&
        (owner.executionEpoch ?? 0) === (run.executionEpoch ?? 0),
    )
    .flatMap((owner) => store.inputs(owner.id))
    .filter((input) => input.delivery === "delivered");
  for (const input of inputs) {
    const [message, attachments] = input.text.split(
      LOCAL_ATTACHMENTS_HEADER,
      2,
    );
    messages.push(message);
    for (const line of attachments?.split("\n") ?? []) {
      if (!line.startsWith('- "')) continue;
      try {
        const file = JSON.parse(line.slice(2));
        if (typeof file === "string" && path.isAbsolute(file))
          selected.set(file, { file, label: path.basename(file) });
      } catch {
        /* This line is not a selected attachment. */
      }
    }
    for (const material of input.sampleMaterials ?? []) {
      try {
        const file =
          material.kind === "file" ? material.path : ctx.samplePath?.(material);
        if (file) selected.set(file, { file, label: material.label });
      } catch {
        /* Unavailable material is not a verified source. */
      }
    }
  }
  return { messages, selectedSources: [...selected.values()] };
}

export async function applyWorkbenchWorkflow(
  ctx: Authority,
  argumentsValue: unknown,
) {
  const call = workflowCallSchema.parse(argumentsValue);
  const { store, run, conversation, binding } = ctx;
  if (
    !ctx.current() ||
    conversation.deletedAt ||
    conversation.archivedAt ||
    scopeOf(conversation) !== run.projectId ||
    (conversation.executionEpoch ?? 0) !== (run.executionEpoch ?? 0) ||
    !binding.workflow?.length
  )
    throw Error("当前任务没有可用的工作流程。");
  const flow = binding.workflow;
  if (call.action === "app_format") {
    if (!flow.some((step) => step.check === "app-walkthrough"))
      throw Error(
        binding.locale === "en"
          ? "This workbench has no app check."
          : "当前工作台没有应用实测步骤。",
      );
    return appCheckFormat;
  }
  if (call.action === "api_format") {
    if (!flow.some((step) => step.check === "api-integration"))
      throw Error(
        binding.locale === "en"
          ? "This workbench has no API integration check."
          : "当前工作台没有接口联调实测步骤。",
      );
    return apiCheckFormat;
  }
  if (call.action === "job_format" || call.action === "job_read") {
    const english = binding.locale === "en";
    if (!flow.some((step) => step.check === "job-delivery"))
      throw Error(
        english
          ? "This workbench has no job application check."
          : "当前工作台没有求职材料核对步骤。",
      );
    const input = { cwd: ctx.cwd, ...workbenchInputSources(ctx), english };
    return call.action === "job_read"
      ? readJobSource(input, call.reference, call.from ?? 1, call.limit ?? 100)
      : jobFormat(input);
  }
  if (call.action === "study_format" || call.action === "study_read") {
    const english = binding.locale === "en";
    if (
      !flow.some(
        (step) => step.check === "study-plan" || step.check === "study-retest",
      )
    )
      throw Error(
        english
          ? "This workbench has no study workflow."
          : "当前工作台没有复习计划核对步骤。",
      );
    const input = { cwd: ctx.cwd, ...workbenchInputSources(ctx), english };
    if (call.action === "study_format") return studyFormat(input);
    const source = call.file
      ? { file: call.file, sheet: call.sheet }
      : { message: call.message! };
    return studySources(input).read(source, call.from ?? 1, call.limit ?? 50);
  }
  if (call.action === "comparison_format") {
    if (
      !flow.some(
        (step) =>
          step.check === "comparison" || step.check === "comparison-update",
      )
    )
      throw Error(
        binding.locale === "en"
          ? "This workbench has no comparison check."
          : "当前工作台没有竞品对照核对步骤。",
      );
    return comparisonFormat;
  }
  if (call.action === "trip_format") {
    if (
      !flow.some(
        (step) => step.check === "trip-plan" || step.check === "trip-change",
      )
    )
      throw Error(
        binding.locale === "en"
          ? "This workbench has no trip check."
          : "当前工作台没有行程核对步骤。",
      );
    return tripFormat;
  }
  if (call.action === "brand_format") {
    if (!flow.some((step) => step.check === "brand-delivery"))
      throw Error(
        binding.locale === "en"
          ? "This workbench has no brand delivery check."
          : "当前工作台没有品牌用稿核验步骤。",
      );
    return brandFormat;
  }
  if (call.action === "presentation_format") {
    if (!flow.some((step) => step.check === "presentation-delivery"))
      throw Error(
        binding.locale === "en"
          ? "This workbench has no presentation check."
          : "当前工作台没有演示文稿核验步骤。",
      );
    return presentationFormat(ctx.capabilityRoot);
  }
  if (call.action === "manual_format") {
    if (
      !flow.some(
        (step) =>
          step.check === "manual-delivery" || step.check === "manual-update",
      )
    )
      throw Error(
        binding.locale === "en"
          ? "This workbench has no guide check."
          : "当前工作台没有手册走查步骤。",
      );
    return manualFormat();
  }
  if (call.action === "campaign_format") {
    if (
      !flow.some(
        (step) =>
          step.check === "campaign-delivery" ||
          step.check === "campaign-update",
      )
    )
      throw Error(
        binding.locale === "en"
          ? "This workbench has no campaign check."
          : "当前工作台没有活动文案核对步骤。",
      );
    return {
      ...campaignFormat,
      materials: await campaignMaterials(
        workbenchInputSources(ctx).selectedSources,
      ),
    };
  }
  if (call.action === "interview_format" || call.action === "interview_read") {
    const english = binding.locale === "en";
    if (!flow.some((step) => step.check === "interview-report"))
      throw Error(
        english
          ? "This workbench has no interview check."
          : "当前工作台没有访谈核对步骤。",
      );
    const source = {
      cwd: ctx.cwd,
      selectedSources: workbenchInputSources(ctx).selectedSources,
      english,
    };
    if (call.action === "interview_read")
      return readInterviewPage(
        source,
        call.file,
        call.from ?? 1,
        call.limit ?? 100,
      );
    return {
      ...interviewFormat,
      materials: await selectedInterviewPages(source),
    };
  }
  if (call.action === "business_format" || call.action === "business_read") {
    const english = binding.locale === "en";
    if (
      !flow.some(
        (step) =>
          step.check === "business-report" || step.check === "business-update",
      )
    )
      throw Error(
        english
          ? "This workbench has no gross-profit check."
          : "当前工作台没有毛利对账步骤。",
      );
    const { selectedSources } = workbenchInputSources(ctx);
    return call.action === "business_read"
      ? readBusinessPage(
          { cwd: ctx.cwd, selectedSources, english },
          call.file,
          call.sheet,
          call.from ?? 1,
          call.limit ?? 12,
        )
      : businessFormat(selectedSources);
  }
  const jobs = workflowAssignments(store, conversation.id).filter(
    (job) => job.workbenchId === binding.id,
  );
  if (call.action === "list") {
    const result = [],
      cache = new Map<string, string | null>();
    for (const job of jobs)
      result.push(
        await refreshEvidence(ctx, job, cache, binding.locale === "en"),
      );
    return result.map(({ workflow, tripBaseline: _basis, ...job }) => ({
      ...job,
      records: Object.fromEntries(
        Object.entries(job.records).map(([s, r]) => [s, toolRecord(r)]),
      ),
      ...(workflow.some((s) => s.check === "run") && {
        recentEvaluations: recentEvaluations(store, job.id),
      }),
      steps: workflow.map((s) => ({
        id: s.id,
        title: s.title[binding.locale ?? "zh-CN"],
      })),
      ...(JSON.stringify(flow) !== JSON.stringify(workflow) && {
        acceptedWorkflow: describeWorkflow(workflow, binding.locale ?? "zh-CN"),
      }),
    }));
  }
  if (call.action === "start") {
    const scope = scopeSteps(flow, call.steps, binding.workflowMode);
    if (
      call.releaseEvidence &&
      !flow.some(
        (step) => scope.includes(step.id) && step.check === "release-evidence",
      )
    )
      throw Error("核对函数需要选用检查发布原件的步骤。");
    const existing = jobs.find(
      (job) =>
        job.createdRunId === run.id &&
        job.createdTurnId === (run.turnId ?? undefined) &&
        job.title === call.title,
    );
    if (existing)
      return {
        id: existing.id,
        revision: existing.revision,
        scope: existing.scope,
      };
    const stamp = new Date().toISOString();
    const job: WorkbenchAssignment = {
      id: randomUUID(),
      conversationId: conversation.id,
      projectId: run.projectId,
      epoch: run.executionEpoch ?? 0,
      workbenchId: binding.id,
      title: call.title,
      workflow: structuredClone(flow),
      workflowMode: binding.workflowMode ?? "adaptive",
      ...(call.releaseEvidence && { releaseEvidence: call.releaseEvidence }),
      scope,
      records: {},
      revision: 1,
      createdAt: stamp,
      updatedAt: stamp,
      createdRunId: run.id,
      createdTurnId: run.turnId ?? undefined,
    };
    store.db
      .prepare(
        "INSERT INTO workbench_assignments(id,conversation_id,workbench_id,revision,data) VALUES(?,?,?,?,?)",
      )
      .run(job.id, job.conversationId, job.workbenchId, 1, JSON.stringify(job));
    ctx.publish();
    return { id: job.id, revision: job.revision, scope };
  }
  let job = jobs.find((assignment) => assignment.id === call.assignmentId);
  if (!job) throw Error("此任务不属于当前工作台与对话。");
  if (job.revision !== call.revision) throw conflict();
  job = await refreshEvidence(ctx, job, new Map(), binding.locale === "en");
  if (job.revision !== call.revision) throw conflict();
  if (call.action === "scope") {
    const scope = scopeSteps(job.workflow, call.steps, job.workflowMode);
    if (JSON.stringify(scope) === JSON.stringify(job.scope))
      return { id: job.id, revision: job.revision, scope };
    let records = job.records;
    for (const step of job.workflow) {
      const dependency = step.requires.find(
        (id) => scope.includes(id) && records[id]?.state !== "done",
      );
      if (
        records[step.id]?.state === "done" &&
        scope.includes(step.id) &&
        dependency
      )
        records = reviseWorkflowRecord({ ...job, records }, step.id, {
          ...records[step.id],
          state: "stale",
          recheck: { dependency },
        });
    }
    const saved = commit(ctx, job, {
      scope,
      records,
      scopeReason: call.reason,
    });
    return { id: job.id, revision: saved.revision, scope };
  }
  const step = job.workflow.find((step) => step.id === call.stepId);
  if (!step || !job.scope.includes(step.id))
    throw Error("这一步不在本次任务范围内。");
  if (call.action === "prepare_inspection") {
    const en = binding.locale === "en";
    if (step.check !== "release-evidence")
      throw Error(en ? "This stage does not use REA." : "这一步未选用 REA。");
    if (ctx.releaseToolEnabled === false)
      throw Error(
        en
          ? "The local analysis method is disabled. You can still verify original evidence from your own REA."
          : "本机分析方法已停用。仍可核对当前 AI 工具提供的 REA 原始结果。",
      );
    return prepareReleaseInspection(
      ctx.cwd,
      ctx.capabilityRoot,
      call.artifact,
      call.report,
      en,
    );
  }
  if (call.action === "prepare_run") {
    if (step.check !== "run") throw Error("此步骤没有运行结果核验。");
    return prepareEvaluation(
      ctx,
      job.id,
      step.id,
      call.suite,
      call.targetFiles,
      binding.locale === "en",
    );
  }
  if (call.action === "prepare_app") {
    const en = binding.locale === "en";
    const say = (zh: string, english: string) => (en ? english : zh);
    const integration = step.check === "api-integration";
    if (
      (step.check !== "app-walkthrough" && !integration) ||
      !ctx.browser?.testLocalApp ||
      ctx.writeDeliverables === false
    )
      throw Error(
        say(
          "本轮无法执行应用启动实测。",
          "An app startup check is unavailable in this turn.",
        ),
      );
    if (
      step.requires.some(
        (id) => job.scope.includes(id) && job.records[id]?.state !== "done",
      )
    )
      throw Error(
        say(
          "请先完成应用的前置步骤。",
          "Complete the preceding stages before checking this app.",
        ),
      );
    const slot = job.id + "/" + step.id;
    if (runningAppChecks.has(slot))
      throw Error(
        say(
          "这一步已有应用实测在进行。",
          "An app check is already running for this stage.",
        ),
      );
    runningAppChecks.add(slot);
    const select = store.db.prepare(
      "SELECT revision FROM workbench_assignments WHERE id=?",
    );
    let revision = job.revision;
    const active = () =>
      (ctx.observing ?? ctx.current)() &&
      select.get(job.id)?.revision === revision;
    let check;
    try {
      check = await prepareAppCheck({
        cwd: ctx.cwd,
        manifest: call.manifest,
        capabilityRoot: ctx.capabilityRoot,
        test: ctx.browser.testLocalApp.bind(ctx.browser),
        english: en,
        active,
        integration,
      });
      const record: WorkflowRecord = {
        state: "working",
        source: call.source,
        note: call.note,
        files: [],
        runId: run.id,
        updatedAt: new Date().toISOString(),
        appCheckPending: true,
      };
      const previous = job.records[step.id];
      if (previous?.app)
        Object.assign(record, {
          app: previous.app,
          files: previous.files,
          runId: previous.runId,
        });
      const working = commit(ctx, job, {
        records: reviseWorkflowRecord(job, step.id, record),
      });
      revision = working.revision;
      const prepared = check;
      void prepared
        .observe()
        .then(({ receipt, files, changed, verificationError }) => {
          if (!active()) return;
          const state = changed
            ? "stale"
            : receipt.cases.some((scenario) => scenario.result === "failed")
              ? "needs-fix"
              : receipt.cases.some((scenario) => scenario.result === "unrun")
                ? "blocked"
                : "done";
          const result: WorkflowRecord = {
            ...record,
            state,
            files,
            app: receipt,
            verificationError,
            appCheckPending: undefined,
            runId: run.id,
            ...(changed && { recheck: { file: changed } }),
            updatedAt: new Date().toISOString(),
          };
          commit({ ...ctx, current: active }, working, {
            records: reviseWorkflowRecord(working, step.id, result),
          });
        })
        .catch(() => {})
        .finally(async () => {
          runningAppChecks.delete(slot);
          await prepared.dispose();
        })
        .catch(() => {});
      return {
        id: job.id,
        revision,
        argv: prepared.argv,
        instruction:
          "Run argv as one foreground command with your normal CLI permissions, quoting each argument. SelfMe starts the isolated browser when the app is ready and saves the observed receipt before the command exits. Then call list for the current revision and result.",
      };
    } catch (error) {
      runningAppChecks.delete(slot);
      await check?.dispose();
      throw error;
    }
  }
  if (call.action === "test_prototype") {
    const en = binding.locale === "en";
    if (step.check !== "prototype-test" || !ctx.browser)
      throw Error(
        en
          ? "A local prototype check is unavailable in this turn."
          : "本轮无法执行原型操作实测。",
      );
    if (
      step.requires.some(
        (id) => job.scope.includes(id) && job.records[id]?.state !== "done",
      )
    )
      throw Error(
        en
          ? "Complete the preceding stages before checking this prototype."
          : "请先完成原型的前置步骤。",
      );
    const { resolved } = await workflowPath(ctx.cwd, call.artifact);
    const artifact = store
      .run(run.id)
      .artifacts?.find(
        (item) => item.kind === "preview" && item.path === resolved,
      );
    if (!artifact)
      throw Error(
        en
          ? "Register this HTML entry as a preview before testing it."
          : "请先将这个 HTML 入口登记为原型预览。",
      );
    const { files, cases, browser, changed } = await ctx.browser.testPrototype({
      cwd: ctx.cwd,
      entry: resolved,
      helpers: call.targetFiles ?? [],
      cases: call.prototypeCases,
      active: ctx.current,
      english: en,
    });
    const state = changed
      ? "stale"
      : cases.some((scenario) => scenario.result === "failed")
        ? "needs-fix"
        : cases.some((scenario) => scenario.result === "unrun")
          ? "blocked"
          : "done";
    const record: WorkflowRecord = {
      state,
      note: call.note,
      source: call.source,
      files,
      prototype: { artifactId: artifact.id, browser, cases },
      ...(changed && { recheck: { file: changed } }),
      runId: run.id,
      updatedAt: new Date().toISOString(),
    };
    const saved = commit(ctx, job, {
      records: reviseWorkflowRecord(job, step.id, record),
    });
    return {
      id: job.id,
      revision: saved.revision,
      stepId: step.id,
      record: toolRecord(record),
    };
  }
  const record: WorkflowRecord = {
    state: call.state,
    note: call.note,
    source: call.source ?? "",
    files: [],
    runId: run.id,
    updatedAt: new Date().toISOString(),
  };
  // Keep the last readable delivery while a revision is being checked or corrected.
  if (job.records[step.id]?.trip) record.trip = job.records[step.id].trip;
  if (job.records[step.id]?.comparison) {
    record.comparison = job.records[step.id].comparison;
    record.comparisonAcceptedAt = job.records[step.id].comparisonAcceptedAt;
  }
  if (job.records[step.id]?.brand) {
    const prior = job.records[step.id];
    Object.assign(record, {
      brand: prior.brand,
      files: prior.files,
      runId: prior.runId,
    });
  }
  if (job.records[step.id]?.presentation) {
    const prior = job.records[step.id];
    Object.assign(record, {
      presentation: prior.presentation,
      files: prior.files,
      runId: prior.runId,
    });
  }
  if (job.records[step.id]?.manual) {
    const prior = job.records[step.id];
    Object.assign(record, {
      manual: prior.manual,
      files: prior.files,
      runId: prior.runId,
    });
  }
  if (job.records[step.id]?.campaign) {
    const prior = job.records[step.id];
    Object.assign(record, {
      campaign: prior.campaign,
      files: prior.files,
      runId: prior.runId,
    });
  }
  if (job.records[step.id]?.interview) {
    const prior = job.records[step.id];
    Object.assign(record, {
      interview: prior.interview,
      files: prior.files,
      runId: prior.runId,
    });
  }
  if (job.records[step.id]?.jobApplication) {
    const prior = job.records[step.id];
    Object.assign(record, {
      jobApplication: prior.jobApplication,
      files: prior.files,
      runId: prior.runId,
    });
  }
  if (job.records[step.id]?.study) {
    const prior = job.records[step.id];
    Object.assign(record, {
      study: prior.study,
      files: prior.files,
      runId: prior.runId,
    });
  }
  if (job.records[step.id]?.business) {
    const prior = job.records[step.id];
    Object.assign(record, {
      business: prior.business,
      files: prior.files,
      runId: prior.runId,
    });
  }
  if (step.check === "prototype-test") {
    if (call.state === "done")
      throw Error(
        binding.locale === "en"
          ? "Use test_prototype to observe the actual interaction."
          : "请实际操作原型后记录核验结果。",
      );
    const prior = job.records[step.id];
    if (prior?.prototype)
      Object.assign(record, {
        prototype: prior.prototype,
        files: prior.files,
        runId: prior.runId,
      });
  }
  if (step.check === "app-walkthrough" || step.check === "api-integration") {
    if (call.state === "done")
      throw Error(
        step.check === "api-integration"
          ? binding.locale === "en"
            ? "Use prepare_app to observe the actual API requests and browser results."
            : "请通过接口实测记录实际请求和页面反馈。"
          : binding.locale === "en"
            ? "Use prepare_app to observe startup and interaction from the delivered source."
            : "请从交付源码启动并实际操作后记录结果。",
      );
    const prior = job.records[step.id];
    if (prior?.app)
      Object.assign(record, {
        app: prior.app,
        files: prior.files,
        runId: prior.runId,
      });
  }
  let tripBaseline: WorkbenchAssignment["tripBaseline"];
  if (call.state === "done") {
    if (!record.source) throw Error("完成步骤需要记录具体依据和出处。");
    const pending = step.requires.filter(
      (id) =>
        job!.scope.includes(id) &&
        job!.records[id]?.state !== "done" &&
        !(step.check === "manual-update" && job!.records[id]?.manual) &&
        !(step.check === "campaign-update" && job!.records[id]?.campaign) &&
        !(step.check === "business-update" && job!.records[id]?.business),
    );
    if (pending.length)
      throw Error(
        "前置步骤尚未核对：" +
          pending
            .map(
              (id) =>
                job!.workflow.find((s) => s.id === id)!.title[
                  binding.locale ?? "zh-CN"
                ],
            )
            .join("、"),
      );
    const totals = step.requires.flatMap((id) =>
      job!.scope.includes(id) && job!.records[id]?.quoteTotal
        ? [job!.records[id].quoteTotal!]
        : [],
    );
    try {
      if (step.check === "comparison" || step.check === "comparison-update") {
        const en = binding.locale === "en";
        if (!call.comparison)
          throw Error(
            en
              ? "Pass the findings using comparison_format."
              : "请按竞品对照格式提交本次发现。",
          );
        const previous = [step.id, ...step.requires]
          .map((id) => job!.records[id])
          .filter((r) => r?.comparison)
          .sort((a, b) =>
            (b.comparisonAcceptedAt ?? b.updatedAt).localeCompare(
              a.comparisonAcceptedAt ?? a.updatedAt,
            ),
          )[0]?.comparison;
        Object.assign(
          record,
          await verifyComparison(
            store,
            ctx.cwd,
            job,
            call.comparison,
            previous,
            step.check === "comparison-update",
            en,
          ),
        );
        record.comparisonAcceptedAt = record.updatedAt;
      } else if (step.check === "brand-delivery") {
        const en = binding.locale === "en";
        if (!ctx.browser || call.files?.length !== 1)
          throw Error(
            en
              ? "Provide the brand manifest and use a turn with prototype checking available."
              : "请提供一份品牌核验清单，并在支持本机走查的任务中实测。",
          );
        const result = await ctx.browser.testBrand({
          cwd: ctx.cwd,
          manifest: call.files[0],
          artifacts: store.run(run.id).artifacts ?? [],
          active: ctx.current,
          english: en,
        });
        Object.assign(record, {
          ...result,
          brand: result.brand ?? record.brand,
          runId: result.brand ? run.id : record.runId,
        });
      } else if (step.check === "presentation-delivery") {
        const en = binding.locale === "en";
        if (call.files?.length !== 1)
          throw Error(
            en
              ? "Provide one presentation manifest."
              : "请提供一份演示文稿核验清单。",
          );
        const result = await verifyPresentationDelivery({
          cwd: ctx.cwd,
          manifest: call.files[0],
          capabilityRoot: ctx.capabilityRoot,
          exportAllowed: ctx.writeDeliverables,
          active: ctx.observing ?? ctx.current,
          english: en,
        });
        Object.assign(record, {
          ...result,
          presentation: result.presentation,
          runId: run.id,
        });
      } else if (
        step.check === "manual-delivery" ||
        step.check === "manual-update"
      ) {
        const en = binding.locale === "en";
        if (
          !ctx.browser ||
          ctx.writeDeliverables === false ||
          call.files?.length !== 1
        )
          throw Error(
            en
              ? "Provide a guide manifest in a turn that can test and write the guide."
              : "请在可以走查并交付文件的回合提供一份手册核验清单。",
          );
        const previous =
          record.manual ??
          step.requires.map((id) => job!.records[id]?.manual).find(Boolean);
        const currentRevision = store.db.prepare(
          "SELECT revision FROM workbench_assignments WHERE id=?",
        );
        const result = await verifyManual({
          cwd: ctx.cwd,
          manifest: call.files[0],
          previous,
          revision: step.check === "manual-update",
          test: (input) => ctx.browser!.testPrototype(input),
          testPublic: (input) => ctx.browser!.testPublicProduct(input),
          english: en,
          allowPublic: (url) =>
            store
              .runsByConversation(conversation.id, true)
              .some(
                (owner) =>
                  owner.projectId === run.projectId &&
                  (owner.executionEpoch ?? 0) === (run.executionEpoch ?? 0) &&
                  store
                    .inputs(owner.id)
                    .some(
                      (input) =>
                        input.delivery === "delivered" &&
                        messageIncludesWalkthroughURL(input.text, url),
                    ),
              ),
          active: () =>
            ctx.current() &&
            currentRevision.get(job!.id)?.revision === job!.revision,
        });
        Object.assign(record, { ...result, runId: run.id });
      } else if (
        step.check === "campaign-delivery" ||
        step.check === "campaign-update"
      ) {
        const en = binding.locale === "en";
        if (ctx.writeDeliverables === false || call.files?.length !== 1)
          throw Error(
            en
              ? "Provide one campaign manifest in a turn that can write deliverables."
              : "请在可交付文件的回合提供一份活动文案资料。",
          );
        const prior = [step.id, ...step.requires]
          .map((id) => job!.records[id])
          .filter((entry) => entry?.campaign)
          .sort((left, right) =>
            right.campaign!.checkedAt.localeCompare(left.campaign!.checkedAt),
          )[0];
        const currentRevision = store.db.prepare(
          "SELECT revision FROM workbench_assignments WHERE id=?",
        );
        const result = await verifyCampaign({
          cwd: ctx.cwd,
          manifest: call.files[0],
          ...workbenchInputSources(ctx),
          english: en,
          prior: prior?.campaign
            ? { proof: prior.campaign, runId: prior.runId }
            : undefined,
          revision: step.check === "campaign-update",
          active: () =>
            ctx.current() &&
            currentRevision.get(job!.id)?.revision === job!.revision,
        });
        Object.assign(record, { ...result, runId: run.id });
      } else if (step.check === "interview-report") {
        const english = binding.locale === "en";
        if (ctx.writeDeliverables === false || call.files?.length !== 1)
          throw Error(
            english
              ? "Provide one interview manifest in a turn that can write the report."
              : "请在可交付文件的回合提供一份访谈核对资料。",
          );
        const currentRevision = store.db.prepare(
          "SELECT revision FROM workbench_assignments WHERE id=?",
        );
        const result = await verifyInterviews({
          cwd: ctx.cwd,
          manifest: call.files[0],
          selectedSources: workbenchInputSources(ctx).selectedSources,
          english,
          active: () =>
            ctx.current() &&
            currentRevision.get(job!.id)?.revision === job!.revision,
        });
        Object.assign(record, { ...result, runId: run.id });
      } else if (step.check === "job-delivery") {
        const english = binding.locale === "en";
        if (ctx.writeDeliverables === false || call.files?.length !== 1)
          throw Error(
            english
              ? "Provide one job application manifest in a turn that can deliver files."
              : "请在可交付文件的回合提供一份求职材料清单。",
          );
        const requested = (await workflowPath(ctx.cwd, call.files[0])).relative;
        const prior = job.records[step.id];
        if (
          prior?.state === "done" &&
          prior.jobApplication &&
          prior.files[0]?.path === requested
        )
          return {
            id: job.id,
            revision: job.revision,
            stepId: step.id,
            record: toolRecord(prior),
          };
        const currentRevision = store.db.prepare(
          "SELECT revision FROM workbench_assignments WHERE id=?",
        );
        const result = await verifyJobDelivery({
          cwd: ctx.cwd,
          manifest: call.files[0],
          ...workbenchInputSources(ctx),
          english,
          active: () =>
            ctx.current() &&
            currentRevision.get(job!.id)?.revision === job!.revision,
        });
        Object.assign(record, { ...result, runId: run.id });
      } else if (step.check === "study-plan" || step.check === "study-retest") {
        const english = binding.locale === "en";
        if (ctx.writeDeliverables === false || call.files?.length !== 1)
          throw Error(
            english
              ? "Provide one study manifest in a turn that can deliver files."
              : "请在可交付文件的回合提供一份复习计划或复测清单。",
          );
        const revision = step.check === "study-retest";
        const existing = job.records[step.id];
        const requested = (await workflowPath(ctx.cwd, call.files[0])).relative;
        if (
          existing?.state === "done" &&
          existing.study &&
          existing.files[0]?.path === requested
        )
          return {
            id: job.id,
            revision: job.revision,
            stepId: step.id,
            record: toolRecord(existing),
          };
        const previous = [
          existing,
          ...step.requires.map((id) => job!.records[id]),
        ].find((record) => record?.study);
        if (revision && previous?.state === "stale")
          throw Error(
            english
              ? "Recheck the earlier plan before applying the retest."
              : "请先重新核对之前的复习计划。",
          );
        const currentRevision = store.db.prepare(
          "SELECT revision FROM workbench_assignments WHERE id=?",
        );
        const result = await verifyStudy(
          {
            cwd: ctx.cwd,
            manifest: requested,
            ...workbenchInputSources(ctx),
            english,
            prior: previous?.study && {
              proof: previous.study,
              runId: previous.runId,
            },
            active: () =>
              ctx.current() &&
              currentRevision.get(job!.id)?.revision === job!.revision,
          },
          revision,
        );
        Object.assign(record, { ...result, runId: run.id });
      } else if (
        step.check === "business-report" ||
        step.check === "business-update"
      ) {
        const english = binding.locale === "en";
        if (ctx.writeDeliverables === false || call.files?.length !== 1)
          throw Error(
            english
              ? "Provide one reconciliation manifest in a turn that can deliver files."
              : "请在可交付文件的回合提供一份毛利对账资料。",
          );
        const old = job.records[step.id];
        const requested = (await workflowPath(ctx.cwd, call.files[0])).relative;
        if (old?.state === "done" && old.business?.manifest === requested)
          return {
            id: job.id,
            revision: job.revision,
            stepId: step.id,
            record: toolRecord(old),
          };
        const prior = [step.id, ...step.requires]
          .map((id) => job!.records[id])
          .find((entry) => entry?.business);
        const currentRevision = store.db.prepare(
          "SELECT revision FROM workbench_assignments WHERE id=?",
        );
        const result = await verifyBusiness({
          cwd: ctx.cwd,
          manifest: call.files[0],
          ...workbenchInputSources(ctx),
          english,
          prior: prior?.business
            ? { proof: prior.business, runId: prior.runId }
            : undefined,
          revision: step.check === "business-update",
          active: () =>
            ctx.current() &&
            currentRevision.get(job!.id)?.revision === job!.revision,
        });
        Object.assign(record, { ...result, runId: run.id });
      } else if (step.check === "trip-plan" || step.check === "trip-change") {
        const result = await verifyTravelEvidence(
          ctx.cwd,
          call.files ?? [],
          job.tripBaseline,
          step.check === "trip-change",
          binding.locale === "en",
        );
        const { baseline, ...receipt } = result;
        tripBaseline = baseline;
        Object.assign(record, receipt);
      } else if (step.check === "release-evidence") {
        Object.assign(
          record,
          await verifyReleaseInspection(
            ctx.cwd,
            call.files ?? [],
            call.quote,
            binding.locale === "en",
            call.procedure,
            job.releaseEvidence === "function",
          ),
        );
      } else if (step.check === "behavior-match") {
        const upstream = new Set(step.requires);
        for (const stage of [...job.workflow].reverse())
          if (upstream.has(stage.id))
            stage.requires.forEach((id) => upstream.add(id));
        const digests = job.scope
          .filter((id) => upstream.has(id))
          .flatMap((id) => job!.records[id]?.releaseDigests ?? []);
        Object.assign(
          record,
          await verifyBehaviorMatch(
            ctx.cwd,
            call.files ?? [],
            binding.locale === "en",
            digests,
          ),
        );
      } else if (step.check === "run") {
        const baseline = step.requires.flatMap((id) =>
          job!.scope.includes(id) && job!.records[id]?.evaluation
            ? [job!.records[id].evaluation!]
            : [],
        );
        Object.assign(
          record,
          await evaluationEvidence(
            ctx,
            job.id,
            step.id,
            call.evaluationId,
            step.runPolicy !== "observed",
            baseline,
            binding.locale === "en",
          ),
        );
        if (record.state === "needs-fix") record.note = "";
      } else if (
        step.check === "tender" ||
        step.check === "covered-quote" ||
        step.check === "bid-document"
      ) {
        const accepted = step.requires
          .filter((id) => job!.scope.includes(id))
          .map((id) => job!.records[id])
          .filter(Boolean);
        const bases = [
          ...new Set(accepted.flatMap((r) => (r.bidBasis ? [r.bidBasis] : []))),
        ];
        if (bases.length > 1)
          throw Error(
            binding.locale === "en"
              ? "The prerequisites refer to different lots."
              : "前置步骤引用了不同标段。",
          );
        Object.assign(
          record,
          await verifyBidEvidence(
            step.check,
            ctx.cwd,
            call.files ?? [],
            bases[0],
            totals,
            binding.locale === "en",
          ),
        );
        if (step.check === "bid-document") {
          const issues = [
            ...new Set([
              ...(record.outstanding ?? []),
              ...accepted.flatMap((r) => r.outstanding ?? []),
            ]),
          ];
          if (issues.length) record.outstanding = issues;
        }
      } else {
        Object.assign(
          record,
          await verifyWorkflowEvidence(
            step.check,
            ctx.cwd,
            call.files ?? [],
            call.quote,
            totals,
            binding.locale === "en",
          ),
        );
        const app = step.requires
          .map((id) => job!.records[id]?.app)
          .find(Boolean);
        if (app && !record.files.some((file) => file.path === app.guide))
          throw Error(
            binding.locale === "en"
              ? "Include the startup guide checked with this version."
              : "请带上与本版一同核对的启动说明。",
          );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const previous = job.records[step.id];
      if (
        previous?.state !== "needs-fix" ||
        previous.verificationError !== message ||
        previous.source !== record.source
      ) {
        const failure: WorkflowRecord = {
          ...record,
          state: "needs-fix",
          note: "",
          verificationError: message.slice(0, 1200),
        };
        commit(ctx, job, {
          records: reviseWorkflowRecord(job, step.id, failure),
        });
      }
      throw error;
    }
  }
  const old = job.records[step.id];
  if (
    old &&
    old.state === record.state &&
    old.note === record.note &&
    old.source === record.source &&
    old.quoteTotal === record.quoteTotal &&
    JSON.stringify(old.files) === JSON.stringify(record.files) &&
    JSON.stringify(old.functions) === JSON.stringify(record.functions) &&
    JSON.stringify(old.comparison) === JSON.stringify(record.comparison) &&
    JSON.stringify(old.brand) === JSON.stringify(record.brand) &&
    JSON.stringify(old.presentation) === JSON.stringify(record.presentation) &&
    JSON.stringify(old.manual) === JSON.stringify(record.manual) &&
    JSON.stringify(old.campaign) === JSON.stringify(record.campaign) &&
    JSON.stringify(old.interview) === JSON.stringify(record.interview) &&
    JSON.stringify(old.jobApplication) ===
      JSON.stringify(record.jobApplication) &&
    JSON.stringify(old.study) === JSON.stringify(record.study) &&
    JSON.stringify(old.business) === JSON.stringify(record.business) &&
    old.verificationError === record.verificationError
  )
    return {
      id: job.id,
      revision: job.revision,
      stepId: step.id,
      record: toolRecord(old),
    };
  const records = reviseWorkflowRecord(job, step.id, record);
  const saved = commit(ctx, job, {
    records,
    ...(tripBaseline && { tripBaseline }),
  });
  return {
    id: job.id,
    revision: saved.revision,
    stepId: step.id,
    record: toolRecord(record),
  };
}
