import test from "node:test";
import assert from "node:assert/strict";
import { answerWebApprovalBatch } from "../apps/studio/src/approval-batch.ts";
import type { PendingPrompt } from "../packages/contracts/src/contracts.ts";
import { AGENT_TOOL_IDS } from "../packages/contracts/src/ui-services.ts";

const request = (id: string, source = "qwen"): PendingPrompt => ({
  id,
  kind: "command",
  title: "Read",
  detail: "",
  turnId: "turn",
  revision: 1,
  source,
  operation: {
    kind: "web-read",
    name: "WebFetch",
    targets: ["https://example.org/" + id],
  },
  choices: [
    { key: "persist", kind: "persistent", label: "save", detail: "" },
    { key: "native-once", kind: "once", label: "once", detail: "" },
    { key: "deny", kind: "decline", label: "deny", detail: "" },
  ],
});

test("each CLI batch captures only currently reviewed requests; new arrivals and saved scopes are untouched", async () => {
  for (const source of AGENT_TOOL_IDS) {
    const prompts = [request("first", source), request("second", source)],
      answers: string[] = [];
    await answerWebApprovalBatch(prompts, true, async (prompt, answer) => {
      await Promise.resolve();
      answers.push(prompt.id);
      assert.equal(answer.decisionKey, "native-once");
      if (prompt.id === "first") {
        prompts.push(request("new-arrival", source));
        prompts[1].id = "mutated-source-id";
      }
    });
    assert.deepEqual(answers, ["first", "second"]);
    assert.equal(prompts[2].id, "new-arrival");
  }
});
test("a partial delivery failure stops the batch instead of skipping an unanswered request", async () => {
  const answers: string[] = [];
  await assert.rejects(
    answerWebApprovalBatch(
      [request("a"), request("b"), request("c")],
      true,
      (prompt) => {
        answers.push(prompt.id);
        if (prompt.id === "b") throw Error("request is no longer current");
      },
    ),
    /no longer current/,
  );
  assert.deepEqual(answers, ["a", "b"]);
});
test("reject sends only native rejection keys; mixed, non-read, oversized and missing-once batches grant nothing", async () => {
  const answers: string[] = [];
  await answerWebApprovalBatch(
    [request("a"), request("b")],
    false,
    (_prompt, answer) => {
      answers.push(answer.decisionKey);
    },
  );
  assert.deepEqual(answers, ["deny", "deny"]);
  for (const invalid of [
    [],
    [request("a"), { ...request("b"), turnId: "other" }],
    [request("a"), request("b", "claude")],
    [
      {
        ...request("a"),
        choices: [
          { key: "once", kind: "once" as const, label: "仅本次", detail: "" },
          { key: "stop", kind: "cancel" as const, label: "结束", detail: "" },
        ],
      },
    ],
    [
      {
        ...request("a"),
        operation: { kind: "command" as const, name: "Bash", targets: [] },
      },
    ],
    [
      {
        ...request("a"),
        choices: request("a").choices!.filter((c) => c.kind !== "once"),
      },
    ],
    Array.from({ length: 9 }, (_, i) => request(String(i))),
  ]) {
    await assert.rejects(
      answerWebApprovalBatch(invalid, true, () => {
        assert.fail("invalid batches cannot grant");
      }),
      /这批请求已变化/,
    );
  }
});
