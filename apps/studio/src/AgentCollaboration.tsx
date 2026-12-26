import { ErrorNotice } from "./ErrorNotice.tsx";
import { useState, type ReactNode } from "react";
import type {
  RunView,
  RendererCommand,
  HarnessAgent,
  Snapshot,
} from "../../../packages/contracts/src/contracts.ts";
import {
  publishedExpertReply,
  collaborationProgress,
} from "../../../packages/contracts/src/collaboration.ts";
import { RoleTool } from "./ConversationExperts.tsx";
import { modelLabelForId } from "./role-models.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import {
  ActivityDisclosure,
  UserQuestionPanel,
} from "./ConversationActivity.tsx";
import {
  ApprovalQueue,
  ApprovalRequests,
  isApprovalRequest,
  type ApprovalSource,
} from "./ApprovalRequests.tsx";
import { questionBindings } from "./activity-bindings.ts";
import type { SourceLocation, SourceReference } from "./source-navigation.ts";
import { useLocale, useT } from "./localization.tsx";
import { agentToolName } from "../../../packages/contracts/src/ui-services.ts";
import {
  roleDisplayName,
  type AgentRole,
} from "../../../packages/contracts/src/agent-roles.ts";

import {
  collaborationOverview,
  collaborationLabel,
  taskExchange,
  proposedChanges,
  outcomeLabel,
  publishedOnly,
  settled,
  needsReview,
} from "./collaboration-review.ts";
import { CollaborationDetails } from "./CollaborationDetails.tsx";

export function AgentCollaboration({
  owner,
  experts,
  executions,
  busy,
  readOnly,
  onCommand,
  renderExecution,
  coordinatorApproval,
  toolSettings,
  sourceTarget,
  onSource,
}: {
  owner: RunView;
  experts?: readonly AgentRole[];
  executions: readonly RunView[];
  busy: boolean;
  readOnly: boolean;
  onCommand: (command: RendererCommand) => Promise<void>;
  renderExecution: (run: RunView, task: HarnessAgent) => ReactNode;
  coordinatorApproval?: ApprovalSource;
  toolSettings?: Snapshot["toolSettings"];
  sourceTarget?: SourceLocation | null;
  onSource?: (source: SourceReference) => void;
}) {
  const en = useLocale() === "en";
  const tr = useT(),
    [editing, setEditing] = useState<string | null>(null),
    [text, setText] = useState(""),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const view = owner.collaboration;
  if (!view) return null;
  const byId = new Map(view.agents.map((a) => [a.id, a]));
  const coordinator = byId.get(view.rootAgentId)?.role ?? owner.role;
  const participantName = (a?: HarnessAgent) => {
    if (!a || a.id === view.rootAgentId)
      return coordinator ? roleDisplayName(coordinator, tr, experts) : "SelfMe";
    return a.role ? roleDisplayName(a.role, tr, experts) : a.title;
  };
  const person = (id: string) => participantName(byId.get(id));
  const overview = collaborationOverview(view, owner.expertTeam);
  const {
    tasks,
    active,
    experts: members,
    absent,
    messages,
    disputes,
    issues,
    nestedIssues,
  } = overview;
  const warning =
    issues.length || nestedIssues.length || disputes.length || absent.length;
  const origin =
    members.size === 1
      ? tr("1 位专家")
      : members.size
        ? tr("{0} 位专家", members.size)
        : tasks.some((t) => t.role)
          ? tr("专家协作")
          : person(view.rootAgentId);
  const byRun = new Map(tasks.map((a) => [a.executionRunId, a]));
  const current = executions.filter((r) => byRun.has(r.id));
  const runs = new Map(current.map((r) => [r.id, r]));
  const progress = view.progress ?? collaborationProgress(view, current, owner);
  const running = progress.working;
  const requests = current.map((run) => {
    const task = byRun.get(run.id)!;
    const questions = questionBindings([run]).filter(
      (q) => q.question.status === "open",
    );
    const prompts = run.prompts.filter(
      (p) => !questions.some((q) => q.promptId === p.id),
    );
    return { run, task, questions, prompts };
  });
  const approvalCount =
    (coordinatorApproval?.prompts.length ?? 0) +
    requests.reduce(
      (count, entry) => count + entry.prompts.filter(isApprovalRequest).length,
      0,
    );
  const needsUser = requests.some(
    ({ questions, prompts }) =>
      questions.length || prompts.some((p) => p.blocking !== false),
  );
  const label = collaborationLabel(
    overview,
    {
      paused: view.paused,
      approvalCount,
      needsUser,
      completing: progress.completing,
      running,
    },
    tr,
  );
  const command = async (c: RendererCommand) => {
    setPending(true);
    setError("");
    try {
      await onCommand(c);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作未能完成，请重试。");
      return false;
    } finally {
      setPending(false);
    }
  };
  const approvalSources: ApprovalSource[] = requests.map(
    ({ run, task, prompts }) => ({
      runId: run.id,
      title: task.title,
      prompts: prompts.filter(isApprovalRequest),
      attribution: task.role
        ? `${participantName(task)} · ${agentToolName(run.configuration?.tool ?? run.toolId ?? task.role.toolId)}`
        : run.configuration?.tool || run.toolId
          ? agentToolName(run.configuration?.tool ?? run.toolId!)
          : undefined,
      busy:
        busy || pending || readOnly || view.paused || task.status === "paused",
      onAnswer: (prompt, value) =>
        onCommand({
          type: "prompt.answer",
          runId: run.id,
          promptId: prompt.id,
          commandId: crypto.randomUUID(),
          ...value,
        }),
    }),
  );
  if (coordinatorApproval) approvalSources.unshift(coordinatorApproval);
  return (
    <section
      className="agent-collaboration collaboration-review"
      data-review={!!warning && !active.length}
      data-collaboration-run={owner.id}
    >
      <ActivityDisclosure
        storageKey={`${owner.id}/collaboration`}
        className="activity-disclosure agent-collaboration-disclosure"
        label={label}
        origin={origin}
        spinner={!!running && !view.paused}
        revealRequest={
          current.some((r) => r.id === sourceTarget?.runId)
            ? sourceTarget?.requestId
            : undefined
        }
      >
        {() => (
          <div className="agent-task-list">
            {absent.length > 0 && !active.length && (
              <div className="review-absent">
                {absent
                  .map((role) => roleDisplayName(role, tr, experts))
                  .join(en ? ", " : "、")}
                {" · " + tr("未收到分工")}
              </div>
            )}
            {tasks.map((a) => {
              const run = runs.get(a.executionRunId),
                parent = a.parentId ? byId.get(a.parentId) : undefined;
              const reported = run?.configuration?.reportedModel;
              const reportedLabel =
                reported && run?.configuration
                  ? modelLabelForId(
                      toolSettings?.[run.configuration.tool]?.models ?? [],
                      reported,
                    )
                  : undefined;
              const tool =
                run?.configuration?.tool ??
                run?.toolId ??
                (a.attempts.length ? a.role?.toolId : undefined);
              const actual =
                a.result && a.result.agentId !== a.id
                  ? byId.get(a.result.agentId)
                  : undefined;
              const delivered =
                actual &&
                a.status === "completed" &&
                actual.status === "completed" &&
                a.result?.outcome === "succeeded";
              const changes = proposedChanges(a, run);
              const candidate =
                changes.size === 1 ? changes.values().next().value : undefined;
              const ownReceipts = actual ? [] : (a.result?.evidence ?? []);
              const exchange = taskExchange(a.id, messages);
              const point = disputes
                .filter(
                  (m) =>
                    m.from === a.id ||
                    (m.from === view.rootAgentId &&
                      m.responseTo?.agentId === a.id),
                )
                .at(-1);
              const lastDecision = exchange
                .filter(
                  (m) =>
                    m.from === a.id &&
                    !publishedOnly(m) &&
                    m.responseTo?.adoption,
                )
                .at(-1);
              // Published replies already have a signed message in the conversation.
              const reason =
                delivered || publishedExpertReply(a)
                  ? undefined
                  : a.reason && a.reason !== a.result?.summary
                    ? tr(a.reason)
                    : a.result?.summary;
              const ownMessages = view.messages.filter(
                (m) =>
                  m.to === a.id && m.from === "user" && m.state !== "cancelled",
              );
              const latest = ownMessages.at(-1);
              const waiting = a.dependsOn
                .map((id) => byId.get(id))
                .filter(
                  (b): b is HarnessAgent => !!b && b.status !== "completed",
                );
              const showDetails =
                run ||
                ownReceipts.length ||
                exchange.length ||
                a.workspace ||
                a.outputFiles?.length ||
                a.result?.assessments?.some((item) =>
                  item.limitations.trim(),
                ) ||
                (a.dependsOn.length &&
                  (settled(a) || a.dependsOn.length > waiting.length));
              const pendingDelivery = ownMessages.filter(
                (m) => m.state === "queued",
              ).length;
              const receipt = pendingDelivery
                ? settled(a)
                  ? tr("{0} 条补充未送达", pendingDelivery)
                  : tr("{0} 条补充等待送达", pendingDelivery)
                : latest?.state === "acknowledged"
                  ? tr("补充已读")
                  : latest?.state === "delivered"
                    ? tr("补充已送达")
                    : undefined;
              const resume = a.status === "paused" || a.status === "uncertain";
              const resumeOwnerFirst =
                view.paused || !["running", "starting"].includes(owner.status);
              const controlLabel = resume
                ? tr("接续这项工作")
                : tr("暂停这项工作");
              const blockedPrompt = run?.prompts.find(
                (p) => p.blocking !== false,
              );
              const meta =
                run?.status === "pausing"
                  ? tr("正在暂停")
                  : run?.question
                    ? tr("等待回答")
                    : blockedPrompt
                      ? tr(
                          blockedPrompt.kind === "input"
                            ? "等待回答"
                            : "等待许可",
                        )
                      : run?.waitingForRunId
                        ? tr("等待共享工作区")
                        : a.status === "queued" && waiting.length
                          ? tr("等待前置工作")
                          : a.completionRetry && a.status === "running"
                            ? tr("正在补交已有结果。")
                            : outcomeLabel(a, tr);
              const statusIcon = needsReview(a)
                ? a.status === "cancelled"
                  ? "circle-slash"
                  : "alert-circle"
                : a.status === "completed"
                  ? actual
                    ? "branch"
                    : a.resultKind === "discussion"
                      ? "message"
                      : "check-circle"
                  : a.status === "paused"
                    ? "pause"
                    : "branch";
              return (
                <div
                  key={a.id}
                  className="agent-task"
                  data-agent-id={a.id}
                  data-state={a.status}
                  data-warning={needsReview(a)}
                  data-subtask={overview.depth.get(a.id) || undefined}
                >
                  <div className="agent-task-heading">
                    {a.status === "running" &&
                    !view.paused &&
                    run &&
                    ["starting", "running"].includes(run.status) &&
                    !run.question &&
                    !run.waitingForRunId &&
                    !blockedPrompt ? (
                      <span className="ui-spinner" aria-hidden="true" />
                    ) : (
                      <DesignIcon name={statusIcon} />
                    )}
                    <div className="review-task-heading">
                      <span className="agent-task-title">{a.title}</span>
                      {(a.role || tool) && (
                        <span className="agent-task-role" data-role-tool={tool}>
                          {a.role && <span>{participantName(a)}</span>}
                          {tool && (
                            <RoleTool
                              id={tool}
                              configuration={run?.configuration}
                              toolSettings={toolSettings}
                            />
                          )}
                        </span>
                      )}
                    </div>
                    <span className="agent-task-status">{meta}</span>
                    {!readOnly && !settled(a) && (
                      <span className="agent-task-controls">
                        <button
                          type="button"
                          className="icon-button"
                          disabled={busy || pending}
                          aria-label={tr("补充这项工作")}
                          data-tooltip={tr("补充这项工作")}
                          onClick={() => {
                            setEditing(editing === a.id ? null : a.id);
                            setText("");
                            setError("");
                          }}
                        >
                          <DesignIcon name="message" />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          disabled={
                            busy ||
                            pending ||
                            run?.status === "pausing" ||
                            resumeOwnerFirst
                          }
                          aria-label={controlLabel}
                          data-tooltip={
                            resumeOwnerFirst
                              ? tr("请先接续整体工作。")
                              : controlLabel
                          }
                          onClick={() =>
                            void command({
                              type: resume ? "agent.resume" : "agent.pause",
                              runId: owner.id,
                              agentId: a.id,
                              commandId: crypto.randomUUID(),
                            })
                          }
                        >
                          <DesignIcon name={resume ? "play" : "pause"} />
                        </button>
                      </span>
                    )}
                  </div>
                  {parent &&
                    parent.id !== view.rootAgentId &&
                    parent.result?.agentId !== a.id && (
                      <p className="agent-task-context">
                        {a.relation === "handoff"
                          ? tr("接手自{0}", person(parent.id))
                          : tr("来自「{0}」的进一步分工", parent.title)}
                      </p>
                    )}
                  {actual && (
                    <p className="agent-task-context">
                      {actual.role
                        ? (delivered
                            ? tr("由{0}交付", person(actual.id))
                            : tr("由{0}接手", person(actual.id))) +
                          " · " +
                          actual.title
                        : delivered
                          ? tr("由「{0}」交付", actual.title)
                          : tr("由「{0}」接手", actual.title)}
                    </p>
                  )}
                  {!settled(a) && !!waiting.length && (
                    <p className="agent-task-context">
                      {tr(
                        "等待 {0}",
                        waiting.map((b) => b.title).join(en ? ", " : "、"),
                      )}
                    </p>
                  )}
                  {(reason || (candidate && onSource)) && (
                    <p className="agent-task-result">
                      {reason && (
                        <span className="review-result-text">{reason}</span>
                      )}
                      {candidate && onSource && (
                        <button
                          type="button"
                          className="activity-link agent-result-source"
                          onClick={() =>
                            onSource({
                              runId: candidate.runId,
                              id: candidate.id,
                              type: "item",
                            })
                          }
                        >
                          {tr("定位副本改动")}
                        </button>
                      )}
                    </p>
                  )}
                  {point && (
                    <p className="review-alert">
                      <span>{tr("分歧未解决")}</span>
                      {point.responseTo!.quote}
                    </p>
                  )}
                  {a.phase === "reconcile" && !settled(a) && !reason && (
                    <p className="agent-task-context">
                      {tr("先核对已有现场，保留已发生的改动。")}
                    </p>
                  )}
                  {receipt && (
                    <p className="agent-task-receipt">
                      <DesignIcon
                        name={
                          !pendingDelivery && latest?.state === "acknowledged"
                            ? "check"
                            : "message"
                        }
                      />
                      <span>{receipt}</span>
                    </p>
                  )}
                  {editing === a.id && (
                    <form
                      className="agent-task-input"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!text.trim() || pending) return;
                        void command({
                          type: "agent.message",
                          runId: owner.id,
                          agentId: a.id,
                          text: text.trim(),
                          commandId: crypto.randomUUID(),
                        }).then((ok) => {
                          if (ok) {
                            setEditing(null);
                            setText("");
                          }
                        });
                      }}
                    >
                      <label htmlFor={`agent-input-${a.id}`}>
                        {tr("补充「{0}」", a.title)}
                      </label>
                      <div>
                        <textarea
                          id={`agent-input-${a.id}`}
                          value={text}
                          rows={2}
                          maxLength={12000}
                          placeholder={tr("补充要求或调整方向…")}
                          onChange={(e) => setText(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="icon-button"
                          disabled={pending || !text.trim()}
                          aria-label={tr("发送补充")}
                        >
                          <DesignIcon name="arrow-up" />
                        </button>
                      </div>
                    </form>
                  )}
                  {!!showDetails && (
                    <ActivityDisclosure
                      className="activity-disclosure review-process"
                      storageKey={`${owner.id}/agent/${a.id}`}
                      label={tr("查看过程")}
                      expandedLabel={tr("工作过程")}
                      meta={
                        <>
                          {ownReceipts.length > 0 && (
                            <span>
                              {ownReceipts.length === 1
                                ? tr("1 条依据")
                                : tr("{0} 条依据", ownReceipts.length)}
                            </span>
                          )}
                          {lastDecision && !point && (
                            <span>
                              {lastDecision.responseTo?.adoption === "adopted"
                                ? tr("已采纳意见")
                                : lastDecision.responseTo?.adoption ===
                                    "declined"
                                  ? tr("未采纳意见")
                                  : tr("暂缓采纳")}
                            </span>
                          )}
                        </>
                      }
                      revealRequest={
                        run && run.id === sourceTarget?.runId
                          ? sourceTarget?.requestId
                          : undefined
                      }
                    >
                      {(open) =>
                        open ? (
                          <div className="agent-task-execution">
                            <CollaborationDetails
                              task={a}
                              actual={actual}
                              changes={changes}
                              messages={exchange}
                              person={person}
                              byId={byId}
                              model={reportedLabel}
                              onSource={onSource}
                            />
                            {run && renderExecution(run, a)}
                          </div>
                        ) : null
                      }
                    </ActivityDisclosure>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </ActivityDisclosure>
      {error && (
        <ErrorNotice error={error} className="agent-task-error" role="alert" />
      )}
      {/* Permissions and actual questions remain visible even with every process collapsed. */}
      {approvalCount > 0 && (
        <div className="agent-task-request">
          <ApprovalQueue sources={approvalSources} />
        </div>
      )}
      {requests.map(({ run, task, questions, prompts: allPrompts }) => {
        const prompts = allPrompts.filter(
          (prompt) => !isApprovalRequest(prompt),
        );
        if (!prompts.length && !questions.length) return null;
        return (
          <div className="agent-task-request" key={run.id}>
            <p className="agent-task-request-origin">
              <DesignIcon name="branch" />
              {task.title}
            </p>
            <ApprovalRequests
              prompts={prompts}
              attribution={
                task.role
                  ? `${participantName(task)} · ${agentToolName(run.configuration?.tool ?? run.toolId ?? task.role.toolId)}`
                  : undefined
              }
              busy={
                busy ||
                pending ||
                readOnly ||
                view.paused ||
                task.status === "paused"
              }
              onAnswer={async (prompt, value) => {
                const ok = await command({
                  type: "prompt.answer",
                  runId: run.id,
                  promptId: prompt.id,
                  commandId: crypto.randomUUID(),
                  ...value,
                });
                if (!ok) throw Error("许可答复未发送，请重试。");
              }}
            />
            {questions.map((q) => (
              <UserQuestionPanel
                key={q.key}
                question={q.question}
                disabled={
                  busy ||
                  pending ||
                  readOnly ||
                  view.paused ||
                  task.status === "paused"
                }
                onAnswer={(text) =>
                  command(
                    q.kind === "record"
                      ? {
                          type: "user-question.answer",
                          runId: run.id,
                          questionId: q.question.id,
                          text,
                          commandId: crypto.randomUUID(),
                        }
                      : q.kind === "prompt"
                        ? {
                            type: "prompt.answer",
                            runId: run.id,
                            promptId: q.promptId!,
                            answers: { [q.nativeQuestionId!]: [text] },
                            commandId: crypto.randomUUID(),
                          }
                        : {
                            type: "run.answer",
                            runId: run.id,
                            questionId: q.question.id,
                            revision: q.revision!,
                            text,
                            commandId: crypto.randomUUID(),
                          },
                  )
                }
              />
            ))}
          </div>
        );
      })}
    </section>
  );
}
