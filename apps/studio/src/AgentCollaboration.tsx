import { ErrorNotice } from "./ErrorNotice.tsx";
import { useState, type ReactNode } from "react";
import type {
  RunView,
  RendererCommand,
  HarnessAgent,
  Snapshot,
} from "../../../packages/contracts/src/contracts.ts";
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
import { useT } from "./localization.tsx";
import { agentToolName } from "../../../packages/contracts/src/ui-services.ts";
import {
  roleDisplayName,
  type AgentRole,
} from "../../../packages/contracts/src/agent-roles.ts";

const settled = (a: HarnessAgent) =>
  ["completed", "failed", "blocked", "stale", "cancelled"].includes(a.status);
const labels: Record<HarnessAgent["status"], string> = {
  proposed: "准备安排",
  queued: "等待安排",
  running: "进行中",
  waiting: "等待协作结果",
  awaiting_input: "等待回答",
  paused: "已暂停",
  uncertain: "待核对现场",
  completed: "已完成",
  failed: "发现问题",
  blocked: "暂时受阻",
  stale: "依据已更新",
  cancelled: "未执行",
};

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
  const tr = useT(),
    [editing, setEditing] = useState<string | null>(null),
    [text, setText] = useState(""),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const view = owner.collaboration;
  if (!view) return null;
  const participantName = (agent?: HarnessAgent) =>
    agent?.role
      ? roleDisplayName(agent.role, tr, experts)
      : tr(agent?.title ?? "默认助手");
  const tasks = view.agents.filter((a) => a.relation !== "root");
  const current = executions.filter((r) =>
    tasks.some((a) => a.executionRunId === r.id),
  );
  const active = tasks.filter((a) => !settled(a));
  const finished = tasks.filter((a) => a.status === "completed").length;
  const running = active.filter((a) => {
    const r = current.find((r) => r.id === a.executionRunId);
    return (
      a.status === "running" &&
      !r?.waitingForRunId &&
      !r?.prompts.some((p) => p.blocking !== false)
    );
  }).length;
  const requests = current.map((run) => {
    const task = tasks.find((agent) => agent.executionRunId === run.id)!;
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
  const label = view.paused
    ? tr("协作已暂停 · {0} 项工作", tasks.length)
    : approvalCount
      ? running
        ? tr("{0} 项待你确认 · 另有 {1} 项工作进行中", approvalCount, running)
        : tr("{0} 项待你确认", approvalCount)
      : needsUser
        ? tr("协作进展 · 等待你的处理")
        : view.progress?.completing
          ? tr("正在补交协作结果")
          : running
            ? tr("{0} 项工作进行中", running)
            : active.length
              ? tr("协作进展 · {0} 项工作", tasks.length)
              : tr("协作结果 · {0}/{1} 项完成", finished, tasks.length);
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
    <section className="agent-collaboration" data-collaboration-run={owner.id}>
      <ActivityDisclosure
        storageKey={`${owner.id}/collaboration`}
        className="activity-disclosure agent-collaboration-disclosure"
        label={label}
        origin={tasks.some((task) => task.role) ? tr("专家协作") : "SelfMe"}
        spinner={!!running && !view.paused}
        revealRequest={
          current.some((r) => r.id === sourceTarget?.runId)
            ? sourceTarget?.requestId
            : undefined
        }
      >
        {() => (
          <div className="agent-task-list">
            {tasks.map((a) => {
              const run = current.find((r) => r.id === a.executionRunId),
                parent = view.agents.find((p) => p.id === a.parentId);
              const reported = run?.configuration?.reportedModel;
              const reportedLabel =
                reported && run?.configuration
                  ? modelLabelForId(
                      toolSettings?.[run.configuration.tool]?.models ?? [],
                      reported,
                    )
                  : undefined;
              const ownMessages = view.messages.filter(
                (m) =>
                  m.to === a.id && m.from === "user" && m.state !== "cancelled",
              );
              const latest = ownMessages.at(-1);
              const waiting = a.dependsOn
                .map((id) => view.agents.find((b) => b.id === id))
                .filter(
                  (b): b is HarnessAgent => !!b && b.status !== "completed",
                );
              const blockedPrompt = run?.prompts.find(
                (p) => p.blocking !== false,
              );
              const meta =
                run?.status === "pausing"
                  ? tr("正在暂停")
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
                          : tr(labels[a.status]);
              const statusIcon =
                a.status === "completed"
                  ? "check-circle"
                  : ["failed", "blocked", "uncertain"].includes(a.status)
                    ? "alert-circle"
                    : a.status === "paused"
                      ? "pause"
                      : "branch";
              return (
                <div
                  key={a.id}
                  className="agent-task"
                  data-agent-id={a.id}
                  data-state={a.status}
                >
                  <div className="agent-task-heading">
                    {a.status === "running" &&
                    !view.paused &&
                    !run?.waitingForRunId &&
                    !blockedPrompt ? (
                      <span className="ui-spinner" aria-hidden="true" />
                    ) : (
                      <DesignIcon name={statusIcon} />
                    )}
                    <span className="agent-task-title">{a.title}</span>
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
                            (view.paused && a.status === "paused")
                          }
                          aria-label={tr(
                            a.status === "paused"
                              ? "接续这项工作"
                              : "暂停这项工作",
                          )}
                          data-tooltip={tr(
                            a.status === "paused"
                              ? "接续这项工作"
                              : "暂停这项工作",
                          )}
                          onClick={() =>
                            void command({
                              type:
                                a.status === "paused"
                                  ? "agent.resume"
                                  : "agent.pause",
                              runId: owner.id,
                              agentId: a.id,
                              commandId: crypto.randomUUID(),
                            })
                          }
                        >
                          <DesignIcon
                            name={a.status === "paused" ? "play" : "pause"}
                          />
                        </button>
                      </span>
                    )}
                  </div>
                  {a.role && (
                    <p
                      className="agent-task-context agent-task-role"
                      data-role-tool={a.role.toolId}
                    >
                      <span>{participantName(a)}</span>
                      {run?.configuration ? (
                        <RoleTool
                          id={run.configuration.tool}
                          configuration={run.configuration}
                          toolSettings={toolSettings}
                        />
                      ) : (
                        <span>{agentToolName(a.role.toolId)}</span>
                      )}
                      {reportedLabel && (
                        <span
                          data-tooltip={
                            reportedLabel !== reported && reported !== "auto"
                              ? reported
                              : undefined
                          }
                        >
                          {reportedLabel}
                        </span>
                      )}
                    </p>
                  )}
                  {parent && parent.id !== view.rootAgentId && (
                    <p className="agent-task-context">
                      {tr("来自「{0}」的进一步分工", parent.title)}
                    </p>
                  )}
                  {!!waiting.length && (
                    <p className="agent-task-context">
                      {tr("依赖：{0}", waiting.map((b) => b.title).join("、"))}
                    </p>
                  )}
                  {a.reason && (
                    <p className="agent-task-result">
                      {tr(a.reason)}
                      {a.role && a.result?.evidence[0] && onSource && (
                        <button
                          type="button"
                          className="activity-link agent-result-source"
                          onClick={() => onSource(a.result!.evidence[0])}
                        >
                          {tr("查看出处")}
                        </button>
                      )}
                    </p>
                  )}
                  {a.phase === "reconcile" && !settled(a) && (
                    <p className="agent-task-context">
                      {tr("先核对已有现场，保留已发生的改动。")}
                    </p>
                  )}
                  {latest && (
                    <p className="agent-task-receipt">
                      <DesignIcon
                        name={
                          latest.state === "acknowledged" ? "check" : "message"
                        }
                      />
                      <span>
                        {tr(
                          latest.state === "acknowledged"
                            ? "补充已读"
                            : latest.state === "delivered"
                              ? "补充已送达"
                              : "补充已收到，等待接入",
                        )}
                      </span>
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
                  {run && (
                    <ActivityDisclosure
                      storageKey={`${owner.id}/agent/${a.id}`}
                      label={tr("过程与依据")}
                      revealRequest={
                        run.id === sourceTarget?.runId
                          ? sourceTarget?.requestId
                          : undefined
                      }
                    >
                      {(open) =>
                        open ? (
                          <div className="agent-task-execution">
                            {view.messages
                              .filter(
                                (message) =>
                                  (message.to === a.id ||
                                    message.from === a.id) &&
                                  message.from !== "user" &&
                                  (message.state === "delivered" ||
                                    message.state === "acknowledged" ||
                                    !!message.publicAt),
                              )
                              .map((message) => {
                                const sender = view.agents.find(
                                  (agent) => agent.id === message.from,
                                );
                                const receiver = view.agents.find(
                                  (agent) => agent.id === message.to,
                                );
                                return (
                                  <p
                                    className="agent-task-context agent-peer-message"
                                    key={message.id}
                                  >
                                    <strong>
                                      {participantName(sender)}
                                      {" → "}
                                      {participantName(receiver)}
                                    </strong>
                                    <span>{message.text}</span>
                                  </p>
                                );
                              })}
                            {renderExecution(run, a)}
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
