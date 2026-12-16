import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import { useEffect, useRef, useState } from "react";
import type {
  PreviewService,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ActivityDisclosure, disclosures } from "./ActivityDisclosure.tsx";
export { ActivityDisclosure } from "./ActivityDisclosure.tsx";
import { NativeCollaboration } from "./NativeCollaboration.tsx";
import type { SourceLocation } from "./source-navigation.ts";
import {
  activityAction,
  activityCountLabel,
  distinctBrowserActivities,
  activityDuration,
  activityGroupLabel,
  activityRawText,
  isProjectRecord,
  isLongActivityCommand,
  isStructuredActivityOutput,
  type ActivityAction,
  type ActivityFile,
  type ActivityService,
  type QuestionView,
} from "./conversation-activity-model.ts";

const compactionNoticeDelayMs = 1500;

export function ActivityFiles({
  files,
  item,
  onPreviewFile,
  onPreviewDiff,
}: {
  files: readonly ActivityFile[];
  item: WorkItem;
  onPreviewFile?: (file: ActivityFile, item: WorkItem) => void;
  onPreviewDiff?: (file: ActivityFile, item: WorkItem) => void;
}) {
  const tr = useT();
  if (!files.length) return null;
  return (
    <div className="activity-files">
      {files.map((file, index) => {
        const canContent =
          !!onPreviewFile &&
          file.operation === "create" &&
          typeof file.content === "string";
        const canPreview =
          canContent || (!!onPreviewDiff && file.hasDiff === true);
        const basename = file.path.split("/").pop() || file.path;
        const parent = file.path.split("/").slice(0, -1).join("/");
        const contents = (
          <>
            <DesignIcon name="file" />
            {file.operation && (
              <span className="activity-file-operation">
                {
                  {
                    create: tr("新建"),
                    update: tr("修改"),
                    delete: tr("删除"),
                    rename: tr("重命名"),
                  }[file.operation]
                }
              </span>
            )}
            <code className="activity-file-path" title={file.path}>
              {basename}
            </code>
            {parent && (
              <span className="activity-file-directory" title={file.path}>
                {parent}
              </span>
            )}
            {(file.added !== undefined || file.removed !== undefined) && (
              <span className="activity-file-counts">
                {file.added !== undefined && (
                  <span className="activity-added">+{file.added}</span>
                )}
                {file.removed !== undefined && (
                  <span className="activity-removed">−{file.removed}</span>
                )}
              </span>
            )}
            {canPreview && <DesignIcon name="chevron-right" />}
          </>
        );
        return canPreview ? (
          <button
            key={file.path + ":" + index}
            type="button"
            className="activity-file"
            aria-label={
              canContent
                ? tr("查看 {0} 的文件内容", file.path)
                : tr("查看 {0} 的只读差异", file.path)
            }
            onClick={() =>
              canContent
                ? onPreviewFile!(file, item)
                : onPreviewDiff!(file, item)
            }
          >
            {contents}
          </button>
        ) : (
          <div key={file.path + ":" + index} className="activity-file">
            {contents}
          </div>
        );
      })}
    </div>
  );
}

function ActivityRow({
  conversationId,
  groupId,
  action,
  fullOutput,
  onRead,
  onPreviewDiff,
  onPreviewFile,
  onPreviewWeb,
  onServiceState,
  services: managedServices,
  ownerStatus,
  sourceRequest,
  revealSourceOutput,
  readOnly = false,
}: {
  conversationId: string;
  groupId: string;
  action: ActivityAction;
  fullOutput?: WorkItem;
  onRead?: (item: WorkItem) => Promise<void> | void;
  onPreviewDiff?: (file: ActivityFile, item: WorkItem) => void;
  onPreviewFile?: (file: ActivityFile, item: WorkItem) => void;
  onPreviewWeb?: (service: ActivityService, item: WorkItem) => void;
  onServiceState?: (
    service: PreviewService,
    state: "running" | "stopped",
    item: WorkItem,
  ) => Promise<void> | void;
  services?: readonly PreviewService[];
  ownerStatus?: string;
  sourceRequest?: number;
  revealSourceOutput?: boolean;
  readOnly?: boolean;
}) {
  const tr = useT();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [serviceBusy, setServiceBusy] = useState(false);
  const serviceLock = useRef(false);
  const item = action.item;
  const complete =
    fullOutput && fullOutput.totalLength === item.totalLength
      ? activityAction({ ...item, text: fullOutput.text }, ownerStatus, tr)
      : action;
  const output = complete.output;
  const truncated =
    item.truncated && fullOutput?.totalLength !== item.totalLength;
  const stateKey = JSON.stringify([
    conversationId,
    groupId,
    item.runId,
    item.id,
  ]);
  const outputLabel = action.functionSource
    ? "查看函数出处"
    : action.command || action.kind === "command"
      ? "命令输出"
      : "操作结果";
  const inlineOutput =
    !action.functionSource &&
    !action.command &&
    action.kind !== "command" &&
    !truncated &&
    !isStructuredActivityOutput(output) &&
    output.length <= 350 &&
    output.split("\n").length <= 3;
  const time = activityDuration(action.durationMs, tr);
  const services =
    managedServices !== undefined
      ? managedServices
      : action.service
        ? [action.service]
        : [];
  async function changeService(service: PreviewService) {
    if (!onServiceState || serviceLock.current || readOnly) return;
    serviceLock.current = true;
    setServiceBusy(true);
    setError("");
    try {
      await onServiceState(
        service,
        service.state === "running" ? "stopped" : "running",
        item,
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "服务状态未能更新，请重试。",
      );
    } finally {
      serviceLock.current = false;
      setServiceBusy(false);
    }
  }
  async function read() {
    if (!onRead || reading) return;
    setReading(true);
    setError("");
    try {
      await onRead(item);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "完整输出读取失败，请重试。",
      );
    } finally {
      setReading(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
    } catch {
      setError("复制失败，请重试。");
    }
  }
  return (
    <div
      className={
        "activity-row" +
        (sourceRequest !== undefined ? " source-message-hit" : "")
      }
      id={`message-${encodeURIComponent(item.runId)}-item-${encodeURIComponent(item.id)}`}
      tabIndex={-1}
      data-activity-action={item.id}
      data-status={action.status}
    >
      {action.status === "inProgress" ? (
        <span
          className="ui-spinner activity-action-spinner"
          aria-hidden="true"
        />
      ) : (
        <DesignIcon name={action.icon} />
      )}
      <div className="activity-row-content">
        <div className="activity-row-heading">
          <span className="activity-action-label">{action.label}</span>
          {(action.statusLabel || time || action.browserDisplay) && (
            <span className="activity-action-meta">
              {action.browserDisplay && (
                <span>
                  {tr(
                    action.browserDisplay === "window"
                      ? "专用窗口"
                      : action.browserDisplay === "historical-existing"
                        ? "已有浏览器"
                        : "后台浏览",
                  )}
                </span>
              )}
              {action.statusLabel && <span>{tr(action.statusLabel)}</span>}
              {time && <span>{tr(time)}</span>}
            </span>
          )}
        </div>
        {action.path &&
          !action.files.some((file) => file.path === action.path) && (
            <code className="activity-action-path" title={action.path}>
              {action.path}
            </code>
          )}
        {action.command &&
          (isLongActivityCommand(action.command) ||
          action.kind === "fileChange" ? (
            <ActivityDisclosure
              storageKey={stateKey + ":command"}
              className="activity-disclosure activity-command-details"
              label={tr("执行详情")}
              revealRequest={sourceRequest}
            >
              {(open) =>
                open && (
                  <>
                    {action.cwd && (
                      <code className="activity-action-path" title={action.cwd}>
                        {action.cwd}
                      </code>
                    )}
                    <pre
                      className="activity-output"
                      tabIndex={0}
                      aria-label={tr("完整命令，只读")}
                    >
                      {action.command}
                    </pre>
                  </>
                )
              }
            </ActivityDisclosure>
          ) : (
            <code className="activity-command">{action.command}</code>
          ))}
        {!!complete.progress.length && (
          <div
            className="activity-progress-events"
            aria-label={tr("执行输出中的检查进展")}
          >
            {complete.progress.map((event, index) => (
              <div
                key={event.evidence + ":" + index}
                className="activity-progress-event"
                data-status={event.status}
              >
                {event.status === "inProgress" ? (
                  <span className="ui-spinner" aria-hidden="true" />
                ) : (
                  <DesignIcon
                    name={event.status === "failed" ? "alert-circle" : "check"}
                  />
                )}
                <span>{event.label}</span>
                <small>
                  {event.status === "completed"
                    ? tr("通过")
                    : event.status === "failed"
                      ? tr("失败")
                      : tr("进行中")}
                </small>
              </div>
            ))}
          </div>
        )}
        {services
          .filter((service) => service.state !== "starting")
          .map((service) => (
            <div className="activity-service-actions" key={service.id}>
              {onPreviewWeb && (
                <button
                  type="button"
                  className="collaboration-link activity-link"
                  disabled={
                    service.managed !== true && service.state === "stopped"
                  }
                  title={
                    service.managed !== true && service.state === "stopped"
                      ? tr("服务已停止")
                      : undefined
                  }
                  onClick={() => onPreviewWeb(service, item)}
                >
                  <DesignIcon name="eye" />
                  <span>
                    {services.length > 1
                      ? tr("打开 ") + service.title
                      : tr("打开预览")}
                  </span>
                </button>
              )}
              <ActivityDisclosure
                storageKey={stateKey + ":service:" + service.id}
                className="activity-disclosure activity-service-details"
                label={tr("服务详情")}
                serviceState={service.state}
              >
                {() => (
                  <>
                    <code className="activity-action-path">{service.url}</code>
                    {(service.managed || service.owner) && (
                      <span className="activity-service-owner">
                        {tr("由 ")}
                        {service.managed ? "SelfMe" : service.owner}
                        {tr(" 启动")}
                      </span>
                    )}
                    {!readOnly && service.managed && onServiceState && (
                      <button
                        type="button"
                        className="collaboration-link activity-link"
                        disabled={serviceBusy}
                        onClick={() => void changeService(service)}
                      >
                        <DesignIcon
                          name={service.state === "running" ? "square" : "play"}
                        />
                        <span>
                          {service.state === "running"
                            ? tr("停止服务")
                            : tr("启动服务")}
                        </span>
                      </button>
                    )}
                  </>
                )}
              </ActivityDisclosure>
            </div>
          ))}
        <ActivityFiles
          files={action.files}
          item={item}
          onPreviewFile={onPreviewFile}
          onPreviewDiff={onPreviewDiff}
        />
        {action.observationLabel && (
          <span className="activity-file-observation">
            {action.observationLabel}
          </span>
        )}
        {complete.error && (
          <ErrorNotice
            error={complete.error}
            className="activity-action-result"
          />
        )}
        {!!output &&
          (truncated ||
            output.length > 6000 ||
            output.trim() !== complete.error?.trim()) &&
          (inlineOutput ? (
            <p className="activity-action-result">{output}</p>
          ) : (
            <ActivityDisclosure
              storageKey={stateKey + ":output"}
              className="activity-disclosure activity-output-details"
              label={tr(outputLabel)}
              revealRequest={
                !action.command || revealSourceOutput
                  ? sourceRequest
                  : undefined
              }
            >
              {(open) =>
                open && (
                  <div className="activity-output-body">
                    <div className="activity-output-toolbar">
                      <button
                        type="button"
                        className="collaboration-link activity-link"
                        onClick={() => void copy()}
                      >
                        <DesignIcon name="copy" />
                        <span>{copied ? tr("已复制") : tr("复制")}</span>
                      </button>
                    </div>
                    <pre
                      className="activity-output"
                      tabIndex={0}
                      aria-label={outputLabel + tr("，只读")}
                    >
                      {output}
                    </pre>
                    {truncated && onRead && (
                      <button
                        type="button"
                        className="collaboration-link activity-link"
                        disabled={reading}
                        onClick={() => void read()}
                      >
                        <span>
                          {reading ? tr("正在读取…") : tr("读取完整输出")}
                        </span>
                      </button>
                    )}
                  </div>
                )
              }
            </ActivityDisclosure>
          ))}
        {action.raw !== null && (
          <ActivityDisclosure
            storageKey={stateKey + ":raw"}
            className="activity-disclosure activity-raw-details"
            label={tr("原始数据")}
          >
            {(open) =>
              open && (
                <pre
                  className="activity-output"
                  tabIndex={0}
                  aria-label={tr("原始事件数据，只读")}
                >
                  {activityRawText(action.raw)}
                </pre>
              )
            }
          </ActivityDisclosure>
        )}
        {error && (
          <ErrorNotice
            error={error}
            className="activity-question-error"
            role="alert"
          />
        )}
      </div>
    </div>
  );
}

export function ConversationActivity({
  conversationId,
  groupId,
  items,
  fullOutputs,
  status,
  awaitingApproval = false,
  onRead,
  onPreviewDiff,
  onPreviewFile,
  onPreviewWeb,
  onServiceState,
  servicesByItem,
  sourceTarget,
  readOnly = false,
  native = false,
  origin,
}: {
  native?: boolean;
  origin?: string;
  conversationId: string;
  groupId: string;
  items: readonly WorkItem[];
  fullOutputs?: Record<string, WorkItem>;
  status?: string;
  awaitingApproval?: boolean;
  onRead?: (item: WorkItem) => Promise<void> | void;
  onPreviewDiff?: (file: ActivityFile, item: WorkItem) => void;
  onPreviewFile?: (file: ActivityFile, item: WorkItem) => void;
  onPreviewWeb?: (service: ActivityService, item: WorkItem) => void;
  onServiceState?: (
    service: PreviewService,
    state: "running" | "stopped",
    item: WorkItem,
  ) => Promise<void> | void;
  servicesByItem?: Readonly<Record<string, readonly PreviewService[]>>;
  sourceTarget?: SourceLocation | null;
  readOnly?: boolean;
}) {
  const tr = useT();
  const [, refreshProgress] = useState(0);
  const now = Date.now();
  const revealAt = (item: WorkItem) =>
    status === "running" &&
    item.type === "contextCompaction" &&
    item.status === "inProgress"
      ? Date.parse(item.createdAt) + compactionNoticeDelayMs
      : 0;
  const nextRevealAt = items.reduce((earliest, item) => {
    const at = revealAt(item);
    return at > now ? Math.min(earliest, at) : earliest;
  }, Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextRevealAt)) return;
    const timer = setTimeout(
      () => refreshProgress((value) => value + 1),
      Math.max(0, nextRevealAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [nextRevealAt]);
  const located =
    sourceTarget?.type === "item" &&
    items.some(
      (item) =>
        item.runId === sourceTarget.runId && item.id === sourceTarget.id,
    )
      ? sourceTarget
      : undefined;
  function renderRow(action: ActivityAction) {
    const source =
      located?.runId === action.item.runId && located.id === action.item.id
        ? located
        : undefined;
    return (
      <ActivityRow
        key={action.item.runId + "/" + action.item.id}
        conversationId={conversationId}
        groupId={groupId}
        action={action}
        fullOutput={fullOutputs?.[action.item.runId + "/" + action.item.id]}
        onRead={onRead}
        onPreviewDiff={onPreviewDiff}
        onPreviewFile={onPreviewFile}
        onPreviewWeb={onPreviewWeb}
        onServiceState={onServiceState}
        services={servicesByItem?.[action.item.runId + "/" + action.item.id]}
        readOnly={readOnly}
        ownerStatus={status}
        sourceRequest={source?.requestId}
        revealSourceOutput={source?.revealOutput}
      />
    );
  }
  if (native)
    return (
      <NativeCollaboration
        conversationId={conversationId}
        groupId={groupId}
        items={items}
        status={status}
        origin={origin}
        fullOutputs={fullOutputs}
        onRead={onRead}
        sourceTarget={sourceTarget}
        renderRecord={(item) => renderRow(activityAction(item, status, tr))}
      />
    );
  const visibleItems = items.filter((item) => !(revealAt(item) > now));
  const allActions = distinctBrowserActivities(visibleItems).map((item) =>
    activityAction(item, status, tr),
  );
  const records = allActions.filter(isProjectRecord);
  const actions = allActions.filter((action) => !isProjectRecord(action));
  const actionRunning =
    status === "running" &&
    actions.some((action) => action.status === "inProgress");
  if (!allActions.length) return null;
  return (
    <section
      className="conversation-activity-message"
      data-activity-id={groupId}
      data-status={status}
    >
      <ActivityDisclosure
        storageKey={JSON.stringify([conversationId, "group", groupId])}
        className="conversation-activity"
        revealRequest={located?.requestId}
        label={
          actions.length
            ? activityGroupLabel(actions, status, awaitingApproval, tr)
            : tr("项目记录 · {0} 项", records.length)
        }
        spinner={actionRunning}
        expandedLabel={
          actionRunning
            ? tr("执行中 · ") + activityCountLabel(actions.length, tr)
            : undefined
        }
      >
        {() => (
          <div className="activity-body">
            {actions.map(renderRow)}
            {!!records.length &&
              (actions.length ? (
                <ActivityDisclosure
                  storageKey={JSON.stringify([
                    conversationId,
                    "project-records",
                    groupId,
                  ])}
                  className="activity-disclosure activity-project-records"
                  label={tr("项目记录 · {0} 项", records.length)}
                  revealRequest={
                    records.some(
                      (action) =>
                        action.item.id === located?.id &&
                        action.item.runId === located.runId,
                    )
                      ? located?.requestId
                      : undefined
                  }
                >
                  {() => records.map(renderRow)}
                </ActivityDisclosure>
              ) : (
                records.map(renderRow)
              ))}
          </div>
        )}
      </ActivityDisclosure>
    </section>
  );
}

export function UserQuestionHistory({
  question,
  onAnswer,
}: {
  question: QuestionView;
  onAnswer?: () => void;
}) {
  const tr = useT();
  if (question.status === "cancelled") return null;
  return (
    <div className="activity-question-history" data-question-key={question.id}>
      {question.status === "sent" ? (
        <>
          <DesignIcon name="check" />
          <span>
            {question.answer?.delivery === "queued"
              ? tr("已收到，等待接入")
              : tr("已发送")}
          </span>
        </>
      ) : (
        <>
          <span>
            {question.mode === "blocking"
              ? tr("等待回答后继续")
              : tr("待回答 · 可以稍后回复")}
          </span>
          {onAnswer && (
            <button
              type="button"
              className="collaboration-link activity-link"
              onClick={onAnswer}
            >
              <DesignIcon name="message" />
              <span>{tr("回答问题")}</span>
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function UserQuestionPanel({
  question,
  disabled = false,
  onAnswer,
  onOpenChange,
  defaultOpen,
}: {
  question: QuestionView;
  disabled?: boolean;
  onAnswer: (text: string) => Promise<boolean>;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
}) {
  const tr = useT();
  const key = JSON.stringify(["question", question.id]);
  const [open, setOpen] = useState(
    () => disclosures.get(key) ?? defaultOpen ?? question.mode === "blocking",
  );
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const sendingLock = useRef(false);
  const identity = useRef(question.id);
  identity.current = question.id;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setOpen(
      disclosures.get(key) ?? defaultOpen ?? question.mode === "blocking",
    );
    setSending(false);
    setSent(false);
    setFailed(false);
    setError("");
    setSelected("");
    sendingLock.current = false;
  }, [key]);
  useEffect(() => {
    if (defaultOpen === undefined) return;
    disclosures.set(key, defaultOpen);
    setOpen(defaultOpen);
  }, [key, defaultOpen]);
  async function send(text: string) {
    if (disabled || question.status !== "open" || sendingLock.current || sent)
      return;
    sendingLock.current = true;
    setSelected(text);
    setSending(true);
    setFailed(false);
    setError("");
    const questionId = question.id;
    try {
      const accepted = await onAnswer(text);
      if (!mounted.current || identity.current !== questionId) return;
      if (accepted) {
        setSent(true);
        onOpenChange?.(false);
      } else {
        setFailed(true);
        setError("回答未发送，请重试。");
      }
    } catch (cause) {
      if (!mounted.current || identity.current !== questionId) return;
      setFailed(true);
      setError(cause instanceof Error ? cause.message : "回答未发送，请重试。");
    } finally {
      if (mounted.current && identity.current === questionId) {
        setSending(false);
        sendingLock.current = false;
      }
    }
  }
  if (question.status !== "open" || sent) return null;
  const modeLabel = sending
    ? "正在发送"
    : failed
      ? "发送失败"
      : question.mode === "blocking"
        ? "回答后继续"
        : "待回答";
  return (
    <details
      className="activity-question"
      data-question-key={question.id}
      data-mode={question.mode}
      data-status={sending ? "sending" : failed ? "failed" : "open"}
      tabIndex={-1}
      open={open}
      onToggle={(event) => {
        disclosures.set(key, event.currentTarget.open);
        setOpen(event.currentTarget.open);
      }}
    >
      <summary
        onClick={(event) => {
          event.preventDefault();
          const next = !open;
          disclosures.set(key, next);
          setOpen(next);
          onOpenChange?.(next && !sending && !failed);
        }}
      >
        <DesignIcon name="message" />
        <span className="activity-question-title" title={question.title}>
          {question.title}
        </span>
        <span className="activity-question-mode">{tr(modeLabel)}</span>
        <DesignIcon name="chevron-down" />
      </summary>
      <div className="activity-question-body">
        {!!question.options.length && (
          <fieldset className="activity-question-options">
            <legend className="sr-only">{question.title}</legend>
            {question.options.map((option) => (
              <button
                type="button"
                key={option.label}
                className="activity-question-option"
                data-selected={selected === option.label}
                disabled={disabled || sending || failed}
                onClick={() => void send(option.label)}
              >
                <span>
                  {option.label}
                  {option.recommended ? tr("（推荐）") : ""}
                  {option.description ? "：" + option.description : ""}
                </span>
                <DesignIcon name="arrow-up" />
              </button>
            ))}
          </fieldset>
        )}
        {error && (
          <ErrorNotice
            error={error}
            className="activity-question-error"
            role="alert"
          />
        )}
        <div className="activity-question-footer">
          <span>
            {sending
              ? tr("回答正在发送。")
              : failed
                ? tr("重新发送会使用刚才的回答。")
                : question.options.length
                  ? tr("点击选项直接发送，也可以输入回答。")
                  : tr("在输入框中回答。")}
          </span>
          {failed && (
            <button
              type="button"
              className="collaboration-link activity-link"
              disabled={disabled || sending}
              onClick={() => void send(selected)}
            >
              <DesignIcon name="refresh" />
              <span>{tr("重新发送")}</span>
            </button>
          )}
        </div>
      </div>
    </details>
  );
}
