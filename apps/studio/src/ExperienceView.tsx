import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type {
  ExperienceEvidence,
  ExperienceFinding,
  OpportunityRequest,
  Project,
  ProjectOutlineView,
  RunView,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";
import { findingFeatures } from "./product-improvement-bindings.ts";
import { ActivityDisclosure } from "./ConversationActivity.tsx";
import { ExperienceProgress } from "./ExperienceProgress.tsx";
import { experienceProgressRows } from "./experience-progress.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import {
  experienceCanAct,
  experienceSummary,
  experienceContinueLabel,
  experienceRecommendedFindings,
  experienceFailedFindings,
  type ExperienceBinding,
} from "./experience-bindings.ts";
import {
  emptyExperienceSelection,
  experienceSelectionDrafts,
} from "./experience-selection.ts";

export type ExperienceMode = "confirm" | "automatic";

/** Same lightweight artifact entry and explicit one-work scope as the approved
 * workbench. Merely opening the mode menu never grants repair permission. */
export function ExperienceEntry({
  disabled,
  readOnly,
  onStart,
}: {
  disabled: boolean;
  readOnly: boolean;
  onStart: (mode: ExperienceMode) => Promise<void>;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null),
    lock = useRef(false),
    mounted = useRef(true);
  const id = useId();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (disabled || readOnly) setOpen(false);
  }, [disabled, readOnly]);
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const bounds = trigger.current?.getBoundingClientRect();
      if (!bounds) return;
      const height = menu.current?.getBoundingClientRect().height ?? 120;
      setPosition({
        left: Math.min(
          Math.max(12, bounds.left),
          Math.max(12, innerWidth - 290),
        ),
        top:
          bounds.bottom + height + 12 <= innerHeight
            ? bounds.bottom + 5
            : Math.max(12, bounds.top - height - 5),
      });
    };
    update();
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false);
    };
    const focusOutside = (event: FocusEvent) => {
      if (
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", focusOutside);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", focusOutside);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);
  async function start(mode: ExperienceMode) {
    if (lock.current || disabled || readOnly) return;
    lock.current = true;
    setPending(true);
    setOpen(false);
    setError("");
    try {
      await onStart(mode);
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error ? cause.message : "体验未能发起，请重试。",
        );
    } finally {
      lock.current = false;
      if (mounted.current) setPending(false);
    }
  }
  function keys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => {
        const buttons = [
          ...(menu.current?.querySelectorAll<HTMLButtonElement>(
            '[role="menuitem"]',
          ) ?? []),
        ];
        const selected = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : selected < 0
                ? event.key === "ArrowUp"
                  ? buttons.length - 1
                  : 0
                : (selected +
                    (event.key === "ArrowUp" ? -1 : 1) +
                    buttons.length) %
                  buttons.length;
        buttons[next]?.focus({ preventScroll: true });
      });
    }
  }
  if (readOnly) return null;
  return (
    <>
      <div className="experience-entry">
        <button
          type="button"
          className="collaboration-link experience-link"
          disabled={disabled || pending}
          onClick={() => void start("confirm")}
        >
          <DesignIcon name="sparkles" />
          <span>{pending ? tr("正在发起体验…") : tr("体验并检查")}</span>
        </button>
        <div className="experience-mode-menu" onKeyDown={keys}>
          <button
            type="button"
            className="ui-icon-button"
            ref={trigger}
            disabled={disabled || pending}
            data-tooltip={tr("体验方式")}
            aria-label={tr("体验方式")}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen((value) => !value)}
          >
            <DesignIcon name="chevron-down" />
          </button>
        </div>
      </div>
      {open &&
        createPortal(
          <div className="experience-mode-menu" onKeyDown={keys}>
            <div
              ref={menu}
              id={id}
              role="menu"
              aria-label={tr("体验方式")}
              className="ui-popup"
              style={{
                position: "fixed",
                top: position.top,
                left: position.left,
              }}
            >
              <button
                type="button"
                role="menuitem"
                className="ui-popup-item"
                onClick={() => void start("confirm")}
              >
                <DesignIcon name="message" />
                <span>{tr("先确认再修改")}</span>
                <small>{tr("体验后由你决定处理哪些问题。")}</small>
              </button>
              <button
                type="button"
                role="menuitem"
                className="ui-popup-item"
                onClick={() => void start("automatic")}
              >
                <DesignIcon name="sparkles" />
                <span>{tr("自动修复并复验")}</span>
                <small>{tr("仅本次范围，范围外建议留待确认。")}</small>
              </button>
            </div>
          </div>,
          document.body,
        )}
      {error && (
        <ErrorNotice
          error={error}
          className="activity-action-result"
          role="alert"
        />
      )}
    </>
  );
}

function Finding({
  finding,
  identity,
  compact,
  onSource,
  onRequest,
  highlighted,
  application,
  selection,
  features,
  onFeature,
  onDiscuss,
  onProposal,
  after,
}: {
  finding: ExperienceFinding;
  identity: string;
  compact: boolean;
  onSource: (source: ExperienceEvidence) => void;
  onRequest?: (source: OpportunityRequest) => void;
  highlighted?: boolean;
  application?: boolean;
  features: { id: string; title: string }[];
  onFeature?: (id: string, trigger: HTMLElement) => void;
  onDiscuss?: () => void;
  onProposal?: (action: "accept" | "defer") => void;
  disabled?: boolean;
  after?: ReactNode;
  selection?: {
    checked: boolean;
    disabled: boolean;
    onChange: (checked: boolean) => void;
  };
}) {
  const tr = useT();
  const Heading = selection ? "label" : "div";
  const opportunity = finding.opportunity;
  const state =
    finding.verification?.status === "failed"
      ? "复验未通过"
      : {
          open: finding.regressed ? "再次出现" : "已复现",
          candidate:
            opportunity?.kind === "capability"
              ? application
                ? "新功能机会"
                : "新机会"
              : opportunity?.kind === "workflow"
                ? "流程改进"
                : "改进建议",
          repairing: finding.kind === "inferred" ? "实施中" : "修复中",
          resolved: "复验通过",
          deferred: finding.decision?.kind === "deferred" ? "已暂缓" : "待处理",
        }[finding.status];
  return (
    <section
      id={`experience-finding-${identity}-${finding.id}`}
      className="experience-finding"
      data-reading-anchor=""
      data-finding-id={finding.id}
      data-state={finding.status}
      data-kind={finding.kind === "inferred" ? "suggestion" : "issue"}
      data-highlighted={highlighted || undefined}
      data-verification={finding.verification?.status}
    >
      <Heading className="experience-finding-heading">
        {selection ? (
          <input
            type="checkbox"
            className="experience-finding-select"
            aria-label={tr("选择处理“{0}”", finding.title)}
            checked={selection.checked}
            disabled={selection.disabled}
            onChange={(event) =>
              selection.onChange(event.currentTarget.checked)
            }
          />
        ) : (
          <DesignIcon
            name={
              finding.status === "resolved"
                ? "check-circle"
                : finding.kind === "inferred"
                  ? "sparkles"
                  : "alert-circle"
            }
          />
        )}
        <strong>{finding.title}</strong>
        <span className="experience-finding-state">{tr(state)}</span>
      </Heading>
      {!compact && finding.description && (
        <p className="experience-finding-impact">{finding.description}</p>
      )}
      {highlighted && opportunity && (
        <p className="experience-finding-impact">{opportunity.benefit}</p>
      )}
      {!compact && finding.kind === "inferred" && (
        <p className="experience-finding-plan">{tr("需另行确认")}</p>
      )}
      {!!features.length && onFeature && (
        <div className="experience-related-functions">
          <span>{tr("相关功能")}</span>
          {features.map((feature) => (
            <button
              key={feature.id}
              type="button"
              className="collaboration-link experience-link"
              data-experience-feature={feature.id}
              onClick={(event) => onFeature(feature.id, event.currentTarget)}
            >
              <DesignIcon name="list" />
              <span>{feature.title}</span>
            </button>
          ))}
        </div>
      )}
      {finding.kind === "inferred" &&
        finding.status !== "resolved" &&
        (onProposal || onDiscuss || finding.decision?.kind === "deferred") && (
          <div className="discovery-proposal-actions">
            {finding.decision?.kind === "deferred" ? (
              <span className="evolution-decision-label">
                {tr("已决定先不做")}
              </span>
            ) : (
              <>
                {onProposal && (
                  <button
                    type="button"
                    className="ui-button ui-button--primary ui-button--small"
                    onClick={() => onProposal("accept")}
                  >
                    <DesignIcon name="check" />
                    <span>{tr(opportunity ? "实施并复验" : "采纳建议")}</span>
                  </button>
                )}
                {onDiscuss && (
                  <button
                    type="button"
                    className="collaboration-link experience-link"
                    onClick={onDiscuss}
                  >
                    <DesignIcon name="message" />
                    <span>{tr("讨论建议")}</span>
                  </button>
                )}
                {onProposal && (
                  <button
                    type="button"
                    className="collaboration-link experience-link"
                    onClick={() => onProposal("defer")}
                  >
                    {tr("暂时不做")}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      <ActivityDisclosure
        storageKey={`${identity}:finding:${finding.id}`}
        className="experience-details"
        label={
          finding.kind === "inferred" ? tr("查看建议依据") : tr("查看复现依据")
        }
      >
        {() => (
          <div className="experience-evidence">
            {opportunity && (
              <>
                <p>
                  <span className="experience-evidence-label">
                    {tr("使用目标")}
                  </span>
                  <span>{opportunity.goal}</span>
                </p>
                <p>
                  <span className="experience-evidence-label">
                    {tr("现有做法")}
                  </span>
                  <span>{opportunity.existingApproach}</span>
                </p>
                {!highlighted && (
                  <p>
                    <span className="experience-evidence-label">
                      {tr("预期收益")}
                    </span>
                    <span>{opportunity.benefit}</span>
                  </p>
                )}
                <p>
                  <span className="experience-evidence-label">
                    {tr("如何验证")}
                  </span>
                  <span>{opportunity.validation}</span>
                </p>
                {opportunity.requests?.map((request) => (
                  <div key={request.inputId}>
                    <p>
                      <span className="experience-evidence-label">
                        {tr("用户原话")}
                      </span>
                      <span>{request.quote}</span>
                    </p>
                    {onRequest && (
                      <button
                        type="button"
                        className="collaboration-link experience-link"
                        onClick={() => onRequest(request)}
                      >
                        <DesignIcon name="link" />
                        <span>{tr("查看原消息")}</span>
                      </button>
                    )}
                  </div>
                ))}
              </>
            )}
            {!!finding.steps.length && (
              <ol>
                {finding.steps.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
            )}
            {finding.expected && (
              <p>
                <span className="experience-evidence-label">{tr("预期")}</span>
                <span>{finding.expected}</span>
              </p>
            )}
            {finding.actual && (
              <p>
                <span className="experience-evidence-label">{tr("实际")}</span>
                <span>{finding.actual}</span>
              </p>
            )}
            {finding.verification && (
              <p>
                <span className="experience-evidence-label">{tr("复验")}</span>
                <span>{finding.verification.detail}</span>
              </p>
            )}
            {finding.evidence.map((source, index) => (
              <div key={`${source.runId}/${source.itemId}/${index}`}>
                {source.quote && (
                  <p>
                    <span className="experience-evidence-label">
                      {tr("记录")}
                    </span>
                    <span>{source.quote}</span>
                  </p>
                )}
                <button
                  type="button"
                  className="collaboration-link experience-link"
                  onClick={() => onSource(source)}
                >
                  <DesignIcon name="link" />
                  <span>{source.label || tr("查看原始记录")}</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </ActivityDisclosure>
      {after}
    </section>
  );
}

export function ExperienceView({
  binding,
  busy,
  readOnly,
  running,
  onChoose,
  onContinue,
  onStop,
  onSource,
  onRequest,
  onOpen,
  onExperience,
  messageText = "",
  openLabel,
  openDisabled = false,
  openReason,
  project,
  outline,
  onFeature,
  onDiscussFinding,
  onProposal,
  owner,
  items,
}: {
  binding: ExperienceBinding;
  busy: boolean;
  readOnly: boolean;
  running: boolean;
  onChoose: (
    choice: "recommended" | "later",
    findingIds: string[],
  ) => Promise<void>;
  onContinue: () => Promise<void>;
  onStop: () => Promise<void>;
  onSource: (source: ExperienceEvidence) => void;
  onRequest?: (source: OpportunityRequest) => void;
  onOpen?: () => Promise<void>;
  onExperience?: (mode: ExperienceMode) => Promise<void>;
  messageText?: string;
  openLabel?: string;
  openDisabled?: boolean;
  openReason?: string;
  project?: Project;
  outline?: ProjectOutlineView;
  onFeature?: (id: string, trigger: HTMLElement) => void;
  onDiscussFinding?: (id: string) => void;
  onProposal?: (id: string, action: "accept" | "defer") => Promise<void>;
  owner?: RunView;
  items?: readonly WorkItem[];
}) {
  const tr = useT();
  const { state } = binding;
  const actionable = experienceCanAct(binding, readOnly);
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false);
  async function act(callback: () => Promise<void>, read = false) {
    if (lock.current || busy || (!read && !actionable)) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      await callback();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "操作未能完成，请重试。",
      );
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  const compact = state.status === "completed";
  const observedIds = state.observedFindingIds;
  const relatedFindings =
    owner?.evolution?.kind === "cycle"
      ? state.findings.filter((finding) =>
          observedIds
            ? observedIds.includes(finding.id)
            : finding.originRunIds.includes(binding.runId),
        )
      : state.findings;
  const findings =
    state.status === "failed" && state.phase === "verify"
      ? experienceFailedFindings(state)
      : relatedFindings;
  const optionalSuggestion = (finding: ExperienceFinding) =>
    owner?.evolution?.kind === "cycle" &&
    finding.kind === "inferred" &&
    ["candidate", "deferred"].includes(finding.status);
  const highlight =
    binding.current && ["completed", "deferred"].includes(state.status)
      ? findings.find(
          (f) =>
            f.id === state.recommendedOpportunityId && f.status === "candidate",
        )
      : undefined;
  const optionalSuggestions = findings.filter(
    (f) => f.id !== highlight?.id && optionalSuggestion(f),
  );
  const primaryFindings = findings.filter(
    (finding) => !optionalSuggestion(finding),
  );
  const showFindings = ["review", "completed", "deferred", "failed"].includes(
    state.status,
  );
  const recommended = experienceRecommendedFindings(state, binding.runId);
  const availableIds = recommended.map((finding) => finding.id);
  const canSelect = actionable && state.status === "review";
  const selectionIdentity = {
    conversationId: binding.conversationId,
    runId: binding.runId,
    messageId: state.messageId ?? binding.messageId ?? binding.key,
    revision: state.revision,
  };
  const review = useSyncExternalStore(
    (listener) =>
      canSelect
        ? experienceSelectionDrafts.subscribe(
            selectionIdentity,
            availableIds,
            listener,
          )
        : () => {},
    () =>
      canSelect
        ? experienceSelectionDrafts.snapshot(selectionIdentity, availableIds)
        : emptyExperienceSelection,
    () =>
      canSelect
        ? experienceSelectionDrafts.snapshot(selectionIdentity, availableIds)
        : emptyExperienceSelection,
  );
  const reviewDisabled = busy || pending || review.pending || review.submitted;
  const proposalCanAct = (finding: ExperienceFinding) => {
    const saved = project?.experience?.findings.find(
      (entry) => entry.id === finding.id,
    );
    return (
      actionable &&
      !reviewDisabled &&
      (state.status === "completed" ||
        (state.status === "deferred" && owner?.evolution?.kind === "cycle") ||
        (state.status === "review" && !recommended.length)) &&
      (observedIds
        ? observedIds.includes(finding.id)
        : finding.originRunIds.includes(binding.runId)) &&
      finding.kind === "inferred" &&
      finding.status === "candidate" &&
      !project?.evolution?.deferredIds.includes(finding.id) &&
      (!saved ||
        (saved.updatedAt === finding.updatedAt &&
          saved.status === finding.status &&
          saved.originRunIds.at(-1) === finding.originRunIds.at(-1)))
    );
  };
  async function choose(choice: "recommended" | "later") {
    if (!canSelect || busy || pending) return;
    await experienceSelectionDrafts.submit(
      selectionIdentity,
      availableIds,
      choice,
      onChoose,
    );
  }
  const summary = experienceSummary(state.summary, messageText);
  const showInquiry =
    !!state.inquiry &&
    (state.phase === "discover" ||
      (state.phase === "verify" && state.status === "completed"));
  // A checkpoint without a result or actual activity contributes no UI. Keep
  // current controls and every historical result/operation; never rewrite data.
  if (
    !binding.current &&
    !summary &&
    !showInquiry &&
    !(showFindings && findings.length) &&
    !("failure" in state && state.failure) &&
    !(onOpen && ["completed", "failed", "deferred"].includes(state.status)) &&
    !experienceProgressRows(
      binding,
      owner ?? { id: binding.runId, status: "completed" },
      items ?? [],
    ).length
  )
    return null;
  const renderFinding = (finding: ExperienceFinding) => (
    <Finding
      key={finding.id}
      finding={finding}
      identity={binding.key}
      compact={compact}
      highlighted={finding.id === highlight?.id}
      application={
        !owner?.experience?.intent &&
        !["file", "folder"].includes(owner?.experience?.targetKind ?? "")
      }
      features={findingFeatures(finding, project, outline)}
      onFeature={onFeature}
      onDiscuss={
        actionable &&
        onDiscussFinding &&
        !project?.evolution?.deferredIds.includes(finding.id)
          ? () => onDiscussFinding(finding.id)
          : undefined
      }
      selection={
        canSelect && availableIds.includes(finding.id)
          ? {
              checked: review.selectedIds.includes(finding.id),
              disabled: reviewDisabled,
              onChange: (checked) =>
                experienceSelectionDrafts.toggle(
                  selectionIdentity,
                  availableIds,
                  finding.id,
                  checked,
                ),
            }
          : undefined
      }
      onSource={onSource}
      onRequest={onRequest}
      onProposal={
        onProposal && proposalCanAct(finding)
          ? (action) => void act(() => onProposal(finding.id, action))
          : undefined
      }
    />
  );
  return (
    <section
      className="product-experience"
      data-experience-run={binding.runId}
      data-experience-status={state.status}
      data-experience-phase={state.phase}
    >
      {summary && <p className="experience-summary">{summary}</p>}
      {showInquiry && (
        <>
          {state.phase === "discover" &&
            !["completed", "deferred"].includes(state.status) && (
              <p className="discovery-question">
                {tr("本轮调查：")}
                {state.inquiry!.question}
              </p>
            )}
          <ActivityDisclosure
            storageKey={`${binding.key}:inquiry`}
            label={tr("依据与采用的方法")}
            className="experience-details discovery-methods"
          >
            {() => (
              <>
                {(state.phase !== "discover" ||
                  ["completed", "deferred"].includes(state.status)) && (
                  <p className="discovery-question">
                    {tr("调查问题：")}
                    {state.inquiry!.question}
                  </p>
                )}
                <ul>
                  {state.inquiry!.sources.map((source, index) => (
                    <li key={index}>
                      {source.label}：{source.detail}
                    </li>
                  ))}
                </ul>
                {state.inquiry!.capabilities.map((capability) => (
                  <div className="capability-detail-links" key={capability.id}>
                    <span>
                      {capability.name} · {tr(capability.status)}
                    </span>
                  </div>
                ))}
              </>
            )}
          </ActivityDisclosure>
        </>
      )}
      {binding.current && running && (
        <div className="activity-working" role="status">
          <span className="ui-spinner" aria-hidden="true" />
          <span>
            {
              {
                discover: state.intent
                  ? tr("正在调查项目与改进方向")
                  : tr("正在检查成果与使用流程"),
                repair: tr("正在处理已确认的问题"),
                verify: tr("正在复验改进结果"),
              }[state.phase]
            }
          </span>
        </div>
      )}
      {canSelect &&
        owner?.evolution?.kind === "cycle" &&
        !!recommended.length && (
          <p className="experience-scope">
            {tr(
              "已复现 {0} 项问题，选好这次要修复的范围后再开始。",
              recommended.length,
            )}
          </p>
        )}
      {showFindings && !!primaryFindings.length && (
        <div
          className="experience-findings"
          role={canSelect ? "group" : undefined}
          aria-label={canSelect ? tr("选择本次处理的问题") : undefined}
        >
          {primaryFindings.map(renderFinding)}
        </div>
      )}
      <ExperienceProgress
        binding={binding}
        owner={owner}
        items={items}
        readOnly={readOnly}
        onSource={onSource}
      />
      {"failure" in state &&
        state.failure &&
        ["failed", "paused"].includes(state.status) && (
          <div className="experience-unavailable">
            <DesignIcon name="alert-circle" />
            <ErrorNotice error={state.failure} role="status" />
          </div>
        )}
      {binding.current && binding.mode === "automatic" && !compact && (
        <p className="experience-scope">
          {tr("本次自动改进范围：")}
          {binding.scope}
        </p>
      )}
      {actionable && (
        <div className="experience-actions">
          {state.status === "review" &&
            (!!recommended.length ||
              !findings.some(
                (f) =>
                  f.kind === "inferred" &&
                  f.status === "candidate" &&
                  ("observedFindingIds" in state
                    ? state.observedFindingIds?.includes(f.id)
                    : f.originRunIds.includes(binding.runId)),
              )) && (
              <>
                <button
                  type="button"
                  className="ui-button ui-button--primary ui-button--small"
                  disabled={reviewDisabled || !review.selectedIds.length}
                  onClick={() => void choose("recommended")}
                >
                  <DesignIcon name="check" />
                  <span>
                    {review.selectedIds.length
                      ? tr("处理所选 {0} 项并复验", review.selectedIds.length)
                      : tr("选择要处理的问题")}
                  </span>
                </button>
                <button
                  type="button"
                  className="collaboration-link experience-link"
                  disabled={reviewDisabled}
                  onClick={() => void choose("later")}
                >
                  {tr("稍后处理")}
                </button>
              </>
            )}
          {["failed", "paused"].includes(state.status) && (
            <button
              type="button"
              className="collaboration-link experience-link"
              disabled={busy || pending}
              onClick={() => void act(onContinue)}
            >
              <DesignIcon
                name={state.status === "failed" ? "refresh" : "play"}
              />
              <span>
                {tr(
                  owner?.computerPause && state.status === "paused"
                    ? "继续操作"
                    : experienceContinueLabel(state),
                )}
              </span>
            </button>
          )}
          {running && (
            <button
              type="button"
              className="collaboration-link experience-link"
              disabled={busy || pending}
              onClick={() => void act(onStop)}
            >
              <DesignIcon name="pause" />
              <span>{tr("暂停")}</span>
            </button>
          )}
        </div>
      )}
      {highlight && renderFinding(highlight)}
      {showFindings && !!optionalSuggestions.length && (
        <ActivityDisclosure
          storageKey={`${binding.key}:optional-suggestions`}
          label={tr("可选建议 · {0} 项", optionalSuggestions.length)}
          className="experience-details evolution-suggestions"
        >
          {() => (
            <div className="experience-findings">
              {optionalSuggestions.map(renderFinding)}
            </div>
          )}
        </ActivityDisclosure>
      )}
      {onOpen && ["completed", "failed", "deferred"].includes(state.status) && (
        <div className="experience-actions">
          <button
            type="button"
            className="collaboration-link experience-link"
            disabled={busy || pending || openDisabled}
            title={tr(openReason)}
            onClick={() => {
              if (!openDisabled) void act(onOpen, true);
            }}
          >
            <DesignIcon name="eye" />
            <span>
              {tr(
                openLabel ??
                  (state.status === "completed" && state.phase === "verify"
                    ? "打开改进后应用"
                    : state.status === "failed"
                      ? "查看当前应用"
                      : "打开应用"),
              )}
            </span>
          </button>
        </div>
      )}
      {binding.current &&
        ["completed", "deferred"].includes(state.status) &&
        onExperience && (
          <ExperienceEntry
            readOnly={readOnly}
            disabled={busy || pending}
            onStart={onExperience}
          />
        )}
      {(error || review.error) && (
        <ErrorNotice
          error={error || review.error}
          className="activity-action-result"
          role="alert"
        />
      )}
    </section>
  );
}
