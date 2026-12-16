import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { tencentDocsMcpEndpoint } from "../packages/contracts/src/tencent-docs-connector.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { TencentDocsConnector } from "../packages/engine/src/tencent-docs-connector.ts";

const token = "tencent-fixture-personal-token";
const read = { name: "get_content", inputSchema: { type: "object" } };
const create = {
  name: "create_smartcanvas_by_markdown",
  inputSchema: { type: "object" },
};

function provider(saved: string | null = null, fileTools: Tool[] = []) {
  let stored = saved;
  let revoked = false;
  const toolCalls: Array<{ name: string; arguments: object }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    assert.equal(input.toString(), tencentDocsMcpEndpoint);
    assert.equal(init?.redirect, "error");
    init?.signal?.throwIfAborted();
    const headers = new Headers(init?.headers);
    if (headers.get("Authorization") !== token || revoked) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (init?.method === "GET") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init?.body));
    const response = (result: unknown) =>
      Response.json({ jsonrpc: "2.0", id: request.id, result });
    switch (request.method) {
      case "initialize":
        return response({
          protocolVersion: request.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return response(
          request.params?.cursor
            ? { tools: [create] }
            : { tools: [read, ...fileTools], nextCursor: "second" },
        );
      case "tools/call":
        toolCalls.push(request.params);
        if (request.params.name === "manage.search_file") {
          if (request.params.arguments?.size === 999)
            return Response.json({
              jsonrpc: "2.0",
              id: request.id,
              error: { code: -32602, message: "Invalid page size " + token },
            });
          return response({
            content: [],
            structuredContent: {
              total: "1",
              list: [{ file_id: "matched-file" }],
            },
          });
        }
        if (request.params.name === "manage.recent_online_file")
          return response({
            content: [],
            structuredContent: { files: [{ file_id: "a" }, { file_id: "b" }] },
          });
        if (request.params.arguments?.title === "disconnected-after-send")
          throw new TypeError("Fixture network failure");
        return response({
          content: [{ type: "text", text: "Fixture document. " + token }],
          structuredContent: { documentId: "doc-1", credential: token },
        });
      default:
        throw Error(`Unexpected fixture request ${request.method}`);
    }
  };
  const storage = {
    read: async () => stored,
    write: async (value: string) => {
      stored = value;
    },
    clear: async () => {
      stored = null;
    },
  };
  return {
    storage,
    fetcher,
    toolCalls,
    revoke: () => {
      revoked = true;
    },
  };
}

test("Tencent Docs verifies and stores personal tokens, scopes tools, restores and disconnects", async (t) => {
  const fixture = provider();
  const connector = new TencentDocsConnector(
    fixture.storage,
    () => {},
    fixture.fetcher,
  );
  const command = (
    action: "connect" | "disconnect" | "refresh",
    value?: string,
  ) =>
    connector.command({
      type: "capabilities.tencentDocs",
      action,
      ...(value ? { token: value } : {}),
    });
  t.after(() => connector.close());

  await assert.rejects(
    command("connect", "invalid-fixture-token"),
    /Token 无效或已失效/,
  );
  assert.equal(await fixture.storage.read(), null);
  await command("connect", token);
  assert.equal(connector.view().status, "connected");
  assert.equal(connector.view().toolCount, 2);
  assert.equal(await fixture.storage.read(), token);
  assert.doesNotMatch(JSON.stringify(connector.view()), new RegExp(token));

  const available = await connector.use({ operation: "tools" }, true);
  assert.deepEqual(available, {
    total: 1,
    tools: [{ name: read.name, readOnly: true }],
    nextPage: null,
  });
  assert.match(
    JSON.stringify(
      await connector.use({ operation: "describe", tool: read.name }, true),
    ),
    /inputSchema/,
  );
  await assert.rejects(
    connector.use({ operation: "call", tool: create.name }, true),
    /只读/,
  );
  assert.equal(fixture.toolCalls.length, 0);
  const result = await connector.use(
    { operation: "call", tool: read.name, arguments: { documentId: "doc-1" } },
    true,
  );
  assert.match(JSON.stringify(result), /Fixture document/);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(token));
  await connector.use(
    { operation: "call", tool: create.name, arguments: { title: "Fixture" } },
    false,
  );
  assert.deepEqual(
    fixture.toolCalls.map((item) => item.name),
    [read.name, create.name],
  );

  await assert.rejects(
    command("connect", "invalid-fixture-token"),
    /Token 无效或已失效/,
  );
  assert.equal(connector.view().status, "connected");
  assert.equal(await fixture.storage.read(), token);

  await connector.close();
  const restored = new TencentDocsConnector(
    fixture.storage,
    () => {},
    fixture.fetcher,
  );
  t.after(() => restored.close());
  await restored.restore();
  assert.equal(restored.view().status, "connected");
  fixture.revoke();
  await assert.rejects(
    restored.use({ operation: "call", tool: read.name }, false),
    /Token 无效或已失效/,
  );
  assert.equal(restored.view().status, "reauthorize");
  await restored.command({
    type: "capabilities.tencentDocs",
    action: "disconnect",
  });
  assert.equal(restored.view().status, "disconnected");
  assert.equal(await fixture.storage.read(), null);
});

test("Tencent Docs exposes current file-query schemas in one operation and keeps result scope truthful", async (t) => {
  const search = {
    name: "manage.search_file",
    annotations: { readOnlyHint: false },
    inputSchema: {
      type: "object",
      required: ["search_key"],
      properties: { search_key: { type: "string" } },
    },
  } satisfies Tool;
  const recent = {
    name: "manage.recent_online_file",
    inputSchema: { type: "object" },
  } satisfies Tool;
  const folder = {
    name: "manage.folder_list",
    inputSchema: { type: "object" },
  } satisfies Tool;
  const fixture = provider(token, [recent, search, folder]);
  const connector = new TencentDocsConnector(
    fixture.storage,
    () => {},
    fixture.fetcher,
  );
  t.after(() => connector.close());
  await connector.restore();

  const listing = await connector.use({ operation: "file_tools" }, true);
  assert.ok("guidance" in listing && "tools" in listing && listing.tools);
  assert.deepEqual(
    listing.tools.map(({ name }) => name),
    [folder.name, search.name, recent.name],
  );
  assert.ok(listing.tools.every(({ readOnly }) => readOnly));
  assert.deepEqual(listing.tools[1].inputSchema, search.inputSchema);
  assert.match(listing.guidance, /账号总数还无法确认/);
  assert.equal(fixture.toolCalls.length, 0);

  const call = (tool: string, args: Record<string, unknown>, readOnly = true) =>
    connector.use({ operation: "call", tool, arguments: args }, readOnly);
  await assert.rejects(call(search.name, { search_key: "  " }), /搜索的关键词/);
  assert.equal(fixture.toolCalls.length, 0);
  await assert.rejects(
    call(search.name, { search_key: "课程", size: 999 }),
    /拒绝了工具参数/,
  );
  assert.equal(fixture.toolCalls.length, 1);

  const match = await call(search.name, { search_key: "课程" });
  assert.ok("data" in match && "resultScope" in match);
  assert.equal(match.data?.total, "1");
  assert.match(match.resultScope!, /total 是匹配数量/);
  const visited = await call(recent.name, { num: 1, count: 20 });
  assert.ok("data" in visited && "resultScope" in visited);
  assert.equal((visited.data?.files as unknown[]).length, 2);
  assert.match(visited.resultScope!, /最近浏览/);
  await assert.rejects(call(create.name, {}, true), /只读/);
  await assert.rejects(
    call(create.name, { title: "disconnected-after-send" }, false),
    /变更结果尚未确认/,
  );
});

test("the core binds Tencent Docs to a native session without exposing the personal token", async (t) => {
  const fixture = provider();
  const root = await mkdtemp(join(tmpdir(), "selfme-tencent-docs-"));
  const starts: unknown[] = [];
  const answers = new Map<string, unknown>();
  class AgentFixture extends CodexRPC {
    override request<T = unknown>(
      method: string,
      params: unknown,
      timeout?: number,
    ) {
      if (method === "thread/start") starts.push(params);
      return super.request<T>(method, params, timeout);
    }
    override respond(id: string | number, value: unknown) {
      if (String(id).startsWith("tencent-fixture:"))
        answers.set(String(id), value);
      else super.respond(id, value);
    }
  }
  const client = new AgentFixture(process.execPath, [
    fileURLToPath(new URL("./fixtures/app-server.mjs", import.meta.url)),
  ]);
  const runtime = new Runtime(new Store(join(root, "store.sqlite")), {
    client,
    toolInfo: { path: process.execPath, version: "fixture" },
    tencentDocs: { storage: fixture.storage, fetch: fixture.fetcher },
  });
  t.after(async () => {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  const { snapshot } = await runtime.command({
    type: "capabilities.tencentDocs",
    action: "connect",
    token,
  });
  assert.equal(snapshot.capabilities?.tencentDocs?.status, "connected");
  assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(token));
  assert.deepEqual(
    snapshot.capabilities?.entries
      .filter((e) => e.section === "connectors")
      .map((e) => e.id),
    ["github", "tencent-docs"],
  );
  const project = await runtime.command({ type: "project.add", path: root });
  const result = await runtime.command({
    type: "run.start",
    projectId: project.projectId!,
    text: "用腾讯文档读取文件（hold）",
    commandId: randomUUID(),
  });
  const waitFor = async (predicate: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      assert.ok(Date.now() < deadline, "Tencent Docs fixture timed out");
      await delay(10);
    }
  };
  await waitFor(() => !!runtime.store.run(result.runId!).turnId);
  const run = runtime.store.run(result.runId!);
  assert.match(JSON.stringify(starts), /selfme_tencent_docs/);
  assert.doesNotMatch(JSON.stringify(starts), new RegExp(token));
  const request = "tencent-fixture:read";
  client.emit("request", {
    id: request,
    method: "item/tool/call",
    params: {
      threadId: run.threadId,
      turnId: run.turnId,
      tool: "selfme_tencent_docs",
      callId: request,
      arguments: {
        operation: "call",
        tool: read.name,
        arguments: { documentId: "doc-1" },
      },
    },
  });
  await waitFor(() => answers.has(request));
  assert.match(JSON.stringify(answers.get(request)), /Fixture document/);
  assert.doesNotMatch(JSON.stringify(answers.get(request)), new RegExp(token));
});
