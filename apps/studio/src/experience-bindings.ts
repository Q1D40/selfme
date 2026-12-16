import type {
  RunView,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";
import { experienceCurrentFailedChecks } from "../../../packages/contracts/src/product-experience.ts";
import type { DeliveryArtifact } from "./delivery-bindings.ts";

export type ExperienceState = NonNullable<RunView["experience"]>;
export type ExperienceCheckpoint = ExperienceState["history"][number];
export interface ExperienceBinding {
  conversationId: string;
  runId: string;
  key: string;
  messageId: string | null;
  current: boolean;
  state: ExperienceState | ExperienceCheckpoint;
  mode: ExperienceState["mode"];
  scope: string;
  title: string;
}

/** Use recorded phase receipts rather than pinning the latest ledger state to
 * every reply. Historical findings and choices keep their original revision. */
export function experienceBindings(
  owner: RunView,
  items: readonly WorkItem[],
): ExperienceBinding[] {
  const state = owner.experience;
  if (!state) return [];
  const messages = items.filter(
    (item) =>
      item.runId === owner.id &&
      item.type === "agentMessage" &&
      item.text.trim(),
  );
  const messageFor = (
    messageId: string | null | undefined,
    turnId: string | null | undefined,
  ) => {
    if (messageId)
      return messages.some((item) => item.id === messageId) ? messageId : null;
    return turnId
      ? (messages
          .filter((item) => item.turnId === turnId)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .at(-1)?.id ?? null)
      : null;
  };
  const bindings: ExperienceBinding[] = state.history
    .filter(
      (record) =>
        record.revision !== state.revision ||
        record.phase !== state.phase ||
        record.status !== state.status,
    )
    .map((record) => ({
      conversationId: owner.conversationId ?? owner.id,
      runId: owner.id,
      key: `${owner.id}:${record.id}`,
      messageId: messageFor(record.messageId, record.turnId),
      current: false,
      state: record,
      mode: record.mode ?? state.mode,
      scope: state.scope,
      title: state.title,
    }));
  const current: ExperienceBinding = {
    conversationId: owner.conversationId ?? owner.id,
    runId: owner.id,
    key: `${owner.id}:current:${state.revision}`,
    messageId: messageFor(state.messageId, state.turnId),
    current: true,
    state,
    mode: state.mode,
    scope: state.scope,
    title: state.title,
  };
  // A selection may share its phase's last public reply. Preserve the receipt
  // in state, but show one phase summary at that location, not duplicate blocks.
  return [
    ...bindings.filter(
      (record) => !record.messageId || record.messageId !== current.messageId,
    ),
    current,
  ];
}

export function experienceCanAct(
  binding: ExperienceBinding,
  readOnly: boolean,
): boolean {
  return binding.current && !readOnly;
}

export function experienceSummary(summary: string, message = ""): string {
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
  // Older paused checkpoints retain this startup instruction, not a result.
  if (
    normalize(summary) === "先实际体验现有成果，再整理有依据的问题与改进建议。"
  )
    return "";
  return normalize(summary) === normalize(message) ? "" : summary;
}

type ExperienceActionState = Pick<
  ExperienceState,
  "status" | "phase" | "findings" | "checks" | "turnId"
> & {
  selectedFindingIds?: readonly string[];
  observedFindingIds?: readonly string[];
};

export function experienceRecommendedFindings(
  state: ExperienceActionState,
  runId: string,
) {
  return state.findings.filter(
    (finding) =>
      finding.kind === "reproduced" &&
      finding.status === "open" &&
      (state.observedFindingIds !== undefined
        ? state.observedFindingIds.includes(finding.id)
        : finding.originRunIds.includes(runId)),
  );
}

export function experienceFailedFindings(
  state: ExperienceState | ExperienceCheckpoint,
) {
  const selected =
    "selectedFindingIds" in state
      ? state.selectedFindingIds
      : state.checks
          .filter((check) => check.status === "failed")
          .flatMap((check) => (check.findingId ? [check.findingId] : []));
  const failed = new Set(
    experienceCurrentFailedChecks(state, selected).map(
      (check) => check.findingId,
    ),
  );
  return state.findings.filter((finding) => failed.has(finding.id));
}

/** Unknown verification outcomes authorize another read-only verification,
 * while a real failed check can return to the existing repair authorization. */
export function experienceContinueLabel(state: ExperienceActionState): string {
  if (state.status !== "failed") return "继续";
  if (state.phase === "discover") return "重新体验";
  if (state.phase === "repair") return "核对并继续";
  return experienceCurrentFailedChecks(state, state.selectedFindingIds ?? [])
    .length
    ? "继续修复并复验"
    : "继续复验";
}

/** Historical evidence can open already available content, but cannot acquire
 * a fresh server lifecycle just by following a result link. */
export function experiencePreviewAction(
  artifact: DeliveryArtifact,
  binding: ExperienceBinding,
  readOnly: boolean,
) {
  if (artifact.kind === "file" || artifact.kind === "folder")
    return {
      requiresStart: false,
      disabled: false,
      reason: undefined,
      label: artifact.kind === "file" ? "查看文件" : "打开文件夹",
    };
  const requiresStart = artifact.previewService
    ? artifact.previewService.state !== "running"
    : artifact.kind === "preview";
  const canManage = binding.current && !readOnly;
  return {
    requiresStart,
    disabled: requiresStart && !canManage,
    reason:
      requiresStart && !canManage ? "服务未运行，当前记录只读" : undefined,
    label:
      requiresStart && canManage
        ? artifact.previewService?.state === "failed"
          ? "重试打开"
          : "启动并打开"
        : binding.current &&
            binding.state.status === "completed" &&
            binding.state.phase === "verify"
          ? "打开改进后应用"
          : binding.state.status === "failed" || !binding.current
            ? "查看当前应用"
            : "打开应用",
  };
}
