/** Renderer-only review drafts. A checked item is never an authorization;
 * only the command that accepts the selected IDs can authorize core work. */
export interface ExperienceSelectionIdentity {
  conversationId: string;
  runId: string;
  messageId: string;
  revision: number;
}
export interface ExperienceSelectionSnapshot {
  readonly selectedIds: readonly string[];
  readonly pending: boolean;
  readonly submitted: boolean;
  readonly error: string;
}
type Draft = {
  snapshot: ExperienceSelectionSnapshot;
  allowed: string[];
  listeners: Set<() => void>;
};
export const emptyExperienceSelection: ExperienceSelectionSnapshot =
  Object.freeze({
    selectedIds: [],
    pending: false,
    submitted: false,
    error: "",
  });
const keyOf = (identity: ExperienceSelectionIdentity) =>
  JSON.stringify([
    identity.conversationId,
    identity.runId,
    identity.messageId,
    identity.revision,
  ]);

export class ExperienceSelectionDrafts {
  private drafts = new Map<string, Draft>();
  private record(
    identity: ExperienceSelectionIdentity,
    available: readonly string[],
  ): Draft {
    const key = keyOf(identity),
      allowed = [...new Set(available)];
    let draft = this.drafts.get(key);
    if (!draft) {
      draft = {
        allowed,
        snapshot: { ...emptyExperienceSelection, selectedIds: allowed },
        listeners: new Set(),
      };
      this.drafts.set(key, draft);
    } else if (JSON.stringify(draft.allowed) !== JSON.stringify(allowed)) {
      const selected = draft.snapshot.selectedIds;
      draft.allowed = allowed;
      draft.snapshot = {
        ...draft.snapshot,
        selectedIds: allowed.filter((id) => selected.includes(id)),
      };
    }
    return draft;
  }
  snapshot(
    identity: ExperienceSelectionIdentity,
    available: readonly string[],
  ): ExperienceSelectionSnapshot {
    return this.record(identity, available).snapshot;
  }
  subscribe(
    identity: ExperienceSelectionIdentity,
    available: readonly string[],
    listener: () => void,
  ) {
    const draft = this.record(identity, available);
    draft.listeners.add(listener);
    return () => {
      draft.listeners.delete(listener);
    };
  }
  private publish(draft: Draft, snapshot: ExperienceSelectionSnapshot) {
    draft.snapshot = snapshot;
    for (const listener of draft.listeners) listener();
  }
  toggle(
    identity: ExperienceSelectionIdentity,
    available: readonly string[],
    id: string,
    checked: boolean,
  ) {
    const draft = this.record(identity, available);
    if (
      draft.snapshot.pending ||
      draft.snapshot.submitted ||
      !draft.allowed.includes(id)
    )
      return;
    const selected = new Set(draft.snapshot.selectedIds);
    if (checked) selected.add(id);
    else selected.delete(id);
    this.publish(draft, {
      ...draft.snapshot,
      selectedIds: draft.allowed.filter((value) => selected.has(value)),
      error: "",
    });
  }
  begin(
    identity: ExperienceSelectionIdentity,
    available: readonly string[],
    choice: "recommended" | "later",
  ): string[] | null {
    const draft = this.record(identity, available);
    if (
      draft.snapshot.pending ||
      draft.snapshot.submitted ||
      (choice === "recommended" && !draft.snapshot.selectedIds.length)
    )
      return null;
    const ids = choice === "later" ? [] : [...draft.snapshot.selectedIds];
    this.publish(draft, { ...draft.snapshot, pending: true, error: "" });
    return ids;
  }
  settle(identity: ExperienceSelectionIdentity, error?: string) {
    const draft = this.drafts.get(keyOf(identity));
    if (!draft) return;
    this.publish(draft, {
      ...draft.snapshot,
      pending: false,
      submitted: !error,
      error: error ?? "",
    });
  }
  async submit(
    identity: ExperienceSelectionIdentity,
    available: readonly string[],
    choice: "recommended" | "later",
    accept: (choice: "recommended" | "later", ids: string[]) => Promise<void>,
  ): Promise<boolean> {
    const ids = this.begin(identity, available, choice);
    if (ids === null) return false;
    try {
      await accept(choice, ids);
      this.settle(identity);
      return true;
    } catch (cause) {
      this.settle(
        identity,
        cause instanceof Error ? cause.message : "选择未能提交，请重试。",
      );
      return false;
    }
  }
}
export const experienceSelectionDrafts = new ExperienceSelectionDrafts();
