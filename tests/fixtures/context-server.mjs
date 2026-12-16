import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import path from "node:path";
const send = (v) => process.stdout.write(JSON.stringify(v) + "\n"),
  emit = (method, params) => send({ method, params });
const threads = new Map(),
  pending = new Map();
async function tool(s, t, name, args) {
  const id = randomUUID(),
    reply = new Promise((r) => pending.set(id, r));
  send({
    id,
    method: "item/tool/call",
    params: {
      threadId: s.id,
      turnId: t.id,
      itemId: id,
      tool: name,
      arguments: args,
    },
  });
  const result = await reply;
  if (!result.success) throw Error(result.contentItems[0].text);
  return JSON.parse(result.contentItems[0].text);
}
async function work(s, t) {
  await appendFile(
    path.join(s.cwd, "context-frames.jsonl"),
    JSON.stringify(t.data) + "\n",
  );
  const state = await tool(s, t, "selfme_context_read", {
    ids: null,
    offset: 0,
    limit: 10,
  });
  if (!state.records.length) {
    const source = state.inputs.find((i) => i.delivery === "delivered");
    await tool(s, t, "selfme_context_propose", {
      basisRunRevision: state.runRevision,
      basisProjectRevision: state.revision,
      decision: null,
      updates: [
        {
          targetId: null,
          targetVersion: null,
          kind: "decision",
          scope: "project",
          topic: "保留原有格式",
          body: "保留原有格式。",
          source: {
            runId: source.runId,
            type: "input",
            id: source.id,
            quote: source.text,
          },
        },
      ],
    });
  }
  const maintenance = state.contextMaintenance;
  if (maintenance.requested) {
    const history = await tool(s, t, "selfme_context_history", {
      offset: 0,
      limit: 5,
    });
    const source = history.sources[0];
    await tool(s, t, "selfme_context_checkpoint", {
      basis: maintenance.basis,
      basisRunRevision: state.runRevision,
      basisProjectRevision: state.revision,
      notes: [
        {
          kind: "unresolved",
          text: "保留原有格式，后续按来源核对。",
          sources: [
            {
              runId: source.runId,
              type: source.type,
              id: source.id,
              quote: source.text.slice(0, 100),
            },
          ],
        },
      ],
    });
  }
  const items = [];
  if (!s.compacted) {
    s.compacted = true;
    const compact = (method, id, status) =>
      emit(method, {
        threadId: s.id,
        turnId: t.id,
        item: { id, type: "contextCompaction", status },
      });
    compact("item/started", "native-compaction");
    compact("item/completed", "native-compaction");
    compact("item/started", "native-compaction");
    compact("item/completed", "failed-compaction", "failed");
    compact("item/started", "unconfirmed-compaction");
    items.push({ id: "native-compaction", type: "contextCompaction" });
  }
  emit("item/completed", {
    threadId: s.id,
    turnId: t.id,
    item: {
      id: randomUUID(),
      type: "agentMessage",
      text: "这轮核对结束，继续保留原有格式。",
    },
  });
  s.turns.push({ id: t.id, status: "completed", items });
  s.current = null;
  emit("turn/completed", {
    threadId: s.id,
    turn: { id: t.id, status: "completed", items },
  });
}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (!m.method) {
    pending.get(m.id)?.(m.result);
    pending.delete(m.id);
    return;
  }
  const p = m.params ?? {},
    reply = (result) => send({ id: m.id, result });
  if (m.method === "initialize")
    return reply({
      userAgent: "context-fixture",
      platformFamily: "unix",
      platformOs: "macos",
    });
  if (m.method === "initialized") return;
  if (m.method === "account/read")
    return reply({ account: { type: "chatgpt" }, requiresOpenaiAuth: false });
  if (m.method === "config/read")
    return reply({
      config: { sandbox_mode: "read-only", approval_policy: "never" },
    });
  if (m.method === "configRequirements/read")
    return reply({ requirements: null });
  if (["model/list", "mcpServerStatus/list", "skills/list"].includes(m.method))
    return reply({ data: [], nextCursor: null });
  if (m.method === "thread/start" || m.method === "thread/resume") {
    const id = p.threadId ?? "context-" + randomUUID(),
      s = threads.get(id) ?? {
        id,
        cwd: p.cwd,
        turns: [],
        current: null,
        compacted: false,
      };
    threads.set(id, s);
    return reply({
      thread: { id, turns: s.turns, status: { type: "idle" } },
      sandbox: { type: "readOnly", networkAccess: false },
      approvalPolicy: "never",
      approvalsReviewer: "user",
    });
  }
  const s = threads.get(p.threadId);
  if (m.method === "turn/start") {
    const text = p.input[0].text,
      t = { id: randomUUID(), data: JSON.parse(text.slice(text.indexOf("{"))) };
    s.current = t;
    emit("turn/started", {
      threadId: s.id,
      turn: { id: t.id, status: "inProgress" },
    });
    reply({ turn: { id: t.id } });
    void work(s, t).catch((error) =>
      emit("turn/completed", {
        threadId: s.id,
        turn: { id: t.id, status: "failed", error: { message: error.message } },
      }),
    );
    return;
  }
  if (m.method === "turn/steer") return reply({ turnId: s?.current?.id });
  if (m.method === "turn/interrupt") {
    reply({});
    if (s?.current)
      emit("turn/completed", {
        threadId: s.id,
        turn: { id: s.current.id, status: "interrupted" },
      });
    return;
  }
  reply({});
});
