import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  legacyTravelSample,
  builtinWorkbenches,
} from "../packages/contracts/src/professional-workbench-catalog.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { publicReadPrompt } from "./public-research-approval.ts";
import { Store } from "../packages/engine/src/store.ts";

const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-trip-live-")),
);
const store = new Store(path.join(root, "test.sqlite"));
const runtime = new Runtime(store, {
  capabilityRoot: path.resolve("resources/capabilities"),
  automaticOutlines: false,
  threadOptions: {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    config: { model_reasoning_effort: "low" },
  },
});
let active: string | undefined;
async function finish(runId: string) {
  active = runId;
  const until = Date.now() + 8 * 60_000;
  let prior = "";
  while (Date.now() < until) {
    const run = runtime.store.run(runId);
    const view = runtime.snapshot().runs.find((r) => r.id === runId)!;
    const job = runtime
      .snapshot()
      .workbenchAssignments?.find(
        (j) => j.conversationId === view.conversationId,
      );
    const status = [
      run.status,
      ...Object.entries(job?.records ?? {}).map(([k, r]) => k + "/" + r.state),
    ].join(" ");
    if (status !== prior) {
      console.log(status);
      prior = status;
    }
    if (view.question)
      throw Error("The complete sample unexpectedly required clarification.");
    for (const p of view.prompts) {
      if (
        !publicReadPrompt(p) &&
        (p.kind !== "command" ||
          ![
            "selfme_workflow (selfme)",
            "selfme_capabilities (selfme)",
            "selfme_capability_read (selfme)",
          ].includes(p.summary ?? ""))
      )
        throw Error("Unexpected approval: " + p.kind + " " + p.summary);
      const once = p.choices?.find((c) => c.kind === "once");
      if (p.choices?.length && !once)
        throw Error("No one-time choice for scoped workflow check.");
      await runtime.command({
        type: "prompt.answer",
        runId,
        promptId: p.id,
        ...(once ? { decisionKey: once.key } : { decision: "accept" as const }),
        commandId: randomUUID(),
      });
    }
    if (run.status === "completed") {
      active = undefined;
      return job;
    }
    if (
      !["starting", "running", "awaiting_approval", "awaiting_input"].includes(
        run.status,
      )
    )
      throw Error(run.error ?? run.summary ?? run.status);
    await wait(1000);
  }
  throw Error("The sample did not finish within eight minutes.");
}
try {
  const folder = path.join(root, "trip");
  await mkdir(folder);
  await runtime.connect("codex");
  const { projectId } = await runtime.command({
    type: "project.add",
    path: folder,
  });
  const preset = builtinWorkbenches.find((w) => w.id === "travel-planning")!;
  if (process.argv.includes("--no-attachments")) {
    const start = await runtime.command({
      type: "conversation.start",
      projectId,
      toolId: "codex",
      workbenchId: preset.id,
      commandId: randomUUID(),
      text: "我一个人 12 月 9 日（周三）在伦敦，下午 4 点从特拉法加广场出发，想参观英国国家美术馆，当晚还回到广场。没有订单或附件。请查馆方说明，把能赶上最后入场的安排排成我能打开的一日行程，写清查到的依据。",
    });
    const delivery = await finish(start.runId!);
    assert.equal(
      delivery?.records.check?.state,
      "done",
      delivery?.records.check?.verificationError ?? "Itinerary missing",
    );
    const markdown = delivery!.records.check.trip!.markdown;
    assert.match(markdown, /nationalgallery\.org\.uk/i);
    assert.match(markdown, /17[:：]45|5[.:]45/);
    assert.ok(!markdown.includes("杭州") && !markdown.includes("1,050"));
    console.log(
      "No attachments: real conversation produced a dated, sourced gallery itinerary.",
    );
  } else {
    const start = await runtime.command({
      type: "conversation.start",
      projectId,
      toolId: "codex",
      workbenchId: preset.id,
      sampleMaterials: [legacyTravelSample],
      commandId: randomUUID(),
      text: "请按附件为三人排杭州三日行程，保留三天下午的酒店午休、展馆和返程安排，核对费用。只用这份虚构附件，不联网、不预订。",
    });
    const job = await finish(start.runId!);
    assert.equal(
      job?.records.check?.state,
      "done",
      job?.records.check?.verificationError ?? "Initial itinerary missing",
    );
    assert.match(job!.records.check.trip!.costs.join(" "), /450/);
    assert.ok(
      !job!.scope.includes("change"),
      "Initial trip should not invent a change",
    );
    const follow = await runtime.command({
      type: "conversation.message",
      conversationId: start.conversationId!,
      commandId: randomUUID(),
      text: "刚收到通知，第二天 15:00 到 17:00 湖滨展馆闭馆了。这段改成酒店楼内的阅读角。其他安排不动，看看预约和费用变了多少。",
    });
    const revised = await finish(follow.runId!);
    assert.equal(revised?.id, job!.id, "Resume the original commission");
    assert.equal(
      revised?.records.change?.state,
      "done",
      revised?.records.change?.verificationError ?? "Revised itinerary missing",
    );
    assert.match(revised!.records.change.trip!.costs.join(" "), /360/);
    assert.ok(revised!.records.change.trip!.changes.length);
    const question = await runtime.command({
      type: "conversation.message",
      conversationId: start.conversationId!,
      commandId: randomUUID(),
      text: "第三天我想 17:20 才从酒店出发，原来 18:00 的车还赶得上吗？先只帮我算一下最晚几点离开，不改行程。",
    });
    const final = await finish(question.runId!);
    const answer =
      runtime.store
        .items(question.runId!)
        .filter((i) => i.type === "agentMessage")
        .at(-1)?.text ?? "";
    assert.match(
      answer,
      /16[:：]30|16\s*点\s*(?:30|半)|下午\s*(?:四|4)\s*点半/,
    );
    assert.deepEqual(final?.records.change.trip, revised!.records.change.trip);
    console.log(
      "Initial delivery, local revision and independent return-deadline question verified.",
    );
  }
} finally {
  if (active)
    await runtime
      .command({ type: "run.end", runId: active, commandId: randomUUID() })
      .catch(() => {});
  await runtime.close();
  await rm(root, { recursive: true, force: true });
}
