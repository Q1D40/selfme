import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { GitHubConnector } from "../packages/engine/src/github-connector.ts";
import { githubAvailability } from "../packages/contracts/src/github-connector.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { KimiClient } from "../packages/engine/src/kimi/client.ts";
import { KimiConnection } from "../packages/engine/src/kimi/connection.ts";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";

const start = 1795668000000;
const access = "ghu_fixtureA";
const refresh = "ghr_fixtureA";
const credentials = (expiresAt = start + 3600000) =>
  JSON.stringify({
    accessToken: access,
    refreshToken: refresh,
    expiresAt,
    refreshExpiresAt: expiresAt + 86400000,
  });
const issue = {
  number: 7,
  title: "Prepare release",
  state: "open",
  user: { login: "dependabot[bot]" },
  updated_at: "2026-11-21T15:00:00Z",
  body: "Issue body",
};
const listed = { id: 10, full_name: "example/allowed", private: true };
const rotated = {
  access_token: "ghu_fixtureB",
  refresh_token: "ghr_fixtureB",
  expires_in: 3600,
  refresh_token_expires_in: 86400,
};

function fixture(saved: string | null = null, starCount?: number | null) {
  const calls: Array<{
    url: string;
    method: string;
    body: string;
    auth: string | null;
  }> = [];
  const waits: Array<{ ms: number; advance: () => void }> = [];
  const polls: unknown[] = [];
  const repositoryRows: Array<
    typeof listed & { stargazers_count?: number | null }
  > = [{ ...listed, stargazers_count: starCount }];
  let rotatedCount = 0,
    clock = start,
    credential = saved,
    revoked = false;
  const fetcher: typeof fetch = async (url, init) => {
    init?.signal?.throwIfAborted();
    const request = new URL(String(url));
    const auth = new Headers(init?.headers).get("authorization");
    const body = String(init?.body ?? "");
    const method = init?.method ?? "GET";
    calls.push({ url: request.origin + request.pathname, method, body, auth });
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status });
    if (request.origin === "https://github.com") {
      assert.equal(method, "POST");
      assert.equal(auth, null);
      const form = new URLSearchParams(body);
      assert.equal(form.has("client_secret"), false);
      assert.ok(form.get("client_id"));
      if (request.pathname === "/login/device/code") {
        assert.equal(form.get("scope"), "offline_access");
        return json({
          device_code: "device-secret-fixture",
          user_code: "ABCD-1234",
          expires_in: 900,
          interval: 5,
        });
      }
      if (form.get("grant_type") === "refresh_token") {
        assert.ok(form.get("refresh_token")?.startsWith("ghr_"));
        rotatedCount++;
        return json(revoked ? { error: "bad_refresh_token" } : rotated);
      }
      assert.equal(form.get("device_code"), "device-secret-fixture");
      return json(polls.shift() ?? { error: "authorization_pending" });
    }
    assert.equal(request.origin, "https://api.github.com");
    assert.equal(method, "GET");
    assert.match(auth ?? "", /^Bearer ghu_/);
    if (revoked) return json({ message: "private provider diagnostic" }, 401);
    switch (request.pathname) {
      case "/user":
        return json({ login: "test-account" });
      case "/user/installations":
        return json({
          installations: [
            { id: 1, app_id: 5938712 },
            { id: 2, app_id: 17 },
          ],
        });
      case "/user/installations/1/repositories":
        return json({ repositories: repositoryRows });
      case "/repos/example/allowed":
        return json({
          ...listed,
          description: "Project",
          default_branch: "main",
          archived: false,
          stargazers_count: starCount,
        });
      case "/repos/example/allowed/issues":
        return json([issue, { ...issue, number: 8, pull_request: {} }]);
      case "/repos/example/allowed/issues/7":
        return json(issue);
      case "/repos/example/allowed/pulls/8":
        return json({
          ...issue,
          number: 8,
          title: "Add implementation",
          merged: false,
        });
      case "/repos/example/allowed/readme":
        return json({
          type: "file",
          path: "README.md",
          size: 7,
          encoding: "base64",
          content: Buffer.from("# Hello").toString("base64"),
        });
      default:
        throw Error(`Unexpected GitHub request: ${request.pathname}`);
    }
  };
  const storage = {
    read: async () => credential,
    write: async (value: string) => {
      credential = value;
    },
    clear: async () => {
      credential = null;
    },
  };
  const connector = new GitHubConnector(storage, () => {}, {
    fetch: fetcher,
    now: () => clock,
    wait: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
        waits.push({
          ms,
          advance: () => {
            signal.removeEventListener("abort", cancel);
            clock += ms;
            resolve();
          },
        });
      }),
  });
  return {
    connector,
    fetcher,
    calls,
    waits,
    polls,
    repositoryRows,
    storage,
    refreshes: () => rotatedCount,
    revoke: () => {
      revoked = true;
    },
  };
}

async function until(predicate: () => boolean, timeoutMs = 1500) {
  const end = Date.now() + timeoutMs;
  while (!predicate()) {
    assert.ok(
      Date.now() < end,
      "GitHub state did not reach the expected result",
    );
    await delay(5);
  }
}

test("device login waits at GitHub's interval, supports slow down, then checks installed repositories", async (t) => {
  const f = fixture();
  t.after(() => f.connector.close());
  f.repositoryRows.length = 0;
  f.polls.push(
    { error: "authorization_pending" },
    { error: "slow_down" },
    rotated,
  );
  await f.connector.command("connect");
  assert.equal(f.connector.view().status, "authorizing");
  assert.equal(f.connector.view().code, "ABCD-1234");
  assert.doesNotMatch(
    JSON.stringify(f.connector.view()),
    /device-secret-fixture|gh[ur]_/,
  );
  assert.equal(await f.connector.command("authorize"), "authorize");
  assert.equal(f.waits[0].ms, 5000);
  f.waits.shift()!.advance();
  await until(() => f.waits.length === 1);
  assert.equal(f.waits[0].ms, 5000);
  f.waits.shift()!.advance();
  await until(() => f.waits.length === 1);
  assert.equal(f.waits[0].ms, 10000);
  f.waits.shift()!.advance();
  await until(() => f.connector.view().status === "select-repositories");
  assert.equal(f.connector.view().login, "test-account");
  assert.equal(await f.connector.command("repositories"), "install");
  f.repositoryRows.push(listed);
  await f.connector.command("refresh");
  assert.deepEqual(f.connector.view().repositories, [
    { name: "example/allowed", private: true },
  ]);
  assert.equal(githubAvailability(f.connector.view()).available, true);
  assert.equal(await f.connector.command("repositories"), "manage");
  assert.ok(await f.storage.read());
});

test("GitHub reads respect current grants, read issue, PR and text, and reject out-of-scope names", async (t) => {
  const f = fixture(credentials());
  t.after(() => f.connector.close());
  await f.connector.restore();
  assert.equal(f.connector.view().status, "connected");
  assert.ok(!f.calls.some((call) => call.url.includes("/2/repositories")));
  assert.match(
    JSON.stringify(await f.connector.read({ operation: "repositories" })),
    /example\/allowed/,
  );
  assert.match(
    JSON.stringify(
      await f.connector.read({
        operation: "repository",
        repository: "Example/Allowed",
      }),
    ),
    /"defaultBranch":"main"/,
  );
  assert.match(
    JSON.stringify(
      await f.connector.read({
        operation: "file",
        repository: "example/allowed",
      }),
    ),
    /# Hello/,
  );
  const results = await f.connector.read({
    operation: "issues",
    repository: "example/allowed",
  });
  assert.match(JSON.stringify(results), /Prepare release/);
  assert.doesNotMatch(JSON.stringify(results), /"number":8/);
  assert.match(
    JSON.stringify(
      await f.connector.read({
        operation: "issue",
        repository: "example/allowed",
        number: 7,
      }),
    ),
    /Issue body/,
  );
  assert.match(
    JSON.stringify(
      await f.connector.read({
        operation: "pull_request",
        repository: "example/allowed",
        number: 8,
      }),
    ),
    /Add implementation/,
  );
  assert.equal(f.calls.filter((c) => c.method !== "GET").length, 0);
  await assert.rejects(
    f.connector.read({ operation: "repository", repository: "example/other" }),
    /未在 GitHub 中授予/,
  );
  await assert.rejects(
    f.connector.read({
      operation: "file",
      repository: "example/allowed",
      path: "../private",
    }),
    /参数无效/,
  );
  f.repositoryRows.length = 0;
  await assert.rejects(
    f.connector.read({
      operation: "issue",
      repository: "example/allowed",
      number: 7,
    }),
    /未在 GitHub 中授予/,
  );
  assert.equal(f.connector.view().status, "select-repositories");
});

test("GitHub returns Star counts in repository lists and details, preserving zero and unknown", async (t) => {
  for (const rawCount of [7, 0, undefined, null]) {
    const f = fixture(credentials(), rawCount);
    t.after(() => f.connector.close());
    await f.connector.restore();

    const list = await f.connector.read({ operation: "repositories" });
    assert.ok("repositories" in list);
    assert.equal(list.repositories?.[0]?.starCount, rawCount ?? null);

    const detail = await f.connector.read({
      operation: "repository",
      repository: "example/allowed",
    });
    assert.ok("starCount" in detail);
    assert.equal(detail.starCount, rawCount ?? null);
  }
});

test("renewal is shared across requests and disconnect clears the local grant", async (t) => {
  const f = fixture(credentials(start - 10));
  t.after(() => f.connector.close());
  await Promise.all([f.connector.restore(), f.connector.command("refresh")]);
  assert.equal(f.refreshes(), 1);
  assert.match((await f.storage.read()) ?? "", /ghr_fixtureB/);
  const ready = f.connector.view();
  assert.equal(ready.status, "connected");
  assert.doesNotMatch(JSON.stringify(ready), /gh[ur]_/);
  await f.connector.command("disconnect");
  assert.equal(await f.storage.read(), null);
  assert.equal(f.connector.view().status, "disconnected");
  await assert.rejects(
    f.connector.read({ operation: "repositories" }),
    /请先在连接器中连接/,
  );
});

test("revocation becomes reauthorization and the provider error does not expose credentials", async (t) => {
  const f = fixture(credentials());
  t.after(() => f.connector.close());
  await f.connector.restore();
  f.revoke();
  await f.connector.command("refresh");
  assert.equal(f.connector.view().status, "reauthorize");
  assert.equal(await f.storage.read(), null);
  assert.doesNotMatch(
    JSON.stringify(f.connector.view()),
    /private provider diagnostic|gh[ur]_/,
  );
});

test("cancelling device authorization stops polling and a later attempt can restart", async (t) => {
  const f = fixture();
  t.after(() => f.connector.close());
  await f.connector.command("connect");
  const pending = f.waits.shift()!;
  await f.connector.command("cancel");
  pending.advance();
  assert.equal(f.connector.view().status, "disconnected");
  assert.equal(await f.storage.read(), null);
  assert.equal(
    f.calls.filter((call) => call.url.endsWith("access_token")).length,
    0,
  );
  await f.connector.command("connect");
  assert.equal(f.connector.view().status, "authorizing");
});

test("Codex can use its native GitHub MCP alongside the SelfMe connector without receiving its token", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "selfme-github-run-"));
  class AgentFixture extends CodexRPC {
    starts: unknown[] = [];
    replies = new Map<string, unknown>();
    override respond(id: string | number, value: unknown) {
      if (String(id).startsWith("github-test:"))
        this.replies.set(String(id), value);
      else super.respond(id, value);
    }
    override request<T = unknown>(
      method: string,
      params: unknown,
      timeout?: number,
    ): Promise<T> {
      if (method === "thread/start" || method === "thread/resume")
        this.starts.push(params);
      return super.request<T>(method, params, timeout);
    }
  }
  const host = fixture(credentials(Date.now() + 3600000));
  const rpc = new AgentFixture(process.execPath, [
    fileURLToPath(new URL("./fixtures/app-server.mjs", import.meta.url)),
  ]);
  const runtime = new Runtime(
    new Store(path.join(directory, "data", "selfme.sqlite")),
    {
      client: rpc,
      toolInfo: { path: process.execPath, version: "fixture" },
      github: { storage: host.storage, fetch: host.fetcher },
    },
  );
  try {
    await runtime.restoreGitHub();
    assert.equal(runtime.snapshot().capabilities?.github?.status, "connected");
    const project = await runtime.command({
      type: "project.add",
      path: directory,
    });
    const started = await runtime.command({
      type: "run.start",
      projectId: project.projectId!,
      text: "看看我 GitHub 有几个仓库（hold）",
      commandId: randomUUID(),
    });
    await until(() => !!runtime.store.run(started.runId!).turnId);
    const run = runtime.store.run(started.runId!);
    assert.match(JSON.stringify(rpc.starts), /selfme_github/);
    assert.doesNotMatch(JSON.stringify(rpc.starts), /gh[ur]_fixture/);
    const { developerInstructions } = rpc.starts.at(-1) as {
      developerInstructions: string;
    };
    assert.match(
      developerInstructions,
      /用户未指定来源时，[^。]*原生 GitHub MCP/,
    );
    assert.match(developerInstructions, /说明结果的来源和范围/);
    const hostCalls = host.calls.length;
    rpc.emit("notification", {
      method: "item/completed",
      params: {
        threadId: run.threadId,
        turnId: run.turnId,
        item: {
          id: "native-github-repositories",
          type: "mcpToolCall",
          server: "codex_apps",
          tool: "github.list_repositories_by_affiliation",
          status: "completed",
          arguments: { affiliation: "owner" },
          result: { structuredContent: { repositories: [] } },
        },
      },
    });
    await until(() =>
      runtime.store
        .items(run.id)
        .some(
          (item) =>
            item.id === "native-github-repositories" &&
            item.status === "completed",
        ),
    );
    assert.equal(host.calls.length, hostCalls);
    const call = async (id: string) => {
      rpc.emit("request", {
        id,
        method: "item/tool/call",
        params: {
          threadId: run.threadId,
          turnId: run.turnId,
          tool: "selfme_github",
          callId: id,
          arguments: {
            operation: "issue",
            repository: "example/allowed",
            number: 7,
          },
        },
      });
      await until(() => rpc.replies.has(id));
      return JSON.stringify(rpc.replies.get(id));
    };
    assert.match(await call("github-test:read"), /Issue body/);
    await runtime.command({
      type: "capabilities.github",
      action: "disconnect",
    });
    assert.doesNotMatch(
      await call("github-test:after-disconnect"),
      /Issue body/,
    );
  } finally {
    await runtime.close();
    await host.connector.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a resumed Kimi conversation can honor an explicit request for the SelfMe GitHub connector", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-kimi-github-"));
  const nativeRoot = path.join(root, "native");
  const protocol = fileURLToPath(
    new URL("./fixtures/kimi-acp-protocol.mjs", import.meta.url),
  );
  const store = new Store(path.join(root, "selfme.sqlite"));
  const host = fixture(credentials(Date.now() + 3600000));
  const runtime = new Runtime(store, {
    kimiClient: new KimiClient(process.execPath, {
      store,
      connection: (exe, args, cwd) =>
        new KimiConnection(
          exe,
          [protocol, ...args, "--fixture-store", nativeRoot],
          cwd,
        ),
    }),
    kimiToolInfo: { path: process.execPath, version: "2.6.0" },
    workspaceRoot: path.join(root, "workspaces"),
    github: { storage: host.storage, fetch: host.fetcher },
  });
  try {
    await runtime.connect("kimi");
    await runtime.command({ type: "tool.select", id: "kimi" });
    const first = await runtime.command({
      type: "conversation.start",
      text: "Hello",
      commandId: randomUUID(),
    });
    await until(() => store.run(first.runId!).status === "completed", 8000);
    const previous = store.run(first.runId!);
    assert.equal(
      runtime.snapshot().capabilities?.github?.status,
      "disconnected",
    );

    await runtime.restoreGitHub();
    assert.equal(runtime.snapshot().capabilities?.github?.status, "connected");
    const query = await runtime.command({
      type: "conversation.message",
      conversationId: previous.conversationId!,
      text: "用 SelfMe 的 GitHub 连接器查一下授权了几个仓库 [GITHUB_REPOSITORIES]",
      commandId: randomUUID(),
    });
    await until(
      () => ["completed", "failed"].includes(store.run(query.runId!).status),
      8000,
    );
    const run = store.run(query.runId!);
    assert.equal(
      run.status,
      "completed",
      run.error ?? "GitHub read did not complete.",
    );
    assert.equal(run.threadId, previous.threadId);
    const saved = JSON.parse(
      await readFile(
        path.join(nativeRoot, `${run.threadId!.slice("kimi:".length)}.json`),
        "utf8",
      ),
    );
    assert.match(
      saved.lastPrompt,
      /明确指定 SelfMe 的 GitHub 连接器时，使用 selfme_github/,
    );
    assert.match(
      saved.lastPrompt,
      /selfme_github 的 repositories 返回 SelfMe 获准访问的仓库数/,
    );
    assert.ok(
      store.items(run.id).some((item) => item.text === "已授权 1 个仓库。"),
    );
  } finally {
    await runtime.close();
    await host.connector.close();
    await rm(root, { recursive: true, force: true });
  }
});
