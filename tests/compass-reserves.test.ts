import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store } from "../packages/engine/src/store.ts";
import { CompassService } from "../packages/engine/src/compass.ts";
import {
  COMPASS_QUOTES,
  consumeCompass,
  initialCompassState,
} from "../packages/contracts/src/compass-fallback.ts";
import {
  compassDirections,
  parseCompassBatch,
  type CompassJob,
  type CompassClaimCommand,
} from "../packages/contracts/src/compass.ts";
import { claimCompassQuote } from "../packages/contracts/src/compass-consumer.ts";
import { translateAppText } from "../packages/contracts/src/localization.ts";
import type { AppLocale } from "../packages/contracts/src/language.ts";
import type { AgentToolId } from "../packages/contracts/src/ui-services.ts";

const command = (locale: AppLocale = "zh-CN"): CompassClaimCommand => ({
  type: "compass.claim",
  locale,
  commandId: randomUUID(),
});
const batch = (job: CompassJob, text?: string) =>
  JSON.stringify({
    language: job.locale,
    quotes: Array.from({ length: job.count }, (_, index) => ({
      text:
        text ??
        (job.locale === "en"
          ? `A concrete example can make the next step clearer ${index}.`
          : `先核对一个真实例子，再慢慢确定下一步。${index}`),
      direction: compassDirections[index % 4],
    })),
  });
function setup(filename = ":memory:") {
  const store = new Store(filename),
    launches: CompassJob[] = [],
    interrupted: CompassJob[] = [];
  let now = 1000,
    busy = false,
    tool: AgentToolId | null = "codex";
  const service = new CompassService(
    store,
    {
      busy: () => busy,
      tool: () => tool,
      launch: async (job) => {
        launches.push(job);
        service.attach(
          job,
          "thread-" + launches.length,
          "turn-" + launches.length,
        );
      },
      interrupt: async (job) => {
        interrupted.push(job);
      },
    },
    { idleMs: 30, cooldownMs: 100, capacity: 8, lowWater: 3, batchSize: 6 },
    () => now,
    () => 0,
  );
  return {
    store,
    service,
    launches,
    interrupted,
    advance(n: number) {
      now += n;
    },
    busy(value: boolean) {
      busy = value;
    },
    tool(value: AgentToolId | null) {
      tool = value;
    },
    complete() {
      const job = service.current()!;
      service.complete(job, job.turnId!, batch(job));
      return job;
    },
  };
}

test("default generation uses the same batch size across available tools", async () => {
  for (const tool of ["antigravity", "codex", "claude"] as const) {
    const store = new Store(":memory:");
    let now = 1000;
    const service = new CompassService(
      store,
      {
        busy: () => false,
        tool: () => tool,
        launch: async () => {},
        interrupt: async () => {},
      },
      {},
      () => now,
    );
    try {
      service.claim(command());
      now += 180001;
      await service.tick();
      assert.equal(service.current()?.count, 16);
    } finally {
      store.close();
    }
  }
});
test("unused compass never starts generation, including after a process restart", async () => {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "selfme-compass-reserves-"),
  );
  try {
    for (let n = 0; n < 2; n++) {
      const f = setup(path.join(root, "state.sqlite"));
      try {
        f.advance(999999);
        await f.service.tick();
        assert.equal(f.launches.length, 0);
      } finally {
        f.store.close();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("fallback is immediate and migrated progress, request identity and multi-window consumption stay consistent", () => {
  const f = setup();
  try {
    const prior = consumeCompass(
      initialCompassState(() => 0),
      () => 0,
    ).state;
    const request = {
      ...command(),
      legacy: {
        remainingIds: prior.remaining.map((q) => q.id),
        lastId: prior.lastId,
        cycle: prior.cycle,
      },
    };
    const first = f.service.claim(request)!;
    assert.equal(first.id, prior.remaining.at(-1)!.id);
    assert.deepEqual(f.service.claim(request), first);
    assert.equal(f.service.inspect("zh-CN").demand, 1);
    assert.throws(
      () => f.service.claim({ ...request, locale: "en" }),
      /其他请求/,
    );
    const next = f.service.claim(command())!;
    assert.notEqual(next.id, first.id);
    assert.equal(f.launches.length, 0);
    assert.equal(f.store.runs().length, 0);
    assert.equal(f.store.conversations().length, 0);
  } finally {
    f.store.close();
  }
});
test("generation waits for idle and availability, then refills once without replacing the open sentence or unread entries", async () => {
  const f = setup();
  try {
    const visible = f.service.claim(command())!;
    await f.service.tick();
    assert.equal(f.launches.length, 0);
    f.advance(31);
    f.busy(true);
    await f.service.tick();
    assert.equal(f.launches.length, 0);
    f.busy(false);
    f.tool(null);
    await f.service.tick();
    assert.equal(f.launches.length, 0);
    f.tool("codex");
    await f.service.tick();
    assert.equal(f.launches.length, 1);
    f.complete();
    assert.equal(visible.source, "bundled");
    assert.equal(f.service.inspect("zh-CN").remaining, 6);
    f.advance(500);
    await f.service.tick();
    assert.equal(f.launches.length, 1);
    const claimed = f.service.claim(command())!;
    assert.equal(claimed.source, "generated");
    await f.service.tick();
    assert.equal(f.launches.length, 1);
    for (let n = 0; n < 3; n++) f.service.claim(command());
    const before = (f.store.preference("compass.reserves.v1") as any).pools[
      "zh-CN"
    ].remaining.map((q: any) => q.id);
    await f.service.tick();
    f.complete();
    const after = (f.store.preference("compass.reserves.v1") as any).pools[
      "zh-CN"
    ].remaining.map((q: any) => q.id);
    assert.equal(after.length, 8);
    assert.ok(before.every((id: string) => after.includes(id)));
  } finally {
    f.store.close();
  }
});
test("language pools and generated text are independent; fallback translations remain available", async () => {
  const f = setup();
  try {
    for (const q of COMPASS_QUOTES)
      assert.notEqual(translateAppText(q.text, "en"), q.text);
    f.service.claim(command("en"));
    f.advance(31);
    await f.service.tick();
    assert.equal(f.service.current()?.locale, "en");
    f.complete();
    const quote = f.service.claim(command("en"))!;
    assert.equal(quote.source, "generated");
    assert.equal(quote.language, "en");
    assert.equal(f.service.claim(command("zh-CN"))!.source, "bundled");
    assert.equal(f.service.inspect("en").remaining, 5);
    await f.service.tick();
    assert.equal(f.service.current()?.locale, "zh-CN");
  } finally {
    f.store.close();
  }
});
test("foreground interruption discards old attempts and bounds automatic resumption", async () => {
  const f = setup();
  try {
    f.service.claim(command());
    f.advance(31);
    await f.service.tick();
    const old = f.service.current()!;
    f.service.foreground();
    assert.equal(f.interrupted.length, 1);
    assert.equal(f.service.current()?.status, "waiting");
    f.service.complete(old, old.turnId!, batch(old));
    assert.equal(f.service.inspect("zh-CN").remaining, 0);
    f.advance(31);
    await f.service.tick();
    const next = f.service.current()!;
    assert.equal(next.id, old.id);
    assert.equal(next.attempt, 2);
    f.service.fail(old, "late-error");
    assert.equal(f.service.current()?.attempt, 2);
    f.service.foreground();
    f.advance(31);
    await f.service.tick();
    assert.equal(f.service.current()?.attempt, 3);
    f.service.foreground();
    f.advance(31);
    await f.service.tick();
    assert.equal(f.service.current(), null);
    f.advance(999999);
    await f.service.tick();
    assert.equal(f.launches.length, 3);
  } finally {
    f.store.close();
  }
});
test("failure does not loop while unused; renewed consumption and cooldown allow a later attempt", async () => {
  const f = setup();
  try {
    f.service.claim(command());
    f.advance(31);
    await f.service.tick();
    const job = f.service.current()!;
    f.service.fail(job, "offline");
    f.advance(99999);
    await f.service.tick();
    assert.equal(f.launches.length, 1);
    f.service.claim(command());
    await f.service.tick();
    assert.equal(f.launches.length, 2);
    f.service.fail(f.service.current()!, "offline");
    f.service.claim(command());
    await f.service.tick();
    assert.equal(f.launches.length, 2);
    f.advance(500);
    await f.service.tick();
    assert.equal(f.launches.length, 3);
  } finally {
    f.store.close();
  }
});
test("completed reserves and claims survive reopening; an interrupted batch is not automatically replayed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "selfme-compass-reopen-")),
    filename = path.join(root, "state.sqlite");
  const request = command();
  let f = setup(filename);
  try {
    f.service.claim(command());
    f.advance(31);
    await f.service.tick();
    f.complete();
    const quote = f.service.claim(request);
    f.store.close();
    f = setup(filename);
    assert.deepEqual(f.service.claim(request), quote);
    assert.equal(f.service.inspect("zh-CN").remaining, 5);
    for (let n = 0; n < 4; n++) f.service.claim(command());
    f.advance(1000);
    await f.service.tick();
    assert.ok(f.service.current());
    f.store.close();
    f = setup(filename);
    f.advance(99999);
    await f.service.tick();
    assert.equal(f.launches.length, 0);
    assert.equal(f.service.inspect("zh-CN").remaining, 1);
    f.service.claim(command());
    await f.service.tick();
    assert.equal(f.launches.length, 1);
  } finally {
    f.store.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("partial valid batches are kept, history-identical lines are allowed, and transactional failures cannot partially consume or publish", async () => {
  const f = setup();
  try {
    f.service.claim(command());
    f.advance(31);
    await f.service.tick();
    const job = f.service.current()!;
    const valid = {
      text: "慢一点核对，也是在向前。",
      direction: "encouragement",
    };
    f.service.complete(
      job,
      job.turnId!,
      JSON.stringify({
        language: "zh-CN",
        quotes: [
          valid,
          { text: "", direction: "focus" },
          { text: "Wrong language here.", direction: "focus" },
          valid,
        ],
      }),
    );
    assert.equal(f.service.inspect("zh-CN").remaining, 2);
    const first = f.service.claim(command())!;
    assert.equal(first.text, valid.text);
    f.advance(500);
    await f.service.tick();
    const current = f.service.current()!,
      before = f.service.inspect("zh-CN").remaining,
      save = f.store.putPreference.bind(f.store);
    f.store.putPreference = () => {
      throw Error("disk-full");
    };
    assert.throws(
      () =>
        f.service.complete(
          current,
          current.turnId!,
          batch(current, valid.text),
        ),
      /disk-full/,
    );
    assert.equal(f.service.inspect("zh-CN").remaining, before);
    const req = command();
    assert.throws(() => f.service.claim(req), /disk-full/);
    assert.equal(f.store.receipt(req.commandId), null);
    f.store.putPreference = save;
    f.service.complete(current, current.turnId!, batch(current, valid.text));
    assert.equal(f.service.inspect("zh-CN").remaining, 7);
  } finally {
    f.store.close();
  }
});
test("auxiliary storage failure prevents a new paid attempt but cannot block foreground preemption or shutdown", async () => {
  const f = setup();
  try {
    f.service.claim(command());
    f.advance(31);
    const save = f.store.putPreference.bind(f.store);
    f.store.putPreference = () => {
      throw Error("disk-full");
    };
    await assert.rejects(() => f.service.tick(), /disk-full/);
    assert.equal(f.service.current(), null);
    assert.equal(f.launches.length, 0);
    f.store.putPreference = save;
    await f.service.tick();
    assert.ok(f.service.isRunning());
    f.store.putPreference = () => {
      throw Error("disk-full");
    };
    assert.doesNotThrow(() => f.service.foreground());
    assert.equal(f.service.current()?.status, "waiting");
    assert.equal(f.interrupted.length, 1);
    assert.doesNotThrow(() => f.service.shutdown());
    assert.equal(f.service.current(), null);
    f.store.putPreference = save;
  } finally {
    f.store.close();
  }
});
test("invalid language, markup, multiline and malformed envelopes cannot enter the reserve", () => {
  assert.throws(() =>
    parseCompassBatch('{"language":"en","quotes":[]}', "zh-CN", 10),
  );
  assert.throws(() =>
    parseCompassBatch(
      '{"language":"zh-CN","quotes":[{"text":"<h1>你好世界</h1>","direction":"focus"}]}',
      "zh-CN",
      10,
    ),
  );
  assert.throws(() =>
    parseCompassBatch(
      "prefix " + batch({ locale: "en", count: 1 } as CompassJob),
      "en",
      1,
    ),
  );
  const json = batch({ locale: "en", count: 1 } as CompassJob);
  assert.equal(
    parseCompassBatch("```json\n" + json + "\n```", "en", 1).length,
    1,
  );
});
test("titlebar uses local reserves or a bounded fallback without waiting for native generation or changing late", async () => {
  const fallback = async () => ({ ...COMPASS_QUOTES[0] });
  const quote = await claimCompassQuote({
    locale: "zh-CN",
    send: async () => {
      throw Error("offline");
    },
    fallback,
  });
  assert.equal(quote.source, "bundled");
  let calls = 0;
  const start = Date.now();
  const late = await claimCompassQuote({
    locale: "zh-CN",
    send: async () => {
      calls++;
      return new Promise(() => {});
    },
    fallback,
    timeoutMs: 10,
  });
  assert.equal(late.source, "bundled");
  assert.ok(Date.now() - start < 200);
  assert.equal(calls, 1);
});
