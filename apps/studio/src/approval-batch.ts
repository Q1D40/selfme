import type { PendingPrompt } from "../../../packages/contracts/src/contracts.ts";
import { webApprovalGroupKey } from "../../../packages/contracts/src/approval-context.ts";

/** Capture only the reviewed, explicitly offered once decisions. No grant cache. */
export async function answerWebApprovalBatch(
  prompts: readonly PendingPrompt[],
  allowed: boolean,
  onAnswer: (
    prompt: PendingPrompt,
    answer: { decisionKey: string },
  ) => void | Promise<void>,
): Promise<void> {
  const key = prompts[0] && webApprovalGroupKey(prompts[0]);
  if (
    !key ||
    prompts.length > 8 ||
    prompts.some((prompt) => webApprovalGroupKey(prompt) !== key)
  )
    throw Error("这批请求已变化，请逐项处理。");
  const batch = prompts.map((prompt) => ({
    prompt: structuredClone(prompt),
    choice: prompt.choices!.find((c) =>
      allowed ? c.kind === "once" : c.kind === "decline",
    ),
  }));
  if (batch.some((v) => !v.choice)) throw Error("这批请求已变化，请逐项处理。");
  for (const { prompt, choice } of batch)
    await onAnswer(prompt, { decisionKey: choice!.key });
}
