import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { ActionBasis } from "../packages/contracts/src/action-loop.ts";
import type { CapabilityInvocation } from "../packages/contracts/src/capability-runtime.ts";
import {
  agentStateSchema,
  type AgentMessage,
} from "../packages/contracts/src/collaboration.ts";
import type { Run } from "../packages/contracts/src/contracts.ts";
import { CollaborationService } from "../packages/engine/src/collaboration.ts";
import { Store } from "../packages/engine/src/store.ts";
import { testRun } from "./fixtures/tasks.ts";

const point = "Reserve two seats for interpreters.";

function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const root = testRun({ status: "running", cwd: "/project", goal: point });
  root.conversationId = root.id;
  const inputId = randomUUID();
  store.putProject({
    id: root.projectId,
    name: "Notes",
    path: root.cwd!,
    directories: [root.cwd!],
    createdAt: root.createdAt,
  });
  store.putRun(root);
  store.putInput({
    id: inputId,
    runId: root.id,
    text: point,
    kind: "goal",
    revision: 1,
    delivery: "delivered",
    createdAt: root.createdAt,
  });
  store.putConversation({
    ...store.conversation(root.id),
    expertIds: ["research", "verification"],
  });
  const basis = (): ActionBasis => ({
    runRevision: root.revision,
    projectRevision: 0,
    projectId: root.projectId,
    conversationId: root.id,
    cwd: root.cwd!,
    executionEpoch: 0,
    toolId: "codex",
    configurationHash: "config",
    permissionHash: "permission",
    capabilityRevision: 1,
  });
  let service = new CollaborationService(store, basis);
  function participant(run: Run) {
    const invocation = (): CapabilityInvocation => ({
      id: randomUUID(),
      sessionId: "session",
      bindingId: "binding",
      definitionId: "def",
      definitionRevision: "rev",
      kind: "tool",
      origin: "selfme",
      turnId: run.turnId!,
      actorThreadId: run.threadId!,
      callId: randomUUID(),
      configurationRevision: 1,
      status: "running",
      startedAt: run.createdAt,
    });
    const commit = (success = true) =>
      service.commit(run.id, run.turnId!, success);
    return {
      id: service.forRun(run.id)!.id,
      run,
      commit,
      sent: (agentId = service.forRun(run.id)!.id) =>
        service.state(run.id, { agentId }, invocation()).agent?.feedback,
      send: (to: string, responseTo?: object, text = point) =>
        service.message(
          run.id,
          { key: randomUUID(), kind: "feedback", to, text, responseTo },
          invocation(),
        ),
      read: (messageId: string, beforeResponseId?: string) =>
        service.state(
          run.id,
          agentStateSchema.parse({ messageId, beforeResponseId }),
          invocation(),
        ),
      ack: (...ids: string[]) => service.acknowledge(run.id, ids, invocation()),
      nextTurn: () => {
        run.turnId = randomUUID();
        store.putRun(run);
      },
      finish: (text = point) => {
        store.putItem(
          run.id,
          run.turnId!,
          {
            id: randomUUID(),
            type: "agentMessage",
            text,
          },
          true,
        );
        commit();
        assert.equal(service.finish(run.id, run.turnId!, true), "done");
      },
      invocation,
    };
  }
  service.root(root.id);
  const coordinator = participant(root);
  service.delegate(
    root.id,
    {
      basisRunRevision: 1,
      basisProjectRevision: 0,
      tasks: ["research", "verification", null].map((roleId, i) => ({
        key: "task-" + i,
        title: "Task " + i,
        task: point,
        verification: "Check capacity",
        access: "read",
        roleId,
        resultKind: roleId ? "discussion" : "verified",
        sources: [{ type: "input", runId: root.id, id: inputId, quote: point }],
      })),
    },
    coordinator.invocation(),
  );
  coordinator.commit();
  coordinator.nextTurn();
  const [author, reviewer, other] = service.ready(root.id).map((agent) => {
    const run = service.createRun(agent);
    run.status = "running";
    run.threadId = randomUUID();
    run.turnId = randomUUID();
    store.putRun(run);
    const [input] = store.inputs(run.id);
    store.putInput({ ...input, delivery: "delivered" });
    service.start(run.id);
    service.attach(run.id, run.turnId);
    return participant(run);
  });
  return {
    store,
    service,
    coordinator,
    author,
    reviewer,
    other,
    restart() {
      service = new CollaborationService(store, basis);
    },
  };
}

function link(m: AgentMessage) {
  return {
    agentId: m.from,
    messageId: m.id,
    decision: "changed",
    quote: "two seats",
  };
}

test("only the recipient can earn delivery and first-read receipts, and only committed direct decisions count", (t) => {
  const { author, reviewer, coordinator, other, restart } = setup(t);
  const m = author.send(reviewer.id);
  assert.deepEqual(author.sent(), []);
  author.commit();
  assert.equal(author.sent()?.[0].messageId, m.id);
  assert.throws(() => other.sent(author.id), /分工范围/);
  const adopted = { ...link(m), adoption: "adopted" };
  assert.equal(author.read(m.id).receipt?.state, "queued");
  assert.equal(coordinator.read(m.id).receipt?.state, "queued");
  assert.throws(() => other.read(m.id), /收件箱/);
  assert.throws(() => reviewer.ack(m.id), /已经收到/);
  assert.throws(() => reviewer.send(author.id, adopted), /原文/);
  const delivered = reviewer.read(m.id).receipt!;
  assert.equal(delivered.state, "delivered");
  assert.equal(delivered.deliveredTurnId, reviewer.run.turnId);
  assert.equal(delivered.acknowledgedTurnId, undefined);
  assert.throws(() => author.ack(m.id), /已经收到/);
  assert.throws(() => reviewer.ack(m.id, randomUUID()), /已经收到/);
  assert.deepEqual(author.read(m.id).receipt, delivered);
  reviewer.ack(m.id);
  reviewer.nextTurn();
  reviewer.ack(m.id);
  const read = author.read(m.id).receipt!;
  assert.equal(read.state, "acknowledged");
  assert.equal(read.acknowledgedTurnId, delivered.deliveredTurnId);
  assert.equal(read.responded, false);
  assert.throws(() => reviewer.send(other.id, adopted), /原作者/);
  assert.throws(
    () => reviewer.send(author.id, { ...adopted, quote: "three seats" }),
    /原文/,
  );
  const reason =
    "I accept the recommendation because interpretation requires both seats.";
  const reply = reviewer.send(author.id, adopted, reason);
  assert.deepEqual(author.read(m.id).receipt, read);
  reviewer.commit();
  const receipt = coordinator.read(m.id).receipt!;
  assert.equal(receipt.responded, true);
  assert.deepEqual(receipt.responses, [
    {
      messageId: reply.id,
      agentId: reviewer.id,
      turnId: reviewer.run.turnId,
      recipientId: author.id,
      state: "queued",
      quote: adopted.quote,
      decision: "changed",
      adoption: "adopted",
    },
  ]);
  assert.equal(JSON.stringify(receipt).includes(reason), false);
  assert.throws(() => other.read(reply.id), /收件箱/);
  restart();
  assert.deepEqual(coordinator.read(m.id).receipt, receipt);
  assert.equal(coordinator.read(reply.id).message?.text, reason);
  assert.equal(coordinator.read(reply.id).message?.state, "queued");
});

test("changed is separate from adoption, failed and interrupted replies are not evidence, and prior decisions are versioned", (t) => {
  const { author, reviewer, coordinator, store, restart } = setup(t);
  const m = author.send(reviewer.id);
  author.commit();
  reviewer.read(m.id);
  const response = link(m);
  reviewer.send(
    coordinator.id,
    response,
    "Changing the room, still checking costs.",
  );
  reviewer.commit();
  const receipt = author.read(m.id).receipt!;
  assert.equal(receipt.state, "delivered");
  assert.equal(receipt.responded, true);
  assert.equal("adoption" in receipt.responses[0], false);
  assert.equal(receipt.current, true);
  reviewer.nextTurn();
  reviewer.send(author.id, { ...response, adoption: "adopted" });
  reviewer.commit(false);
  assert.equal(reviewer.sent()?.length, 1);
  assert.deepEqual(author.read(m.id).receipt, receipt);
  reviewer.nextTurn();
  reviewer.send(author.id, { ...response, adoption: "declined" });
  restart();
  assert.deepEqual(coordinator.read(m.id).receipt, receipt);
  store.putRun({ ...coordinator.run, revision: 2 });
  assert.equal(coordinator.read(m.id).receipt?.current, false);
  assert.throws(() => reviewer.send(author.id, response), /当前版本/);
});

test("a relayed opinion or a completed result permits a response but cannot decide for the actual recipient", (t) => {
  const { author, coordinator, other } = setup(t);
  const m = author.send(coordinator.id);
  author.finish(point + " This private finding was not relayed.");
  coordinator.read(m.id);
  const result = { agentId: author.id, decision: "maintained", quote: point };
  assert.throws(
    () => other.send(coordinator.id, { ...result, quote: "private finding" }),
    /原文/,
  );
  for (const source of [result, link(m)]) {
    assert.throws(
      () => other.send(coordinator.id, { ...source, adoption: "adopted" }),
      /本人直接/,
    );
    other.send(coordinator.id, source);
  }
  other.commit();
  assert.equal(coordinator.read(m.id).receipt?.responded, false);
});

test("receipts page only through replies to the same message and reject invalid cursors before delivery", (t) => {
  const { coordinator, reviewer, author } = setup(t);
  const m = coordinator.send(reviewer.id);
  coordinator.commit();
  assert.throws(() => agentStateSchema.parse({ beforeResponseId: m.id }));
  assert.throws(() => reviewer.read(m.id, randomUUID()), /分页/);
  assert.equal(coordinator.read(m.id).receipt?.state, "queued");
  reviewer.read(m.id);
  const replies = Array.from({ length: 12 }, () =>
    reviewer.send(coordinator.id, link(m)),
  );
  reviewer.commit();
  const page = coordinator.read(m.id).receipt!;
  assert.equal(page.olderResponses, 2);
  assert.equal(page.responses.length, 10);
  const older = coordinator.read(m.id, page.responses[0].messageId).receipt!;
  assert.equal(older.olderResponses, 0);
  assert.deepEqual(
    older.responses.map((item) => item.messageId),
    replies.slice(0, 2).map((item) => item.id),
  );
  assert.throws(() => author.read(m.id, replies[0].id), /收件箱/);
  assert.throws(() => coordinator.read(replies[1].id, replies[0].id), /分页/);
  assert.equal(reviewer.read(replies[1].id).receipt?.state, "queued");
});

test("a directed user supplement cannot become another member's source or be recovered from a withdrawn record", (t) => {
  const { service, store, author, reviewer, coordinator, restart } = setup(t);
  const id = randomUUID();
  const text = "Confidential seating adjustment";
  store.putInput({ ...store.inputs(reviewer.run.id)[0], id, text });
  service.userMessage(coordinator.run.id, id, text, reviewer.id);
  const messageId = id + ":" + reviewer.id;
  assert.throws(() => author.read(messageId), /收件箱/);
  assert.throws(() => coordinator.read(messageId), /收件箱/);
  const m = reviewer.read(messageId).message!;
  assert.equal(m.text, text);
  assert.throws(() =>
    reviewer.send(coordinator.id, {
      ...link(m),
      quote: text,
      adoption: "adopted",
    }),
  );
  store.deleteInput(id);
  assert.throws(() => reviewer.ack(messageId), /已经收到/);
  restart();
  assert.throws(() => reviewer.read(messageId), /收件箱/);
});

test("coordinator feedback on a closed author is recorded once, without delivery, self-routing or a new turn", (t) => {
  for (const close of ["before proposal", "before commit", "after commit"]) {
    const { author, coordinator, service, restart } = setup(t);
    const m = author.send(coordinator.id);
    if (close === "before proposal") author.finish();
    else author.commit();
    coordinator.read(m.id);
    const reply = coordinator.send(
      author.id,
      { ...link(m), adoption: "declined" },
      "A remote interpreter needs no extra seat.",
    );
    assert.equal(coordinator.read(m.id).receipt?.responded, false);
    if (close === "before commit") author.finish();
    coordinator.commit();
    if (close === "after commit") author.finish();
    assert.equal(service.get(author.id).attempts.length, 1);
    assert.deepEqual(
      service.context(coordinator.run.id)!.mailbox.map((item) => item.id),
      [m.id],
    );
    assert.equal(service.context(author.run.id)!.mailbox.length, 0);
    assert.throws(() => author.read(reply.id), /收件箱/);
    assert.throws(() => author.ack(reply.id), /已经收到/);
    assert.throws(
      () =>
        author.send(coordinator.id, { ...link(reply), quote: "interpreter" }),
      /原文/,
    );
    restart();
    const index = coordinator.sent();
    assert.equal(index?.length, 1);
    assert.equal(index?.[0].state, "recorded");
    const record = coordinator.read(index![0].messageId);
    assert.equal(record.message?.state, "recorded");
    assert.equal(record.message?.deliveredTurnId, undefined);
    assert.equal(record.message?.to, author.id);
    const responses = coordinator.read(m.id).receipt!.responses;
    assert.equal(responses.length, 1);
    assert.equal(responses[0].adoption, "declined");
    assert.equal(responses[0].state, "recorded");
  }
});

test("late routing credits only the coordinator and preserves separate decisions on distinct excerpts", (t) => {
  const { author, reviewer, coordinator } = setup(t);
  const m = author.send(reviewer.id);
  author.commit();
  reviewer.finish();
  const routed = author.read(m.id);
  assert.equal(routed.message?.intendedRecipientId, reviewer.id);
  assert.equal(routed.receipt?.intendedRecipientId, reviewer.id);
  assert.equal(routed.receipt?.recipientId, coordinator.id);
  assert.equal(routed.receipt?.state, "queued");
  assert.throws(() => reviewer.read(m.id), /收件箱/);
  coordinator.read(m.id);
  coordinator.send(author.id, {
    ...link(m),
    adoption: "deferred",
    decision: "unresolved",
  });
  coordinator.send(author.id, {
    ...link(m),
    quote: "interpreters",
    adoption: "adopted",
  });
  coordinator.commit();
  const receipt = author.read(m.id).receipt!;
  assert.equal(receipt.deliveredTurnId, coordinator.run.turnId);
  assert.deepEqual(
    receipt.responses.map((r) => [r.agentId, r.quote, r.adoption]),
    [
      [coordinator.id, "two seats", "deferred"],
      [coordinator.id, "interpreters", "adopted"],
    ],
  );
});

test("a committed answer routed to the coordinator never reports delivery to its intended author", (t) => {
  const { author, reviewer, coordinator } = setup(t);
  const source = author.send(reviewer.id);
  author.finish();
  reviewer.read(source.id);
  const reply = reviewer.send(author.id, {
    ...link(source),
    adoption: "adopted",
  });
  reviewer.commit();
  const response = () => coordinator.read(source.id).receipt!.responses[0];
  assert.equal(response().state, "queued");
  assert.equal(response().recipientId, coordinator.id);
  assert.equal(response().intendedRecipientId, author.id);
  assert.throws(() => author.read(reply.id), /收件箱/);
  coordinator.read(reply.id);
  assert.equal(response().state, "delivered");
  assert.equal(response().recipientId, coordinator.id);
});

test("re-reading a legacy acknowledgement never invents an acknowledgement turn", (t) => {
  const { author, reviewer, store } = setup(t);
  const m = author.send(reviewer.id);
  author.commit();
  reviewer.read(m.id);
  reviewer.ack(m.id);
  store.db
    .prepare(
      "UPDATE agent_messages SET data=json_remove(data,'$.acknowledgedTurnId') WHERE id=?",
    )
    .run(m.id);
  reviewer.nextTurn();
  reviewer.ack(m.id);
  const receipt = author.read(m.id).receipt!;
  assert.equal(receipt.state, "acknowledged");
  assert.equal(receipt.acknowledgedTurnId, undefined);
  assert.equal(receipt.responded, false);
});
