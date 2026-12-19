import { expertUpdateMessageId } from "../../../packages/contracts/src/collaboration.ts";
import type {
  ContextSource,
  RunView,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";

export type SourceReference = Pick<ContextSource, "runId" | "type" | "id">;
export type SourceLocation = SourceReference & {
  conversationId: string;
  requestId: number;
  findingId?: string;
  revealOutput?: boolean;
};

export const sourceAnchor = (source: SourceReference) =>
  `message-${encodeURIComponent(source.runId)}-${source.type}-${encodeURIComponent(source.id)}`;

export const inputSourceAnchor = ({
  runId,
  id,
}: Pick<SourceReference, "runId" | "id">) =>
  sourceAnchor({ runId, type: "input", id });

/** Every click is a new request, including an identical source clicked twice. */
export class SourceRequests {
  private serial = 0;
  begin() {
    return ++this.serial;
  }
  current(requestId: number) {
    return requestId === this.serial;
  }
  cancel() {
    this.serial++;
  }
}

/** Read the referenced record, never another message near its original position. */
export async function resolveSource(
  source: SourceReference,
  run: Pick<RunView, "id" | "inputs" | "collaboration">,
  visible: readonly WorkItem[],
  readItems: (runId: string) => Promise<WorkItem[]>,
  readItem: (item: WorkItem) => Promise<WorkItem>,
): Promise<{ history?: WorkItem[]; item?: WorkItem }> {
  if (source.runId !== run.id) throw new Error("来源与所选工作记录不一致。");
  if (source.type === "input") {
    if (!run.inputs.some((input) => input.id === source.id))
      throw new Error("原始输入当前无法读取，背景详情中仍保留原文引用。");
    return {};
  }
  const updateId = expertUpdateMessageId(source.id);
  if (
    updateId &&
    run.collaboration?.messages.some(
      (m) => m.id === updateId && m.publicAt && m.publicUpdate,
    )
  )
    return {};
  const matches = (item: WorkItem) =>
    item.runId === source.runId && item.id === source.id;
  let item = visible.find(matches);
  let history: WorkItem[] | undefined;
  if (!item) {
    history = await readItems(source.runId);
    item = history.find(matches);
  }
  if (!item)
    throw new Error("原始记录当前无法读取，背景详情中仍保留原文引用。");
  if (item.truncated) {
    const full = await readItem(item);
    if (!matches(full)) throw new Error("返回的原始记录与所选来源不一致。");
    item = full;
  }
  return { history, item };
}
